import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the help requests: help_requests, help_invites, and the help
 * chat's own rows in the chat tables. Ids and keys are Buffers, matching
 * the BYTEA columns. Reads take an optional `db` (a client inside a
 * transaction; the pool by default); writes take the transaction's client
 * first.
 *
 * The order of the statements inside a transaction is not free here. The
 * head of the help block in db/schema.sql says why: a run of that file on
 * the live database keeps every table lock that it takes, and a
 * transaction that takes the same tables in another order can wait with it
 * in a ring. The transactions of src/help/help.service.js, of
 * src/help/help.timer.js and of scripts/revoke.js keep to that order, and
 * each function below that takes a lock says which.
 */

// ---------------------------------------------------------------------------
// A help request
// ---------------------------------------------------------------------------

/**
 * The columns that make a help request for the wallet of the member who
 * asked, read from help_requests as `h` with its chat as `r` and the
 * moderator who started the chat as `s`, and the object they make:
 * { helpRequestId, status, askedAt, startedBy, startedAt, chatRoomId }.
 * `startedBy` is { anopodId, username } and null while the help request
 * is pending; `startedAt` and `chatRoomId` are null then too.
 */
const OWN_COLUMNS = `h.help_request_id, h.status, h.asked_at, h.started_by, h.started_at,
            r.chat_room_id, s.username AS started_by_username`;

function ownFromRow(row) {
  return {
    helpRequestId: toHex(row.help_request_id),
    status: row.status,
    askedAt: row.asked_at.toISOString(),
    startedBy: row.started_by === null ? null : { anopodId: toHex(row.started_by), username: row.started_by_username },
    startedAt: row.started_at === null ? null : row.started_at.toISOString(),
    chatRoomId: toHex(row.chat_room_id),
  };
}

/**
 * Writes a pending help request of `anopodId`, unless that pod has a row
 * that is not ended: true when the row was written. The constraint
 * help_requests_one_open decides, so two requests at the same moment
 * write one row.
 */
export async function insertHelpRequest(helpRequestId, anopodId) {
  const { rowCount } = await pool.query(
    `INSERT INTO help_requests (help_request_id, anopod_id) VALUES ($1, $2)
     ON CONFLICT ON CONSTRAINT help_requests_one_open DO NOTHING`,
    [helpRequestId, anopodId],
  );
  return rowCount === 1;
}

/** The help request of `anopodId` that is not ended, in the form of ownFromRow, or null. */
export async function findOpenHelpRequest(anopodId) {
  const { rows } = await pool.query(
    `SELECT ${OWN_COLUMNS}
     FROM help_requests h
     LEFT JOIN chat_rooms r ON r.help_request_id = h.help_request_id
     LEFT JOIN anopods s ON s.anopod_id = h.started_by
     WHERE h.anopod_id = $1 AND h.status <> 'ended'`,
    [anopodId],
  );
  return rows.length === 0 ? null : ownFromRow(rows[0]);
}

/** The help request with this id as { anopodId, status }, the id of the member who asked a Buffer, or null. */
export async function findHelpRequest(helpRequestId) {
  const { rows } = await pool.query('SELECT anopod_id, status FROM help_requests WHERE help_request_id = $1', [helpRequestId]);
  return rows.length === 0 ? null : { anopodId: rows[0].anopod_id, status: rows[0].status };
}

/** How many help requests are pending: how many members wait for a moderator. */
export async function countPendingHelpRequests() {
  const { rows } = await pool.query(`SELECT count(*)::int AS pending FROM help_requests WHERE status = 'pending'`);
  return rows[0].pending;
}

/**
 * The help requests that are not ended, for the moderator `callerId`:
 * { pending: { count, requests }, current: { count, requests } }. Each
 * count is how many there are; each list holds the oldest `limit` of them
 * by the moment of asking. One statement reads all of it, so the two
 * counts and the two lists are one moment. A line is { helpRequestId,
 * anopodId, username, firstName, lastName, askedAt }, the member who
 * asked. A current line also has `startedBy` as { anopodId, username },
 * `startedAt`, `chatRoomId`, and `caller`: 'member' when `callerId` is in
 * the chat, 'invited' when it has a help invite to it, 'neither'
 * otherwise.
 */
