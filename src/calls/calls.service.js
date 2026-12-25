import { findRoom, isMember, raiseRoomPeopleSeq } from '../chat/chat.queries.js';
import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
import { endEventOfRoom, findEvent } from '../events/events.queries.js';
import { tellOfBegin } from '../events/events.service.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { accessToken, callsAreOn, createRoom, deleteRoom, findRooms, removePerson, turnOffMicrophone } from './calls.livekit.js';
import { endCall, findCall, findRunningCall, insertCall, insertRemoval, isRemoved } from './calls.queries.js';

/**
 * Video calls in chat rooms. A call is one session of video chat: from
 * the moment a member of a chat starts it until the last person has left
 * it, or until the person who started it ends it for everybody. This
 * server decides who may join a call and writes one row for each
 * call (chat_room_calls: the chat, who started it, when it started and
 * when it ended). No picture and no sound passes through it: the wallets
 * send those to the media server, which runs LiveKit (calls.livekit.js).
 *
 * A call can be started in a private room that is about no listing and no
 * attestor case and is no help chat: a chat with one person, and a group
 * chat. Every member of such a chat can start a call, and every member
 * can join it. A chat has one running call at the most.
 *
 * An event room, which is the private room of an event (src/events/),
 * is such a chat with one rule more: only the event's creator starts a
 * call in it, which is how the event begins, and no call is started in
 * the room of a cancelled event. Every member of the room joins a call
 * that is running there. Right after the start is written, the room's
 * other members are told that the event has begun (tellOfBegin in
 * src/events/events.service.js), and the write of the end of the room's
 * first call writes that the event is over.
 *
 * A start and an end of a call each give the chat's room its next
 * people_seq, so /list-chat-rooms hands the room whole, with its `call`,
 * to the wallets of its members.
 *
 * This server learns that a call has ended by asking LiveKit, and never
 * from a wallet's word alone: the calls' timer asks (calls.timer.js), and
 * so does a join. A member is checked when they start or join a call and
 * not afterwards: one who leaves the chat during a call stays in that
 * call until they leave it.
 *
 * One person is in charge of a call: the person who started it, for as
 * long as that call runs (chat_room_calls.started_by). Only that person
 * can take a person out of the call, turn another person's microphone
 * off and end the call for everybody, each by a request of its own
 * below. A person who was taken out is kept out of that one call: this
 * server writes a row for them (chat_room_call_removals), refuses them
 * a start and a join while LiveKit has that call, and deletes the row
 * with the write of the call's end. Whether the person in charge is in
 * the call at that moment is not asked, and nothing is asked about the
 * person that a request names: the wallet shows the three things on the
 * call's screen alone, and for the other people there.
 */

const BAD_SHAPE = 'bad request shape';

/** What every route answers while calls are off, and when LiveKit gives no answer. */
const CALLS_OFF = 'calls are off';
const NO_ANSWER = 'media server unavailable';

/** What a start and a join answer a person who was taken out of the call that is running. */
const TAKEN_OUT = 'taken out of this call';

/** True for a room in which a call can be started: a private room about no listing and no attestor case that is no help chat. */
function hasCalls(room) {
  return room !== null && room.type === 'private' && room.listingId === null && room.caseId === null && room.helpRequestId === null;
}

/** What a wallet gets for a call that it may join: the call, the media server's address and the caller's access token. */
function entry(anopod, call) {
  return {
    callId: toHex(call.callId),
    startedBy: toHex(call.startedBy),
    startedAt: call.startedAt.toISOString(),
    url: env.calls.url,
    token: accessToken(call.callId, anopod.anopodId),
  };
}

/**
 * Writes the end of a call, and gives the call's chat its next
 * people_seq: true when this write ended the call, false when its end was
 * written before. The calls' timer, a join and the request that ends a
 * call for everybody write an end by it. The rows of the people who were
 * taken out of the call are deleted in the same transaction (endCall).
 * When the chat is an event room, the transaction's last statement
 * writes that the event is over, unless that is written already or the
 * event is cancelled (endEventOfRoom in src/events/events.queries.js):
 * it stands after the write to chat_rooms, so the transaction still
 * reads no table between chat_room_calls and chat_rooms.
 */
export async function writeEnd(callId) {
  return withTransaction(async (client) => {
    const chatRoomId = await endCall(client, callId);
    if (chatRoomId === null) return false;
    await raiseRoomPeopleSeq(client, chatRoomId);
    await endEventOfRoom(client, chatRoomId);
    return true;
  });
}

