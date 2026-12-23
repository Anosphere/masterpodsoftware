import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the keepers' two tables: keepers, one row per keeper, and
 * keeper_tags, one row per tag of a keeper. Ids and the numbers are
 * Buffers of raw bytes, matching the BYTEA columns. No row of either
 * table is ever changed or deleted.
 *
 * A keeper's day and time, taken_at, is a timestamp with no time zone:
 * what the camera wrote. It goes in and comes out as text,
 * YYYY-MM-DDTHH:MM:SS, and is only ever compared inside the database, so
 * that no clock of this server shifts it.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/** A keeper's day and time as text. */
const TAKEN_AT = `to_char(k.taken_at, 'YYYY-MM-DD"T"HH24:MI:SS')`;

/** A keeper's own tags, in the order the wallet sent them, as a list. */
const TAGS = `(SELECT coalesce(array_agg(t.tag ORDER BY t.position), '{}') FROM keeper_tags t WHERE t.keeper_id = k.keeper_id)`;

/** For a video keeper, how long its video is, in thousandths of a second (videos, the videos block of db/schema.sql); null for a photo. */
const VIDEO_MS = `(SELECT v.milliseconds FROM videos v WHERE v.keeper_id = k.keeper_id)`;

/** What a list hands out of a keeper, and where its thumbnail lies: the columns, and the row in camelCase. */
const LISTED = `k.keeper_id, ${TAKEN_AT} AS taken_at, k.taken_known, ${TAGS} AS tags, k.file_name, k.thumbnail_bytes, ${VIDEO_MS} AS video_ms`;
function listedRow(row) {
  return {
    keeperId: row.keeper_id,
    takenAt: row.taken_at,
    takenKnown: row.taken_known,
    tags: row.tags,
    fileName: row.file_name,
    thumbnailBytes: row.thumbnail_bytes,
    videoMs: row.video_ms,
  };
}

/** Who holds the keeper `keeperId`, whichever pod it is: { anopodId, fileName }, the pod's id as a Buffer and the name of the keeper's file; or null when no pod holds a keeper with that id. */
export async function findKeeperOwner(keeperId, db = pool) {
  const { rows } = await db.query('SELECT anopod_id, file_name FROM keepers WHERE keeper_id = $1', [keeperId]);
  return rows.length === 0 ? null : { anopodId: rows[0].anopod_id, fileName: rows[0].file_name };
}

/**
 * The pod's photo keepers of the last 24 hours, by the database's clock:
 * { saved, nextAt }. A video keeper is not counted here: videos have a
 * number of their own (src/videos/videos.queries.js). `saved` is how
 * many there are. `nextAt` is the
 * moment at which the pod can save one more than it can now, a Date: the
 * moment at which the oldest of them turns 24 hours old, or, when the
 * pod has more than `perDay` of them, the moment at which they are fewer
 * than `perDay` again. Null when the pod saved none in the last 24
 * hours.
 */
export async function keepersOfLastDay(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT created_at FROM keepers k
       WHERE anopod_id = $1 AND created_at > now() - interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM videos v WHERE v.keeper_id = k.keeper_id)
     )
     SELECT (SELECT count(*)::int FROM recent) AS saved,
            (SELECT created_at + interval '24 hours' FROM recent
             ORDER BY created_at
             OFFSET greatest((SELECT count(*) FROM recent) - $2::int, 0) LIMIT 1) AS next_at`,
    [anopodId, perDay],
  );
  return { saved: rows[0].saved, nextAt: rows[0].next_at };
}

/** Locks the pod's row of anopods on `client` until the transaction ends: two keepers of one pod are written one after the other. */
export async function lockAnopod(client, anopodId) {
  await client.query('SELECT 1 FROM anopods WHERE anopod_id = $1 FOR UPDATE', [anopodId]);
}

/**
 * Writes a keeper on `client`: its row, and one row for each of its tags,
 * in their order. `keeper` is { keeperId, anopodId, fileName,
 * thumbnailBytes, mediumBytes, originalBytes, takenAt, takenKnown,
 * latitude, longitude, gemmaTags, gemmaText, numbers, tags }. An id that
 * is there already throws a unique violation (db/transaction.js
 * isUniqueViolation).
 */
export async function insertKeeper(client, keeper) {
  await client.query(
    `INSERT INTO keepers (keeper_id, anopod_id, file_name, thumbnail_bytes, medium_bytes, original_bytes,
                          taken_at, taken_known, latitude, longitude, gemma_tags, gemma_text, numbers)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamp, $8, $9, $10, $11::text[], $12, $13)`,
    [
      keeper.keeperId,
      keeper.anopodId,
      keeper.fileName,
      keeper.thumbnailBytes,
      keeper.mediumBytes,
      keeper.originalBytes,
      keeper.takenAt,
      keeper.takenKnown,
      keeper.latitude,
      keeper.longitude,
      keeper.gemmaTags,
      keeper.gemmaText,
      keeper.numbers,
    ],
  );
  if (keeper.tags.length > 0) {
    await client.query(
      `INSERT INTO keeper_tags (keeper_id, anopod_id, position, tag)
       SELECT $1, $2, t.position, t.tag FROM unnest($3::text[]) WITH ORDINALITY AS t(tag, position)`,
      [keeper.keeperId, keeper.anopodId, keeper.tags],
    );
  }
}

/** The pod's own tags, the most used first, at most `limit`: each as it was typed. Tags that are used equally often come in the order of their bytes, which is the same on every database, whatever its language. */
export async function listOwnTags(anopodId, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT tag FROM keeper_tags WHERE anopod_id = $1
     GROUP BY tag ORDER BY count(*) DESC, tag COLLATE "C" LIMIT $2`,
    [anopodId, limit],
  );
  return rows.map((row) => row.tag);
}

