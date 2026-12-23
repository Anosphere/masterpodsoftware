import { workedOutColumns } from '../business/business-pods.queries.js';
import { pool } from '../db/pool.js';
import { liveStreamOf, liveStreamOnWire } from '../live/live.queries.js';
import { videoOf } from '../sites/posts.queries.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the anoBox (spec section 42): the posts of the sites a pod
 * follows, worked out from site_follows and site_posts, and the three
 * tables of the pod's own, anobox_folders, anobox_posts and anobox_marks.
 * Ids are 32-byte Buffers, matching the BYTEA columns.
 *
 * A post is stored once, in site_posts. A pod's anoBox is the posts that
 * stand (removed_at is null) of the sites it follows, with a running
 * number above the follow's from_seq, without the posts that have a row
 * of the pod in anobox_posts: those are in a folder (folder_id is set) or
 * deleted for that pod (folder_id is null).
 *
 * Since spec section 43 the sites a pod follows can be personal sites,
 * whose posts and follows are rows of the same tables. So they arrive in
 * the anoBox with the business sites' posts, in the one order of the
 * running number, and are counted with them. The two functions below are
 * as they were. What differs is what the two lists hand out for such a
 * post: its site with the mark `kind`, its text as ciphertext (`sealed`),
 * or `locked` for a post in a folder whose site the pod no longer
 * follows, and with the list the pod's own wrapped copy of each such
 * site's secret (`siteKeys`), which the pod's wallet opens the text and
 * the pictures with.
 *
 * Since spec section 44 a post takes likes and comments, and the two
 * lists hand out, with each post that the reader can open, its two
 * numbers and whether the reader likes it (feedbackOf below).
 *
 * A post can be the post of a live stream (src/live/). The two lists
 * hand out such a post's live stream with it, as /list-site-posts does
 * (`liveStream`), for a post that the reader can open.
 *
 * A post can have a video (src/videos/). The two lists hand out such a
 * post's video with it, as /list-site-posts does (`video`), for a post
 * that the reader can open.
 *
 * The two reads that walk a site's posts, the count of the new posts
 * and a page of the anoBox, are functions of the database, and this file
 * calls them: anobox_count_new and anobox_newest (db/schema.sql, the
 * anoBox block, where their statements stand with the reasons for every
 * odd thing in them). They are functions because a function can carry a
 * setting, and these two carry the ones that keep PostgreSQL to the walk
 * of the index site_posts_newest_idx. Every other read here is a plain
 * statement.
 *
 * One rule of the service keeps the count simple: no post above a pod's
 * mark has a row of that pod in anobox_posts (anobox.service.js, movePost
 * and deletePost). So the count does not ask anobox_posts.
 *
 * A read that runs inside a transaction takes the transaction's client
 * as `db`; without one it reads from the pool. Writes that belong to a
 * transaction take its client first.
 */

/**
 * The pictures of the post `alias` as JSON, [ { number, width, height } ]
 * in their order: the same form /list-site-posts hands out. The bytes are
 * fetched by the picture's address.
 */
function picturesOf(alias) {
  return `(SELECT coalesce(json_agg(json_build_object('number', pp.number, 'width', pp.width, 'height', pp.height)
                                    ORDER BY pp.number), '[]'::json)
             FROM site_post_pictures pp
            WHERE pp.post_id = ${alias}.post_id)`;
}

/**
 * The three values of the post `alias` for its likes and comments (spec
 * section 44), for a statement whose $1 is the reader: `likes` and
 * `comments`, the post's two numbers of site_post_counts, 0 for a post
 * that has no row there, and `liked`, whether the reader likes it. They
 * stand in a select list, as the pictures do: db/schema.sql never locks
 * those two tables against a reader. `liked` is asked as a value of one
 * row, by the primary key of site_post_likes, and not with EXISTS
 * (posts.queries.js, listPosts, says why).
 */
function feedbackOf(alias) {
  return `coalesce((SELECT k.likes FROM site_post_counts k WHERE k.post_id = ${alias}.post_id), 0) AS likes,
            coalesce((SELECT k.comments FROM site_post_counts k WHERE k.post_id = ${alias}.post_id), 0) AS comments,
            coalesce((SELECT true FROM site_post_likes l WHERE l.post_id = ${alias}.post_id AND l.anopod_id = $1), false) AS liked`;
}

