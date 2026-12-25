import { kickAlertSender } from '../alerts/alert-sender.js';
import { decodeHpkeKey } from '../chat/chat.service.js';
import { insertMember, insertRoom, isMember, raiseRoomPeopleSeq } from '../chat/chat.queries.js';
import { decodeBytes } from '../crypto/bytes.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { lockChatRoomsForWrite } from '../help/help.queries.js';
import { notifyEach } from '../notifications/notifications.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  ORDERS,
  cancelEvent as writeCancel,
  changeEvent,
  countListed,
  findEvent,
  findEventItem,
  findRoomKey,
  insertEvent,
  insertPushes,
  listEvents as listEventsQuery,
  lockCreator,
  membersBut,
  notBegun,
  onList,
} from './events.queries.js';

/**
 * Events (the events block of db/schema.sql says what an event is; the
 * plan is forclaude/events-plan-1.md). An event is a video call at a set
 * moment that every member can find and join. A pod with a finished
 * setup makes one, with a name, a description and a moment, and it
 * stands on the list of events until it is over. Each event has an
 * event room: a private chat room for the people who are coming, which
 * this server makes with the event. A pod gets into it with two
 * requests, and nobody approves it: /get-event-room-key hands its wallet
 * the room's key, and /join-event takes the copy of that key that the
 * wallet wrapped for its own pod and writes the pod into the room. For
 * that this server holds the key of every event room, which it holds
 * for no other chat: it can read what is written in an event room.
 *
 * Only an event's creator begins a video call in its event room
 * (/start-chat-call, src/calls/calls.service.js), and the event is over
 * when the end of that room's first video call is written. An event
 * that its creator never began is on the list until LATE_HOURS hours
 * after its moment (events.queries.js), and nothing is written for it.
 *
 * Leaving an event room is /leave-chat-room, and writing and reading in
 * it are the chat's own routes: an event room is a chat room. Its
 * picture is the event's picture (/set-chat-room-picture,
 * /get-chat-room-picture).
 *
 * Each function runs its route's checks in their order and returns
 * ok(status, body) or refuse(status, reason).
 */

const BAD_SHAPE = 'bad request shape';

/** An event's name is 1 to 100 characters, as a public room's, and its description 1 to 2000. */
const NAME_MAX_CHARS = 100;
const DESCRIPTION_MAX_CHARS = 2000;

/** A room key is 32 bytes. */
const ROOM_KEY_BYTES = 32;

/** A pod has at most this many events on the list at one time. */
const EVENT_LIMIT = 10;

/** A moment as a wallet sends it: the form of JavaScript's toISOString. A text of that form that names no real moment, such as the 31st of February, is none: read as a moment and written again, it has to be the same text. */
const MOMENT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Defaults and ceiling of the list. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** What a request about an event answers when the event is not there, is not the caller's, or is past the state that the request needs. */
const NOT_FOUND = 'event not found';
const NOT_YOURS = 'not your event';
const CANCELLED = 'event cancelled';
const BEGUN = 'event begun';
const OVER = 'event over';
const LIMIT_REACHED = 'event limit reached';

/** What a transaction of this file throws to end itself with nothing written, when the event changed under it. */
class Changed extends Error {}

