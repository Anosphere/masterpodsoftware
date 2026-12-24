import { pool } from '../db/pool.js';

/**
 * SQL for the videos: the tables video_uploads, videos, video_pieces and
 * video_plays (db/schema.sql, the videos block). Ids are 32-byte
 * Buffers. Every statement here is one statement of its own, or runs on
 * the client of the caller's transaction, which the caller names.
 */

const TAKEN_AT = `to_char(taken_at, 'YYYY-MM-DD"T"HH24:MI:SS')`;

const UPLOAD = `upload_id, anopod_id, purpose, chat_room_id, file_bytes, received_bytes, state, reason, tags, ${TAKEN_AT} AS taken_at, taken_known, still_milliseconds, due_at::text AS due_at`;

function uploadRow(row) {
  return {
    uploadId: row.upload_id,
    anopodId: row.anopod_id,
    purpose: row.purpose,
    chatRoomId: row.chat_room_id,
    fileBytes: Number(row.file_bytes),
    receivedBytes: Number(row.received_bytes),
    state: row.state,
    reason: row.reason,
    tags: row.tags,
    takenAt: row.taken_at,
    takenKnown: row.taken_known,
    stillMilliseconds: row.still_milliseconds,
    dueAt: row.due_at,
  };
}

/** The upload with this id, whoever's it is, or null: with `chatRoomId`, the chat that a chat's video is sent into, which is null for every other upload. With a client, inside its transaction. */
export async function findUpload(uploadId, db = pool) {
  const { rows } = await db.query(`SELECT ${UPLOAD} FROM video_uploads WHERE upload_id = $1`, [uploadId]);
  return rows.length === 0 ? null : uploadRow(rows[0]);
}

/**
 * The pod's video keepers of the last 24 hours, and the moment at which
 * it can start one more: { saved, nextAt }. Counted are the videos that
 * are saved and the uploads that are still on their way to one
 * (uploading or uploaded), each by the moment it was started or saved,
 * so that a member is not let to send a file that could not be saved.
 * `nextAt` is the moment at which the pod has fewer than `perDay` of
 * them again: 24 hours after the oldest one that still has to leave the
 * count; null for a pod below the limit.
 */
export async function videoKeepersOfLastDay(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT created_at FROM videos
       WHERE anopod_id = $1 AND keeper_id IS NOT NULL AND created_at > now() - interval '24 hours'
       UNION ALL
       SELECT created_at FROM video_uploads
       WHERE anopod_id = $1 AND purpose = 'keeper' AND state IN ('uploading', 'uploaded')
     )
     SELECT (SELECT count(*)::int FROM recent) AS saved,
            (SELECT created_at + interval '24 hours' FROM recent
             ORDER BY created_at
             OFFSET greatest((SELECT count(*) FROM recent) - $2::int, 0) LIMIT 1) AS next_at`,
    [anopodId, perDay],
  );
  return { saved: rows[0].saved, nextAt: rows[0].saved >= perDay ? rows[0].next_at : null };
}

/**
 * The videos that the pod sent to somewhere other than its keepers in
 * the last 24 hours, and the moment at which it can start one more:
 * { saved, nextAt }, as videoKeepersOfLastDay says them. Counted are the
 * uploads that ended as saved, each by the moment it was saved; the
 * uploads that are still on their way, each by the moment it was
 * started; and the uploads that their sender had deleted when the file
 * was whole and the video not saved yet (/delete-video), each by the
 * moment of that delete, so that sending a video and deleting it at once
 * is no way around the day's number: the converting server has worked
 * on each of them. A video in a post and a video in a chat count
 * together. They are counted in video_uploads and not in videos, so that
 * a post which its owner deleted, and a chat's video which its sender
 * deleted, whose video's row went with it, stays counted: a row of
 * video_uploads is kept for seven days.
 */
export async function otherVideosOfLastDay(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT ended_at AS at FROM video_uploads
       WHERE anopod_id = $1 AND purpose <> 'keeper' AND state = 'saved' AND ended_at > now() - interval '24 hours'
       UNION ALL
       SELECT created_at AS at FROM video_uploads
       WHERE anopod_id = $1 AND purpose <> 'keeper' AND state IN ('uploading', 'uploaded')
       UNION ALL
       SELECT ended_at AS at FROM video_uploads
       WHERE anopod_id = $1 AND purpose <> 'keeper' AND state = 'ended' AND received_bytes = file_bytes AND ended_at > now() - interval '24 hours'
     )
     SELECT (SELECT count(*)::int FROM recent) AS saved,
            (SELECT at + interval '24 hours' FROM recent
             ORDER BY at
             OFFSET greatest((SELECT count(*) FROM recent) - $2::int, 0) LIMIT 1) AS next_at`,
    [anopodId, perDay],
  );
  return { saved: rows[0].saved, nextAt: rows[0].saved >= perDay ? rows[0].next_at : null };
}