/**
 * A post in its wire form (spec 42.3): what /list-site-posts hands out of
 * a post, but for its `takenDown`, since no removed post is handed out
 * here, and with it the site it is on, as { anopodId, username, name,
 * anoCheck, following }, and `canGoBack`. `following` says whether
 * the reader follows that site at this moment. `canGoBack` says whether
 * the post stands in the reader's anoBox once it has no row in
 * anobox_posts: the reader follows its site, and began to before the post
 * was written. Both are true for every post of the anoBox's own list.
 *
 * For a personal site's post (spec section 43) the site also has `kind`,
 * the one word "personal"; its `name` is the person's own and its
 * `anoCheck` is null. A business's site has no `kind` here: this list
 * hands out neither a business's kind nor its country, as before. A
 * personal site's post has an empty `body` and its text in `sealed`, the
 * ciphertext as base64. Only a follower is handed that: a post of a
 * personal site that the reader no longer follows, which can still lie in
 * a folder, comes with `locked` true, without `sealed` and without its
 * pictures.
 *
 * Since spec section 44 a post that the reader can open also has `likes`,
 * `comments` and `liked`, as in /list-site-posts. A locked post has none
 * of the three.
 *
 * A post of a live stream that the reader can open has `liveStream`, as
 * in /list-site-posts; a locked post has none. A post with a video that
 * the reader can open has `video`, as in /list-site-posts; a locked post
 * has none.
 */
function postFromRow(row) {
  const opens = !row.personal || row.following;
  const post = {
    postId: toHex(row.post_id),
    seq: Number(row.seq),
    body: row.body,
    pictures: opens ? row.pictures : [],
    createdAt: row.created_at.toISOString(),
    editedAt: row.edited_at === null ? null : row.edited_at.toISOString(),
    site: {
      anopodId: toHex(row.site_id),
      username: row.username,
      name: row.name,
      ...(row.personal ? { kind: 'personal' } : {}),
      anoCheck: row.vouched_at === null ? null : row.ano_checked ? 'checked' : 'pending',
      following: row.following,
    },
    canGoBack: row.can_go_back,
  };
  if (opens) Object.assign(post, { likes: row.likes, comments: row.comments, liked: row.liked });
  if (opens && row.live_stream !== null) post.liveStream = liveStreamOnWire(row.live_stream);
  if (opens && row.video !== null) post.video = row.video;
  if (row.personal && opens) post.sealed = row.sealed.toString('base64');
  if (row.personal && !opens) post.locked = true;
  return post;
}

/**
 * What a list of posts hands out with them (spec section 43):
 * { posts, siteKeys }. `siteKeys` is [ { anopodId, siteKey } ], one entry
 * for each personal site among the posts that the reader follows: the
 * site's secret wrapped to the reader's chat key, as lowercase hex, as it
 * lies in the reader's row of site_follows. It comes once for a site,
 * however many of the site's posts the list holds. A list with no post
 * of a personal site has none.
 */
function withSiteKeys(rows) {
  const siteKeys = new Map();
  for (const row of rows) {
    if (row.personal && row.following && row.site_key !== null) siteKeys.set(toHex(row.site_id), toHex(row.site_key));
  }
  return { posts: rows.map(postFromRow), siteKeys: [...siteKeys].map(([anopodId, siteKey]) => ({ anopodId, siteKey })) };
}

/**
 * The columns that say whose site a post is on, for a statement that has
 * anopods as a, business_pods as b (a LEFT JOIN: a personal anoPod has no
 * such row) and site_post_texts as tx (a LEFT JOIN: only a personal
 * site's post has a row there). `personal` is that row's being there.
 * `name` is the business's name for a business pod and the person's own,
 * first and last, for a personal anoPod.
 */
const SITE_OF_POST = `a.username,
            CASE WHEN b.anopod_id IS NULL THEN btrim(a.first_name || ' ' || a.last_name) ELSE a.first_name END AS name,
            b.vouched_at, (tx.post_id IS NOT NULL) AS personal, tx.sealed`;

/** A post is handed out when its site is a business pod's or the post is a personal site's: a row of anopods alone, with neither, is no site. */
const HAS_A_SITE = '(b.anopod_id IS NOT NULL OR tx.post_id IS NOT NULL)';

