import { pool } from '../db/pool.js';

/**
 * SQL for chat_room_calls, the calls of the chat rooms, and for
 * chat_room_call_removals, the people who were taken out of a running
 * call. Ids are Buffers, matching the BYTEA columns. Reads take an
 * optional `db` (a client inside a transaction; the pool by default);
 * writes take the transaction's client first.
 *
 * A transaction here writes to chat_room_calls first and to chat_rooms
 * after it (raiseRoomPeopleSeq in src/chat/chat.queries.js), and reads no
 * table in between. The head of the calls block in db/schema.sql says
 * why that order is safe beside a run of that file. The one that writes
 * an end deletes the call's rows of chat_room_call_removals between the
 * two, and the one that takes a person out locks the call's row and
 * writes one row there: the block of that table in db/schema.sql says
 * why neither waits in a ring. In an event room the one that writes an
 * end writes the event's row after chat_rooms, as its last statement
 * (the events block of db/schema.sql).
 */

/** A call's row as { callId, chatRoomId, startedBy, startedAt, endedAt }; `endedAt` is null while the call is running. */
function callFromRow(row) {
  return {
    callId: row.call_id,
    chatRoomId: row.chat_room_id,
    startedBy: row.started_by,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

const CALL_COLUMNS = 'call_id, chat_room_id, started_by, started_at, ended_at';

/** The call that is running in the chat, in callFromRow's form, or null. A chat has at most one. */
export async function findRunningCall(chatRoomId, db = pool) {
  const { rows } = await db.query(`SELECT ${CALL_COLUMNS} FROM chat_room_calls WHERE chat_room_id = $1 AND ended_at IS NULL`, [chatRoomId]);
  return rows.length === 0 ? null : callFromRow(rows[0]);
}

/** The call with this id, in callFromRow's form, or null. */
export async function findCall(callId, db = pool) {
  const { rows } = await db.query(`SELECT ${CALL_COLUMNS} FROM chat_room_calls WHERE call_id = $1`, [callId]);
  return rows.length === 0 ? null : callFromRow(rows[0]);
}

/**
 * Writes a running call of the chat on `client`, unless the chat has one:
 * returns when the call started, or null when no row was written. The
 * constraint chat_room_calls_one_running decides, so two starts in one
 * chat at the same moment write one row.
 */
export async function insertCall(client, { callId, chatRoomId, startedBy }) {
  const { rows } = await client.query(
    `INSERT INTO chat_room_calls (call_id, chat_room_id, started_by) VALUES ($1, $2, $3)
     ON CONFLICT ON CONSTRAINT chat_room_calls_one_running DO NOTHING
     RETURNING started_at`,
    [callId, chatRoomId, startedBy],
  );
  return rows.length === 0 ? null : rows[0].started_at;
}

/**
 * Writes the end of a running call on `client`: returns the call's chat
 * room, a Buffer, or null when the call's end was written before. Of
 * several transactions that end one call at the same moment, one gets the
 * chat room and the others get null. The one that writes the end also
 * deletes the rows of the people who were taken out of that call
 * (chat_room_call_removals): they kept those people out of that call
 * alone. The write waits for a transaction that is taking a person out
 * of the call at that moment (insertRemoval), so no such row is written
 * after the end.
 */
export async function endCall(client, callId) {
  const { rows } = await client.query(
    'UPDATE chat_room_calls SET ended_at = now() WHERE call_id = $1 AND ended_at IS NULL RETURNING chat_room_id',
    [callId],
  );
  if (rows.length === 0) return null;
  await client.query('DELETE FROM chat_room_call_removals WHERE call_id = $1', [callId]);
  return rows[0].chat_room_id;
}

/**
 * Writes on `client` that the pod `anopodId` was taken out of the call
 * `callId`, unless the pod has a row for that call already: true when the
 * call is running, and false, with nothing written, when its end is
 * written or there is no such call. The call's row is read first with a
 * lock that the write of its end waits for (FOR SHARE), until this
 * transaction ends: the end, which deletes the call's rows, comes after
 * this row, and a call that has ended gets none. Several people can be
 * taken out of one call at the same moment.
 */
export async function insertRemoval(client, callId, anopodId) {
  const { rows } = await client.query('SELECT 1 FROM chat_room_calls WHERE call_id = $1 AND ended_at IS NULL FOR SHARE', [callId]);
  if (rows.length === 0) return false;
  await client.query(
    `INSERT INTO chat_room_call_removals (call_id, anopod_id) VALUES ($1, $2)
     ON CONFLICT (call_id, anopod_id) DO NOTHING`,
    [callId, anopodId],
  );
  return true;
}

/** True when the pod `anopodId` was taken out of the call `callId`: it has a row there, which the call's end deletes. */
export async function isRemoved(callId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT EXISTS (SELECT 1 FROM chat_room_call_removals WHERE call_id = $1 AND anopod_id = $2) AS removed', [callId, anopodId]);
  return rows[0].removed;
}

/** The ids of the calls that are running, the oldest first, at most `limit`. */
export async function listRunningCalls(limit) {
  const { rows } = await pool.query('SELECT call_id FROM chat_room_calls WHERE ended_at IS NULL ORDER BY started_at, call_id LIMIT $1', [limit]);
  return rows.map((row) => row.call_id);
}