/** Ends the pod's uploads whose file is not whole yet, inside the caller's transaction: a pod sends one video at a time. What such an upload held for a post, and the public key of a video, is let go. */
export async function endUnfinishedUploads(client, anopodId) {
  await client.query(
    `UPDATE video_uploads SET state = 'ended', ended_at = now(), due_at = now(), post_body = NULL, post_sealed = NULL, key_p256 = NULL, key_mlkem = NULL
     WHERE anopod_id = $1 AND state = 'uploading'`,
    [anopodId],
  );
}

/**
 * Writes one upload's row, inside the caller's transaction. For a video
 * keeper `upload` has { tags, takenAt, takenKnown, stillMilliseconds },
 * the last one null when the member chose no moment for the still
 * picture. For a post's video
 * it has `body`, the text of a business site's post, or `sealed`, the
 * ciphertext of a personal site's post, with `key`, { p256, mlkem }: the
 * public key that the video is encrypted to. For a chat's video it has
 * `chatRoomId`, the chat that the video is sent into, and `key`.
 */
export async function insertUpload(client, upload) {
  await client.query(
    `INSERT INTO video_uploads (upload_id, anopod_id, purpose, file_bytes, tags, taken_at, taken_known, post_body, post_sealed, key_p256, key_mlkem, chat_room_id, still_milliseconds)
     VALUES ($1, $2, $3, $4, $5::text[], $6::timestamp, $7, $8, $9, $10, $11, $12, $13)`,
    [
      upload.uploadId,
      upload.anopodId,
      upload.purpose,
      upload.fileBytes,
      upload.tags ?? [],
      upload.takenAt ?? null,
      upload.takenKnown ?? null,
      upload.body ?? null,
      upload.sealed ?? null,
      upload.key?.p256 ?? null,
      upload.key?.mlkem ?? null,
      upload.chatRoomId ?? null,
      upload.stillMilliseconds ?? null,
    ],
  );
}

/**
 * What the timer writes a post with: { body, sealed, key }, the text of
 * a business site's post, or the ciphertext of a personal site's post
 * with the public key, { p256, mlkem }, that the video is encrypted to.
 * Null for an upload that has none of it: no upload of a post, or one
 * that has ended.
 */
export async function findPostOfUpload(uploadId) {
  const { rows } = await pool.query('SELECT post_body, post_sealed, key_p256, key_mlkem FROM video_uploads WHERE upload_id = $1', [uploadId]);
  if (rows.length === 0 || (rows[0].post_body === null && rows[0].post_sealed === null)) return null;
  return { body: rows[0].post_body, sealed: rows[0].post_sealed, key: rows[0].key_p256 === null ? null : { p256: rows[0].key_p256, mlkem: rows[0].key_mlkem } };
}

/**
 * The public key, { p256, mlkem }, that a chat's video is encrypted to,
 * as the sender's wallet sent it with the start. Null for an upload that
 * has none: no upload of a chat's video, or one that has ended.
 */
export async function findKeyOfUpload(uploadId) {
  const { rows } = await pool.query(`SELECT key_p256, key_mlkem FROM video_uploads WHERE upload_id = $1 AND purpose = 'chat'`, [uploadId]);
  return rows.length === 0 || rows[0].key_p256 === null ? null : { p256: rows[0].key_p256, mlkem: rows[0].key_mlkem };
}