/**
 * The caller joins a running call, after the checks of the route. LiveKit
 * is asked about that one call. LiveKit gave no answer: 503. LiveKit no
 * longer has the call: its end is written, and 409 call ended. The
 * caller was taken out of that call: 403 taken out of this call. As many
 * people in it as it takes: 409 call full; the number is the one that
 * LiveKit last counted, which can be some seconds old, so LiveKit itself
 * can still refuse a person whom this answer lets in. Otherwise 200 with
 * the call and the caller's access token.
 */
async function join(anopod, call) {
  const rooms = await findRooms([call.callId]);
  if (rooms === null) return refuse(503, NO_ANSWER);
  const room = rooms.get(toHex(call.callId));
  if (room === undefined) {
    await writeEnd(call.callId);
    return refuse(409, 'call ended');
  }
  if (await isRemoved(call.callId, anopod.anopodId)) return refuse(403, TAKEN_OUT);
  if (room.maxPeople > 0 && room.people >= room.maxPeople) return refuse(409, 'call full');
  return ok(200, entry(anopod, call));
}

/**
 * POST /start-chat-call. Body { chatRoomId }. A member of a chat that has
 * calls starts a call in it. When a call is running in the chat already,
 * the request is a request to join that call, and the answer is
 * /join-chat-call's; only when LiveKit no longer has that call is its end
 * written and a new call started.
 *
 * A new call: its id is made here, 32 random bytes, and LiveKit is asked
 * to create it, for at most CALL_MAX_PEOPLE people. LiveKit gave no
 * answer: 503, and nothing is written. Then the call's row is written and
 * the chat gets its next people_seq, in one transaction. When another
 * member's start wrote a row for this chat in the same moment, the
 * caller joins that call; the call that LiveKit created for this request
 * stays empty, and LiveKit closes it by itself. 201 with { callId,
 * startedBy, startedAt, url, token }: the call, the media server's
 * address and the caller's access token.
 *
 * In an event room only the event's creator starts a new call: 403 only
 * the creator begins the event for every other member, who joins a call
 * that is running there as in every chat. 409 event cancelled in the
 * room of a cancelled event. This server does not look at the event's
 * moment: the creator begins when they begin. Once the new call's row
 * is written, the room's other members are told that the event has
 * begun, before the answer goes out (tellOfBegin).
 */
export async function startCall(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  const room = await findRoom(chatRoomId);
  if (!hasCalls(room)) return refuse(403, 'no calls in this chat');
  if (!callsAreOn()) return refuse(503, CALLS_OFF);

  const running = await findRunningCall(chatRoomId);
  if (running !== null) {
    const joined = await join(anopod, running);
    if (joined.ok || joined.reason !== 'call ended') return joined;
  }

  // An event room: only the event's creator begins, and not once the event is cancelled.
  const event = room.eventId === null ? null : await findEvent(room.eventId);
  if (event !== null) {
    if (!event.anopodId.equals(anopod.anopodId)) return refuse(403, 'only the creator begins the event');
    if (event.cancelled) return refuse(409, 'event cancelled');
  }

  const callId = randomId();
  if (!(await createRoom(callId, env.calls.maxPeople))) return refuse(503, NO_ANSWER);
  const startedAt = await withTransaction(async (client) => {
    const at = await insertCall(client, { callId, chatRoomId, startedBy: anopod.anopodId });
    if (at !== null) await raiseRoomPeopleSeq(client, chatRoomId);
    return at;
  });
  if (startedAt === null) {
    // Another member's start wrote this chat's row in the same moment.
    const first = await findRunningCall(chatRoomId);
    return first === null ? refuse(409, 'call ended') : join(anopod, first);
  }
  if (event !== null) await tellOfBegin(event);
  return ok(201, entry(anopod, { callId, startedBy: anopod.anopodId, startedAt }));
}

/**
 * POST /join-chat-call. Body { chatRoomId, callId }. A member of the chat
 * joins the call that is running in it. 404 call not found for an id that
 * names no call of that chat; 409 call ended for a call whose end is
 * written; then join's answers.
 */
export async function joinCall(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string' || typeof body.callId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const callId = decodeId(body.callId);
  if (callId === null) return refuse(400, 'invalid callId');
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  const call = await findCall(callId);
  if (call === null || !call.chatRoomId.equals(chatRoomId)) return refuse(404, 'call not found');
  if (call.endedAt !== null) return refuse(409, 'call ended');
  if (!callsAreOn()) return refuse(503, CALLS_OFF);

  return join(anopod, call);
}

/**
 * The checks that the three requests of the person in charge of a call
 * share, in their order. The body names the chat and the call, and with
 * `withPerson` a pod: 400 for a body that is not so. The caller is a
 * member of the chat: else 403 not a member. The call is a call of that
 * chat: else 404 call not found. Its end is not written: else 409 call
 * ended. The caller started it: else 403 not in charge of this call. The
 * pod that the body names is another one than the caller: else 400, in
 * `own`'s words. Calls are on: else 503 calls are off. Returns { call,
 * person }, the call's row and the named pod's id, a Buffer or null, or
 * { refusal }.
 */
