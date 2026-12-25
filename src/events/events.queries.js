import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for events and event_pushes, the two tables of the events block of
 * db/schema.sql, which also says what an event is. Ids and keys are
 * Buffers, matching the BYTEA columns. Reads take an optional `db` (a
 * client inside a transaction; the pool by default); writes take the
 * transaction's client first.
 *
 * Where an event stands is read from its row and from chat_room_calls,
 * by the database's clock, and never written as a word: `cancelled` (its
 * creator cancelled it), `over` (the end of its room's first video call
 * is written), `running` (a video call is running in its room) and
 * `late` (its moment is LATE_HOURS hours back or more). An event is on
 * the list while it is not cancelled and not over and is running or not
 * late (onList).
 *
 * The block's head in db/schema.sql says in which order a transaction
 * here takes its tables, and why none of them reads anopods.
 */

/** For how many hours after its moment an event that its creator never began stays on the list. */
export const LATE_HOURS = 2;

/** For how many minutes the sender tries to tell a phone that an event has begun. */
export const PUSH_MINUTES = 10;

/**
 * The number that names this file's advisory locks among all advisory
 * locks of the database. src/sites/feedback.queries.js has 44,
 * src/site-payments/site-payments.queries.js has 45,
 * src/chat/chat.queries.js has 46, src/anotools/anotools.queries.js has 47
 * and src/anoshare/anoshare.queries.js has 48 and 49.
 */
const EVENT_LOCKS = 50;

/** True for an event `e` in whose room a video call is running. */
const RUNNING = 'EXISTS (SELECT 1 FROM chat_room_calls rc WHERE rc.chat_room_id = e.chat_room_id AND rc.ended_at IS NULL)';

/** True for an event `e` whose moment is LATE_HOURS hours back or more. */
const LATE = `e.starts_at <= now() - make_interval(hours => ${LATE_HOURS})`;

/** What a check reads of an event `e`: the row but its key, and where the event stands. */
const EVENT_COLUMNS = `e.event_id, e.anopod_id, e.chat_room_id, e.name, e.description, e.starts_at, e.created_at, e.cancelled_at, e.over_at,
            ${RUNNING} AS running, ${LATE} AS late`;

function eventFromRow(row) {
  return {
    eventId: row.event_id,
    anopodId: row.anopod_id,
    chatRoomId: row.chat_room_id,
    name: row.name,
    description: row.description,
    startsAt: row.starts_at,
    createdAt: row.created_at,
    cancelled: row.cancelled_at !== null,
    over: row.over_at !== null,
    running: row.running,
    late: row.late,
  };
}

/** True for an event that is on the list: not cancelled, not over, and running or not late. Such an event is open to whoever wants to come. */
export function onList(event) {
  return !event.cancelled && !event.over && (event.running || !event.late);
}

/** True for an event that its creator can still change and cancel: not cancelled, and never begun. */
export function notBegun(event) {
  return !event.cancelled && !event.over && !event.running;
}

/** The event with this id, as { eventId, anopodId, chatRoomId, name, description, startsAt, createdAt, cancelled, over, running, late }, or null. */
export async function findEvent(eventId, db = pool) {
  const { rows } = await db.query(`SELECT ${EVENT_COLUMNS} FROM events e WHERE e.event_id = $1`, [eventId]);
  return rows.length === 0 ? null : eventFromRow(rows[0]);
}

/** The event whose event room this room is, in findEvent's form, or null for a room that is no event room. */
export async function findEventOfRoom(chatRoomId, db = pool) {
  const { rows } = await db.query(`SELECT ${EVENT_COLUMNS} FROM events e WHERE e.chat_room_id = $1`, [chatRoomId]);
  return rows.length === 0 ? null : eventFromRow(rows[0]);
}

/** The key of the event's room, a Buffer, or null for an id that names no event. */
export async function findRoomKey(eventId, db = pool) {
  const { rows } = await db.query('SELECT room_key FROM events WHERE event_id = $1', [eventId]);
  return rows.length === 0 ? null : rows[0].room_key;
}

