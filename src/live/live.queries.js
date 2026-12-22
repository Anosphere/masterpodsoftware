import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the live streams of the sites: site_live_streams and
 * site_live_stream_viewers. Ids are 32-byte Buffers, matching the BYTEA
 * columns. Reads take an optional `db` (a client inside a transaction;
 * the pool by default); writes take the transaction's client first.
 *
 * A run of db/schema.sql never locks either table, so no statement here
 * waits for one. A transaction that writes a row here and a row of
 * site_posts writes them in the order that the head of the live streams
 * block in db/schema.sql gives: an announce writes site_posts first and
 * its row here last; a delete and a take-down of a post write
 * site_posts first and end the live stream after it. A transaction that
 * touches these two tables alone locks the live stream's row first and
 * the viewers' rows after it.
 *
 * The reads that every open wallet causes (liveInAnoBox, liveOfSite and
 * liveStreamsFor, through /check-anopod-status) start from the live
 * streams and name site_follows as the one other table that a run of
 * the schema file locks against readers: a statement that holds one
 * such table alone cannot wait in a ring with that run.
 */

/** A live stream's row as { liveStreamId, anopodId, postId, createdAt, startedAt, endedAt, goneSince, noSenderSince, watching, watched }: `postId` and `startedAt` are null until it is announced, `endedAt` and `watched` while it is running. */
function liveStreamFromRow(row) {
  return {
    liveStreamId: row.live_stream_id,
    anopodId: row.anopod_id,
    postId: row.post_id,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    goneSince: row.gone_since,
    noSenderSince: row.no_sender_since,
    watching: row.watching,
    watched: row.watched,
  };
}

const LIVE_COLUMNS = 'live_stream_id, anopod_id, post_id, created_at, started_at, ended_at, gone_since, no_sender_since, watching, watched';

/**
 * The live stream of the post `alias`, for the select list of a list of
 * posts, as JSON: { liveStreamId, startedAt, endedAt, watching, watched },
 * the id as lowercase hex and the two moments as PostgreSQL writes a time
 * into JSON; null for a post that is no live stream's. It stands in a
 * select list, as a post's pictures and its two numbers do:
 * db/schema.sql never locks site_live_streams.
 */
export function liveStreamOf(alias) {
  return `(SELECT json_build_object('liveStreamId', encode(ls.live_stream_id, 'hex'), 'startedAt', ls.started_at, 'endedAt', ls.ended_at,
                                    'watching', ls.watching, 'watched', ls.watched)
             FROM site_live_streams ls
            WHERE ls.post_id = ${alias}.post_id)`;
}

/**
 * A live stream as a list of posts hands it out with its post, from the
 * JSON of liveStreamOf: { liveStreamId, startedAt, endedAt, watching,
 * watched }, the moments in the wire form of every other moment;
 * `endedAt` and `watched` are null while it runs. Null for no live
 * stream.
 */
export function liveStreamOnWire(json) {
  if (json === null || json === undefined) return null;
  return {
    liveStreamId: json.liveStreamId,
    startedAt: new Date(json.startedAt).toISOString(),
    endedAt: json.endedAt === null ? null : new Date(json.endedAt).toISOString(),
    watching: json.watching,
    watched: json.watched,
  };
}

/** The live stream with this id, in liveStreamFromRow's form, or null. */
export async function findLiveStream(liveStreamId, db = pool) {
  const { rows } = await db.query(`SELECT ${LIVE_COLUMNS} FROM site_live_streams WHERE live_stream_id = $1`, [liveStreamId]);
  return rows.length === 0 ? null : liveStreamFromRow(rows[0]);
}

/** The live stream of the site `anopodId` whose end is not written, or null. A site has at most one. */
export async function findRunningOf(anopodId, db = pool) {
  const { rows } = await db.query(`SELECT ${LIVE_COLUMNS} FROM site_live_streams WHERE anopod_id = $1 AND ended_at IS NULL`, [anopodId]);
  return rows.length === 0 ? null : liveStreamFromRow(rows[0]);
}