/** How many keepers the pod has in all. */
export async function countKeepers(anopodId, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS keepers FROM keepers WHERE anopod_id = $1', [anopodId]);
  return rows[0].keepers;
}

/**
 * The pod's keepers, the newest first by the day and time each photo was
 * taken, at most `limit`: each { keeperId, takenAt, takenKnown, tags,
 * fileName, thumbnailBytes }. `after`, when it is not null, is
 * { takenAt, keeperId } of the last keeper of the page before: the
 * keepers after it in that order are read.
 */
export async function listKeepers(anopodId, after, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT ${LISTED} FROM keepers k
     WHERE k.anopod_id = $1 AND (k.taken_at, k.keeper_id) < ($2::timestamp, $3::bytea)
     ORDER BY k.taken_at DESC, k.keeper_id DESC
     LIMIT $4`,
    // The first page begins above every keeper: at the end of time, and at 33 bytes where an id has 32.
    [anopodId, after === null ? 'infinity' : after.takenAt, after === null ? Buffer.alloc(33, 0xff) : after.keeperId, limit],
  );
  return rows.map(listedRow);
}

/**
 * One keeper of the pod, with where its three sizes lie: { keeperId,
 * takenAt, takenKnown, tags, fileName, thumbnailBytes, mediumBytes,
 * originalBytes }; or null when the pod has no such keeper.
 */
export async function findKeeper(anopodId, keeperId, db = pool) {
  const { rows } = await db.query(
    `SELECT ${LISTED}, k.medium_bytes, k.original_bytes FROM keepers k
     WHERE k.keeper_id = $2 AND k.anopod_id = $1`,
    [anopodId, keeperId],
  );
  return rows.length === 0 ? null : { ...listedRow(rows[0]), mediumBytes: rows[0].medium_bytes, originalBytes: rows[0].original_bytes };
}

/** The first and the last moment of a search's days as the statements below take them: every moment when the search names no days. */
function span(days) {
  return days === null ? ['-infinity', 'infinity'] : [`${days.first}T00:00:00`, `${days.last}T00:00:00`];
}

/**
 * The pod's keepers of a search's days, the newest first: `limit` of
 * them after the first `offset`, each as listKeepers hands one out.
 * `days` is { first, last }, each YYYY-MM-DD, or null for every day.
 */
export async function listKeepersOfDays(anopodId, days, offset, limit, db = pool) {
  const [from, to] = span(days);
  const { rows } = await db.query(
    `SELECT ${LISTED} FROM keepers k
     WHERE k.anopod_id = $1 AND k.taken_at >= $2::timestamp AND k.taken_at < $3::timestamp + interval '1 day'
     ORDER BY k.taken_at DESC, k.keeper_id DESC
     OFFSET $4 LIMIT $5`,
    [anopodId, from, to, offset, limit],
  );
  return rows.map(listedRow);
}

/**
 * One page of the numbers of the pod's keepers of a search's days:
 * at most `limit` rows, each { keeperId, takenAt, numbers }, in the
 * order of the day taken and then of the id. `after` is { takenAt,
 * keeperId } of the last row of the page before, or null for the first
 * page. The numbers come as PostgreSQL writes bytes, 4,608 of them a
 * row, so a caller reads a pod's keepers a page at a time and keeps of
 * each row only what it worked out.
 */
export async function readNumbers(anopodId, days, after, limit, db = pool) {
  const [from, to] = span(days);
  const { rows } = await db.query(
    `SELECT k.keeper_id, ${TAKEN_AT} AS taken_at, k.numbers FROM keepers k
     WHERE k.anopod_id = $1 AND k.taken_at >= $2::timestamp AND k.taken_at < $3::timestamp + interval '1 day'
       AND (k.taken_at, k.keeper_id) > ($4::timestamp, $5::bytea)
     ORDER BY k.taken_at, k.keeper_id
     LIMIT $6`,
    [anopodId, from, to, after === null ? '-infinity' : after.takenAt, after === null ? Buffer.alloc(0) : after.keeperId, limit],
  );
  return rows.map((row) => ({ keeperId: row.keeper_id, takenAt: row.taken_at, numbers: row.numbers }));
}

/** The pod's keepers that carry one of `tags`: their ids in hex, as a Set. */
export async function keepersWithTags(anopodId, tags, db = pool) {
  if (tags.length === 0) return new Set();
  const { rows } = await db.query('SELECT DISTINCT keeper_id FROM keeper_tags WHERE anopod_id = $1 AND tag = ANY($2::text[])', [anopodId, tags]);
  return new Set(rows.map((row) => toHex(row.keeper_id)));
}

/**
 * The keepers `keeperIds` of the pod, in no order: each as listKeepers
 * hands one out, and with what a reading holds of it, gemmaTags and
 * gemmaText. A caller looks a keeper up by its id.
 */
export async function findKeepersForReading(anopodId, keeperIds, db = pool) {
  if (keeperIds.length === 0) return [];
  const { rows } = await db.query(
    `SELECT ${LISTED}, k.gemma_tags, k.gemma_text FROM keepers k
     WHERE k.anopod_id = $1 AND k.keeper_id = ANY($2::bytea[])`,
    [anopodId, keeperIds],
  );
  return rows.map((row) => ({ ...listedRow(row), gemmaTags: row.gemma_tags, gemmaText: row.gemma_text }));
}
