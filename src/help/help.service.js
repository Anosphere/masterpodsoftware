import { listAppointedPods } from '../appointments/appointments.queries.js';
import { findChatPublicKeys, insertMember, insertRoom } from '../chat/chat.queries.js';
import { decodeHpkeKey } from '../chat/chat.service.js';
import { withTransaction } from '../db/transaction.js';
import { notify } from '../notifications/notifications.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  deleteHelpInvites,
  findHelpRequest,
  findOpenHelpRequest,
  helpChatOf,
  insertHelpInvites,
  insertHelpRequest,
  listOpenHelpRequests,
  lockChatRoomsForWrite,
  lockHelpRequest,
  lockModerator,
  lockModerators,
  podsWithSetup,
  raiseHelpRoomPeopleSeq,
  setCurrent,
  setEnded,
  takeHelpInvite,
} from './help.queries.js';

/**
 * The help requests: a member asks the moderators for help. A help
 * request is a row of help_requests and holds no word of the member's: it
 * is pending, then current, then ended. The moderators see the pending
 * and the current ones. One of them starts the help chat, a private chat
 * room with the member who asked, and every other moderator on the
 * moderator list gets a help invite to it, a row of help_invites, which
 * is what that moderator joins the chat with. A moderator ends the chat.
 * From then on nobody writes in it, and the timer of the help chats
 * deletes it HELP_CHAT_KEEP_DAYS days later (help.timer.js).
 *
 * The moderator list is every pod that holds a live appointment as a
 * moderator and has finished its setup.
 *
 * A help chat is a chat room like any other for its messages, which the
 * chat routes carry (src/chat/chat.service.js). Six of those routes know
 * a help chat: /send-message and /send-chat-photo are refused once the
 * help request is ended, /edit-message, /delete-message and
 * /invite-to-chat-room are refused in it, and /leave-chat-room is refused
 * while the help request is current.
 *
 * Each of the four requests here that write answers a repeat with the
 * result of the first. The same signed request is refused a second time
 * as a replay, so a repeat is a newly signed request, sent because the
 * answer to the first was lost on its way back.
 *
 * Each function runs its route's checks in order and returns
 * ok(status, body) or refuse(status, reason).
 */

const BAD_SHAPE = 'bad request shape';
const NOT_FOUND = 'help request not found';
const OWN = 'your own help request';
const NOT_STARTED = 'help chat not started';
const ALREADY_STARTED = 'help chat already started';
const ENDED = 'help chat ended';
const NOT_A_MODERATOR = 'not a moderator';

/** /list-help-requests hands out the oldest 20 pending and the oldest 20 current help requests unless the request names another number, 100 at the most. The wallet's Help requests page asks for up to the same 100 (HELP_LIST_MAX in its src/app/constants.ts): a larger number there would be answered 400 invalid limit. */
const LIST_DEFAULT_LIMIT = 20;
const LIST_MAX_LIMIT = 100;

/** The help request that a body names as `helpRequestId`: a Buffer, or null when the body does not name one. The body is an object: the session's check has seen to that. */
function helpRequestIdOf(body) {
  return typeof body.helpRequestId === 'string' ? decodeId(body.helpRequestId) : null;
}

/**
 * POST /request-help. Body {}. The caller asks the moderators for help.
 * Writes the caller's help request as pending, unless the caller has one
 * that is not ended, and answers with the caller's help request that is
 * not ended either way: 201 when it wrote the row, 200 when one was
 * there. So a second tap, and a request whose answer was lost, change
 * nothing. { helpRequest }, in the form of /get-help-request. The row is
 * read after the write, by a statement of its own: should the row that
 * was there be ended in that same moment, the answer holds no help
 * request, which is then true.
 */
export async function requestHelp(anopod) {
  const written = await insertHelpRequest(randomId(), anopod.anopodId);
  return ok(written ? 201 : 200, { helpRequest: await findOpenHelpRequest(anopod.anopodId) });
}

/**
 * POST /get-help-request. Body {}. The caller's own help request that is
 * not ended, or null: { helpRequest }. It is { helpRequestId, status,
 * askedAt, startedBy, startedAt, chatRoomId }: `status` is pending or
 * current, and for a current one `startedBy` is the moderator who started
 * the chat as { anopodId, username }, `startedAt` the moment, and
 * `chatRoomId` the chat; the three are null while it is pending.
 */
export async function getHelpRequest(anopod) {
  return ok(200, { helpRequest: await findOpenHelpRequest(anopod.anopodId) });
}

/**
 * POST /list-help-requests. Body { limit }, optional, 1 to 100, 20 when
 * it is not named. For a moderator: how many help requests are pending
 * and how many are current, and the oldest `limit` of each by the moment
 * of asking: { pending: { count, requests }, current: { count, requests } }.
 * A line names the member who asked; a current line also names the
 * moderator who started the chat, the chat, and whether the caller is in
 * the chat, has a help invite to it, or neither
 * (listOpenHelpRequests, help.queries.js).
 */