/**
 * The live stream `liveStreamId` as a viewer's request needs it: the row
 * in liveStreamFromRow's form, with `removed`, whether its post was
 * deleted or taken down, and `personal`, whether the post is a personal
 * site's, which a post is exactly when it has a row in site_post_texts.
 * Null when there is no such live stream. For one that is not announced
 * `removed` and `personal` are false.
 */
export async function findWatched(liveStreamId) {
  const { rows } = await pool.query(
    `SELECT ${LIVE_COLUMNS},
            coalesce((SELECT p.removed_at IS NOT NULL FROM site_posts p WHERE p.post_id = l.post_id), false) AS removed,
            EXISTS (SELECT 1 FROM site_post_texts t WHERE t.post_id = l.post_id) AS personal
     FROM site_live_streams l
     WHERE l.live_stream_id = $1`,
    [liveStreamId],
  );
  return rows.length === 0 ? null : { ...liveStreamFromRow(rows[0]), removed: rows[0].removed, personal: rows[0].personal };
}

/**
 * Writes a running live stream of the site on `client`, unless the site
 * has one: returns when the row was written, or null when no row was
 * written. The constraint site_live_streams_one_running decides, so two
 * starts for one site at the same moment write one row.
 */
export async function insertLiveStream(client, { liveStreamId, anopodId }) {
  const { rows } = await client.query(
    `INSERT INTO site_live_streams (live_stream_id, anopod_id) VALUES ($1, $2)
     ON CONFLICT ON CONSTRAINT site_live_streams_one_running DO NOTHING
     RETURNING created_at`,
    [liveStreamId, anopodId],
  );
  return rows.length === 0 ? null : rows[0].created_at;
}

/**
 * The live stream `liveStreamId` on `client`, with its row locked until
 * the transaction ends, in liveStreamFromRow's form, or null. An
 * announce and every end read the row this way first: two of them at the
 * same moment come one after the other, and the second sees what the
 * first wrote. A viewer's write holds the row too (lockRunning), so an
 * end waits for it.
 */
export async function lockLiveStream(client, liveStreamId) {
  const { rows } = await client.query(`SELECT ${LIVE_COLUMNS} FROM site_live_streams WHERE live_stream_id = $1 FOR UPDATE`, [liveStreamId]);
  return rows.length === 0 ? null : liveStreamFromRow(rows[0]);
}

/**
 * Writes on `client` that the live stream `liveStreamId` is announced:
 * its post, `postId`, which the same transaction has just written, and
 * the start, which is the moment that post was written, taken from the
 * post's own row. It empties gone_since and no_sender_since: a run of
 * the timer may have come before the streamer was in the room. The
 * caller holds the row (lockLiveStream) and has seen that it has no end
 * and no post.
 */
export async function writeAnnounced(client, liveStreamId, postId) {
  await client.query(
    `UPDATE site_live_streams
        SET post_id = $2, started_at = (SELECT p.created_at FROM site_posts p WHERE p.post_id = $2), gone_since = NULL, no_sender_since = NULL
      WHERE live_stream_id = $1`,
    [liveStreamId, postId],
  );
}

/**
 * Writes the end of the live stream `liveStreamId` on `client`, and
 * returns { endedAt, watched }, or null when no end was written: its
 * end was written before, or there is no such live stream. The row is
 * locked first, so a viewer's write that is under way is finished and
 * no later one comes. Then the viewers' rows are deleted, and how many
 * they were is the number of different members who watched; that
 * number, the end and how it ended (`by`, one of the words of
 * site_live_streams.ended_by) are written into the row.
 *
 * The timer ends a live stream whose streamer is gone with
 * `goneSeconds`: the end is written only when the row, read under its
 * lock, still says that the streamer has been gone for that many
 * seconds (gone_since or no_sender_since, of which a row holds one at
 * the most), and the moment of the end is then that moment and not this
 * one. So a streamer who came back in the last moment, which another
 * masterpod's timer wrote, is not ended.
 *
 * The timer ends a live stream that was never announced as 'not
 * announced'. That end too is written only when the row, read under its
 * lock, still has no post: the streamer's wallet may have announced it
 * between the timer's read of the row and this write.
 */
