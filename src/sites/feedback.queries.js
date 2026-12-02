import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the likes and the comments of a site's posts (spec section 44):
 * site_post_likes, site_post_comments and site_post_counts. Ids are
 * 32-byte Buffers, matching the BYTEA columns.
 *
 * A like is one row for a pod and a post. A comment is one row: on a
 * business site its text is in the clear (body); on a personal site it
 * is ciphertext (sealed), which the writer's wallet made and this server
 * cannot read. A reply is a comment that names the comment it answers.
 * A comment that goes away on a business site keeps its row, marked; on
 * a personal site the row is deleted. Either way the replies under it
 * go with it.
 *
 * site_post_counts keeps a post's two numbers, so that a list of posts
 * counts nothing. Its row is also what the comments of one post wait at:
 * a comment, a delete of a comment, a take-down of one and the owner's
 * delete of a personal site's post each take it before they lock or
 * write the post's row of site_posts or a row of site_post_comments, so
 * they come one after the other for one post and the number of comments
 * is exact. A comment's transaction takes one thing before it, the
 * writer's lock.
 *
 * A write is held to the order in which db/schema.sql locks its tables
 * at an update. Of the tables that a transaction touches here the file
 * locks three against writers: notifications, early, then site_posts,
 * and site_post_comments last of all. So a comment's transaction writes
 * its notifications first, then locks its post's row of site_posts, and
 * then writes site_post_comments: of the tables that the file locks,
 * that one is always the last. The notification comes before the post's
 * row because whoever changes that row, the owner's edit or delete of
 * the post, holds site_posts as a writer while it waits for the row,
 * and the file waits for every writer of site_posts: a comment that held
 * the row and waited for notifications would close a ring of three.
 * site_post_likes and site_post_counts the file never locks against a
 * writer, since they have no index of their own and no trigger; a
 * transaction writes them where it needs to, also after
 * site_post_comments.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * The post `postId` when it stands: { siteId, personal }, the id of the
 * site it is on, a Buffer, and whether that is a personal site, which a
 * post is exactly when it has a row in site_post_texts (spec section 43).
 * Null when no such post stands. Who may reach the post is the service's
 * check.
 */
export async function findStandingPostSite(postId, db = pool) {
  const { rows } = await db.query(
    `SELECT p.anopod_id, EXISTS (SELECT 1 FROM site_post_texts t WHERE t.post_id = p.post_id) AS personal
     FROM site_posts p
     WHERE p.post_id = $1 AND p.removed_at IS NULL`,
    [postId],
  );
  return rows.length === 0 ? null : { siteId: rows[0].anopod_id, personal: rows[0].personal };
}

/**
 * True when the post `postId` stands, read on `client` with the post's
 * row locked against a change until the transaction ends. A comment is
 * written under this lock: the owner's delete and a moderator's take-down
 * of the post change that row, so they wait for a comment that is on its
 * way, and a comment that comes after them finds no post. Many comments
 * hold the lock at once. A comment's transaction takes it after it has
 * written its notifications (the head of this file says why).
 */
export async function lockStandingPost(client, postId) {
  const { rows } = await client.query('SELECT 1 FROM site_posts WHERE post_id = $1 AND removed_at IS NULL FOR SHARE', [postId]);
  return rows.length > 0;
}

/**
 * Adds `likes` and `comments`, each a whole number that may be below
 * zero, to the two numbers of the post `postId` on `client`, and returns
 * them as they then stand: { likes, comments }. A post's first like or
 * comment writes its row, and so does the owner's delete of a personal
 * site's post that had none, which adds nothing to either number. The
 * row stays locked until the transaction ends, which is what makes the
 * comments of one post come one after the other. A number never goes
 * below zero.
 */
export async function changeCounts(client, postId, likes, comments) {
  const { rows } = await client.query(
    `INSERT INTO site_post_counts (post_id, likes, comments) VALUES ($1, greatest($2::int, 0), greatest($3::int, 0))
     ON CONFLICT (post_id) DO UPDATE
       SET likes = greatest(site_post_counts.likes + $2::int, 0), comments = greatest(site_post_counts.comments + $3::int, 0)
     RETURNING likes, comments`,
    [postId, likes, comments],
  );
  return { likes: rows[0].likes, comments: rows[0].comments };
}

/** Locks the row of the two numbers of the post `postId` on `client` until the transaction ends: what a delete and a take-down of a comment do before they touch the comment's row. A post that has a comment has the row, and that row is committed. A transaction that must also hold a post that may have no row yet, or whose row another transaction is just writing, takes it with changeCounts and nothing added: the owner's delete of a personal site's post does. */
export async function lockCounts(client, postId) {
  await client.query('SELECT 1 FROM site_post_counts WHERE post_id = $1 FOR UPDATE', [postId]);
}