export async function listHelpRequests(anopod, body) {
  const limit = body.limit ?? LIST_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX_LIMIT) return refuse(400, 'invalid limit');
  return ok(200, await listOpenHelpRequests(anopod.anopodId, limit));
}

/**
 * POST /list-help-chat-keys. Body { helpRequestId }. For a moderator who
 * is about to start the chat of a help request: the chat public keys of
 * the member who asked, and of every pod on the moderator list but the
 * caller's own, so that the caller's wallet can wrap the new room key for
 * each of them: { member, moderators }, each pod as { anopodId,
 * chatPublicKey, chatPublicKeyPq } in hex. A member who is a moderator
 * too is the member, and not among the moderators. It reads only, and it
 * answers for a current help request as for a pending one: what the
 * caller may start is decided by /start-help-chat.
 */
export async function listHelpChatKeys(anopod, body) {
  const helpRequestId = helpRequestIdOf(body);
  if (helpRequestId === null) return refuse(400, BAD_SHAPE);
  const request = await findHelpRequest(helpRequestId);
  if (request === null) return refuse(404, NOT_FOUND);
  if (request.anopodId.equals(anopod.anopodId)) return refuse(403, OWN);
  if (request.status === 'ended') return refuse(409, ENDED);

  const listed = await listAppointedPods('moderator');
  const others = listed.map((pod) => pod.anopodId).filter((id) => !id.equals(anopod.anopodId) && !id.equals(request.anopodId));
  const keys = await findChatPublicKeys([request.anopodId, ...others]);
  const memberId = toHex(request.anopodId);
  return ok(200, {
    member: keys.find((key) => key.anopodId === memberId) ?? null,
    moderators: keys.filter((key) => key.anopodId !== memberId),
  });
}

/**
 * The `keys` of /start-help-chat as a Map from a pod's id in hex to the
 * room key wrapped for that pod, a Buffer; null when `keys` is not a list
 * of { anopodId, hpkeKey } that names each pod once.
 */
function wrappedKeys(keys) {
  if (!Array.isArray(keys)) return null;
  const wrapped = new Map();
  for (const entry of keys) {
    if (!isObject(entry) || typeof entry.anopodId !== 'string' || typeof entry.hpkeKey !== 'string') return null;
    const anopodId = decodeId(entry.anopodId);
    const hpkeKey = decodeHpkeKey(entry.hpkeKey);
    if (anopodId === null || hpkeKey === null || wrapped.has(toHex(anopodId))) return null;
    wrapped.set(toHex(anopodId), hpkeKey);
  }
  return wrapped;
}

/**
 * POST /start-help-chat. Body { helpRequestId, keys }, where `keys` holds
 * { anopodId, hpkeKey } for each person: the pod's id and the new room
 * key wrapped for that pod. A moderator starts the chat of a pending help
 * request. This server cannot open a wrapped key: it checks that there is
 * one for each person.
 *
 * One transaction, with the help request's row locked first. It checks
 * that the help request is pending and not the caller's own, that the
 * caller still holds its appointment, and that `keys` names exactly the
 * caller, the member who asked and every other pod on the moderator list
 * at that moment, each once: 409 moderator list changed otherwise, and
 * the caller's wallet asks /list-help-chat-keys again. Then it writes the
 * member's notification of the kind helpChatStarted, the chat's room, the
 * caller and the member into it, each with its wrapped key, a help invite
 * for every other moderator, and the help request as current. All of it
 * is written or none of it. The order of those statements is the order of
 * db/schema.sql (help.queries.js says why).
 *
 * 201 { helpRequestId, chatRoomId } for a new chat. 200 with the same
 * body, and nothing written, for a help request whose chat the caller
 * has started already: a repeat. Its `keys` wrap a room key that no chat
 * has, so the caller's wallet takes the chat's key from its chat list.
 * 409 help chat already started when another moderator started it.
 */
export async function startHelpChat(anopod, body) {
  const helpRequestId = helpRequestIdOf(body);
  const keys = helpRequestId === null ? null : wrappedKeys(body.keys);
  if (keys === null) return refuse(400, BAD_SHAPE);
  const caller = anopod.anopodId;

  const chatRoomId = randomId();
  const outcome = await withTransaction(async (client) => {
    const request = await lockHelpRequest(client, helpRequestId, 'update');
    if (request === null) return refuse(404, NOT_FOUND);
    if (request.anopodId.equals(caller)) return refuse(403, OWN);
    if (request.status === 'ended') return refuse(409, ENDED);
    if (request.status === 'current') return request.startedBy.equals(caller) ? 'again' : refuse(409, ALREADY_STARTED);

    const appointed = await lockModerators(client);
    if (!appointed.some((id) => id.equals(caller))) return refuse(403, NOT_A_MODERATOR);
    const moderators = await podsWithSetup(client, appointed);
    const others = moderators.filter((id) => !id.equals(caller) && !id.equals(request.anopodId));
    const people = [caller, request.anopodId, ...others];
    if (keys.size !== people.length || people.some((id) => !keys.has(toHex(id)))) {
      return refuse(409, 'moderator list changed');
    }

    await notify(client, request.anopodId, 'helpChatStarted', helpRequestId);
    await insertRoom(client, { chatRoomId, creatorAnopodId: caller, type: 'private', name: null, helpRequestId });
    await insertMember(client, chatRoomId, caller, keys.get(toHex(caller)));
    await insertMember(client, chatRoomId, request.anopodId, keys.get(toHex(request.anopodId)));
    await insertHelpInvites(client, helpRequestId, others.map((id) => ({ anopodId: id, hpkeKey: keys.get(toHex(id)) })));
    await setCurrent(client, helpRequestId, caller);
    return 'new';
  });
  if (outcome === 'new') return ok(201, { helpRequestId: toHex(helpRequestId), chatRoomId: toHex(chatRoomId) });
  if (outcome !== 'again') return outcome;
  const chat = await helpChatOf(helpRequestId, caller);
  return ok(200, { helpRequestId: toHex(helpRequestId), chatRoomId: toHex(chat.chatRoomId) });
}