export async function writeEnd(client, liveStreamId, by, goneSeconds = null) {
  const { rows: found } = await client.query(
    `SELECT ended_at IS NOT NULL AS ended,
            post_id IS NOT NULL AS announced,
            coalesce(coalesce(gone_since, no_sender_since) <= now() - make_interval(secs => $2), false) AS gone
     FROM site_live_streams
     WHERE live_stream_id = $1
     FOR UPDATE`,
    [liveStreamId, goneSeconds ?? 0],
  );
  if (found.length === 0 || found[0].ended || (goneSeconds !== null && !found[0].gone) || (by === 'not announced' && found[0].announced)) return null;
  const { rowCount } = await client.query('DELETE FROM site_live_stream_viewers WHERE live_stream_id = $1', [liveStreamId]);
  const { rows } = await client.query(
    `UPDATE site_live_streams
        SET ended_at = CASE WHEN $3::boolean THEN coalesce(gone_since, no_sender_since) ELSE now() END, ended_by = $2, watched = $4, watching = 0
      WHERE live_stream_id = $1
      RETURNING ended_at`,
    [liveStreamId, by, goneSeconds !== null, rowCount],
  );
  return { endedAt: rows[0].ended_at, watched: rowCount };
}

/** The id of the running live stream whose post is `postId`, a Buffer, or null: what a delete and a take-down of a post ask, on their transaction's client, after they have removed the post. */
export async function findRunningOfPost(client, postId) {
  const { rows } = await client.query('SELECT live_stream_id FROM site_live_streams WHERE post_id = $1 AND ended_at IS NULL', [postId]);
  return rows.length === 0 ? null : rows[0].live_stream_id;
}

/**
 * True when the live stream `liveStreamId` is running, read on `client`
 * with its row locked against an end until the transaction ends. A
 * viewer's row is written under this lock: an end changes that row, so
 * it waits for a viewer's write that is on its way, and a viewer's write
 * that comes after an end finds no running live stream. Many viewers
 * hold the lock at once.
 */
export async function lockRunning(client, liveStreamId) {
  const { rows } = await client.query('SELECT 1 FROM site_live_streams WHERE live_stream_id = $1 AND ended_at IS NULL FOR SHARE', [liveStreamId]);
  return rows.length > 0;
}

/** The made-up id of the member `anopodId` in the live stream `liveStreamId`, a Buffer, or null when the member has no row there. */
export async function findViewerId(liveStreamId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT viewer_id FROM site_live_stream_viewers WHERE live_stream_id = $1 AND anopod_id = $2', [liveStreamId, anopodId]);
  return rows.length === 0 ? null : rows[0].viewer_id;
}

/**
 * Writes the row of the member `anopodId` in the live stream
 * `liveStreamId` on `client`, with `viewerId` as its made-up id, unless
 * the member has a row there, and returns the made-up id that the
 * member's row holds: `viewerId`, or the one of the row that was there.
 */
export async function putViewer(client, liveStreamId, anopodId, viewerId) {
  await client.query(
    `INSERT INTO site_live_stream_viewers (live_stream_id, anopod_id, viewer_id) VALUES ($1, $2, $3)
     ON CONFLICT (live_stream_id, anopod_id) DO NOTHING`,
    [liveStreamId, anopodId, viewerId],
  );
  return findViewerId(liveStreamId, anopodId, client);
}

/** A live stream that is not announced this many seconds after its row was written is ended by the timer: the time of the wait for a streamer who dropped out. */
const NOT_ANNOUNCED_SECONDS = 120;

/**
 * The live streams whose room LiveKit may still have, the oldest first,
 * at most `limit`: the running ones, and the ended ones whose room this
 * server has not yet seen gone. Each as liveStreamFromRow's, with two
 * values that are held against the database's own clock: `overdue`,
 * true for one that has no post although its row is
 * NOT_ANNOUNCED_SECONDS old or older, and `gone`, true for one whose
 * streamer has been gone for `goneSeconds` or longer (gone_since or
 * no_sender_since, of which a row holds one at the most). The timer
 * reads them at each of its runs, through the index of
 * site_live_streams_room_open.
 */