/** The mark of `anopodId`: the running number up to which it has seen its anoBox, 0 for a pod that has none. */
export async function seenSeqOf(anopodId) {
  const { rows } = await pool.query('SELECT seen_seq FROM anobox_marks WHERE anopod_id = $1', [anopodId]);
  return rows.length === 0 ? 0 : Number(rows[0].seen_seq);
}

/**
 * How many posts of the anoBox of `anopodId` have a running number above
 * its mark, counted to `max` at the most: the number on the wallet's
 * menu. The status asks it every five seconds. It is the database's
 * function anobox_count_new (db/schema.sql): for each followed site a
 * walk of the index of the site's standing posts, from the newest down to
 * the higher of the follow's from_seq and the mark, `max` posts at the
 * most. For a pod whose mark is up to date that is one look into the
 * index for each followed site, which finds nothing. A removed post has
 * no entry in that index once PostgreSQL has cleaned its old one away,
 * and is passed over until then.
 */
export async function countNew(anopodId, max) {
  const { rows } = await pool.query('SELECT anobox_count_new($1, $2) AS fresh', [anopodId, max]);
  return rows[0].fresh;
}

/**
 * Raises the mark of `anopodId` to `upTo`, and returns the mark as it
 * then stands. A mark is never lowered, and never set above the highest
 * running number a post has: a mark above it would keep posts that are
 * still to come from ever being counted. One statement: /mark-anobox-seen
 * runs it by itself, and a move and a delete run it on their
 * transaction's client.
 */
