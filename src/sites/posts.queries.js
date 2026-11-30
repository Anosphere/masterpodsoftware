import { pool } from '../db/pool.js';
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
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * Writes a post on `client`, with its pictures: `pictures` is a list of
 * { contentType, bytes, width, height }, in the order of their numbers, 1
 * first. Returns { seq, createdAt }: the post's running number, as a
 * number, and when it was written.
 */
export async function insertPost(client, { postId, anopodId, body, pictures }) {
  const { rows } = await client.query(
    `INSERT INTO site_posts (post_id, anopod_id, body) VALUES ($1, $2, $3)
     RETURNING seq, created_at`,
    [postId, anopodId, body],
  );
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
 * their order; the bytes are fetched by the picture's address.
 *
 * A removed post is left out. One exception, for `forOwner` alone: a post
 * that a moderator took down is still in the owner's list, with
 * `takenDown` true and no pictures, so that the owner sees which post it
 * was. A post that the owner deleted is in nobody's list.
 */
export async function listPosts(anopodId, before, limit, forOwner) {
  const { rows } = await pool.query(
    `SELECT p.post_id, p.seq, p.body, p.created_at, p.edited_at,
            (p.removed_at IS NOT NULL) AS taken_down,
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
    [anopodId, before, limit, forOwner],
  );
  return rows.map((row) => ({
    postId: toHex(row.post_id),
    seq: Number(row.seq),
    body: row.body,
    pictures: row.pictures,
    createdAt: row.created_at.toISOString(),
    editedAt: row.edited_at === null ? null : row.edited_at.toISOString(),
    takenDown: row.taken_down,
  }));
}

/**
 * The post `postId` of the site of `anopodId`, when it stands, as
 * { pictures }, how many pictures it has; or null when the site has no
 * such post that stands.
 */
export async function findStandingPost(postId, anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM site_post_pictures pp WHERE pp.post_id = p.post_id) AS pictures
     FROM site_posts p
     WHERE p.post_id = $1 AND p.anopod_id = $2 AND p.removed_at IS NULL`,
    [postId, anopodId],
  );
  return rows.length === 0 ? null : { pictures: rows[0].pictures };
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
 * Removes the post `postId` on `client`: writes when, and by which pod.
 * `siteId`, when it is not null, keeps the write to a post of that site:
 * the owner's delete names its own pod there and as `removedBy`. A
 * moderator's take-down names no site, and its own pod as `removedBy`.
 * Only a post that stands is removed. Returns the id of the post's site,
 * a Buffer, or null when no such post stands.
 */
export async function removePost(client, postId, removedBy, siteId = null) {
  const { rows } = await client.query(
    `UPDATE site_posts SET removed_at = now(), removed_by = $2
     WHERE post_id = $1 AND removed_at IS NULL AND ($3::bytea IS NULL OR anopod_id = $3::bytea)
     RETURNING anopod_id`,
    [postId, removedBy, siteId],
  );
  return rows.length === 0 ? null : rows[0].anopod_id;
}

/** Deletes the pictures of the post `postId` on `client`: what an owner's delete does, in the transaction that removes the post. */
export async function deletePostPictures(client, postId) {
  await client.query('DELETE FROM site_post_pictures WHERE post_id = $1', [postId]);
}

/**
 * One picture of a post that stands: { contentType, bytes }, the bytes as
 * a Buffer; or null when there is no such post, the post was removed, or
 * it has no picture of that number.
 */
export async function findPostPicture(postId, number, db = pool) {
  const { rows } = await db.query(
    `SELECT pp.content_type, pp.image
     FROM site_post_pictures pp
     JOIN site_posts p ON p.post_id = pp.post_id
     WHERE pp.post_id = $1 AND pp.number = $2 AND p.removed_at IS NULL`,
    [postId, number],
  );
  return rows.length === 0 ? null : { contentType: rows[0].content_type, bytes: rows[0].image };
}
