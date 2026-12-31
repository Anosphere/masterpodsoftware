import { pool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';

/**
 * SQL for anoCut: the tables anocut_edits and anocut_plays (db/schema.sql,
 * the block of anoCut). Ids are 32-byte Buffers. Every statement here is
 * one statement of its own, or runs on the client of the caller's
 * transaction, which the caller names; replaceEdit is a transaction of
 * its own.
 */

const EDIT = `edit_id, anopod_id, state, clicks, sentence, joy_did, joy_could_not, lines_sent, made, video_bytes, video_ms, video_width, video_height, why,
       started_at::text AS started_at, due_at::text AS due_at`;

function editRow(row) {
  return {
    editId: row.edit_id,
    anopodId: row.anopod_id,
    state: row.state,
    clicks: row.clicks,
    sentence: row.sentence,
    joyDid: row.joy_did,
    joyCouldNot: row.joy_could_not,
    linesSent: row.lines_sent,
    made: row.made,
    videoBytes: row.video_bytes === null ? null : Number(row.video_bytes),
    videoMilliseconds: row.video_ms,
    videoWidth: row.video_width,
    videoHeight: row.video_height,
    why: row.why,
    startedAt: row.started_at,
    dueAt: row.due_at,
  };
}

/**
 * The pod's edit, or null: a pod has one edit at the most. With `used`,
 * the same statement writes that the edit was used, no more often than
 * once a minute: the timer deletes an edit that nothing has used for 24
 * hours.
 */
export async function findEdit(anopodId, { used = false } = {}) {
  const { rows } = await pool.query(
    `${used ? `WITH used AS (UPDATE anocut_edits SET used_at = now() WHERE anopod_id = $1 AND used_at < now() - interval '1 minute') ` : ''}SELECT ${EDIT} FROM anocut_edits WHERE anopod_id = $1`,
    [anopodId],
  );
  return rows.length === 0 ? null : editRow(rows[0]);
}

/**
 * Writes the row of a new edit for a pod that has none, with the state
 * `uploading`. Returns true when the row was written; false when the pod
 * has an edit by now, or another pod's edit has that id: nothing is
 * written then, and no error is raised, so that no id stands in
 * PostgreSQL's own log.
 */
export async function insertEdit(anopodId, editId) {
  const { rowCount } = await pool.query('INSERT INTO anocut_edits (anopod_id, edit_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [anopodId, editId]);
  return rowCount === 1;
}

/** True when an edit has this id, whoever's it is. */
export async function editIdIsTaken(editId) {
  const { rows } = await pool.query('SELECT 1 FROM anocut_edits WHERE edit_id = $1', [editId]);
  return rows.length === 1;
}

/** Thrown inside replaceEdit to undo its transaction. */
class NotReplaced extends Error {}

/**
 * Puts a new edit in the place of the pod's edit `oldEditId`, in one
 * transaction: the pod's plays and the old row are deleted, and the new
 * row is written with the state `uploading`. Only while the old edit is
 * not being made. Returns true when it was done; false when the pod's
 * edit is another one by now or is being made, or another pod's edit has
 * the new id: nothing is changed then.
 */
export async function replaceEdit(anopodId, oldEditId, editId) {
  return withTransaction(async (client) => {
    const old = await client.query(`DELETE FROM anocut_edits WHERE anopod_id = $1 AND edit_id = $2 AND state <> 'working'`, [anopodId, oldEditId]);
    if (old.rowCount !== 1) return false;
    await client.query('DELETE FROM anocut_plays WHERE anopod_id = $1', [anopodId]);
    const fresh = await client.query('INSERT INTO anocut_edits (anopod_id, edit_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [anopodId, editId]);
    if (fresh.rowCount === 1) return true;
    // Another pod's edit has the new id: the old row comes back with the transaction.
    throw new NotReplaced();
  }).catch((err) => {
    if (err instanceof NotReplaced) return false;
    throw err;
  });
}

/**
 * Brings a finished edit back to `uploading`, when a video of it is sent
 * or taken out: the finished video does not show these videos any more.
 * One statement, which also ends the pod's plays. What the row held of
 * the finished video, of Joy's sentences and of a failure is let go; the
 * clicks and the sentence stay. Only for an edit that is `ready` or
 * `failed`.
 */
export async function backToUploading(anopodId, editId) {
  await pool.query(
    `WITH gone AS (DELETE FROM anocut_plays WHERE anopod_id = $1)
     UPDATE anocut_edits
     SET state = 'uploading', joy_did = NULL, joy_could_not = NULL, lines_sent = false, asked_since = NULL,
         made = NULL, video_bytes = NULL, video_ms = NULL, video_width = NULL, video_height = NULL, why = NULL, due_at = now()
     WHERE anopod_id = $1 AND edit_id = $2 AND state IN ('ready', 'failed')`,
    [anopodId, editId],
  );
}

/**
 * Writes that an edit is started: the state `working`, the clicks and
 * the sentence, and nothing of an earlier making. The same statement
 * ends the pod's plays, and sets the moment from which the timer takes
 * the edit ahead by `holdSeconds`, the time that the editing server gets
 * to answer the start. Only for an edit that is not being made. Returns
 * the moment of the start as text, which undoStart names; null when no
 * row was written.
 */
export async function writeStart(anopodId, editId, clicks, sentence, holdSeconds) {
  const { rows } = await pool.query(
    `WITH gone AS (DELETE FROM anocut_plays WHERE anopod_id = $1)
     UPDATE anocut_edits
     SET state = 'working', clicks = $3::jsonb, sentence = $4, joy_did = NULL, joy_could_not = NULL, lines_sent = false, asked_since = NULL,
         made = NULL, video_bytes = NULL, video_ms = NULL, video_width = NULL, video_height = NULL, why = NULL,
         started_at = now(), used_at = now(), due_at = now() + make_interval(secs => $5)
     WHERE anopod_id = $1 AND edit_id = $2 AND state <> 'working'
     RETURNING started_at::text AS started_at`,
    [anopodId, editId, JSON.stringify(clicks), sentence, holdSeconds],
  );
  return rows.length === 0 ? null : rows[0].started_at;
}

/**
 * Puts an edit back as it was before a start that the editing server
 * refused. `before` is the edit as findEdit handed it out before the
 * start, and `startedAt` what writeStart returned: only the row of that
 * very start is put back.
 */
export async function undoStart(anopodId, editId, startedAt, before) {
  await pool.query(
    `UPDATE anocut_edits
     SET state = $4, clicks = $5::jsonb, sentence = $6, joy_did = $7, joy_could_not = $8, lines_sent = $9,
         made = $10::jsonb, video_bytes = $11, video_ms = $12, video_width = $13, video_height = $14, why = $15,
         started_at = $16::timestamptz, due_at = now()
     WHERE anopod_id = $1 AND edit_id = $2 AND state = 'working' AND started_at = $3::timestamptz`,
    [
      anopodId,
      editId,
      startedAt,
      before.state,
      before.clicks === null ? null : JSON.stringify(before.clicks),
      before.sentence,
      before.joyDid,
      before.joyCouldNot,
      before.linesSent,
      before.made === null ? null : JSON.stringify(before.made),
      before.videoBytes,
      before.videoMilliseconds,
      before.videoWidth,
      before.videoHeight,
      before.why,
      before.startedAt,
    ],
  );
}

/** Deletes the pod's edit with this id, in whatever state, and the pod's plays, in one statement. Returns whether a row was deleted. */
export async function deleteEditRow(anopodId, editId) {
  const { rowCount } = await pool.query(
    `WITH gone AS (DELETE FROM anocut_plays WHERE anopod_id = $1)
     DELETE FROM anocut_edits WHERE anopod_id = $1 AND edit_id = $2`,
    [anopodId, editId],
  );
  return rowCount === 1;
}

/** Starts a play: deletes the pod's other plays and writes the new one, in one statement, so a pod has one play of an edit. */
export async function insertPlay(playId, editId, anopodId) {
  await pool.query(
    `WITH gone AS (DELETE FROM anocut_plays WHERE anopod_id = $3)
     INSERT INTO anocut_plays (play_id, edit_id, anopod_id) VALUES ($1, $2, $3)`,
    [playId, editId, anopodId],
  );
}

/**
 * What a request of a player needs: { editId, bytes }, the edit whose
 * finished video the play is of, and that video's length. Null for a
 * play that is not there or whose time is over (five minutes after its
 * last request, thirty after its start), whether or not the timer has
 * deleted its row yet, and for a play whose edit is not `ready` any
 * more. The same statement writes that the play was used, at the most
 * every 30 seconds, so that a player's many requests are not many
 * writes.
 */
export async function readPlay(playId) {
  const { rows } = await pool.query(
    `WITH used AS (
       UPDATE anocut_plays SET used_at = now()
       WHERE play_id = $1 AND used_at < now() - interval '30 seconds'
         AND used_at > now() - interval '5 minutes' AND started_at > now() - interval '30 minutes'
     )
     SELECT e.edit_id, e.video_bytes
     FROM anocut_plays pl
     JOIN anocut_edits e ON e.edit_id = pl.edit_id AND e.anopod_id = pl.anopod_id
     WHERE pl.play_id = $1 AND pl.used_at > now() - interval '5 minutes' AND pl.started_at > now() - interval '30 minutes'
       AND e.state = 'ready'`,
    [playId],
  );
  return rows.length === 0 ? null : { editId: rows[0].edit_id, bytes: Number(rows[0].video_bytes) };
}

/** Ends a play of this pod's. No row is no error: the play was over already. */
export async function deletePlay(playId, anopodId) {
  await pool.query('DELETE FROM anocut_plays WHERE play_id = $1 AND anopod_id = $2', [playId, anopodId]);
}

// ---------------------------------------------------------------- the timer's statements

/** Deletes the plays whose time is over: five minutes after the last request, thirty minutes after the start. Returns how many. */
export async function deleteOverPlays() {
  const { rowCount } = await pool.query(`DELETE FROM anocut_plays WHERE used_at < now() - interval '5 minutes' OR started_at < now() - interval '30 minutes'`);
  return rowCount;
}

/**
 * Deletes up to `limit` edits that nothing has used for 24 hours and
 * that are not being made, the longest unused first, and returns their
 * ids: the caller has the editing server delete their files. A row that
 * another statement holds at that moment is skipped (SKIP LOCKED).
 */
export async function deleteOldEdits(limit) {
  const { rows } = await pool.query(
    `DELETE FROM anocut_edits
     WHERE anopod_id IN (
       SELECT anopod_id FROM anocut_edits
       WHERE state <> 'working' AND used_at < now() - interval '24 hours'
       ORDER BY used_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED)
     RETURNING edit_id`,
    [limit],
  );
  return rows.map((row) => row.edit_id);
}

/**
 * Takes up to `limit` edits that are being made for the timer and sets
 * the moment ahead from which they can be taken again, by `holdSeconds`,
 * in one statement: the timers of the other two servers pass a row over
 * that one server has taken, and a row that another statement holds at
 * that moment is skipped (SKIP LOCKED), so this statement never waits.
 * The ones that have waited longest come first.
 */
export async function takeEdits(limit, holdSeconds) {
  const { rows } = await pool.query(
    `UPDATE anocut_edits SET due_at = now() + make_interval(secs => $2)
     WHERE anopod_id IN (
       SELECT anopod_id FROM anocut_edits
       WHERE state = 'working' AND due_at <= now()
       ORDER BY due_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED)
     RETURNING ${EDIT}`,
    [limit, holdSeconds],
  );
  return rows.map(editRow);
}

/**
 * Holds an edit that this server's timer has taken for longer, by
 * `holdSeconds` from now on. Only while the row still has the moment
 * that this timer set last, `dueAt`, as the text in which that
 * statement handed it out, which keeps every digit of it. Returns the
 * new moment as such a text; null when another server's timer has taken
 * the row since, or the edit is not being made any more: the work is
 * then not begun here.
 *
 * With `flexMinutes`, the hold is for the asking of Google: the same
 * statement writes the moment from which Google is asked about this
 * edit, when the row has none yet, and returns { dueAt, flexOver }:
 * `flexOver` is true when that moment lies `flexMinutes` minutes back or
 * more, by the database's clock.
 */
export async function holdEdit(editId, dueAt, holdSeconds, flexMinutes = null) {
  if (flexMinutes === null) {
    const { rows } = await pool.query(
      `UPDATE anocut_edits SET due_at = now() + make_interval(secs => $3)
       WHERE edit_id = $1 AND state = 'working' AND due_at = $2::timestamptz
       RETURNING due_at::text AS due_at`,
      [editId, dueAt, holdSeconds],
    );
    return rows.length === 0 ? null : rows[0].due_at;
  }
  const { rows } = await pool.query(
    `UPDATE anocut_edits SET due_at = now() + make_interval(secs => $3), asked_since = COALESCE(asked_since, now())
     WHERE edit_id = $1 AND state = 'working' AND due_at = $2::timestamptz
     RETURNING due_at::text AS due_at, COALESCE(asked_since, now()) <= now() - make_interval(mins => $4) AS flex_over`,
    [editId, dueAt, holdSeconds, flexMinutes],
  );
  return rows.length === 0 ? null : { dueAt: rows[0].due_at, flexOver: rows[0].flex_over };
}

/** Lets the timers take an edit again at once, when this server's timer is done with what it held the edit for. Only while the row still has the moment `dueAt` that this timer set last. */
export async function releaseEdit(editId, dueAt) {
  await pool.query(`UPDATE anocut_edits SET due_at = now() WHERE edit_id = $1 AND state = 'working' AND due_at = $2::timestamptz`, [editId, dueAt]);
}

/**
 * Writes that the lines of the list of edits are sent, with what Google's
 * model said: `joy` is { did, couldNot }, its sentence about what the
 * list does and its sentence about what could not be done. The moment
 * from which Google was asked is let go. Only for an edit that is being
 * made. Returns whether a row was written.
 */
export async function recordLines(editId, joy) {
  const { rowCount } = await pool.query(
    `UPDATE anocut_edits SET joy_did = $2, joy_could_not = $3, lines_sent = true, asked_since = NULL
     WHERE edit_id = $1 AND state = 'working'`,
    [editId, joy.did, joy.couldNot],
  );
  return rowCount === 1;
}

/**
 * Writes that an edit's video is finished, inside the caller's
 * transaction: the state `ready`, the editing server's own facts, and
 * the finished video's length in bytes, its length in time and its
 * picture's width and height. The edit counts as used at this moment:
 * an edit can be made for longer than the 24 hours after which an
 * unused one is deleted, and its member has a day for it from here.
 * Only for an edit that is being made; returns whether a row was
 * written.
 */
export async function endAsReady(client, editId, made, finished) {
  const { rowCount } = await client.query(
    `UPDATE anocut_edits SET state = 'ready', made = $2::jsonb, video_bytes = $3, video_ms = $4, video_width = $5, video_height = $6, asked_since = NULL, used_at = now(), due_at = now()
     WHERE edit_id = $1 AND state = 'working'`,
    [editId, JSON.stringify(made), finished.bytes, finished.milliseconds, finished.width, finished.height],
  );
  return rowCount === 1;
}

/**
 * Writes that an edit's video could not be made, inside the caller's
 * transaction: the state `failed`, and why: `failed`, or `gone` when the
 * editing server has the edit's files no more. The edit counts as used
 * at this moment, as one that is finished does. Only for an edit that
 * is being made; returns whether a row was written.
 */
export async function endAsFailed(client, editId, why) {
  const { rowCount } = await client.query(
    `UPDATE anocut_edits SET state = 'failed', why = $2, asked_since = NULL, used_at = now(), due_at = now()
     WHERE edit_id = $1 AND state = 'working'`,
    [editId, why],
  );
  return rowCount === 1;
}

/**
 * Writes that a finished edit's files are gone: the state `failed` with
 * why `gone`, and nothing of the finished video. The same statement ends
 * the pod's plays. No notification is written: the pod is told by the
 * request that found it out. Only for an edit that is `ready`. Returns
 * the row as it is then, or null when no row was written.
 */
export async function endReadyAsGone(anopodId, editId) {
  const { rows } = await pool.query(
    `WITH gone AS (DELETE FROM anocut_plays WHERE anopod_id = $1)
     UPDATE anocut_edits
     SET state = 'failed', why = 'gone', made = NULL, video_bytes = NULL, video_ms = NULL, video_width = NULL, video_height = NULL, due_at = now()
     WHERE anopod_id = $1 AND edit_id = $2 AND state = 'ready'
     RETURNING ${EDIT}`,
    [anopodId, editId],
  );
  return rows.length === 0 ? null : editRow(rows[0]);
}

/**
 * Writes that an edit which this server has as started is not started at
 * the editing server: the state `uploading` again, with the clicks and
 * the sentence as they are. Only for an edit that is being made; returns
 * whether a row was written.
 */
export async function endAsNotStarted(editId) {
  const { rowCount } = await pool.query(
    `UPDATE anocut_edits SET state = 'uploading', joy_did = NULL, joy_could_not = NULL, lines_sent = false, asked_since = NULL, due_at = now()
     WHERE edit_id = $1 AND state = 'working'`,
    [editId],
  );
  return rowCount === 1;
}