/** A whole number from `value` within [min, max], `fallback` when absent; undefined when invalid. */
function integerOption(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** How many characters a text has; -1 for a value that is no text. */
function chars(value) {
  return typeof value === 'string' ? Array.from(value).length : -1;
}

/**
 * The name, the description and the moment of a body, checked: { name,
 * description, startsAt }, the moment a Date, or { refusal }. The moment
 * lies in the future by this server's clock.
 */
function eventFields(body) {
  if (typeof body.name !== 'string' || typeof body.description !== 'string' || typeof body.startsAt !== 'string') return { refusal: refuse(400, BAD_SHAPE) };
  const name = chars(body.name);
  if (name < 1 || name > NAME_MAX_CHARS) return { refusal: refuse(400, 'invalid name') };
  const description = chars(body.description);
  if (description < 1 || description > DESCRIPTION_MAX_CHARS) return { refusal: refuse(400, 'invalid description') };
  const moment = MOMENT_PATTERN.test(body.startsAt) ? Date.parse(body.startsAt) : NaN;
  if (Number.isNaN(moment) || new Date(moment).toISOString() !== body.startsAt) return { refusal: refuse(400, 'invalid startsAt') };
  if (moment <= Date.now()) return { refusal: refuse(400, 'startsAt is not in the future') };
  return { name: body.name, description: body.description, startsAt: new Date(moment) };
}

/** Why an event can no longer be changed or cancelled, as a refusal. */
function pastChange(event) {
  return refuse(409, event.cancelled ? CANCELLED : event.over ? OVER : BEGUN);
}

/**
 * POST /create-event. Body { name, description, startsAt, roomKey,
 * hpkeKey }. A pod with a finished setup makes an event: a name of 1 to
 * 100 characters, a description of 1 to 2000, and `startsAt`, a moment
 * in the future in the form of toISOString. `roomKey` is the key of the
 * event room itself, 32 bytes, which the caller's wallet has just made,
 * and `hpkeKey` is that key wrapped for the caller, as /create-chat-room
 * takes it.
 *
 * One transaction, under the creator's lock: the creator's events on
 * the list are counted, and at EVENT_LIMIT or more nothing is written
 * and the answer is 403 event limit reached. Then the event room is
 * written, a private room that names the event, with the caller as its
 * creator and its one member, and then the event with the room's key.
 * 201 with { eventId, chatRoomId }.
 */
export async function createEvent(anopod, body) {
  if (!isObject(body) || typeof body.roomKey !== 'string' || typeof body.hpkeKey !== 'string') return refuse(400, BAD_SHAPE);
  const fields = eventFields(body);
  if (fields.refusal) return fields.refusal;
  const roomKey = decodeBytes(body.roomKey, [ROOM_KEY_BYTES]);
  if (roomKey === null) return refuse(400, 'invalid roomKey');
  const hpkeKey = decodeHpkeKey(body.hpkeKey);
  if (hpkeKey === null) return refuse(400, 'invalid hpkeKey');

  const eventId = randomId();
  const chatRoomId = randomId();
  const written = await withTransaction(async (client) => {
    await lockCreator(client, anopod.anopodId);
    if ((await countListed(client, anopod.anopodId)) >= EVENT_LIMIT) return false;
    await insertRoom(client, { chatRoomId, creatorAnopodId: anopod.anopodId, type: 'private', name: null, eventId });
    await insertMember(client, chatRoomId, anopod.anopodId, hpkeKey);
    await insertEvent(client, { eventId, anopodId: anopod.anopodId, chatRoomId, roomKey, ...fields });
    return true;
  });
  if (!written) return refuse(403, LIMIT_REACHED);
  return ok(201, { eventId: toHex(eventId), chatRoomId: toHex(chatRoomId) });
}

/** The event that a body names, when the caller made it: { event } or { refusal }. */
async function ownEvent(anopod, body) {
  if (!isObject(body) || typeof body.eventId !== 'string') return { refusal: refuse(400, BAD_SHAPE) };
  const eventId = decodeId(body.eventId);
  const event = eventId === null ? null : await findEvent(eventId);
  if (event === null) return { refusal: refuse(404, NOT_FOUND) };
  if (!event.anopodId.equals(anopod.anopodId)) return { refusal: refuse(403, NOT_YOURS) };
  return { event };
}

/**
 * POST /update-event. Body { eventId, name, description, startsAt }. The
 * event's creator gives it another name, description and moment, all
 * three in every request, until the event has begun: 409 event
 * cancelled, 409 event begun while a video call runs in its room, 409
 * event over once the end of such a call is written. The new moment
 * lies in the future, so an event that was never begun and had left the
 * list comes back onto it: for such an event the creator's events on
 * the list are counted first, as in /create-event, and the answer is
 * 403 event limit reached at EVENT_LIMIT.
 *
 * When the moment is another one, every member of the event room but
 * the creator gets the notification eventMoved. The members are read
 * before the transaction. In it the notifications are written first,
 * then the room gets its next people_seq, so that /list-chat-rooms hands
 * the room whole, with the event as it is now, to the wallets of its
 * members, and the event's row is written last. 200 with { eventId,
 * moved }.
 */
export async function updateEvent(anopod, body) {
  const { event, refusal } = await ownEvent(anopod, body);
  if (refusal) return refusal;
  const fields = eventFields(body);
  if (fields.refusal) return fields.refusal;
  if (!notBegun(event)) return pastChange(event);
  const moved = fields.startsAt.getTime() !== event.startsAt.getTime();
  const members = moved ? await membersBut(event.chatRoomId, anopod.anopodId) : [];

  let outcome;
  try {
    outcome = await withTransaction(async (client) => {
      if (event.late) {
        await lockCreator(client, anopod.anopodId);
        if ((await countListed(client, anopod.anopodId, event.eventId)) >= EVENT_LIMIT) return 'full';
      }
      await notifyEach(client, members, 'eventMoved', event.eventId);
      await raiseRoomPeopleSeq(client, event.chatRoomId);
      if (!(await changeEvent(client, event.eventId, fields))) throw new Changed();
      return 'written';
    });
  } catch (err) {
    if (!(err instanceof Changed)) throw err;
    outcome = 'changed';
  }
  if (outcome === 'full') return refuse(403, LIMIT_REACHED);
  if (outcome === 'changed') return pastChange((await findEvent(event.eventId)) ?? event);
  return ok(200, { eventId: toHex(event.eventId), moved });
}

/**
 * POST /cancel-event. Body { eventId }. The event's creator cancels it,
 * until the event has begun: the refusals of /update-event. A cancelled
 * event is on the list no longer, nobody gets into its room any more,
 * and no video call is begun there; the room stays a chat room for the
 * people in it. Every member of the room but the creator gets the
 * notification eventCancelled. The transaction is /update-event's: the
 * notifications, the room's next people_seq, and the event's row last.
 * 200 with { eventId }.
 */
export async function cancelEvent(anopod, body) {
  const { event, refusal } = await ownEvent(anopod, body);
  if (refusal) return refusal;
  if (!notBegun(event)) return pastChange(event);
  const members = await membersBut(event.chatRoomId, anopod.anopodId);

  try {
    await withTransaction(async (client) => {
      await notifyEach(client, members, 'eventCancelled', event.eventId);
      await raiseRoomPeopleSeq(client, event.chatRoomId);
      if (!(await writeCancel(client, event.eventId))) throw new Changed();
    });
  } catch (err) {
    if (!(err instanceof Changed)) throw err;
    return pastChange((await findEvent(event.eventId)) ?? event);
  }
  return ok(200, { eventId: toHex(event.eventId) });
}

/**
 * POST /list-events. Body, all optional: { order, mine, limit, offset }.
 * The events that are on the list: not cancelled, not over, and with a
 * video call running or a moment that is less than LATE_HOURS hours
 * back. `order` is soonest (the default), newest or people: by the
 * moment, the next one first; by when the event was made, the newest
 * first; by how many pods are coming, the most first. In each of them
 * the events whose video call is running come first. `mine`, when true,
 * keeps the events that the caller made or is coming to. 200 with
 * { events }, each without its description (events.queries.js,
 * itemFromRow).
 */
export async function listEvents(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const order = body.order ?? 'soonest';
  if (!ORDERS.includes(order)) return refuse(400, 'invalid order');
  const mine = body.mine ?? false;
  if (typeof mine !== 'boolean') return refuse(400, 'invalid mine');
  const limit = integerOption(body.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const offset = integerOption(body.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === undefined) return refuse(400, 'invalid offset');

  return ok(200, { events: await listEventsQuery(anopod.anopodId, { order, mine, limit, offset }) });
}

/**
 * POST /get-event. Body { eventId }. One event with its description, for
 * every pod with a finished setup, also when the event is cancelled or
 * over: 200 with { event } (events.queries.js, findEventItem). 404 event
 * not found.
 */
export async function getEvent(anopod, body) {
  if (!isObject(body) || typeof body.eventId !== 'string') return refuse(400, BAD_SHAPE);
  const eventId = decodeId(body.eventId);
  const event = eventId === null ? null : await findEventItem(eventId, anopod.anopodId);
  if (event === null) return refuse(404, NOT_FOUND);
  return ok(200, { event });
}

/** The event that a body names, when a pod can still come to it: { event } or { refusal }. 404 event not found; 409 event cancelled; 409 event over for an event whose end is written, and for one that was never begun and is no longer on the list. */
async function openEvent(body) {
  if (!isObject(body) || typeof body.eventId !== 'string') return { refusal: refuse(400, BAD_SHAPE) };
  const eventId = decodeId(body.eventId);
  const event = eventId === null ? null : await findEvent(eventId);
  if (event === null) return { refusal: refuse(404, NOT_FOUND) };
  if (!onList(event)) return { refusal: refuse(409, event.cancelled ? CANCELLED : OVER) };
  return { event };
}

/**
 * POST /get-event-room-key. Body { eventId }. The key of the event room
 * itself, for every pod with a finished setup, while the event is on
 * the list: the wallet of a pod that wants to come wraps a copy of it
 * for its own pod and sends that copy with /join-event. 200 with
 * { eventId, chatRoomId, roomKey }, the key as hex. Nothing is written,
 * and nobody is told who asked.
 */
export async function getEventRoomKey(body) {
  const { event, refusal } = await openEvent(body);
  if (refusal) return refusal;
  const roomKey = await findRoomKey(event.eventId);
  return ok(200, { eventId: toHex(event.eventId), chatRoomId: toHex(event.chatRoomId), roomKey: toHex(roomKey) });
}

/**
 * POST /join-event. Body { eventId, hpkeKey }. A pod with a finished
 * setup comes to an event that is on the list: it is written into the
 * event room, with `hpkeKey`, the room's key wrapped for it by its own
 * wallet. This server does not open that copy, as it opens no wrapped
 * key: a copy that does not hold the room's key leaves its pod in a
 * room that it cannot read. 409 already a member, for the event's
 * creator too. The write takes the lock on chat_rooms first
 * (lockChatRoomsForWrite). 200 with { eventId, chatRoomId }.
 */
export async function joinEvent(anopod, body) {
  const { event, refusal } = await openEvent(body);
  if (refusal) return refusal;
  if (typeof body.hpkeKey !== 'string') return refuse(400, BAD_SHAPE);
  const hpkeKey = decodeHpkeKey(body.hpkeKey);
  if (hpkeKey === null) return refuse(400, 'invalid hpkeKey');
  if (await isMember(event.chatRoomId, anopod.anopodId)) return refuse(409, 'already a member');

  try {
    await withTransaction(async (client) => {
      await lockChatRoomsForWrite(client);
      await insertMember(client, event.chatRoomId, anopod.anopodId, hpkeKey);
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'already a member');
    throw err;
  }
  return ok(200, { eventId: toHex(event.eventId), chatRoomId: toHex(event.chatRoomId) });
}

/**
 * Tells the people of an event room that the event has begun, right
 * after the transaction that wrote the begin of a video call there
 * (/start-chat-call): every member of the room but the creator gets the
 * notification eventBegun, and each of their phones on the lists of the
 * security alerts gets a row of event_pushes, which the alert sender
 * sends. The members are read first, with no transaction; then one
 * transaction writes the notifications and after them the rows of the
 * phones, and reads no chat table. The sender is started once it has
 * committed. A failure here is logged in one line, with no id, and
 * changes nothing for the call that has begun: the wallets of the
 * room's members learn of it from /list-chat-rooms.
 */
export async function tellOfBegin(event) {
  try {
    const members = await membersBut(event.chatRoomId, event.anopodId);
    if (members.length === 0) return;
    const phones = await withTransaction(async (client) => {
      await notifyEach(client, members, 'eventBegun', event.eventId);
      return insertPushes(client, event.eventId, members);
    });
    if (phones > 0) kickAlertSender();
  } catch (err) {
    console.error(`events: the people of an event room were not told of its begin: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
  }
}