/** The two numbers of the post `postId`: { likes, comments }, both 0 for a post that has no row. */
export async function countsOf(postId, db = pool) {
  const { rows } = await db.query('SELECT likes, comments FROM site_post_counts WHERE post_id = $1', [postId]);
  return rows.length === 0 ? { likes: 0, comments: 0 } : { likes: rows[0].likes, comments: rows[0].comments };
}

/** Writes on `client` that `anopodId` likes the post `postId`. Returns true when the row was written, false when the pod liked the post already. */
export async function insertLike(client, postId, anopodId) {
  const { rowCount } = await client.query('INSERT INTO site_post_likes (post_id, anopod_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [postId, anopodId]);
  return rowCount > 0;
}

/** Takes the like of `anopodId` off the post `postId` on `client`. Returns true when there was one. */
export async function deleteLike(client, postId, anopodId) {
  const { rowCount } = await client.query('DELETE FROM site_post_likes WHERE post_id = $1 AND anopod_id = $2', [postId, anopodId]);
  return rowCount > 0;
}

/**
 * The number that names the advisory locks of this file among all
 * advisory locks of the database: the spec's section.
 */
const WRITER_LOCKS = 44;

/**
 * Makes the comments of one writer come one after the other: an advisory
 * lock of PostgreSQL, named by the first four bytes of the pod's id and
 * held until the transaction ends. A comment's transaction takes it
 * before anything else. It is what makes the day's count exact, and what
 * lets the second of two replies of a site find the notification that
 * the first one wrote. It locks no row and no table, so no run of
 * db/schema.sql waits for it. The pod's row of anopods, which other
 * routes lock for the same end, would be taken here before the
 * notification, and the file locks notifications before it locks anopods
 * whole: the two could wait for each other. Two pods whose ids begin
 * with the same four bytes wait for each other's comment, which costs a
 * moment and nothing else.
 */
export async function lockWriter(client, anopodId) {
  await client.query(`SELECT pg_advisory_xact_lock($1::int, ('x' || encode(substring($2::bytea from 1 for 4), 'hex'))::bit(32)::int)`, [WRITER_LOCKS, anopodId]);
}

/** How many comments `anopodId` wrote in the last 24 hours, over all sites, the removed ones among them. A comment on a personal site that was deleted since is not counted: its row is gone. A comment's transaction reads it after lockWriter, so the number holds until that transaction ends. */
export async function countCommentsOfLastDay(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS comments FROM site_post_comments
     WHERE anopod_id = $1 AND created_at > now() - interval '24 hours'`,
    [anopodId],
  );
  return rows[0].comments;
}

/**
 * The comment `commentId` when it stands: { postId, writerId, replyTo,
 * personal }, three Buffers, `replyTo` null for a comment that answers
 * none, and whether it is a comment on a personal site's post, which it
 * is exactly when its text is ciphertext. Null when no such comment
 * stands. Whether its post stands is not asked here.
 */
export async function findStandingComment(commentId, db = pool) {
  const { rows } = await db.query(
    `SELECT post_id, anopod_id, reply_to, (sealed IS NOT NULL) AS personal
     FROM site_post_comments
     WHERE comment_id = $1 AND removed_at IS NULL`,
    [commentId],
  );
  return rows.length === 0 ? null : { postId: rows[0].post_id, writerId: rows[0].anopod_id, replyTo: rows[0].reply_to, personal: rows[0].personal };
}

/**
 * Writes a comment on `client`: one of `body`, the text in the clear, and
 * `sealed`, its ciphertext as a Buffer, the other null. `replyTo` is the
 * comment it answers, or null. Returns { seq, createdAt }: the comment's
 * running number, as a number, and when it was written.
 */
export async function insertComment(client, { commentId, postId, anopodId, replyTo, body, sealed }) {
  const { rows } = await client.query(
    `INSERT INTO site_post_comments (comment_id, post_id, anopod_id, reply_to, body, sealed) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING seq, created_at`,
    [commentId, postId, anopodId, replyTo, body, sealed],
  );
  return { seq: Number(rows[0].seq), createdAt: rows[0].created_at };
}

/**
 * Marks the comment `commentId` and the replies under it as removed on
 * `client`, by the pod `removedBy`: what happens to a comment on a
 * business site. Only rows that stand are marked. Returns how many rows
 * were marked: 0 when the comment does not stand.
 */
export async function markCommentRemoved(client, commentId, removedBy) {
  const { rowCount } = await client.query(
    `UPDATE site_post_comments SET removed_at = now(), removed_by = $2
     WHERE (comment_id = $1 OR reply_to = $1) AND removed_at IS NULL`,
    [commentId, removedBy],
  );
  return rowCount;
}

/**
 * Deletes the comment `commentId` and the replies under it on `client`:
 * what happens to a comment on a personal site, whose ciphertext goes
 * with its row. Returns how many rows were deleted: 0 when there is no
 * such comment.
 */
export async function deleteCommentRows(client, commentId) {
  const { rowCount } = await client.query('DELETE FROM site_post_comments WHERE comment_id = $1 OR reply_to = $1', [commentId]);
  return rowCount;
}

/**
 * Deletes every comment of the post `postId` on `client` and sets the
 * post's number of comments to zero: what the owner's delete of a
 * personal site's post does too, in the transaction that removes the
 * post, after the post's own text. That transaction holds the post's
 * row of numbers already (posts.service.js, remove), as a comment's
 * write and a comment's delete hold it: so none of them is under way,
 * and the number stays the rows. The replies go first, then the comments
 * they answer. The replies are asked for by the ids of those comments,
 * as one list, so that PostgreSQL looks each up in the index of the
 * replies and does not walk the replies of every post. On a personal
 * site no comment's row is marked as removed, so the two statements take
 * every row of the post.
 */
export async function deletePostComments(client, postId) {
  await client.query(
    `DELETE FROM site_post_comments
     WHERE reply_to = ANY(ARRAY(SELECT comment_id FROM site_post_comments WHERE post_id = $1 AND reply_to IS NULL AND removed_at IS NULL))`,
    [postId],
  );
  await client.query('DELETE FROM site_post_comments WHERE post_id = $1 AND reply_to IS NULL AND removed_at IS NULL', [postId]);
  await client.query('UPDATE site_post_counts SET comments = 0 WHERE post_id = $1', [postId]);
}

/** The columns of a comment with its writer, for a statement that has anopods as a, business_pods as b (a LEFT JOIN) and site_post_comments as c. */
const COMMENT_COLUMNS = `c.comment_id, c.seq, c.reply_to, c.body, c.sealed, c.created_at,
            a.anopod_id, a.username, a.first_name, a.last_name, (b.anopod_id IS NOT NULL) AS business`;

/** anopods and business_pods come first and in this order, which is the order in which db/schema.sql locks them whole at an update (anobox.queries.js says why). */
const COMMENT_JOINS = `FROM anopods a
     LEFT JOIN business_pods b ON b.anopod_id = a.anopod_id
     JOIN site_post_comments c ON c.anopod_id = a.anopod_id`;

/**
 * A comment in its wire form (spec section 44): { commentId, seq,
 * replyTo, createdAt, from } and its text, as `body` on a business site
 * and as `sealed`, the ciphertext as base64, on a personal site. `from`
 * is who wrote it, as every profile names a pod: { anopodId, username,
 * firstName, lastName, business }; for a business pod `firstName` is the
 * business's name and `lastName` is empty.
 */
function commentFromRow(row) {
  return {
    commentId: toHex(row.comment_id),
    seq: Number(row.seq),
    replyTo: toHex(row.reply_to),
    ...(row.sealed === null ? { body: row.body } : { sealed: row.sealed.toString('base64') }),
    createdAt: row.created_at.toISOString(),
    from: { anopodId: toHex(row.anopod_id), username: row.username, firstName: row.first_name, lastName: row.last_name, business: row.business },
  };
}

/**
 * The comments of the post `postId` that stand, as one list: the newest
 * `limit` comments that answer none, the newest first, each followed by
 * the replies under it, the oldest first. `before`, when it is not null,
 * keeps the comments with a running number below it: how a page reads
 * older comments. It is the running number of a comment that answers
 * none: a reply has a higher number than the comment it answers. A
 * comment's replies all come with it, however many they are. Two
 * statements: the comments, by the index of a post's comments, which
 * holds the comments that stand and answer none and nothing else, so the
 * read walks exactly what it hands out; and then the replies of exactly
 * those, by the index of the replies. A reply that is written or removed
 * between the two is in the list or not; the next read has it right.
 */
export async function readComments(postId, before, limit) {
  const { rows: top } = await pool.query(
    `SELECT ${COMMENT_COLUMNS}
     ${COMMENT_JOINS}
     WHERE c.post_id = $1 AND c.reply_to IS NULL AND c.removed_at IS NULL
       AND ($2::bigint IS NULL OR c.seq < $2::bigint)
     ORDER BY c.seq DESC
     LIMIT $3`,
    [postId, before, limit],
  );
  if (top.length === 0) return [];
  const { rows: replies } = await pool.query(
    `SELECT ${COMMENT_COLUMNS}
     ${COMMENT_JOINS}
     WHERE c.reply_to = ANY($1::bytea[]) AND c.removed_at IS NULL
     ORDER BY c.seq`,
    [top.map((row) => row.comment_id)],
  );
  const under = new Map();
  for (const reply of replies) {
    const key = toHex(reply.reply_to);
    if (!under.has(key)) under.set(key, []);
    under.get(key).push(reply);
  }
  return top.flatMap((row) => [row, ...(under.get(toHex(row.comment_id)) ?? [])]).map(commentFromRow);
}
