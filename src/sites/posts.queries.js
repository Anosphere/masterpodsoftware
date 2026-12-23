import { pool } from '../db/pool.js';
import { liveStreamOf, liveStreamOnWire } from '../live/live.queries.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the posts of a site and their pictures (spec section 41):
 * site_posts and site_post_pictures. Ids are 32-byte Buffers, matching the
 * BYTEA columns. A post's row is never deleted: a removed post has
 * removed_at and removed_by set, and every read here that hands something
 * out leaves it aside, but for the owner's own list, which still shows a
 * post that a moderator took down. The pictures of a post that its owner
 * deleted are deleted with it; those of a post that a moderator took down
 * stay in the table, and no read hands them out.
 *
 * Since spec section 43 the posts of a personal site are rows of the same
 * two tables, with numbers from the same counter. Such a post has an
 * empty body: its text is ciphertext, in a row of site_post_texts under
 * the post's id, and each of its pictures is stored encrypted to the
 * site's key. A post is a personal site's exactly when it has a row in
 * site_post_texts, from its write until its owner deletes it.
 *
 * Since spec section 44 a post takes likes and comments. Their rows are
 * in tables of their own (feedback.queries.js); a list of posts hands
 * out a post's two numbers, from site_post_counts, and whether the
 * reader likes it.
 *
 * A post can have a video in the place of pictures (src/videos/). The
 * video's own facts are a row of videos that names the post, its pieces
 * are rows of video_pieces, and the timer of the videos writes all of it
 * with the post. A list of posts hands a post's video out with it
 * (videoOf below). The owner's delete of a post deletes its video's rows
 * with it (src/videos/videos.queries.js deletePostVideo); those of a
 * post that a moderator took down stay, and no read hands them out.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * The video of the post `alias`, for a select list: a JSON object
 * { videoId, milliseconds, width, height }, the video's id as hex, how
 * long it is in thousandths of a second, and its picture's width and
 * height; null for a post that has no video. A list hands it out as the
 * post's `video`. The still picture and the video itself are not in it:
 * /get-video hands the still picture out, and a play the video.
 */
export function videoOf(alias) {
  return `(SELECT json_build_object('videoId', encode(v.video_id, 'hex'), 'milliseconds', v.milliseconds, 'width', v.width, 'height', v.height)
             FROM videos v
            WHERE v.post_id = ${alias}.post_id)`;
}

/**
 * Writes a post on `client`, with its pictures: `pictures` is a list of
 * { contentType, bytes, width, height }, in the order of their numbers, 1
 * first. Returns { seq, createdAt }: the post's running number, as a
 * number, and when it was written. For a personal site's post (spec
 * section 43) `sealed` is the text's ciphertext, a Buffer, which goes
 * into site_post_texts, `body` is empty, and each picture's bytes are
 * the picture encrypted to the site's key, with the type, the width and
 * the height of the picture inside.
 */
