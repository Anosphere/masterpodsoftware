import { findRoom, isMember, raiseRoomPeopleSeq } from '../chat/chat.queries.js';
import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { accessToken, callsAreOn, createRoom, findRooms } from './calls.livekit.js';
import { endCall, findCall, findRunningCall, insertCall } from './calls.queries.js';

/**
 * Video calls in chat rooms. A call is one session of video chat: from
 * the moment a member of a chat starts it until the last person has left
 * it. This server decides who may join a call and writes one row for each
 * call (chat_room_calls: the chat, who started it, when it started and
 * when it ended). No picture and no sound passes through it: the wallets
 * send those to the media server, which runs LiveKit (calls.livekit.js).
 *
 * A call can be started in a private room that is about no listing and no
 * attestor case and is no help chat: a chat with one person, and a group
 * chat. Every member of such a chat can start a call, and every member
 * can join it. A chat has one running call at the most.
 *
 * A start and an end of a call each give the chat's room its next
 * people_seq, so /list-chat-rooms hands the room whole, with its `call`,
 * to the wallets of its members.
 *
 * This server learns that a call has ended by asking LiveKit, and never
 * from a wallet: the calls' timer asks (calls.timer.js), and so does a
 * join. A member is checked when they start or join a call and not
 * afterwards: one who leaves the chat during a call stays in that call
 * until they leave it.
 */

const BAD_SHAPE = 'bad request shape';

/** What both routes answer while calls are off, and when LiveKit gives no answer. */
const CALLS_OFF = 'calls are off';
const NO_ANSWER = 'media server unavailable';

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
 * written before. The calls' timer and a join write an end by it.
 */
export async function writeEnd(callId) {
  return withTransaction(async (client) => {
    const chatRoomId = await endCall(client, callId);
    if (chatRoomId === null) return false;
    await raiseRoomPeopleSeq(client, chatRoomId);
    return true;
  });
}

/**
 * The caller joins a running call, after the checks of the route. LiveKit
 * is asked about that one call. LiveKit gave no answer: 503. LiveKit no
 * longer has the call: its end is written, and 409 call ended. As many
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
 */
export async function startCall(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  if (!hasCalls(await findRoom(chatRoomId))) return refuse(403, 'no calls in this chat');
  if (!callsAreOn()) return refuse(503, CALLS_OFF);

  const running = await findRunningCall(chatRoomId);
  if (running !== null) {
    const joined = await join(anopod, running);
    if (joined.ok || joined.reason !== 'call ended') return joined;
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