/**
 * Writes that a part has arrived: the upload has `received` bytes now,
 * and is uploaded when that is the whole file, from which moment the
 * timer takes it. Only for an upload that is still uploading and stood
 * at `at`, so that a part which two requests brought is counted once.
 * Returns the state the upload has now, or null when no row was written.
 */
export async function recordPart(uploadId, at, received) {
  const { rows } = await pool.query(
    `UPDATE video_uploads
     SET received_bytes = $3, last_part_at = now(), due_at = now(),
         state = CASE WHEN $3 = file_bytes THEN 'uploaded' ELSE state END
     WHERE upload_id = $1 AND state = 'uploading' AND received_bytes = $2 AND $3 <= file_bytes
     RETURNING state`,
    [uploadId, at, received],
  );
  return rows.length === 0 ? null : rows[0].state;
}

/** Writes where the converting server says an upload stands, when this server's row had fallen behind it. */
export async function recordPlace(uploadId, received) {
  await pool.query(
    `UPDATE video_uploads
     SET received_bytes = $2, last_part_at = now(),
         state = CASE WHEN $2 = file_bytes THEN 'uploaded' ELSE state END
     WHERE upload_id = $1 AND state = 'uploading' AND $2 <= file_bytes`,
    [uploadId, received],
  );
}

/**
 * The columns of a saved video, for a statement that names videos v and,
 * by a LEFT JOIN, the post that a post's video stands in as p: `site_id`
 * is that post's site, `stands` whether the post is neither deleted nor
 * taken down, and `personal` whether it is a personal site's post, which
 * a post is exactly when it has a row in site_post_texts. All three are
 * null for a video keeper and for a chat's video.
 */
const VIDEO = `v.video_id, v.anopod_id, v.keeper_id, v.post_id, v.chat_room_id, v.file_name, v.bytes, v.piece_bytes, v.milliseconds, v.width, v.height, v.head, v.key_check,
       p.anopod_id AS site_id, (p.removed_at IS NULL) AS stands,
       CASE WHEN p.post_id IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM site_post_texts t WHERE t.post_id = p.post_id) END AS personal`;

function videoRow(row) {
  return {
    videoId: row.video_id,
    anopodId: row.anopod_id,
    keeperId: row.keeper_id,
    postId: row.post_id,
    chatRoomId: row.chat_room_id,
    fileName: row.file_name,
    bytes: row.bytes,
    pieceBytes: row.piece_bytes,
    milliseconds: row.milliseconds,
    width: row.width,
    height: row.height,
    head: row.head,
    keyCheck: row.key_check,
    siteId: row.site_id,
    stands: row.post_id === null ? null : row.site_id !== null && row.stands === true,
    personal: row.personal,
    ...(row.still === undefined ? {} : { still: row.still }),
  };
}

/**
 * The saved video with this id, whoever's it is, or null. A post's video
 * comes with what says who may be handed it: `siteId`, the pod whose
 * site its post is on; `stands`, whether that post stands; and
 * `personal`, whether the site is a personal site. A chat's video comes
 * with `chatRoomId`, the chat that it was sent into. With `still`, also
 * the still picture of a post's video or of a chat's. With a client,
 * inside its transaction.
 */
export async function findVideo(videoId, { still = false } = {}, db = pool) {
  const { rows } = await db.query(
    `SELECT ${VIDEO}${still ? ', v.still' : ''}
     FROM videos v LEFT JOIN site_posts p ON p.post_id = v.post_id
     WHERE v.video_id = $1`,
    [videoId],
  );
  return rows.length === 0 ? null : videoRow(rows[0]);
}

/**
 * Writes one saved video's row, inside the caller's transaction: a video
 * keeper's, with `keeperId` and `fileName`; a post's, with `postId` and
 * `still`; or a chat's, with `chatRoomId` and `still`. `head` and
 * `keyCheck` are null for a video that is not encrypted.
 */