async function inCharge(anopod, body, withPerson, own) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string' || typeof body.callId !== 'string' || (withPerson && typeof body.anopodId !== 'string')) return { refusal: refuse(400, BAD_SHAPE) };
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return { refusal: refuse(400, 'invalid chatRoomId') };
  const callId = decodeId(body.callId);
  if (callId === null) return { refusal: refuse(400, 'invalid callId') };
  const person = withPerson ? decodeId(body.anopodId) : null;
  if (withPerson && person === null) return { refusal: refuse(400, 'invalid anopodId') };
  if (!(await isMember(chatRoomId, anopod.anopodId))) return { refusal: refuse(403, 'not a member') };
  const call = await findCall(callId);
  if (call === null || !call.chatRoomId.equals(chatRoomId)) return { refusal: refuse(404, 'call not found') };
  if (call.endedAt !== null) return { refusal: refuse(409, 'call ended') };
  if (!call.startedBy.equals(anopod.anopodId)) return { refusal: refuse(403, 'not in charge of this call') };
  if (person !== null && person.equals(anopod.anopodId)) return { refusal: refuse(400, own) };
  if (!callsAreOn()) return { refusal: refuse(503, CALLS_OFF) };
  return { call, person };
}

/**
 * POST /remove-chat-call-person. Body { chatRoomId, callId, anopodId }.
 * The person in charge of a running call takes the pod `anopodId` out of
 * it, after inCharge's checks. One row is written for that pod and that
 * call, unless it has one: from then on /join-chat-call and
 * /start-chat-call refuse that pod while LiveKit has the call. The row
 * is written while the call's end is not, under a lock that the write of
 * the end waits for; an end that came first: 409 call ended. Then
 * LiveKit is asked to put the person out (RemoveParticipant), and the
 * person's wallet is told so by LiveKit. 200 with { callId, anopodId },
 * also when LiveKit says that the person is not in the call. LiveKit
 * gave no answer: 503, and the row stays: the person may still be in
 * the call, cannot join it again once out, and a second request puts
 * them out.
 */
export async function removeFromCall(anopod, body) {
  const { call, person, refusal } = await inCharge(anopod, body, true, 'cannot remove yourself');
  if (refusal) return refusal;
  const running = await withTransaction((client) => insertRemoval(client, call.callId, person));
  if (!running) return refuse(409, 'call ended');
  if (!(await removePerson(call.callId, person))) return refuse(503, NO_ANSWER);
  return ok(200, { callId: toHex(call.callId), anopodId: toHex(person) });
}

/**
 * POST /mute-chat-call-person. Body { chatRoomId, callId, anopodId }. The
 * person in charge of a running call turns off the microphone of the pod
 * `anopodId`, after inCharge's checks. LiveKit is asked what that person
 * sends and then to turn the microphone's sound off (turnOffMicrophone).
 * 200 with { callId, anopodId } once LiveKit's answer says that the
 * microphone is off; the person can turn it on again, and this server
 * cannot. The person is not in the call, or hands LiveKit no
 * microphone's sound: 409 not in the call. LiveKit gave no answer: 503.
 * Nothing is written.
 */
export async function muteInCall(anopod, body) {
  const { call, person, refusal } = await inCharge(anopod, body, true, 'cannot mute yourself');
  if (refusal) return refusal;
  const turned = await turnOffMicrophone(call.callId, person);
  if (turned === null) return refuse(503, NO_ANSWER);
  if (turned !== 'off') return refuse(409, 'not in the call');
  return ok(200, { callId: toHex(call.callId), anopodId: toHex(person) });
}

/**
 * POST /end-chat-call. Body { chatRoomId, callId }. The person in charge
 * of a running call ends it for everybody, after inCharge's checks.
 * LiveKit is asked to close the call (DeleteRoom): everybody in it is
 * put out, and each wallet is told that the call was deleted. Once
 * LiveKit has closed it, or says that it no longer has it, the call's
 * end is written as the timer writes one, and the chat gets its next
 * people_seq. 200 with { callId, endedAt }. LiveKit gave no answer: 503,
 * and nothing is written: the call may still be running.
 */
export async function endCallForAll(anopod, body) {
  const { call, refusal } = await inCharge(anopod, body, false, null);
  if (refusal) return refusal;
  if (!(await deleteRoom(call.callId))) return refuse(503, NO_ANSWER);
  await writeEnd(call.callId);
  const ended = await findCall(call.callId);
  return ok(200, { callId: toHex(call.callId), endedAt: ended.endedAt.toISOString() });
}