export async function listOpenHelpRequests(callerId, limit) {
  const { rows } = await pool.query(
    `SELECT q.help_request_id, q.anopod_id, q.status, q.asked_at, q.started_by, q.started_at, q.of_status,
            r.chat_room_id, a.username, a.first_name, a.last_name, s.username AS started_by_username,
            EXISTS (SELECT 1 FROM help_invites i
                     WHERE i.help_request_id = q.help_request_id AND i.anopod_id = $1) AS invited,
            EXISTS (SELECT 1 FROM chat_room_members m
                     WHERE m.chat_room_id = r.chat_room_id AND m.anopod_id = $1) AS member
     FROM (SELECT h.help_request_id, h.anopod_id, h.status, h.asked_at, h.started_by, h.started_at,
                  count(*) OVER (PARTITION BY h.status) AS of_status,
                  row_number() OVER (PARTITION BY h.status ORDER BY h.asked_at, h.help_request_id) AS place
             FROM help_requests h
            WHERE h.status <> 'ended') q
     LEFT JOIN chat_rooms r ON r.help_request_id = q.help_request_id
     JOIN anopods a ON a.anopod_id = q.anopod_id
     LEFT JOIN anopods s ON s.anopod_id = q.started_by
     WHERE q.place <= $2
     ORDER BY q.place`,
    [callerId, limit],
  );
  const answer = { pending: { count: 0, requests: [] }, current: { count: 0, requests: [] } };
  for (const row of rows) {
    const line = {
      helpRequestId: toHex(row.help_request_id),
      anopodId: toHex(row.anopod_id),
      username: row.username,
      firstName: row.first_name,
      lastName: row.last_name,
      askedAt: row.asked_at.toISOString(),
    };
    if (row.status === 'current') {
      line.startedBy = { anopodId: toHex(row.started_by), username: row.started_by_username };
      line.startedAt = row.started_at.toISOString();
      line.chatRoomId = toHex(row.chat_room_id);
      line.caller = row.member ? 'member' : row.invited ? 'invited' : 'neither';
    }
    answer[row.status].count = Number(row.of_status);
    answer[row.status].requests.push(line);
  }
  return answer;
}

// ---------------------------------------------------------------------------
// The locks
// ---------------------------------------------------------------------------

/**
 * The help request with this id, with its row locked until the
 * transaction on `client` ends, as { anopodId, status, startedBy }, the
 * two ids Buffers, or null. `how` is 'update' for a transaction that
 * changes the row, a start or an end, and 'share' for one that needs the
 * row to stay as it is while it writes, a join, a message or a photo. It
 * is the first statement of its transaction. So the starts, the joins,
 * the ends, the messages and the photos of one help request come one
 * after the other where they have to; two messages, and two joins, do
 * not wait for each other here. A run of db/schema.sql never locks help_requests, so it never
 * waits for this lock.
 */
export async function lockHelpRequest(client, helpRequestId, how) {
  const { rows } = await client.query(
    `SELECT anopod_id, status, started_by FROM help_requests WHERE help_request_id = $1 ${how === 'update' ? 'FOR UPDATE' : 'FOR SHARE'}`,
    [helpRequestId],
  );
  return rows.length === 0 ? null : { anopodId: rows[0].anopod_id, status: rows[0].status, startedBy: rows[0].started_by };
}

/**
 * The ids of the pods that hold a live appointment as a moderator, as
 * Buffers, with those rows of appointments locked as a share until the
 * transaction on `client` ends. scripts/revoke.js ends an appointment by
 * an update of its row, which waits for that lock: a revoke comes wholly
 * before this transaction, and then its pod is not in the answer, or
 * wholly after it, and then the script finds the rows that this
 * transaction wrote. It names appointments alone, and it stands before
 * every statement that names another table which a run of db/schema.sql
 * locks: that run locks appointments whole above all of them.
 */
export async function lockModerators(client) {
  const { rows } = await client.query(
    `SELECT anopod_id FROM appointments WHERE role = 'moderator' AND revoked_at IS NULL FOR SHARE`,
  );
  return rows.map((row) => row.anopod_id);
}

/** True when `anopodId` holds a live appointment as a moderator, with that row locked as lockModerators locks its rows. */
export async function lockModerator(client, anopodId) {
  const { rows } = await client.query(
    `SELECT 1 FROM appointments WHERE anopod_id = $1 AND role = 'moderator' AND revoked_at IS NULL FOR SHARE`,
    [anopodId],
  );
  return rows.length === 1;
}

/**
 * Of the given pods (Buffers), the ids of those that have finished their
 * setup and so have chat keys, as Buffers. Inside a transaction it stands
 * after lockModerators or lockModerator: a run of db/schema.sql locks
 * appointments whole long before it locks anopods whole, so a transaction
 * that holds a row of appointments cannot meet that run at anopods.
 */