/**
 * Makes the writes of one creator's events come one after the other: an
 * advisory lock of PostgreSQL, named by the first four bytes of the pod's
 * id and held until the transaction ends. /create-event takes it before
 * it counts the creator's events, which makes the limit exact, and so
 * does /update-event for an event that it brings back onto the list. It
 * locks no row and no table, so no run of db/schema.sql waits for it.
 * Two pods whose ids begin with the same four bytes wait for each other,
 * which costs a moment and nothing else.
 */
export async function lockCreator(client, anopodId) {
  await client.query(`SELECT pg_advisory_xact_lock($1::int, ('x' || encode(substring($2::bytea from 1 for 4), 'hex'))::bit(32)::int)`, [EVENT_LOCKS, anopodId]);
}

/** How many events of this creator are on the list, on `client`, without the event `exceptEventId` when one is named. */
export async function countListed(client, anopodId, exceptEventId = null) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS count
     FROM events e
     WHERE e.anopod_id = $1 AND e.cancelled_at IS NULL AND e.over_at IS NULL AND (NOT ${LATE} OR ${RUNNING})
       AND ($2::bytea IS NULL OR e.event_id <> $2::bytea)`,
    [anopodId, exceptEventId],
  );
  return rows[0].count;
}

/** Writes an event on `client`: { eventId, anopodId, chatRoomId, roomKey, name, description, startsAt }, the moment a Date. */
export async function insertEvent(client, { eventId, anopodId, chatRoomId, roomKey, name, description, startsAt }) {
  await client.query(
    `INSERT INTO events (event_id, anopod_id, chat_room_id, room_key, name, description, starts_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [eventId, anopodId, chatRoomId, roomKey, name, description, startsAt],
  );
}

/**
 * Gives an event another name, description and moment on `client`, while
 * it is not cancelled and was never begun: true when the row was written,
 * false when the event was cancelled or begun meanwhile. It is the last
 * statement of its transaction (the block's head in db/schema.sql).
 */
export async function changeEvent(client, eventId, { name, description, startsAt }) {
  const { rowCount } = await client.query(
    `UPDATE events e SET name = $2, description = $3, starts_at = $4
     WHERE e.event_id = $1 AND e.cancelled_at IS NULL AND e.over_at IS NULL AND NOT ${RUNNING}`,
    [eventId, name, description, startsAt],
  );
  return rowCount === 1;
}

/** Writes on `client` that an event is cancelled, while it is not cancelled and was never begun: true when the row was written. The last statement of its transaction, as changeEvent is. */
export async function cancelEvent(client, eventId) {
  const { rowCount } = await client.query(
    `UPDATE events e SET cancelled_at = now()
     WHERE e.event_id = $1 AND e.cancelled_at IS NULL AND e.over_at IS NULL AND NOT ${RUNNING}`,
    [eventId],
  );
  return rowCount === 1;
}

/**
 * Writes on `client` that the event of this room is over, unless the room
 * is no event room, the event's end is written already, or the event is
 * cancelled. The write of a video call's end calls it as the last
 * statement of its transaction, after the room got its next people_seq
 * (writeEnd in src/calls/calls.service.js).
 */
export async function endEventOfRoom(client, chatRoomId) {
  await client.query('UPDATE events SET over_at = now() WHERE chat_room_id = $1 AND over_at IS NULL AND cancelled_at IS NULL', [chatRoomId]);
}

/** The members of a room but `exceptAnopodId`, as Buffers: the people of an event room who are told what its creator did. */
export async function membersBut(chatRoomId, exceptAnopodId, db = pool) {
  const { rows } = await db.query('SELECT anopod_id FROM chat_room_members WHERE chat_room_id = $1 AND anopod_id <> $2 ORDER BY anopod_id', [chatRoomId, exceptAnopodId]);
  return rows.map((row) => row.anopod_id);
}

/**
 * What an entry of the list and the page of an event hand out of an event
 * `e`, joined with its room's picture `rp` and its room's running call
 * `c`; $1 is the caller. The creator's username is not among them: it is
 * read by a statement of its own (usernamesOf), so that no statement
 * here reads anopods together with a chat table. A run of db/schema.sql
 * locks chat_room_members whole before it locks anopods whole, and a
 * statement that held anopods while it waited for chat_room_members
 * would wait with that run in a ring.
 */