/**
 * POST /join-help-chat. Body { helpRequestId }. A moderator who has a
 * help invite joins the chat of a current help request: the invite's row
 * is deleted, and the caller is written into the chat with the wrapped
 * key from that row. 200 { helpRequestId, chatRoomId }.
 *
 * A caller who is in the chat already is answered 200 and nothing is
 * written, also after the end: a repeat. Otherwise 409 help chat not
 * started for a pending help request, 409 help chat ended for an ended
 * one, and 404 no help invite for a moderator who has none: one who was
 * appointed, or finished the setup, after the chat was started, and one
 * whose appointment was revoked and given again.
 *
 * One transaction, with the help request's row locked first, as a share:
 * an end waits for it, so nobody joins a chat after its end. The caller's
 * appointment is read again inside it, with its row locked, so a revoke
 * of the caller comes wholly before or wholly after (lockModerator,
 * help.queries.js). Whether the caller is in the chat is read as the last
 * statement of a transaction that writes nothing.
 */
export async function joinHelpChat(anopod, body) {
  const helpRequestId = helpRequestIdOf(body);
  if (helpRequestId === null) return refuse(400, BAD_SHAPE);
  const caller = anopod.anopodId;

  return withTransaction(async (client) => {
    const joined = (chatRoomId) => ok(200, { helpRequestId: toHex(helpRequestId), chatRoomId: toHex(chatRoomId) });
    const request = await lockHelpRequest(client, helpRequestId, 'share');
    if (request === null) return refuse(404, NOT_FOUND);
    if (request.status === 'pending') return refuse(409, NOT_STARTED);
    if (request.status === 'ended') {
      const chat = await helpChatOf(helpRequestId, caller, client);
      return chat !== null && chat.member ? joined(chat.chatRoomId) : refuse(409, ENDED);
    }
    if (!(await lockModerator(client, caller))) return refuse(403, NOT_A_MODERATOR);
    const hpkeKey = await takeHelpInvite(client, helpRequestId, caller);
    if (hpkeKey === null) {
      const chat = await helpChatOf(helpRequestId, caller, client);
      return chat !== null && chat.member ? joined(chat.chatRoomId) : refuse(404, 'no help invite');
    }
    await lockChatRoomsForWrite(client);
    const chat = await helpChatOf(helpRequestId, caller, client);
    await insertMember(client, chat.chatRoomId, caller, hpkeKey);
    return joined(chat.chatRoomId);
  });
}

/**
 * POST /end-help-chat. Body { helpRequestId }. A moderator ends the chat
 * of a current help request, whether or not that moderator is in it: the
 * help request is ended, with who ended it and when, the help invites
 * that nobody used are deleted, and the chat's room gets its next
 * people_seq, by which /list-chat-rooms hands the chat anew to the wallet
 * of every person in it. From then on /send-message and /send-chat-photo
 * are refused in the chat, and the member who asked can ask again.
 * 200 { helpRequestId, status: 'ended' }.
 *
 * 200 with nothing written for a help request that is ended already: a
 * repeat, or a second moderator at the same moment. 403 your own help
 * request for the member who asked, and 409 help chat not started for a
 * pending help request, which has no chat.
 *
 * One transaction, with the help request's row locked first: a join, a
 * message and a photo wait for it, and it waits for them.
 */
export async function endHelpChat(anopod, body) {
  const helpRequestId = helpRequestIdOf(body);
  if (helpRequestId === null) return refuse(400, BAD_SHAPE);
  const caller = anopod.anopodId;

  return withTransaction(async (client) => {
    const request = await lockHelpRequest(client, helpRequestId, 'update');
    if (request === null) return refuse(404, NOT_FOUND);
    if (request.anopodId.equals(caller)) return refuse(403, OWN);
    if (request.status === 'pending') return refuse(409, NOT_STARTED);
    if (request.status === 'current') {
      await deleteHelpInvites(client, helpRequestId);
      await raiseHelpRoomPeopleSeq(client, helpRequestId);
      await setEnded(client, helpRequestId, caller);
    }
    return ok(200, { helpRequestId: toHex(helpRequestId), status: 'ended' });
  });
}