export async function podsWithSetup(client, anopodIds) {
  const { rows } = await client.query(
    `SELECT anopod_id FROM anopods WHERE anopod_id = ANY($1::bytea[]) AND anopod_encryption_key_blob_2 IS NOT NULL`,
    [anopodIds],
  );
  return rows.map((row) => row.anopod_id);
}

/**
 * Takes the lock on chat_rooms that an ordinary write to it takes, until
 * the transaction on `client` ends. It changes no row and stops no other
 * request. A transaction calls it before it writes a row of
 * chat_room_members or of chat_room_messages when it has not written to
 * chat_rooms before: the triggers of the chat change block write to
 * chat_rooms after such a row, and a run of db/schema.sql locks chat_rooms
 * before it locks the other chat tables. With this lock first, the
 * transaction takes the chat tables in that run's order.
 */
export async function lockChatRoomsForWrite(client) {
  await client.query('LOCK TABLE chat_rooms IN ROW EXCLUSIVE MODE');
}

// ---------------------------------------------------------------------------
// The help chat
// ---------------------------------------------------------------------------

/**
 * The help chat of a help request and whether `anopodId` is in it, as
 * { chatRoomId, member }, the id a Buffer, or null for a help request
 * that has no chat. Inside a transaction it is the last statement, or
 * stands after lockChatRoomsForWrite: it reads two chat tables.
 */