export async function insertPost(client, { postId, anopodId, body, sealed = null, pictures }) {
  const { rows } = await client.query(
    `INSERT INTO site_posts (post_id, anopod_id, body) VALUES ($1, $2, $3)
     RETURNING seq, created_at`,
    [postId, anopodId, body],
  );
  if (sealed !== null) await client.query('INSERT INTO site_post_texts (post_id, sealed) VALUES ($1, $2)', [postId, sealed]);
  for (const [index, picture] of pictures.entries()) {
    await client.query(
      `INSERT INTO site_post_pictures (post_id, number, content_type, image, width, height)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [postId, index + 1, picture.contentType, picture.bytes, picture.width, picture.height],
    );
  }
  return { seq: Number(rows[0].seq), createdAt: rows[0].created_at };
}

/** How many posts were written on the site of `anopodId` in the last 24 hours, the removed ones among them. */
export async function countPostsOfLastDay(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS posts FROM site_posts
     WHERE anopod_id = $1 AND created_at > now() - interval '24 hours'`,
    [anopodId],
  );
  return rows[0].posts;
}

/**
 * The posts of the site of `anopodId`, the newest first, at most `limit`,
 * each in its wire form (spec 41.5): { postId, seq, body, pictures,
 * createdAt, editedAt, takenDown }. `before`, when it is not null, keeps
 * the posts with a number below it: how a page reads older posts.
 * `pictures` is the post's pictures as [ { number, width, height } ], in
 * their order; the bytes are fetched by the picture's address. A personal
 * site's post (spec section 43) has an empty `body` and one field more,
 * `sealed`: its text's ciphertext as base64. Who is handed a personal
 * site's posts is the service's check; this statement hands out whatever
 * site it is asked for.
 *
 * Since spec section 44 every post also has `likes` and `comments`, how
 * many like it and how many comments stand under it, both 0 for a post
 * that has no row in site_post_counts, and `liked`, whether `readerId`
 * likes it. `liked` is asked as a value of one row, by the primary key
 * of site_post_likes, and on purpose not with EXISTS: for an EXISTS
 * PostgreSQL may read every like of the whole table once, in the place
 * of one look for each post (it did so in a database of 300,000 likes).
 *
 * A post that is the post of a live stream (src/live/) has one field
 * more, `liveStream`: { liveStreamId, startedAt, endedAt, watching,
 * watched }. While the live stream runs, `endedAt` and `watched` are
 * null and `watching` is how many viewers the timer last counted;
 * afterwards `watched` is how many different members watched.
 *
 * A post that has a video has one field more, `video`: { videoId,
 * milliseconds, width, height } (videoOf above). Such a post has no
 * pictures.
 *
 * A removed post is left out. One exception, for `forOwner` alone: a post
 * that a moderator took down is still in the owner's list, with
 * `takenDown` true, no pictures and no video, so that the owner sees
 * which post it was. A post that the owner deleted is in nobody's list.
 */
export async function listPosts(anopodId, before, limit, forOwner, readerId) {
  const { rows } = await pool.query(
    `SELECT p.post_id, p.seq, p.body, p.created_at, p.edited_at,
            (p.removed_at IS NOT NULL) AS taken_down,
            (SELECT t.sealed FROM site_post_texts t WHERE t.post_id = p.post_id) AS sealed,
            coalesce((SELECT k.likes FROM site_post_counts k WHERE k.post_id = p.post_id), 0) AS likes,
            coalesce((SELECT k.comments FROM site_post_counts k WHERE k.post_id = p.post_id), 0) AS comments,
            coalesce((SELECT true FROM site_post_likes l WHERE l.post_id = p.post_id AND l.anopod_id = $5), false) AS liked,
            ${liveStreamOf('p')} AS live_stream,
            CASE WHEN p.removed_at IS NOT NULL THEN NULL ELSE ${videoOf('p')} END AS video,
            CASE WHEN p.removed_at IS NOT NULL THEN '[]'::json
                 ELSE (SELECT coalesce(json_agg(json_build_object('number', pp.number, 'width', pp.width, 'height', pp.height)
                                                ORDER BY pp.number), '[]'::json)
                         FROM site_post_pictures pp
                        WHERE pp.post_id = p.post_id) END AS pictures
     FROM site_posts p
     WHERE p.anopod_id = $1
       AND ($2::bigint IS NULL OR p.seq < $2::bigint)
       AND (p.removed_at IS NULL OR ($4::boolean AND p.removed_by <> p.anopod_id))
     ORDER BY p.seq DESC
     LIMIT $3`,
    [anopodId, before, limit, forOwner, readerId],
  );
  return rows.map((row) => ({
    postId: toHex(row.post_id),
    seq: Number(row.seq),
    body: row.body,
    pictures: row.pictures,
    createdAt: row.created_at.toISOString(),
    editedAt: row.edited_at === null ? null : row.edited_at.toISOString(),
    takenDown: row.taken_down,
    likes: row.likes,
    comments: row.comments,
    liked: row.liked,
    ...(row.sealed === null ? {} : { sealed: row.sealed.toString('base64') }),
    ...(row.live_stream === null ? {} : { liveStream: liveStreamOnWire(row.live_stream) }),
    ...(row.video === null ? {} : { video: row.video }),
  }));
}

/**
 * The post `postId` of the site of `anopodId`, when it stands, as
 * { pictures, live, video }, how many pictures it has, whether it is the
 * post of a live stream, and whether it has a video; or null when the
 * site has no such post that stands.
 */
export async function findStandingPost(postId, anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM site_post_pictures pp WHERE pp.post_id = p.post_id) AS pictures,
            EXISTS (SELECT 1 FROM site_live_streams ls WHERE ls.post_id = p.post_id) AS live,
            EXISTS (SELECT 1 FROM videos v WHERE v.post_id = p.post_id) AS video
     FROM site_posts p
     WHERE p.post_id = $1 AND p.anopod_id = $2 AND p.removed_at IS NULL`,
    [postId, anopodId],
  );
  return rows.length === 0 ? null : { pictures: rows[0].pictures, live: rows[0].live, video: rows[0].video };
}

/**
 * Gives the post `postId` of the site of `anopodId` a new text on
 * `client`. Only a post that stands is changed. Returns when it was
 * changed, or null when the site has no such post that stands.
 */
export async function updatePostBody(client, postId, anopodId, body) {
  const { rows } = await client.query(
    `UPDATE site_posts SET body = $3, edited_at = now()
     WHERE post_id = $1 AND anopod_id = $2 AND removed_at IS NULL
     RETURNING edited_at`,
    [postId, anopodId, body],
  );
  return rows.length === 0 ? null : rows[0].edited_at;
}

/**
 * Gives the post `postId` of the personal site of `anopodId` a new text
 * on `client` (spec section 43): `sealed`, the new text's ciphertext, in
 * the place of the one in site_post_texts. Only a post that stands is
 * changed. Returns when it was changed, or null when the site has no
 * such post that stands.
 */
export async function updatePostSealed(client, postId, anopodId, sealed) {
  const { rows } = await client.query(
    `UPDATE site_posts SET edited_at = now()
     WHERE post_id = $1 AND anopod_id = $2 AND removed_at IS NULL
     RETURNING edited_at`,
    [postId, anopodId],
  );
  if (rows.length === 0) return null;
  await client.query('UPDATE site_post_texts SET sealed = $2 WHERE post_id = $1', [postId, sealed]);
  return rows[0].edited_at;
}

/**
 * Removes the post `postId` on `client`: writes when, and by which pod.
 * `siteId`, when it is not null, keeps the write to a post of that site:
 * the owner's delete names its own pod there and as `removedBy`. A
 * moderator's take-down names no site, and its own pod as `removedBy`.
 * Only a post that stands is removed. Returns the id of the post's site,
 * a Buffer, or null when no such post stands. A take-down removes a
 * post of a business site alone: for a post of a personal site (spec
 * section 43), which has a row in site_post_texts, it finds no post.
 * Nobody but a personal site's followers can read its posts, and no
 * moderator takes one down.
 */
export async function removePost(client, postId, removedBy, siteId = null) {
  const { rows } = await client.query(
    `UPDATE site_posts SET removed_at = now(), removed_by = $2
     WHERE post_id = $1 AND removed_at IS NULL
       AND ($3::bytea IS NULL OR anopod_id = $3::bytea)
       AND ($3::bytea IS NOT NULL OR NOT EXISTS (SELECT 1 FROM site_post_texts t WHERE t.post_id = site_posts.post_id))
     RETURNING anopod_id`,
    [postId, removedBy, siteId],
  );
  return rows.length === 0 ? null : rows[0].anopod_id;
}

/** Deletes the pictures of the post `postId` on `client`: what an owner's delete does, in the transaction that removes the post. */
export async function deletePostPictures(client, postId) {
  await client.query('DELETE FROM site_post_pictures WHERE post_id = $1', [postId]);
}

/** Deletes the ciphertext of the text of the post `postId` on `client` (spec section 43): what the delete of a personal site's post does too, in the transaction that removes the post. */
export async function deletePostText(client, postId) {
  await client.query('DELETE FROM site_post_texts WHERE post_id = $1', [postId]);
}

/**
 * One picture of a post that stands: { contentType, bytes, locked }, the
 * bytes as a Buffer; or null when there is no such post, the post was
 * removed, or it has no picture of that number. `locked` is true for a
 * picture of a personal site's post (spec section 43): its bytes are the
 * picture encrypted to the site's key, and `contentType` is the type of
 * the picture inside, which this server does not hand out with them.
 */
export async function findPostPicture(postId, number, db = pool) {
  const { rows } = await db.query(
    `SELECT pp.content_type, pp.image,
            EXISTS (SELECT 1 FROM site_post_texts t WHERE t.post_id = pp.post_id) AS locked
     FROM site_post_pictures pp
     JOIN site_posts p ON p.post_id = pp.post_id
     WHERE pp.post_id = $1 AND pp.number = $2 AND p.removed_at IS NULL`,
    [postId, number],
  );
  return rows.length === 0 ? null : { contentType: rows[0].content_type, bytes: rows[0].image, locked: rows[0].locked };
}