export async function listOpenRooms(limit, goneSeconds) {
  const { rows } = await pool.query(
    `SELECT ${LIVE_COLUMNS},
            (post_id IS NULL AND created_at <= now() - make_interval(secs => $2)) AS overdue,
            coalesce(coalesce(gone_since, no_sender_since) <= now() - make_interval(secs => $3), false) AS gone
     FROM site_live_streams
     WHERE room_closed_at IS NULL
     ORDER BY created_at, live_stream_id
     LIMIT $1`,
    [limit, NOT_ANNOUNCED_SECONDS, goneSeconds],
  );
  return rows.map((row) => ({ ...liveStreamFromRow(row), overdue: row.overdue, gone: row.gone }));
}

/** Writes that LiveKit no longer has the room of the live stream `liveStreamId`. One statement; the timer and the requests that find a room gone run it by itself. */
export async function writeRoomClosed(liveStreamId, db = pool) {
  await db.query('UPDATE site_live_streams SET room_closed_at = now() WHERE live_stream_id = $1 AND room_closed_at IS NULL', [liveStreamId]);
}

/**
 * Writes what the timer saw of a running live stream that is announced,
 * in one statement, and only into a row that has no end. The timer
 * sends it only when what it saw differs from what the row holds, so a
 * live stream in which nothing changes is not written at a run.
 * `watching` is
 * how many viewers LiveKit counts. `there` is what LiveKit's record of
 * the streamer says (GetParticipant), and `senders` whether LiveKit
 * counts somebody in the room who sends, which only the streamer can.
 *
 * The streamer is gone when the record says so and nobody sends:
 * gone_since is set at the first such run, stays as it is while that
 * lasts, and is emptied as soon as the record says that the streamer is
 * there or somebody sends. no_sender_since runs for the one case in
 * which the two signs differ the other way: the record says that the
 * streamer is there, and nobody sends. It is set at the first such run
 * and emptied as soon as that is no longer so.
 *
 * Returns { gone }: true when the live stream is to be ended now,
 * because one of the two moments is `seconds` old or older; the two
 * ages are held against the database's own clock, which wrote the
 * moments. Null when the live stream has ended meanwhile.
 */
export async function writeSeen(liveStreamId, { watching, there, senders }, seconds) {
  const { rows } = await pool.query(
    `UPDATE site_live_streams
        SET watching = $2,
            gone_since = CASE WHEN $3::boolean OR $4::boolean THEN NULL ELSE coalesce(gone_since, now()) END,
            no_sender_since = CASE WHEN $3::boolean AND NOT $4::boolean THEN coalesce(no_sender_since, now()) ELSE NULL END
      WHERE live_stream_id = $1 AND ended_at IS NULL
      RETURNING coalesce(coalesce(gone_since, no_sender_since) <= now() - make_interval(secs => $5), false) AS gone`,
    [liveStreamId, watching, there, senders, seconds],
  );
  return rows.length === 0 ? null : { gone: rows[0].gone };
}

/**
 * The running live streams whose posts are in the anoBox of `anopodId`,
 * each as { liveStreamId, anopodId }, the site's id, both as lowercase
 * hex: the live streams that are announced and have no end, of the sites
 * that the pod follows, whose post stands, was written after the follow
 * began, and was neither moved into a folder nor deleted by the pod.
 * /check-anopod-status asks it for every open wallet every five seconds.
 * It starts from the running live streams, which the index of
 * site_live_streams_one_running holds and which are few, and looks each
 * one's follow, post and row of anobox_posts up by a primary key. While
 * no site is live it reads that index and finds nothing.
 */
export async function liveInAnoBox(anopodId) {
  const { rows } = await pool.query(
    `SELECT l.live_stream_id, l.anopod_id
     FROM site_live_streams l
     JOIN site_follows f ON f.anopod_id = l.anopod_id AND f.follower_anopod_id = $1
     JOIN site_posts p ON p.post_id = l.post_id
     WHERE l.ended_at IS NULL AND l.post_id IS NOT NULL
       AND p.removed_at IS NULL AND p.seq > f.from_seq
       AND NOT EXISTS (SELECT 1 FROM anobox_posts x WHERE x.anopod_id = $1 AND x.post_id = l.post_id)
     ORDER BY l.started_at, l.live_stream_id`,
    [anopodId],
  );
  return rows.map((row) => ({ liveStreamId: toHex(row.live_stream_id), anopodId: toHex(row.anopod_id) }));
}