const ITEM_COLUMNS = `e.event_id, e.chat_room_id, e.name, e.starts_at, e.created_at, e.anopod_id,
            rp.updated_at AS picture_at, (c.call_id IS NOT NULL) AS running,
            (SELECT count(*)::int FROM chat_room_members m WHERE m.chat_room_id = e.chat_room_id AND m.anopod_id <> e.anopod_id) AS coming,
            EXISTS (SELECT 1 FROM chat_room_members m WHERE m.chat_room_id = e.chat_room_id AND m.anopod_id = $1) AS member`;

const ITEM_JOINS = `LEFT JOIN chat_room_pictures rp ON rp.chat_room_id = e.chat_room_id
     LEFT JOIN chat_room_calls c ON c.chat_room_id = e.chat_room_id AND c.ended_at IS NULL`;

/** The usernames of the pods `anopodIds`, as a Map from a pod's id in hex to its username. */
async function usernamesOf(anopodIds) {
  if (anopodIds.length === 0) return new Map();
  const { rows } = await pool.query('SELECT anopod_id, username FROM anopods WHERE anopod_id = ANY($1::bytea[])', [anopodIds]);
  return new Map(rows.map((row) => [toHex(row.anopod_id), row.username]));
}

/**
 * An event as a wallet gets it: { eventId, chatRoomId, name, startsAt,
 * createdAt, creator: { anopodId, username }, coming, pictureAt, running,
 * yours, youAreComing }. `coming` is how many pods are in the event room
 * without its creator; `pictureAt` is when the room's picture was last
 * set, null for an event without one; `running` says that a video call
 * is running in the room; `yours` that the caller made the event, and
 * `youAreComing` that the caller is in the room and did not make it.
 * `usernames` is usernamesOf's Map, which holds the creator's.
 */
function itemFromRow(row, callerId, usernames) {
  const yours = row.anopod_id.equals(callerId);
  const creator = toHex(row.anopod_id);
  return {
    eventId: toHex(row.event_id),
    chatRoomId: toHex(row.chat_room_id),
    name: row.name,
    startsAt: row.starts_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    creator: { anopodId: creator, username: usernames.get(creator) ?? '' },
    coming: row.coming,
    pictureAt: row.picture_at === null ? null : row.picture_at.toISOString(),
    running: row.running,
    yours,
    youAreComing: row.member && !yours,
  };
}

/** The orders of the list: what each sorts by, after the events whose video call is running. */
const ORDER_BY = Object.freeze({
  soonest: 'e.starts_at',
  newest: 'e.created_at DESC',
  people: 'coming DESC, e.starts_at',
});
export const ORDERS = Object.freeze(Object.keys(ORDER_BY));

/**
 * The events that are on the list, for the caller `callerId`, each in
 * itemFromRow's form: at most `limit` of them from the `offset`-th on, in
 * the order `order`, one of ORDERS, with the events whose video call is
 * running first in every order. With `mine`, only the events that the
 * caller made or is coming to.
 *
 * The events on the list are read in two parts, each through an index:
 * the ones whose moment is less than LATE_HOURS hours back, by the
 * events' own moments, and the ones in whose room a video call is
 * running, by the running calls. So an event that was never begun and
 * whose moment is long past is not read at all. The creators' usernames
 * are read after it, by a second statement.
 */
export async function listEvents(callerId, { order, mine, limit, offset }) {
  const { rows } = await pool.query(
    `WITH listed AS (
       SELECT e.event_id FROM events e
        WHERE e.starts_at > now() - make_interval(hours => ${LATE_HOURS}) AND e.cancelled_at IS NULL AND e.over_at IS NULL
       UNION
       SELECT e.event_id FROM chat_room_calls rc JOIN events e ON e.chat_room_id = rc.chat_room_id
        WHERE rc.ended_at IS NULL AND e.cancelled_at IS NULL AND e.over_at IS NULL
     )
     SELECT ${ITEM_COLUMNS}
     FROM listed l
     JOIN events e ON e.event_id = l.event_id
     ${ITEM_JOINS}
     WHERE NOT $2::boolean OR e.anopod_id = $1
        OR EXISTS (SELECT 1 FROM chat_room_members mine WHERE mine.chat_room_id = e.chat_room_id AND mine.anopod_id = $1)
     ORDER BY (c.call_id IS NOT NULL) DESC, ${ORDER_BY[order]}, e.event_id
     LIMIT $3 OFFSET $4`,
    [callerId, mine, limit, offset],
  );
  const usernames = await usernamesOf(rows.map((row) => row.anopod_id));
  return rows.map((row) => itemFromRow(row, callerId, usernames));
}