export async function raiseSeen(anopodId, upTo, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO anobox_marks (anopod_id, seen_seq)
     VALUES ($1, least($2::bigint, coalesce((SELECT max(seq) FROM site_posts), 0)))
     ON CONFLICT (anopod_id) DO UPDATE SET seen_seq = greatest(anobox_marks.seen_seq, EXCLUDED.seen_seq)
     RETURNING seen_seq`,
    [anopodId, upTo],
  );
  return Number(rows[0].seen_seq);
}

/** A running number above every post's: what a list is read below when no `before` is named. */
const NO_BEFORE = '9223372036854775807';

/**
 * The anoBox of `anopodId`: the posts of the sites it follows, the newest
 * first over all of them, at most `limit`. `before`, when it is not null,
 * keeps the posts with a running number below it: how a page reads older
 * posts. Which posts those are is the database's function anobox_newest
 * (db/schema.sql), which hands out at most `limit` rows; this statement
 * puts each together with the site it is on and with its pictures. One
 * read works through about `limit` posts for each followed site, and
 * through the posts at a site's top that the pod itself moved or deleted.
 * Since spec section 43 a followed site can be a personal site: the
 * business's row is then not there, and the post's text comes from
 * site_post_texts, as ciphertext, with the pod's own wrapped copy of the
 * site's secret. The answer is { posts, siteKeys } (withSiteKeys above).
 *
 * anopods and business_pods are named first and in this order because
 * db/schema.sql locks them whole in this order at every update, and
 * site_follows, which the function reads, after them. A statement takes
 * the locks of the tables of its FROM in their order, then those of its
 * select list (here site_post_pictures, site_live_streams and videos,
 * which the file never locks whole, and site_follows, for the wrapped
 * copy), and a
 * function takes its own when it runs. So this read waits at the first table that an
 * update holds, with nothing held that the update asks for, and the two
 * cannot wait for each other in a ring. site_post_texts is never locked
 * whole by the file either.
 */
export async function listAnoBox(anopodId, before, limit) {
  const { rows } = await pool.query(
    `SELECT p.post_id, p.seq, p.body, p.created_at, p.edited_at,
            p.site_id, ${SITE_OF_POST},
            ${workedOutColumns('b.')},
            true AS following, true AS can_go_back, ${picturesOf('p')} AS pictures,
            ${feedbackOf('p')},
            ${liveStreamOf('p')} AS live_stream,
            ${videoOf('p')} AS video,
            (SELECT own.site_key FROM site_follows own WHERE own.anopod_id = p.site_id AND own.follower_anopod_id = $1) AS site_key
     FROM anopods a
     LEFT JOIN business_pods b ON b.anopod_id = a.anopod_id
     JOIN anobox_newest($1, $2::bigint, $3) p ON p.site_id = a.anopod_id
     LEFT JOIN site_post_texts tx ON tx.post_id = p.post_id
     WHERE ${HAS_A_SITE}
     ORDER BY p.seq DESC`,
    [anopodId, before ?? NO_BEFORE, limit],
  );
  return withSiteKeys(rows);
}

/**
 * The posts that `anopodId` moved into its folder `folderId`, the newest
 * first, at most `limit`; `before` as for listAnoBox. A post that was
 * removed on its site is left out. A post stays in its folder when the
 * pod no longer follows its site: `following` and `canGoBack` say so.
 * All rows of the folder are read to find its newest `limit`: a folder
 * holds what one person put into it by hand. anopods, business_pods and
 * site_follows come in the order of listAnoBox, for its reason. Since
 * spec section 43 a post in a folder can be a personal site's: while the
 * pod follows that site it comes as in the anoBox, with the wrapped copy
 * from the pod's own follow; once the pod no longer follows, or was
 * taken out by the owner, it comes locked (postFromRow above). The
 * answer is { posts, siteKeys }.
 */
export async function listFolderPosts(anopodId, folderId, before, limit) {
  const { rows } = await pool.query(
    `SELECT t.*, ${picturesOf('t')} AS pictures,
            ${feedbackOf('t')},
            ${liveStreamOf('t')} AS live_stream,
            ${videoOf('t')} AS video
     FROM (
       SELECT p.post_id, p.seq, p.body, p.created_at, p.edited_at,
              p.anopod_id AS site_id, ${SITE_OF_POST},
              ${workedOutColumns('b.')},
              (f.anopod_id IS NOT NULL) AS following,
              coalesce(p.seq > f.from_seq, false) AS can_go_back,
              f.site_key
       FROM anobox_posts x
       JOIN site_posts p ON p.post_id = x.post_id AND p.removed_at IS NULL
       JOIN anopods a ON a.anopod_id = p.anopod_id
       LEFT JOIN business_pods b ON b.anopod_id = p.anopod_id
       LEFT JOIN site_follows f ON f.anopod_id = p.anopod_id AND f.follower_anopod_id = $1
       LEFT JOIN site_post_texts tx ON tx.post_id = p.post_id
       WHERE x.anopod_id = $1 AND x.folder_id = $4
         AND p.seq < $2::bigint
         AND ${HAS_A_SITE}
       ORDER BY p.seq DESC
       LIMIT $3
     ) t
     ORDER BY t.seq DESC`,
    [anopodId, before ?? NO_BEFORE, limit, folderId],
  );
  return withSiteKeys(rows);
}

/**
 * Where the post `postId` is for `anopodId`, when the pod holds it:
 * { folderId, canGoBack, seq }. `folderId` is the folder the pod moved it
 * into, a Buffer, or null for a post that is in the anoBox itself.
 * `canGoBack` says whether the post stands in the anoBox without a row:
 * the pod follows its site and began to before the post was written.
 * `seq` is the post's running number. Null when the pod does not hold
 * the post: no such post stands, the pod deleted it, or it is neither in
 * the pod's anoBox nor in a folder of the pod's.
 */
export async function findHeldPost(anopodId, postId, db = pool) {
  const { rows } = await db.query(
    `SELECT x.folder_id, (x.post_id IS NOT NULL) AS has_row, p.seq,
            EXISTS (SELECT 1 FROM site_follows f
                     WHERE f.follower_anopod_id = $1 AND f.anopod_id = p.anopod_id AND p.seq > f.from_seq) AS can_go_back
     FROM site_posts p
     LEFT JOIN anobox_posts x ON x.anopod_id = $1 AND x.post_id = p.post_id
     WHERE p.post_id = $2 AND p.removed_at IS NULL`,
    [anopodId, postId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const seq = Number(row.seq);
  if (row.has_row) return row.folder_id === null ? null : { folderId: row.folder_id, canGoBack: row.can_go_back, seq };
  return row.can_go_back ? { folderId: null, canGoBack: true, seq } : null;
}

/**
 * Writes on `client` what `anopodId` did with the post `postId`: moved it
 * into the folder `folderId`, or, with null, deleted it from its anoBox.
 * The pod's row for the post is written, or changed when it has one.
 */
export async function putPostRow(client, anopodId, postId, folderId) {
  await client.query(
    `INSERT INTO anobox_posts (anopod_id, post_id, folder_id) VALUES ($1, $2, $3)
     ON CONFLICT (anopod_id, post_id) DO UPDATE SET folder_id = EXCLUDED.folder_id`,
    [anopodId, postId, folderId],
  );
}

/** Deletes the row of `anopodId` for the post `postId` on `client`: the post is back in the pod's anoBox. */
export async function deletePostRow(client, anopodId, postId) {
  await client.query('DELETE FROM anobox_posts WHERE anopod_id = $1 AND post_id = $2', [anopodId, postId]);
}

/**
 * The folders of `anopodId`, by their names, capital and small letters
 * alike, each as { folderId, name, posts, cannotGoBack }: `posts` is how
 * many posts the folder holds that stand on their sites, and
 * `cannotGoBack` how many of those do not stand in the pod's anoBox
 * without their row: the pod does not follow the post's site, or began
 * to only after the post was written. Those are the posts that are gone
 * when the folder is deleted. The pod's rows of anobox_posts are read
 * once and counted by their folders. The names are put in order by their
 * characters' numbers (COLLATE "C"), so the order is the same on every
 * server, whatever its own rules for sorting text are.
 */
export async function listFolders(anopodId) {
  const { rows } = await pool.query(
    `SELECT fo.folder_id, fo.name, coalesce(held.posts, 0) AS posts, coalesce(held.cannot_go_back, 0) AS cannot_go_back
     FROM anobox_folders fo
     LEFT JOIN (
       SELECT x.folder_id, count(*)::int AS posts,
              (count(*) FILTER (WHERE f.anopod_id IS NULL OR p.seq <= f.from_seq))::int AS cannot_go_back
       FROM anobox_posts x
       JOIN site_posts p ON p.post_id = x.post_id AND p.removed_at IS NULL
       LEFT JOIN site_follows f ON f.anopod_id = p.anopod_id AND f.follower_anopod_id = $1
       WHERE x.anopod_id = $1 AND x.folder_id IS NOT NULL
       GROUP BY x.folder_id
     ) held ON held.folder_id = fo.folder_id
     WHERE fo.anopod_id = $1
     ORDER BY lower(fo.name) COLLATE "C", fo.folder_id`,
    [anopodId],
  );
  return rows.map((row) => ({ folderId: toHex(row.folder_id), name: row.name, posts: row.posts, cannotGoBack: row.cannot_go_back }));
}

/** True when `anopodId` has the folder `folderId`. */
export async function hasFolder(anopodId, folderId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM anobox_folders WHERE folder_id = $1 AND anopod_id = $2', [folderId, anopodId]);
  return rows.length > 0;
}

/** How many folders `anopodId` has, on `client`. */
export async function countFolders(client, anopodId) {
  const { rows } = await client.query('SELECT count(*)::int AS folders FROM anobox_folders WHERE anopod_id = $1', [anopodId]);
  return rows[0].folders;
}

/**
 * Writes a folder of `anopodId` on `client`. A name that the pod has
 * already, capital and small letters alike, throws a unique violation
 * (db/transaction.js isUniqueViolation).
 */
export async function insertFolder(client, { folderId, anopodId, name }) {
  await client.query('INSERT INTO anobox_folders (folder_id, anopod_id, name) VALUES ($1, $2, $3)', [folderId, anopodId, name]);
}

/**
 * Gives the folder `folderId` of `anopodId` a new name on `client`.
 * Returns true when the pod has the folder. A name that another folder of
 * the pod has throws a unique violation.
 */
export async function updateFolderName(client, anopodId, folderId, name) {
  const { rowCount } = await client.query('UPDATE anobox_folders SET name = $3 WHERE folder_id = $1 AND anopod_id = $2', [folderId, anopodId, name]);
  return rowCount > 0;
}

/**
 * Deletes the folder `folderId` of `anopodId` on `client`, and the pod's
 * rows of anobox_posts for the posts in it: those posts have no row any
 * more, so each is back in the pod's anoBox, when the pod still follows
 * its site since before the post.
 */
export async function deleteFolderRows(client, anopodId, folderId) {
  await client.query('DELETE FROM anobox_posts WHERE anopod_id = $1 AND folder_id = $2', [anopodId, folderId]);
  await client.query('DELETE FROM anobox_folders WHERE folder_id = $1 AND anopod_id = $2', [folderId, anopodId]);
}