/**
 * The running live stream of the site `siteId` that `anopodId` is handed,
 * as { liveStreamId }, lowercase hex, or null: the site's live stream
 * that is announced and has no end and whose post stands, for the site's
 * own pod, for everybody on a business's site, and on a personal site
 * for a follower. Whether the post is a personal site's, and whether the
 * pod follows the site, are each asked as a value of one row, by a
 * primary key, and on purpose not with EXISTS: for an EXISTS PostgreSQL
 * may read a whole table once, in the place of one look for each live
 * stream (posts.queries.js says the same of a post's like).
 */
export async function liveOfSite(siteId, anopodId) {
  const { rows } = await pool.query(
    `SELECT l.live_stream_id
     FROM site_live_streams l
     WHERE l.anopod_id = $1 AND l.ended_at IS NULL AND l.post_id IS NOT NULL
       AND (SELECT p.removed_at IS NULL FROM site_posts p WHERE p.post_id = l.post_id)
       AND (l.anopod_id = $2
            OR (SELECT true FROM site_post_texts t WHERE t.post_id = l.post_id) IS NULL
            OR (SELECT true FROM site_follows f WHERE f.anopod_id = l.anopod_id AND f.follower_anopod_id = $2))`,
    [siteId, anopodId],
  );
  return rows.length === 0 ? null : { liveStreamId: toHex(rows[0].live_stream_id) };
}

/**
 * The live streams `liveStreamIds` (Buffers) as `anopodId` is handed
 * them, each as { liveStreamId, endedAt, watching, watched, comments,
 * newestComment }: when it ended, or null while it runs; how many viewers
 * the timer last counted; how many different members watched, null while
 * it runs; how many comments stand under its post; and the running
 * number of the newest comment under it that answers none, or null.
 * Only announced ones whose post stands are in the answer, and of those
 * the ones that the pod is handed: its own site's, every business
 * site's, and a personal site's that it follows. The wallet holds the
 * two values of the comments against the ones that it knows and reads
 * the comments again when one of them differs.
 *
 * The number of comments comes from site_post_counts, and the newest
 * comment from the index of a post's comments
 * (site_post_comments_post_idx), which holds the standing comments that
 * answer none: one look for each live stream. Whether a post is a
 * personal site's and whether the pod follows the site are asked as
 * liveOfSite asks them.
 */
export async function liveStreamsFor(anopodId, liveStreamIds) {
  if (liveStreamIds.length === 0) return [];
  const { rows } = await pool.query(
    `SELECT l.live_stream_id, l.ended_at, l.watching, l.watched,
            coalesce((SELECT k.comments FROM site_post_counts k WHERE k.post_id = l.post_id), 0) AS comments,
            (SELECT c.seq FROM site_post_comments c
              WHERE c.post_id = l.post_id AND c.reply_to IS NULL AND c.removed_at IS NULL
              ORDER BY c.seq DESC LIMIT 1) AS newest_comment
     FROM site_live_streams l
     WHERE l.live_stream_id = ANY($2::bytea[]) AND l.post_id IS NOT NULL
       AND (SELECT p.removed_at IS NULL FROM site_posts p WHERE p.post_id = l.post_id)
       AND (l.anopod_id = $1
            OR (SELECT true FROM site_post_texts t WHERE t.post_id = l.post_id) IS NULL
            OR (SELECT true FROM site_follows f WHERE f.anopod_id = l.anopod_id AND f.follower_anopod_id = $1))
     ORDER BY l.started_at, l.live_stream_id`,
    [anopodId, liveStreamIds],
  );
  return rows.map((row) => ({
    liveStreamId: toHex(row.live_stream_id),
    endedAt: row.ended_at === null ? null : row.ended_at.toISOString(),
    watching: row.watching,
    watched: row.watched,
    comments: row.comments,
    newestComment: row.newest_comment === null ? null : Number(row.newest_comment),
  }));
}