export async function helpChatOf(helpRequestId, anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT r.chat_room_id,
            EXISTS (SELECT 1 FROM chat_room_members m
                     WHERE m.chat_room_id = r.chat_room_id AND m.anopod_id = $2) AS member
     FROM chat_rooms r
     WHERE r.help_request_id = $1`,
    [helpRequestId, anopodId],
  );
  return rows.length === 0 ? null : { chatRoomId: rows[0].chat_room_id, member: rows[0].member };
}

/**
 * Writes the help invites of a new help chat on `client`: one row for
 * each of `invites`, { anopodId, hpkeKey }, the room key wrapped for that
 * moderator. One statement for all of them.
 */
export async function insertHelpInvites(client, helpRequestId, invites) {
  if (invites.length === 0) return;
  await client.query(
    `INSERT INTO help_invites (help_request_id, anopod_id, hpke_key)
     SELECT $1, i.anopod_id, i.hpke_key
     FROM unnest($2::bytea[], $3::bytea[]) AS i (anopod_id, hpke_key)`,
    [helpRequestId, invites.map((invite) => invite.anopodId), invites.map((invite) => invite.hpkeKey)],
  );
}

/** Deletes the help invite of `anopodId` to a help request's chat on `client` and returns its wrapped room key, or null when that pod has none. */
export async function takeHelpInvite(client, helpRequestId, anopodId) {
  const { rows } = await client.query(
    'DELETE FROM help_invites WHERE help_request_id = $1 AND anopod_id = $2 RETURNING hpke_key',
    [helpRequestId, anopodId],
  );
  return rows.length === 0 ? null : rows[0].hpke_key;
}

/** Deletes every help invite to a help request's chat on `client`: the invites that nobody used. */
export async function deleteHelpInvites(client, helpRequestId) {
  await client.query('DELETE FROM help_invites WHERE help_request_id = $1', [helpRequestId]);
}

/** Sets a pending help request to current on `client`: `startedBy` started its chat, now. */
export async function setCurrent(client, helpRequestId, startedBy) {
  await client.query(
    `UPDATE help_requests SET status = 'current', started_by = $2, started_at = now() WHERE help_request_id = $1`,
    [helpRequestId, startedBy],
  );
}

/** Sets a current help request to ended on `client`: `endedBy` ended its chat, now. */
export async function setEnded(client, helpRequestId, endedBy) {
  await client.query(
    `UPDATE help_requests SET status = 'ended', ended_by = $2, ended_at = now() WHERE help_request_id = $1`,
    [helpRequestId, endedBy],
  );
}

/**
 * Gives a help request's chat its next people_seq on `client`, so that
 * /list-chat-rooms hands the chat whole, with its ended help request, to
 * every wallet whose `since` is below it. help_requests has no trigger, so
 * /end-help-chat calls this itself. It is that transaction's one statement
 * on a chat table.
 */
export async function raiseHelpRoomPeopleSeq(client, helpRequestId) {
  await client.query(`UPDATE chat_rooms SET people_seq = nextval('chat_change_seq') WHERE help_request_id = $1`, [
    helpRequestId,
  ]);
}

// ---------------------------------------------------------------------------
// The timer
// ---------------------------------------------------------------------------

/**
 * The help chats that are old enough to be deleted: the chats whose help
 * request was ended more than `days` days ago, the longest ended first,
 * at most `limit`: each { chatRoomId, helpRequestId }, as Buffers. A day
 * is 24 hours here and in the chat list (listRoomsFor,
 * src/chat/chat.queries.js), whatever the database's time zone is. The
 * days are added to the moment of the end, here and there, and never
 * taken from now(): with the most days that the setting takes, a moment
 * that far before today is outside what PostgreSQL holds.
 */
export async function listHelpChatsToDelete(days, limit) {
  const { rows } = await pool.query(
    `SELECT r.chat_room_id, r.help_request_id
     FROM chat_rooms r
     JOIN help_requests h ON h.help_request_id = r.help_request_id
     WHERE h.status = 'ended' AND h.ended_at + make_interval(hours => $1::int * 24) < now()
     ORDER BY h.ended_at, r.chat_room_id
     LIMIT $2`,
    [days, limit],
  );
  return rows.map((row) => ({ chatRoomId: row.chat_room_id, helpRequestId: row.help_request_id }));
}

/**
 * Takes a help request whose chat is old enough to be deleted, by a lock
 * on its row until the transaction on `client` ends: true when this
 * transaction has it. False when the help request was not ended more than
 * `days` days ago, and when another masterpod's timer holds the row: that
 * one is not waited for.
 */
export async function takeEndedHelpRequest(client, helpRequestId, days) {
  const { rows } = await client.query(
    `SELECT 1 FROM help_requests
      WHERE help_request_id = $1 AND status = 'ended' AND ended_at + make_interval(hours => $2::int * 24) < now()
      FOR UPDATE SKIP LOCKED`,
    [helpRequestId, days],
  );
  return rows.length === 1;
}

/**
 * Deletes a help chat on `client`: the wrapped keys, the member rows, the
 * photos that were sent into it, the messages and the room's own row.
 * Returns true when the room's row was there. The caller has taken
 * lockChatRoomsForWrite before it. The member rows go before the room's
 * row, as they do when a member leaves, so two transactions that take
 * people out of the same chat hold its rows in the same order. The
 * photos go before the messages that they were sent with. No photo is
 * written into the chat meanwhile: /send-chat-photo holds the help
 * request's row as a share while it writes, and the caller holds that
 * row for an update.
 */
export async function deleteHelpChat(client, chatRoomId, helpRequestId) {
  await client.query('DELETE FROM chat_hpke WHERE chat_room_id = $1', [chatRoomId]);
  await client.query('DELETE FROM chat_room_members WHERE chat_room_id = $1', [chatRoomId]);
  await client.query('DELETE FROM chat_photos WHERE chat_room_id = $1', [chatRoomId]);
  await client.query('DELETE FROM chat_room_messages WHERE chat_room_id = $1', [chatRoomId]);
  const { rowCount } = await client.query('DELETE FROM chat_rooms WHERE chat_room_id = $1 AND help_request_id = $2', [
    chatRoomId,
    helpRequestId,
  ]);
  return rowCount === 1;
}

// ---------------------------------------------------------------------------
// A revoked moderator
// ---------------------------------------------------------------------------

/**
 * Takes `anopodId` out of every help chat on `client`, but for the chat
 * of a help request that it asked for itself: its help invites, and its
 * wrapped key and its member row in each such chat. Returns { invites,
 * chats }, how many of each it deleted. scripts/revoke.js calls it in the
 * transaction that ends a moderator's appointment, after the appointment
 * is ended. The deleted member rows give each chat its next people_seq
 * (the triggers of the chat change block), so the wallets of the people
 * in those chats are handed the new list of who is in them.
 */
export async function removeFromHelpChats(client, anopodId) {
  const invites = await client.query('DELETE FROM help_invites WHERE anopod_id = $1', [anopodId]);
  await lockChatRoomsForWrite(client);
  const others = `SELECT r.chat_room_id
                    FROM chat_rooms r
                    JOIN help_requests h ON h.help_request_id = r.help_request_id
                   WHERE h.anopod_id <> $1`;
  await client.query(`DELETE FROM chat_hpke WHERE anopod_id = $1 AND chat_room_id IN (${others})`, [anopodId]);
  const members = await client.query(`DELETE FROM chat_room_members WHERE anopod_id = $1 AND chat_room_id IN (${others})`, [
    anopodId,
  ]);
  return { invites: invites.rowCount, chats: members.rowCount };
}