/**
 * One event for the caller `callerId`, as its page shows it: itemFromRow's
 * fields and four more, `description`, `cancelled` and `over`, which say
 * that its creator cancelled it and that its end is written, and `open`,
 * which says that it is on the list, so that a pod can still come. Null
 * for an id that names no event.
 */
export async function findEventItem(eventId, callerId) {
  const { rows } = await pool.query(
    `SELECT ${ITEM_COLUMNS}, e.description, e.cancelled_at, e.over_at, ${LATE} AS late
     FROM events e
     ${ITEM_JOINS}
     WHERE e.event_id = $2`,
    [callerId, eventId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const cancelled = row.cancelled_at !== null;
  const over = row.over_at !== null;
  return { ...itemFromRow(row, callerId, await usernamesOf([row.anopod_id])), description: row.description, cancelled, over, open: !cancelled && !over && (row.running || !row.late) };
}

// ---------------------------------------------------------------------------
// The phones that are told that an event has begun
// ---------------------------------------------------------------------------

/**
 * Writes on `client` one row of event_pushes for each phone of the pods
 * `anopodIds` that is on their lists of the security alerts and is not
 * being taken off, and returns how many rows it wrote. The transaction
 * has written its notifications before it and reads no chat table.
 */
export async function insertPushes(client, eventId, anopodIds) {
  const { rowCount } = await client.query(
    `INSERT INTO event_pushes (push_id, event_id, anopod_id, phone_id)
     SELECT uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), $1, p.anopod_id, p.phone_id
     FROM alert_phones p
     WHERE p.anopod_id = ANY($2::bytea[]) AND p.removes_at IS NULL`,
    [eventId, anopodIds],
  );
  return rowCount;
}

/** Deletes the rows of event_pushes that are PUSH_MINUTES minutes old or older, and returns how many went. */
export async function dropOldPushes(db = pool) {
  const { rowCount } = await db.query(`DELETE FROM event_pushes WHERE created_at <= now() - make_interval(mins => ${PUSH_MINUTES})`);
  return rowCount;
}

/**
 * Takes up to `limit` rows of event_pushes on `client`, the oldest first,
 * and holds them for the rest of the transaction; rows that another
 * server holds are skipped, and so are the rows `tried`, which this run
 * of the sender has tried already. Each as { pushId, eventId, anopodId,
 * phoneId, name, secondsLeft }: `name` is the event's name, null when
 * the event's row is not there, and `secondsLeft` how many whole seconds
 * are left of the row's PUSH_MINUTES minutes.
 */
export async function claimPushes(client, limit, tried) {
  const { rows } = await client.query(
    `SELECT p.push_id, p.event_id, p.anopod_id, p.phone_id, e.name,
            GREATEST(floor(extract(epoch FROM p.created_at + make_interval(mins => ${PUSH_MINUTES}) - now())), 0)::int AS seconds_left
     FROM event_pushes p
     LEFT JOIN events e ON e.event_id = p.event_id
     WHERE NOT (p.push_id = ANY($2::bytea[]))
     ORDER BY p.created_at, p.push_id
     LIMIT $1
     FOR UPDATE OF p SKIP LOCKED`,
    [limit, tried],
  );
  return rows.map((row) => ({ pushId: row.push_id, eventId: row.event_id, anopodId: row.anopod_id, phoneId: row.phone_id, name: row.name, secondsLeft: row.seconds_left }));
}

/** Deletes one row of event_pushes on `client`: it was sent, or it cannot be. */
export async function deletePush(client, pushId) {
  await client.query('DELETE FROM event_pushes WHERE push_id = $1', [pushId]);
}
