import { pool } from '../db/pool.js';

/**
 * SQL for chat_room_calls, the calls of the chat rooms. Ids are Buffers,
 * matching the BYTEA columns. Reads take an optional `db` (a client
 * inside a transaction; the pool by default); writes take the
 * transaction's client first.
 *
 * A transaction here writes to chat_room_calls first and to chat_rooms
 * after it (raiseRoomPeopleSeq in src/chat/chat.queries.js), and reads no
 * table in between. The head of the calls block in db/schema.sql says
 * why that order is safe beside a run of that file.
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
 * chat room and the others get null.
 */
export async function endCall(client, callId) {
  const { rows } = await client.query(
    'UPDATE chat_room_calls SET ended_at = now() WHERE call_id = $1 AND ended_at IS NULL RETURNING chat_room_id',
    [callId],
  );
  return rows.length === 0 ? null : rows[0].chat_room_id;
}

/** The ids of the calls that are running, the oldest first, at most `limit`. */
export async function listRunningCalls(limit) {
  const { rows } = await pool.query('SELECT call_id FROM chat_room_calls WHERE ended_at IS NULL ORDER BY started_at, call_id LIMIT $1', [limit]);
  return rows.map((row) => row.call_id);
}