export async function insertVideo(client, video) {
  await client.query(
    `INSERT INTO videos (video_id, anopod_id, keeper_id, post_id, file_name, bytes, piece_bytes, milliseconds, width, height, head, key_check, still, chat_room_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      video.videoId,
      video.anopodId,
      video.keeperId ?? null,
      video.postId ?? null,
      video.fileName ?? null,
      video.bytes,
      video.pieceBytes,
      video.milliseconds,
      video.width,
      video.height,
      video.head ?? null,
      video.keyCheck ?? null,
      video.still ?? null,
      video.chatRoomId ?? null,
    ],
  );
}

/** Writes the pieces of a post's video or of a chat's, inside the caller's transaction: `pieces` is a list of Buffers in the order of their numbers, 0 first, each as it is stored. One statement a piece: a piece is a megabyte. */
export async function insertPieces(client, videoId, pieces) {
  for (const [number, piece] of pieces.entries()) {
    await client.query('INSERT INTO video_pieces (video_id, number, piece) VALUES ($1, $2, $3)', [videoId, number, piece]);
  }
}

/** The pieces `first` to `last` of a post's video or of a chat's, as they are stored, in their order: a list of Buffers, which is shorter than asked for when a piece is not there. */
export async function readPieces(videoId, first, last) {
  const { rows } = await pool.query('SELECT piece FROM video_pieces WHERE video_id = $1 AND number BETWEEN $2 AND $3 ORDER BY number', [videoId, first, last]);
  return rows.map((row) => row.piece);
}

/**
 * Deletes the video of the post `postId`, inside the caller's
 * transaction: the plays of it that are under way, its pieces and its
 * row of videos. What the owner's delete of a post does, in the
 * transaction that removes the post. A post with no video loses nothing.
 */
export async function deletePostVideo(client, postId) {
  await client.query('DELETE FROM video_plays WHERE video_id IN (SELECT video_id FROM videos WHERE post_id = $1)', [postId]);
  await client.query('DELETE FROM video_pieces WHERE video_id IN (SELECT video_id FROM videos WHERE post_id = $1)', [postId]);
  await client.query('DELETE FROM videos WHERE post_id = $1', [postId]);
}

/**
 * Deletes a chat's video of the pod `anopodId`, in one transaction of
 * its own: what the sender's delete of a chat message with a video asks
 * for (/delete-video). The upload's row is taken first, when it is still
 * there, which is for seven days after the upload ended. The timer's
 * write of a saved video takes the same row first, so the two come one
 * after the other. An upload that is still on its way is ended: the
 * timer then saves nothing of it and has the converting server delete
 * its files. Then the video's own rows are deleted, when it is saved:
 * the plays of it that are under way, its pieces and its row of videos.
 * Returns true when the pod has, or had, a chat's video with that id,
 * and false when it has none: a video keeper and a post's video are not
 * deleted here.
 */
export async function deleteChatVideo(client, videoId, anopodId) {
  const upload = await client.query(`SELECT state FROM video_uploads WHERE upload_id = $1 AND anopod_id = $2 AND purpose = 'chat' FOR UPDATE`, [videoId, anopodId]);
  if (upload.rows.length === 1 && (upload.rows[0].state === 'uploading' || upload.rows[0].state === 'uploaded')) {
    await client.query(`UPDATE video_uploads SET state = 'ended', ended_at = now(), due_at = now(), key_p256 = NULL, key_mlkem = NULL WHERE upload_id = $1`, [videoId]);
  }
  const video = await client.query('SELECT 1 FROM videos WHERE video_id = $1 AND anopod_id = $2 AND chat_room_id IS NOT NULL FOR UPDATE', [videoId, anopodId]);
  if (video.rows.length === 1) {
    await client.query('DELETE FROM video_plays WHERE video_id = $1', [videoId]);
    await client.query('DELETE FROM video_pieces WHERE video_id = $1', [videoId]);
    await client.query('DELETE FROM videos WHERE video_id = $1', [videoId]);
  }
  return upload.rows.length === 1 || video.rows.length === 1;
}

/**
 * Starts a play: deletes the pod's other plays and writes the new one,
 * in one statement, so a pod has one play. `key` is the video's key, or
 * null for a video that is not encrypted. The key is a value of the
 * statement and stands in no log (the videos block of db/schema.sql).
 */
export async function insertPlay(playId, videoId, anopodId, key) {
  await pool.query(
    `WITH gone AS (DELETE FROM video_plays WHERE anopod_id = $3)
     INSERT INTO video_plays (play_id, video_id, anopod_id, video_key) VALUES ($1, $2, $3, $4)`,
    [playId, videoId, anopodId, key],
  );
}

/**
 * What a request of a player needs: the key of the play's video, null
 * for a video that is not encrypted, and where the video lies: the name
 * of a keeper's file in the buckets, null for a post's video and for a
 * chat's, whose pieces are rows of video_pieces. Null for a play that is
 * not there or
 * whose time is over (five minutes after its last request, thirty after
 * its start), whether or not the timer has deleted its row yet, and for
 * the play of a post's video whose post does not stand any more: one
 * that a moderator took down keeps its video's rows, and no request is
 * handed them. A chat's video that its sender has deleted has no row of
 * videos any more, and the plays that it had at that moment went with
 * it; a play whose start was written in the very moment of the delete is
 * handed nothing, and the timer deletes its row. The same statement
 * writes that the play was used, at the most every 30 seconds, so that
 * a player's many requests are not many writes.
 */
export async function readPlay(playId) {
  const { rows } = await pool.query(
    `WITH used AS (
       UPDATE video_plays SET used_at = now()
       WHERE play_id = $1 AND used_at < now() - interval '30 seconds'
         AND used_at > now() - interval '5 minutes' AND started_at > now() - interval '30 minutes'
     )
     SELECT pl.video_key, v.video_id, v.file_name, v.bytes, v.piece_bytes
     FROM video_plays pl
     JOIN videos v ON v.video_id = pl.video_id
     LEFT JOIN site_posts p ON p.post_id = v.post_id
     WHERE pl.play_id = $1 AND pl.used_at > now() - interval '5 minutes' AND pl.started_at > now() - interval '30 minutes'
       AND (v.post_id IS NULL OR (p.post_id IS NOT NULL AND p.removed_at IS NULL))`,
    [playId],
  );
  return rows.length === 0 ? null : { key: rows[0].video_key, videoId: rows[0].video_id, fileName: rows[0].file_name, bytes: rows[0].bytes, pieceBytes: rows[0].piece_bytes };
}

/** Ends a play of this pod's. No row is no error: the play was over already. */
export async function deletePlay(playId, anopodId) {
  await pool.query('DELETE FROM video_plays WHERE play_id = $1 AND anopod_id = $2', [playId, anopodId]);
}

// ---------------------------------------------------------------- the timer's statements

/** Ends the uploads whose last part arrived more than an hour ago and whose file is not whole. Returns how many. */
export async function endStaleUploads() {
  const { rowCount } = await pool.query(
    `UPDATE video_uploads SET state = 'ended', ended_at = now(), due_at = now(), post_body = NULL, post_sealed = NULL, key_p256 = NULL, key_mlkem = NULL
     WHERE state = 'uploading' AND last_part_at < now() - interval '1 hour'`,
  );
  return rowCount;
}

/** Deletes the plays whose time is over: five minutes after the last request, thirty minutes after the start. Returns how many. */
export async function deleteOverPlays() {
  const { rowCount } = await pool.query(
    `DELETE FROM video_plays WHERE used_at < now() - interval '5 minutes' OR started_at < now() - interval '30 minutes'`,
  );
  return rowCount;
}

/** Deletes the rows of the uploads that ended more than seven days ago and whose files the converting server has deleted. Returns how many. */
export async function deleteOldUploads() {
  const { rowCount } = await pool.query(`DELETE FROM video_uploads WHERE files_gone AND ended_at < now() - interval '7 days'`);
  return rowCount;
}

/**
 * Takes up to `limit` uploads of one kind for the timer and sets the
 * moment ahead from which they can be taken again, by `holdSeconds`, in
 * one statement: the timers of the other two servers pass a row over
 * that one server has taken, and a row that another statement holds at
 * that moment is skipped (SKIP LOCKED), so this statement never waits.
 * `which` is `uploaded` for the uploads whose file is whole and whose
 * video is not saved or refused yet, and `ended` for the uploads that
 * have ended, in whatever way, and whose files the converting server
 * still has. The ones that have waited longest come first.
 */
export async function takeUploads(which, limit, holdSeconds) {
  const wanted = which === 'uploaded' ? `state = 'uploaded'` : `state IN ('saved', 'refused', 'ended') AND NOT files_gone`;
  const { rows } = await pool.query(
    `UPDATE video_uploads SET due_at = now() + make_interval(secs => $2)
     WHERE upload_id IN (
       SELECT upload_id FROM video_uploads
       WHERE ${wanted} AND due_at <= now()
       ORDER BY due_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED)
     RETURNING ${UPLOAD}`,
    [limit, holdSeconds],
  );
  return rows.map(uploadRow);
}

/**
 * Holds an upload that this server's timer has taken for longer, for
 * work that takes its minutes. Only while the row still has the moment
 * that this timer set when it took it, `dueAt`, as the text in which the
 * taking handed it out, which keeps every digit of it: false when
 * another server's timer has taken the row since, and then the work is
 * not begun here.
 */
export async function holdUpload(uploadId, dueAt, holdSeconds) {
  const { rows } = await pool.query(
    `UPDATE video_uploads SET due_at = now() + make_interval(secs => $3)
     WHERE upload_id = $1 AND state = 'uploaded' AND due_at = $2::timestamptz
     RETURNING upload_id`,
    [uploadId, dueAt, holdSeconds],
  );
  return rows.length === 1;
}

/** Lets the timers take an upload again after `seconds`: for a step that could not be done now. */
export async function tryUploadAgain(uploadId, seconds) {
  await pool.query(`UPDATE video_uploads SET due_at = now() + make_interval(secs => $2) WHERE upload_id = $1 AND state = 'uploaded'`, [uploadId, seconds]);
}

/** True when the upload's file became whole more than `hours` ago: the timer gives such an upload up. */
export async function uploadedLongAgo(uploadId, hours) {
  const { rows } = await pool.query(`SELECT last_part_at < now() - make_interval(hours => $2) AS long_ago FROM video_uploads WHERE upload_id = $1`, [uploadId, hours]);
  return rows.length === 1 && rows[0].long_ago;
}

/**
 * Writes how an upload ended, inside the caller's transaction: `saved`,
 * or `refused` with its reason. What the row held for a post, its text,
 * and the public key of a post's video or of a chat's, is let go with
 * it: the post has the text now, or there is none. Only for an upload
 * that is still uploaded; returns whether a row was written.
 */
export async function endUpload(client, uploadId, state, reason = null) {
  const { rowCount } = await client.query(
    `UPDATE video_uploads SET state = $2, reason = $3, ended_at = now(), due_at = now(), post_body = NULL, post_sealed = NULL, key_p256 = NULL, key_mlkem = NULL
     WHERE upload_id = $1 AND state = 'uploaded'`,
    [uploadId, state, reason],
  );
  return rowCount === 1;
}

/** Writes that the converting server has deleted an upload's files. */
export async function recordFilesGone(uploadId) {
  await pool.query('UPDATE video_uploads SET files_gone = true WHERE upload_id = $1', [uploadId]);
}

/** The two halves of a pod's own public key, to which its video is encrypted, or null for a pod that has none. */
export async function findPodKey(anopodId) {
  const { rows } = await pool.query('SELECT chat_public_key, chat_public_key_pq FROM anopods WHERE anopod_id = $1', [anopodId]);
  return rows.length === 0 || rows[0].chat_public_key === null || rows[0].chat_public_key_pq === null ? null : { p256: rows[0].chat_public_key, mlkem: rows[0].chat_public_key_pq };
}
