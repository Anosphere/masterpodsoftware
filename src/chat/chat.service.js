import { findById } from '../anopods/anopods.queries.js';
import { addChatDay, addPoints, removePoints } from '../anoscore/anoscore.queries.js';
import { REVIEW_STATUSES, findById as findTrade } from '../attesting/assisted-trades.queries.js';
import { findById as findDispute } from '../attesting/escrow-disputes.queries.js';
import { isAttestorPod } from '../auth/require-attestor.js';
import { findCase as findBreakGlassCase } from '../break-glass/break-glass.queries.js';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { findEvent, notBegun, onList } from '../events/events.queries.js';
import { findHelpRequest, lockChatRoomsForWrite, lockHelpRequest } from '../help/help.queries.js';
import { findListing, findListingByRoom } from '../marketplace/listings.queries.js';
import { notify } from '../notifications/notifications.queries.js';
import { scanPicture, scannerIsOn } from '../pictures/scanner.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { decodeBase64, decodeImage, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { chatVideoSettings } from '../videos/videos.service.js';
import { deletePhotoOfMessage } from './chat-photos.queries.js';
import {
  countRoomTrades,
  deleteInvite,
  deleteJoinRequest,
  deleteMember,
  findChatPublicKeys,
  findInvite,
  findJoinRequest,
  findRoom,
  findRoomPicture,
  findTradeRoom,
  insertInvite,
  insertJoinRequest,
  insertMember,
  insertMessage,
  insertMessageChange,
  insertRoom,
  insertRoomTrade,
  inviteOpen,
  isMember,
  joinRequestOpen,
  listChangeNumbersFor,
  listInvitesFor,
  listJoinRequestsForCreator,
  listMessages,
  listMessagesBefore,
  listNewestMessagesFor,
  listPublicRooms as listPublicRoomsQuery,
  listRoomsFor,
  listSeenSince,
  lockMessage,
  lockRoomTrades,
  messageDeleted,
  raiseRoomPeopleSeq,
  raiseSeenPosition,
  roomAboutListingBy,
  roomForMessage,
  upsertRoomPicture,
} from './chat.queries.js';

/**
 * The chat feature: rooms, invites, join requests, membership, messages,
 * a person's edits and deletes of their own messages (since 2026-11-24),
 * how far each member has read (the seen positions, since 2026-11-19), the
 * picture of a public room (since 2026-11-22), the chat public keys, and
 * which escrow trade belongs to which marketplace chat. A marketplace
 * chat, which is a private room about a listing, has two rules that no
 * other room has: nobody who is in it can leave it (leave), and once its
 * listing is closed it takes no new message (sendMessage). Both are there
 * so that such a chat can be read as evidence in a dispute. A help chat,
 * which is the private room of a help request (src/help/help.service.js),
 * has rules of its own in five routes here: nobody is invited into it
 * (invite), no message of it is edited or deleted (changeMessage), nobody
 * leaves it while its help request is current (leave), and it takes no
 * message once its help request is ended (sendMessage).
 * An event room, which is the private room of an event
 * (src/events/events.service.js), has rules of its own in four routes
 * here: nobody is invited into it (invite), its creator leaves it only
 * once the event is over or cancelled (leave), and it has a picture,
 * which is the event's and which its creator sets until the event has
 * begun (setRoomPicture, getRoomPicture). Its members are written by
 * /create-event and /join-event.
 * A video that a member sends into a chat is no part of this file:
 * src/videos/ takes it and keeps it. The message that names the video is
 * a message like every other here, ciphertext that this server does
 * not read: so /delete-message deletes the message and not the video, and
 * the sender's wallet sends /delete-video beside it.
 * A photo that a member sends into a chat is written by
 * chat-photos.service.js, together with its message, and this server
 * knows which message a photo was sent with: so /delete-message deletes
 * the photo's row too (changeMessage), and a photo can be deleted
 * exactly where a message can.
 * The server never opens a wrapped room key or a message; it checks who
 * may do what and stores bytes. Each function runs its route's checks in
 * the spec's order (section 5) and returns ok(status, body) or
 * refuse(status, reason).
 */

const BAD_SHAPE = 'bad request shape';

/** A room name is 1 to 100 characters. */
const NAME_MAX_CHARS = 100;

/** A wrapped room key is 1661 bytes (spec section 7); the column takes up to 4096. */
const hpkeKeyLength = (n) => n >= 1 && n <= 4096;

/** A message is at most 65536 bytes of ciphertext. */
const MESSAGE_MAX_BYTES = 65536;

/** A message can be edited until this many minutes after it was sent (2026-11-24, spec section 31). A delete has no such limit. */
const EDIT_MINUTES = 15;

/** What /edit-message and /delete-message answer in a room where they are off (spec section 31). */
const EDITS_OFF = 'editing and deleting are off in this chat';

/** A marketplace chat holds at most this many trades. A chat's card starts one trade at a time and none after a trade that was released, so only a chat whose trades keep being cancelled, or whose transfers keep failing, comes near it. */
const ROOM_TRADES_MAX = 20;

/** Defaults and ceilings of the paged lists. */
const PUBLIC_ROOMS_DEFAULT_LIMIT = 50;
const PUBLIC_ROOMS_MAX_LIMIT = 200;
const MESSAGES_DEFAULT_LIMIT = 100;
const MESSAGES_MAX_LIMIT = 200;

/** /get-chat-public-keys takes 1 to 50 ids. */
const MAX_KEY_LOOKUPS = 50;

/** A room's picture is at most this many pixels wide and high and at most this many bytes (2026-11-22, spec section 27). The wallet sends the middle of a picture as a square of at most 320, about 30,000 bytes. */
const PICTURE_MAX_SIDE = 320;
const PICTURE_MAX_BYTES = 100_000;

/** Decodes a wrapped room key from hex or base64; null when it is not one. /start-help-chat decodes its keys with it too. */
export function decodeHpkeKey(value) {
  return decodeBytes(value, hpkeKeyLength);
}

/** A whole number from `value` within [min, max], `fallback` when absent; undefined when invalid. */
function integerOption(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/**
 * The search word of /list-public-chat-rooms (2026-11-22, spec section
 * 26): a string of at most NAME_MAX_CHARS characters, with the spaces
 * around it taken off. Null when it is absent or empty, which means no
 * search; undefined when it is not a string or too long.
 */
function searchOption(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (Array.from(text).length > NAME_MAX_CHARS) return undefined;
  return text === '' ? null : text;
}

/**
 * The attestor case with this id (a 32-byte Buffer), as { kind, status,
 * parties }, or null: assisted_trades first, then escrow_disputes, then
 * break_glass_cases (a case id names one row in one table). `kind` is what
 * chat_rooms.case_kind takes, 'trade', 'dispute' or 'recovery'; `parties`
 * are the pods the case is about: the sender's pod of a trade, the seller's
 * and the buyer's of a dispute, the recovered pod of a break-glass case.
 */
async function caseOf(caseId) {
  const trade = await findTrade(caseId);
  if (trade !== null) return { kind: 'trade', status: trade.status, parties: [trade.anopodId] };
  const dispute = await findDispute(caseId);
  if (dispute !== null) return { kind: 'dispute', status: dispute.status, parties: [dispute.anopodId, dispute.anopodIdTo] };
  const recovery = await findBreakGlassCase(caseId);
  if (recovery !== null) return { kind: 'recovery', status: recovery.status, parties: [recovery.anopodId] };
  return null;
}

/**
 * POST /create-chat-room. Body { type, name, hpkeKey, listingId, caseId },
 * the listingId optional (2026-11-06): the listing a private room is about,
 * checked after everything else; the caseId optional (2026-11-11): the
 * attestor case a private room is about, a case chat, checked after the
 * listingId. Only an appointed attestor makes one, while the case is open
 * or in review.
 */
export async function createRoom(anopod, body) {
  if (!isObject(body) || typeof body.type !== 'string' || typeof body.hpkeKey !== 'string') {
    return refuse(400, BAD_SHAPE);
  }
  const { type, name } = body;
  if (type !== 'private' && type !== 'public') return refuse(400, 'type must be private or public');
  if (type === 'public') {
    const chars = typeof name === 'string' ? Array.from(name).length : 0;
    if (chars < 1 || chars > NAME_MAX_CHARS) return refuse(400, 'invalid name');
  } else if (name !== undefined && name !== null) {
    return refuse(400, 'private rooms have no name');
  }
  const hpkeKey = decodeHpkeKey(body.hpkeKey);
  if (hpkeKey === null) return refuse(400, 'invalid hpkeKey');
  let listingId = null;
  if (body.listingId !== undefined && body.listingId !== null) {
    if (typeof body.listingId !== 'string') return refuse(400, BAD_SHAPE);
    if (type === 'public') return refuse(400, 'public rooms have no listing');
    listingId = decodeId(body.listingId);
    const listing = listingId === null ? null : await findListing(listingId);
    if (listing === null) return refuse(404, 'listing not found');
    if (listing.status !== 'open') return refuse(409, 'listing closed');
    if (listing.anopodId.equals(anopod.anopodId)) return refuse(400, 'your own listing');
    if ((await roomAboutListingBy(listingId, anopod.anopodId)) !== null) return refuse(409, 'room already open');
  }
  let caseId = null;
  let caseKind = null;
  if (body.caseId !== undefined && body.caseId !== null) {
    if (typeof body.caseId !== 'string') return refuse(400, BAD_SHAPE);
    if (type === 'public') return refuse(400, 'public rooms have no case');
    if (listingId !== null) return refuse(400, 'a room is about a listing or a case');
    if (!(await isAttestorPod(anopod.anopodId))) return refuse(403, 'not an attestor');
    caseId = decodeId(body.caseId);
    const found = caseId === null ? null : await caseOf(caseId);
    if (found === null) return refuse(404, 'unknown case');
    if (!REVIEW_STATUSES.includes(found.status)) return refuse(409, 'case closed');
    caseKind = found.kind;
  }

  const chatRoomId = randomId();
  await withTransaction(async (client) => {
    await insertRoom(client, {
      chatRoomId,
      creatorAnopodId: anopod.anopodId,
      type,
      name: type === 'public' ? name : null,
      listingId,
      caseId,
      caseKind,
    });
    await insertMember(client, chatRoomId, anopod.anopodId, hpkeKey);
  });
  return ok(201, { chatRoomId: toHex(chatRoomId) });
}

/**
 * POST /invite-to-chat-room. Body { chatRoomId, anopodIdTo, hpkeKey }. The
 * room's creator invites. Since 2026-11-11 a member of a listing chat (a
 * private room with a listing_id) who did not start it may invite too, an
 * appointed attestor and nobody else; and a case chat (a room with a
 * case_id) takes only a person on its case or an appointed attestor. A
 * help chat takes no invite from anybody: 403 a help chat takes no
 * invite. The only ways into one are /start-help-chat and
 * /join-help-chat. An event room takes none either: 403 an event room
 * takes no invite. The only ways into one are /create-event and
 * /join-event.
 */
export async function invite(anopod, body) {
  if (
    !isObject(body) ||
    typeof body.chatRoomId !== 'string' ||
    typeof body.anopodIdTo !== 'string' ||
    typeof body.hpkeKey !== 'string'
  ) {
    return refuse(400, BAD_SHAPE);
  }
  const chatRoomId = decodeId(body.chatRoomId);
  const room = chatRoomId === null ? null : await findRoom(chatRoomId);
  const anopodIdTo = decodeId(body.anopodIdTo);
  if (room === null) return refuse(403, 'only the creator invites');
  if (room.helpRequestId !== null) return refuse(403, 'a help chat takes no invite');
  if (room.eventId !== null) return refuse(403, 'an event room takes no invite');
  if (!room.creatorAnopodId.equals(anopod.anopodId)) {
    // Not the creator: a member of a listing chat, bringing an attestor in.
    const bringsAttestor =
      room.type === 'private' &&
      room.listingId !== null &&
      anopodIdTo !== null &&
      (await isMember(chatRoomId, anopod.anopodId)) &&
      (await isAttestorPod(anopodIdTo));
    if (!bringsAttestor) return refuse(403, 'only the creator invites');
  }
  if (room.type === 'marketplace') return refuse(400, 'marketplace rooms take join requests');
  if (anopodIdTo === null) return refuse(400, 'invalid anopodIdTo');
  if (room.caseId !== null) {
    // A case chat: a person on the room's case, or an attestor. A closed case does not stop an invite.
    const roomCase = await caseOf(room.caseId);
    const party = roomCase !== null && roomCase.parties.some((pod) => pod.equals(anopodIdTo));
    if (!party && !(await isAttestorPod(anopodIdTo))) return refuse(403, 'not a party to the case');
  }
  const target = await findById(anopodIdTo);
  if (target === null || !target.setupComplete) return refuse(409, 'invitee has no chat key');
  if (await isMember(chatRoomId, anopodIdTo)) return refuse(409, 'already a member');
  if (await inviteOpen(chatRoomId, anopodIdTo)) return refuse(409, 'invite already open');
  const hpkeKey = decodeHpkeKey(body.hpkeKey);
  if (hpkeKey === null) return refuse(400, 'invalid hpkeKey');

  const inviteId = randomId();
  try {
    await withTransaction(async (client) => {
      await insertInvite(client, { inviteId, chatRoomId, anopodIdFrom: anopod.anopodId, anopodIdTo, hpkeKey });
      await notify(client, anopodIdTo, 'chatInvite', inviteId);
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'invite already open');
    throw err;
  }
  return ok(201, { inviteId: toHex(inviteId) });
}

/** The invite named in `body`, checked to exist and to be addressed to the caller: { invite } or { result }. */
async function ownInvite(anopod, body) {
  if (!isObject(body) || typeof body.inviteId !== 'string') return { result: refuse(400, BAD_SHAPE) };
  const inviteId = decodeId(body.inviteId);
  const found = inviteId === null ? null : await findInvite(inviteId);
  if (found === null || !found.anopodIdTo.equals(anopod.anopodId)) return { result: refuse(404, 'invite not found') };
  return { invite: found };
}

/** POST /accept-invite. Body { inviteId }. The wrapped key moves from the invite into chat_hpke. */
export async function acceptInvite(anopod, body) {
  const { invite: found, result } = await ownInvite(anopod, body);
  if (result) return result;

  try {
    await withTransaction(async (client) => {
      await insertMember(client, found.chatRoomId, anopod.anopodId, found.hpkeKey);
      await deleteInvite(client, found.inviteId);
      await notify(client, found.anopodIdFrom, 'inviteAccepted', found.chatRoomId);
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'already a member');
    throw err;
  }
  return ok(200, { chatRoomId: toHex(found.chatRoomId) });
}

/** POST /decline-invite. Body { inviteId }. */
export async function declineInvite(anopod, body) {
  const { invite: found, result } = await ownInvite(anopod, body);
  if (result) return result;

  await withTransaction(async (client) => {
    await deleteInvite(client, found.inviteId);
    await notify(client, found.anopodIdFrom, 'inviteDeclined', found.chatRoomId);
  });
  return ok(200, { chatRoomId: toHex(found.chatRoomId) });
}

/**
 * POST /request-to-join. Body { chatRoomId }. Public and marketplace rooms
 * only; a marketplace room takes requests while its listing is open.
 */
export async function requestToJoin(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  const room = chatRoomId === null ? null : await findRoom(chatRoomId);
  if (room === null) return refuse(404, 'room not found');
  if (room.type === 'private') return refuse(403, 'room is private');
  if (room.type === 'marketplace') {
    const listing = await findListingByRoom(chatRoomId);
    if (listing === null || listing.status !== 'open') return refuse(409, 'listing closed');
  }
  if (await isMember(chatRoomId, anopod.anopodId)) return refuse(409, 'already a member');
  if (await joinRequestOpen(chatRoomId, anopod.anopodId)) return refuse(409, 'request already open');

  const joinRequestId = randomId();
  try {
    await withTransaction(async (client) => {
      await insertJoinRequest(client, { joinRequestId, chatRoomId, anopodId: anopod.anopodId });
      await notify(client, room.creatorAnopodId, 'joinRequest', joinRequestId);
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'request already open');
    throw err;
  }
  return ok(201, { joinRequestId: toHex(joinRequestId) });
}

/**
 * The join request named in `body`, checked to exist and to be on a room the
 * caller created: { request, room }, the room in findRoom's form, or
 * { result }.
 */
async function ownJoinRequest(anopod, body) {
  if (!isObject(body) || typeof body.joinRequestId !== 'string') return { result: refuse(400, BAD_SHAPE) };
  const joinRequestId = decodeId(body.joinRequestId);
  const request = joinRequestId === null ? null : await findJoinRequest(joinRequestId);
  if (request === null) return { result: refuse(404, 'join request not found') };
  const room = await findRoom(request.chatRoomId);
  if (room === null || !room.creatorAnopodId.equals(anopod.anopodId)) {
    return { result: refuse(403, 'only the creator approves') };
  }
  return { request, room };
}

/**
 * POST /approve-join. Body { joinRequestId, hpkeKey }, the room key wrapped
 * to the requester. In a public room the approval earns the caller, who
 * made the room, the points of a room member of the anoScore
 * (src/anoscore/anoscore.queries.js), as the last statement of the
 * transaction that lets the requester in. An old marketplace room earns
 * nothing.
 */
export async function approveJoin(anopod, body) {
  const { request, room, result } = await ownJoinRequest(anopod, body);
  if (result) return result;
  const hpkeKey = isObject(body) ? decodeHpkeKey(body.hpkeKey) : null;
  if (hpkeKey === null) return refuse(400, 'invalid hpkeKey');

  try {
    await withTransaction(async (client) => {
      await insertMember(client, request.chatRoomId, request.anopodId, hpkeKey);
      await deleteJoinRequest(client, request.joinRequestId);
      await notify(client, request.anopodId, 'joinApproved', request.chatRoomId);
      if (room.type === 'public') await addPoints(client, anopod.anopodId, 'roomMember', request.chatRoomId, request.anopodId);
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'already a member');
    throw err;
  }
  return ok(200, { chatRoomId: toHex(request.chatRoomId), anopodId: toHex(request.anopodId) });
}

/** POST /decline-join. Body { joinRequestId }. */
export async function declineJoin(anopod, body) {
  const { request, result } = await ownJoinRequest(anopod, body);
  if (result) return result;

  await withTransaction(async (client) => {
    await deleteJoinRequest(client, request.joinRequestId);
    await notify(client, request.anopodId, 'joinDeclined', request.chatRoomId);
  });
  return ok(200, { chatRoomId: toHex(request.chatRoomId), anopodId: toHex(request.anopodId) });
}

/**
 * POST /leave-chat-room. Body { chatRoomId }. The creator stays, but for
 * the creator of a help chat that has ended (below). And in a
 * marketplace chat, which is a private room about a listing, everybody
 * stays: the two traders and anybody who was invited into it, an attestor
 * among them. The answer to each of them is 409 nobody leaves a marketplace
 * chat, whether the listing is open or closed. An old marketplace room is
 * no such chat, and a member who did not make it can leave it.
 *
 * In a help chat everybody stays while its help request is current: 409
 * nobody leaves a help chat before it has ended. Once the help request is
 * ended, every person in the chat can leave it, the moderator who started
 * it too, though that moderator made the room. An ended help request
 * never changes again, so it is read before the write and not locked.
 * The write takes the lock on chat_rooms first (lockChatRoomsForWrite,
 * src/help/help.queries.js).
 *
 * A member who leaves a public room takes the points of the anoScore
 * with it that its approval earned the room's creator
 * (src/anoscore/anoscore.queries.js), in the same transaction; a member
 * who was invited earned the creator none.
 *
 * In an event room a member leaves at any time: that is how a pod says
 * that it is not coming. The event's creator, who made the room, stays
 * while the event is on the list, and can leave once it is over or
 * cancelled; an event that was never begun is over two hours after its
 * moment (onList in src/events/events.queries.js). The write takes the
 * lock on chat_rooms first, as in a help chat.
 */
export async function leave(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null || !(await isMember(chatRoomId, anopod.anopodId))) return refuse(404, 'not a member');
  const room = await findRoom(chatRoomId);
  if (room !== null && room.helpRequestId !== null) {
    const request = await findHelpRequest(room.helpRequestId);
    if (request === null || request.status !== 'ended') return refuse(409, 'nobody leaves a help chat before it has ended');
    await withTransaction(async (client) => {
      await lockChatRoomsForWrite(client);
      await deleteMember(client, chatRoomId, anopod.anopodId);
    });
    return ok(200, { chatRoomId: toHex(chatRoomId) });
  }
  if (room !== null && room.creatorAnopodId.equals(anopod.anopodId)) {
    // The creator of an event room can leave once its event is no longer on the list.
    const event = room.eventId === null ? null : await findEvent(room.eventId);
    if (event === null || onList(event)) return refuse(409, 'the creator cannot leave');
  }
  if (room !== null && room.type === 'private' && room.listingId !== null) return refuse(409, 'nobody leaves a marketplace chat');

  await withTransaction(async (client) => {
    if (room !== null && room.eventId !== null) await lockChatRoomsForWrite(client);
    await deleteMember(client, chatRoomId, anopod.anopodId);
    if (room !== null && room.type === 'public') await removePoints(client, room.creatorAnopodId, 'roomMember', chatRoomId, anopod.anopodId);
  });
  return ok(200, { chatRoomId: toHex(chatRoomId) });
}

/**
 * POST /list-chat-rooms. Body { since }, optional (2026-11-24, spec section
 * 29). The caller's rooms, open invites, and the join requests on rooms it
 * created, with `seq`, the highest change number among them, and `counts`,
 * how many of each the caller has. With `since`, a number a wallet got as
 * `seq` before, the answer holds only what changed after it: a room whose
 * people, picture or listing changed, or for which a trade was recorded
 * (/record-chat-trade), or whose help request was ended (/end-help-chat),
 * or in which a video call started or ended (src/calls/), whole, a room
 * with only a new message
 * as { chatRoomId, lastMessage, lastPosition }, and the invites and the
 * join requests written since. Without `since` it holds everything, and
 * one field more, `video`: what a wallet has to know before it sends a
 * video into a chat, { perDay, maxFileBytes, maxSeconds }, or null while
 * videos are off (chatVideoSettings in src/videos/videos.service.js).
 * They are settings of this server, so the answer to a read with `since`,
 * which a wallet sends every few seconds, does not carry them.
 * Since spec section 31 an edit or a delete of a message counts as a new
 * message does here, and `lastMessage` is the room's newest message as it
 * stands now.
 */
export async function listRooms(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const since = integerOption(body.since, null, 0, Number.MAX_SAFE_INTEGER);
  if (since === undefined) return refuse(400, 'invalid since');

  // The first statement decides: `seq`, `counts` and what is above `since`
  // come from one state of the database. What is sent is read after it. If
  // those reads see something newer, the wallet's next read sends it again.
  const numbers = await listChangeNumbersFor(anopod.anopodId);
  let seq = 0;
  for (const room of numbers.rooms) seq = Math.max(seq, room.messageSeq, room.peopleSeq);
  for (const invite of numbers.invites) seq = Math.max(seq, invite.changeSeq);
  for (const request of numbers.joinRequests) seq = Math.max(seq, request.changeSeq);
  const counts = {
    rooms: numbers.rooms.length,
    invites: numbers.invites.length,
    joinRequests: numbers.joinRequests.length,
  };

  if (since === null) {
    const [rooms, invites, joinRequests] = await Promise.all([
      listRoomsFor(anopod.anopodId, null, env.helpChatKeepDays),
      listInvitesFor(anopod.anopodId),
      listJoinRequestsForCreator(anopod.anopodId),
    ]);
    return ok(200, { seq, counts, rooms, invites, joinRequests, video: chatVideoSettings() });
  }

  const wholeIds = numbers.rooms.filter((room) => room.peopleSeq > since).map((room) => room.chatRoomId);
  const newestIds = numbers.rooms
    .filter((room) => room.peopleSeq <= since && room.messageSeq > since)
    .map((room) => room.chatRoomId);
  const inviteIds = numbers.invites.filter((invite) => invite.changeSeq > since).map((invite) => invite.inviteId);
  const joinRequestIds = numbers.joinRequests
    .filter((request) => request.changeSeq > since)
    .map((request) => request.joinRequestId);
  const [whole, newest, invites, joinRequests] = await Promise.all([
    wholeIds.length === 0 ? [] : listRoomsFor(anopod.anopodId, wholeIds, env.helpChatKeepDays),
    newestIds.length === 0 ? [] : listNewestMessagesFor(anopod.anopodId, newestIds),
    inviteIds.length === 0 ? [] : listInvitesFor(anopod.anopodId, inviteIds),
    joinRequestIds.length === 0 ? [] : listJoinRequestsForCreator(anopod.anopodId, joinRequestIds),
  ]);
  // One list, in the order of the whole list: an entry is a whole room or the three fields.
  const entries = new Map([...whole, ...newest].map((room) => [room.chatRoomId, room]));
  const rooms = numbers.rooms.map((room) => entries.get(toHex(room.chatRoomId))).filter((room) => room !== undefined);
  return ok(200, { seq, counts, rooms, invites, joinRequests });
}

/**
 * POST /list-public-chat-rooms. Body { limit, offset, search }, all
 * optional; the rooms with the most members first, and `search` keeps the
 * rooms whose name holds it (2026-11-22, spec section 26).
 */
export async function listPublicRooms(body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const limit = integerOption(body.limit, PUBLIC_ROOMS_DEFAULT_LIMIT, 1, PUBLIC_ROOMS_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const offset = integerOption(body.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === undefined) return refuse(400, 'invalid offset');
  const search = searchOption(body.search);
  if (search === undefined) return refuse(400, 'invalid search');

  return ok(200, { rooms: await listPublicRoomsQuery(limit, offset, search) });
}

/**
 * POST /set-chat-room-picture. Body { chatRoomId, picture: { contentType,
 * image } } (2026-11-22, spec section 27). The creator of a public room
 * gives it a picture, or another in place of the one it has. With the
 * image scanner on (spec section 38) the picture is first drawn again and
 * judged, and the redrawn JPEG is what is stored. The creator of an
 * event room gives it a picture in the same way, which is the event's
 * picture, until the event has begun: 409 event cancelled, 409 event
 * begun and 409 event over, as /update-event answers them.
 */
export async function setRoomPicture(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  const room = chatRoomId === null ? null : await findRoom(chatRoomId);
  if (room === null || !room.creatorAnopodId.equals(anopod.anopodId)) return refuse(403, 'only the creator sets the picture');
  if (room.type !== 'public' && room.eventId === null) return refuse(400, 'only a public room has a picture');
  if (room.eventId !== null) {
    const event = await findEvent(room.eventId);
    if (event === null || !notBegun(event)) return refuse(409, event === null || event.over ? 'event over' : event.cancelled ? 'event cancelled' : 'event begun');
  }
  const picture = decodeImage(body.picture);
  if (picture.reason) return refuse(400, `invalid picture: ${picture.reason}`);
  if (picture.bytes.length > PICTURE_MAX_BYTES) return refuse(400, `invalid picture: image must be at most ${PICTURE_MAX_BYTES} bytes`);
  const problem = pictureProblem(picture, PICTURE_MAX_SIDE);
  if (problem) return refuse(400, `invalid picture: ${problem}`);

  // The image scanner, when it is on (spec section 38): the picture is
  // drawn again and judged, and the redrawn JPEG is stored.
  let stored = picture;
  if (scannerIsOn()) {
    const scanned = await scanPicture(picture, PICTURE_MAX_SIDE, PICTURE_MAX_BYTES);
    if (scanned.refusal) return scanned.refusal;
    stored = scanned.picture;
  }

  const pictureAt = await withTransaction((client) => upsertRoomPicture(client, chatRoomId, stored.contentType, stored.bytes));
  return ok(200, { chatRoomId: toHex(chatRoomId), pictureAt: pictureAt.toISOString() });
}

/**
 * POST /get-chat-room-picture. Body { chatRoomId } (2026-11-22, spec
 * section 27). The picture of a public room, for any caller at level
 * setup: it is as public as the room's name. And the picture of an
 * event room, which is the event's picture and as public as the event's
 * name.
 */
export async function getRoomPicture(body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  const room = chatRoomId === null ? null : await findRoom(chatRoomId);
  if (room === null || (room.type !== 'public' && room.eventId === null)) return refuse(404, 'room not found');
  const found = await findRoomPicture(chatRoomId);
  if (found === null) return refuse(404, 'no picture');
  return ok(200, { chatRoomId: toHex(chatRoomId), ...found });
}

/**
 * POST /list-messages. Body { chatRoomId, afterPosition, beforePosition,
 * limit, seenSince }. Members only. With `beforePosition` the answer is the
 * newest `limit` messages below it and `afterPosition` is ignored. With
 * `seenSince` (2026-11-24, spec section 29), a number a wallet got as
 * `seenSeq` before, or 0, the answer also holds `seen`, the members whose
 * seen position changed after it, and `seenSeq`, the next `seenSince`.
 * Since spec section 31 `messages` holds every row of the room, the edits
 * and the deletes of a message among them, and the positions and `limit`
 * count every row.
 */
export async function listRoomMessages(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const afterPosition = integerOption(body.afterPosition, 0, 0, Number.MAX_SAFE_INTEGER);
  if (afterPosition === undefined) return refuse(400, 'invalid afterPosition');
  const beforePosition = integerOption(body.beforePosition, null, 1, Number.MAX_SAFE_INTEGER);
  if (beforePosition === undefined) return refuse(400, 'invalid beforePosition');
  const limit = integerOption(body.limit, MESSAGES_DEFAULT_LIMIT, 1, MESSAGES_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const seenSince = integerOption(body.seenSince, null, 0, Number.MAX_SAFE_INTEGER);
  if (seenSince === undefined) return refuse(400, 'invalid seenSince');
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');

  const messages =
    beforePosition === null
      ? await listMessages(chatRoomId, afterPosition, limit)
      : await listMessagesBefore(chatRoomId, beforePosition, limit);
  if (seenSince === null) return ok(200, { messages });
  const { seen, seenSeq } = await listSeenSince(chatRoomId, seenSince);
  return ok(200, { messages, seen, seenSeq });
}

/**
 * POST /send-message. Body { chatRoomId, message }, the ciphertext base64.
 * Members only. A closed marketplace chat, which is a private room about a
 * listing whose status is closed, takes no message: 409 chat closed. Its
 * messages stay, and its members still read them (/list-messages). The
 * listing is looked at before the message is written and not in the
 * write's transaction, so a message that is sent in the very moment in
 * which the listing is closed can still be written.
 *
 * A help chat whose help request is ended takes no message either: 409
 * chat closed, the same answer. There the help request is looked at
 * inside the write's transaction, with its row locked as a share, which
 * /end-help-chat waits for: a message and an end that arrive together go
 * one after the other, and no message is written into an ended help
 * chat. That transaction takes the lock on chat_rooms before the message
 * is written (lockChatRoomsForWrite, src/help/help.queries.js). A help
 * chat that the timer of the help chats deletes while a message is on its
 * way takes none: its room is gone, and the answer is 403 not a member.
 *
 * A message into a public room earns its sender the anoScore's point of
 * a day of chatting, once for a day of UTC: the statement that writes it
 * is the last of the message's transaction, and writes nothing when the
 * sender has that day's row (addChatDay in
 * src/anoscore/anoscore.queries.js).
 */
export async function sendMessage(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string' || typeof body.message !== 'string') {
    return refuse(400, BAD_SHAPE);
  }
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const message = decodeBase64(body.message, MESSAGE_MAX_BYTES);
  if (message === null) return refuse(400, `message must be base64 of 1 to ${MESSAGE_MAX_BYTES} bytes`);
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  const room = await roomForMessage(chatRoomId);
  // The room is gone: the timer of the help chats deleted this help chat after the check above. Nobody is a member of it.
  if (room === null) return refuse(403, 'not a member');
  if (room.closed) return refuse(409, 'chat closed');

  const messageId = randomId();
  if (room.helpRequestId !== null) {
    const written = await withTransaction(async (client) => {
      const request = await lockHelpRequest(client, room.helpRequestId, 'share');
      if (request === null || request.status !== 'current') return null;
      await lockChatRoomsForWrite(client);
      return insertMessage(client, { messageId, chatRoomId, senderAnopodId: anopod.anopodId, message });
    });
    if (written === null) return refuse(409, 'chat closed');
    return ok(201, { messageId: toHex(messageId), position: written });
  }
  const position = await withTransaction(async (client) => {
    const written = await insertMessage(client, { messageId, chatRoomId, senderAnopodId: anopod.anopodId, message });
    if (room.isPublic) await addChatDay(client, anopod.anopodId);
    return written;
  });
  return ok(201, { messageId: toHex(messageId), position });
}

/**
 * POST /record-chat-trade. Body { chatRoomId, transactionId }, two ids of
 * 32 bytes. The seller of a marketplace chat, which is a private room
 * about a listing, tells this server that the escrow trade with this
 * transaction id belongs to this chat. The seller's wallet sends it after
 * it has built the trade's transfer and before the transfer goes to a
 * signing server or a validator, and sends nothing unless the answer is
 * 201 or 200. The seller is the listing's owner when the listing sells,
 * and the room's creator when it buys. Members only. 201 when the id is
 * stored; 200 when this chat holds it already, for a request that came
 * twice. 403 not a chat about a listing; 403 only the seller records a
 * trade; 409 trade recorded in another chat, since one trade stands on
 * one chat; 409 too many trades in this chat at ROOM_TRADES_MAX. This
 * route does not ask the validators about the id: /confirm-chat-trade
 * does, once a trader's wallet says that the trade's anos were released
 * (src/anoscore/anoscore.service.js). A stored id gives the
 * room its next people_seq, so /list-chat-rooms hands the room whole,
 * with its `trades`, to the wallets of its members.
 *
 * The room and the listing are read before the transaction and not in it:
 * raiseRoomPeopleSeq (chat.queries.js) says what must not stand before it.
 */
export async function recordTrade(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string' || typeof body.transactionId !== 'string') {
    return refuse(400, BAD_SHAPE);
  }
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const transactionId = decodeId(body.transactionId);
  if (transactionId === null) return refuse(400, 'invalid transactionId');
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  const room = await findRoom(chatRoomId);
  const listing = room === null || room.type !== 'private' || room.listingId === null ? null : await findListing(room.listingId);
  if (listing === null) return refuse(403, 'not a chat about a listing');
  const seller = listing.side === 'sell' ? listing.anopodId : room.creatorAnopodId;
  if (!seller.equals(anopod.anopodId)) return refuse(403, 'only the seller records a trade');

  let outcome;
  try {
    outcome = await withTransaction(async (client) => {
      await lockRoomTrades(client, chatRoomId);
      const holder = await findTradeRoom(transactionId, client);
      if (holder !== null) return holder.equals(chatRoomId) ? 'again' : 'elsewhere';
      if ((await countRoomTrades(client, chatRoomId)) >= ROOM_TRADES_MAX) return 'full';
      await insertRoomTrade(client, { transactionId, chatRoomId, anopodId: anopod.anopodId });
      await raiseRoomPeopleSeq(client, chatRoomId);
      return 'new';
    });
  } catch (err) {
    // Another room stored the same id at the same moment, and its row came first.
    if (!isUniqueViolation(err)) throw err;
    outcome = 'elsewhere';
  }
  if (outcome === 'elsewhere') return refuse(409, 'trade recorded in another chat');
  if (outcome === 'full') return refuse(409, 'too many trades in this chat');
  return ok(outcome === 'new' ? 201 : 200, { chatRoomId: toHex(chatRoomId), transactionId: toHex(transactionId) });
}

/**
 * What /edit-message and /delete-message share after their body is read
 * (2026-11-24, spec section 31): the six checks of 31.3 in their order,
 * and the write. `kind` is 'edit' or 'delete'; `message` is the new text's
 * ciphertext for an edit and null for a delete. An edit or a delete is a
 * new row with a position of its own, written by the caller: no row is
 * changed or removed. The last four checks and the write are one
 * transaction with the message's row locked, so two requests about one
 * message go one after the other, and a delete is always the last row
 * that names a message. A delete of a message that a photo was sent
 * with (chat-photos.service.js) deletes that photo's row of chat_photos
 * in the same transaction, after it has written its own row: the photo
 * is gone for everybody, and is no longer counted among its sender's
 * photos of 24 hours. A message that has no photo deletes nothing there.
 */
async function changeMessage(anopod, chatRoomId, targetMessageId, kind, message) {
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  // Off where a chat can end up as evidence: about a listing, an old marketplace room, about an attestor case. And off in a help chat, which stays word for word what was said.
  const room = await findRoom(chatRoomId);
  if (
    room === null ||
    room.listingId !== null ||
    room.type === 'marketplace' ||
    room.caseId !== null ||
    room.helpRequestId !== null
  ) {
    return refuse(403, EDITS_OFF);
  }

  const messageId = randomId();
  const written = await withTransaction(async (client) => {
    const target = await lockMessage(client, chatRoomId, targetMessageId, EDIT_MINUTES);
    if (target === null) return refuse(404, 'message not found');
    if (!target.senderAnopodId.equals(anopod.anopodId)) return refuse(403, 'not your message');
    if (await messageDeleted(chatRoomId, targetMessageId, client)) return refuse(409, 'message deleted');
    if (kind === 'edit' && target.editTimeOver) return refuse(409, 'too late to edit');
    const position = await insertMessageChange(client, {
      messageId,
      chatRoomId,
      senderAnopodId: anopod.anopodId,
      kind,
      targetMessageId,
      message,
    });
    if (kind === 'delete') await deletePhotoOfMessage(client, targetMessageId);
    return { position };
  });
  if (written.ok === false) return written;
  return ok(201, { messageId: toHex(messageId), position: written.position });
}

/**
 * POST /edit-message. Body { chatRoomId, messageId, message }, the new
 * text's ciphertext base64, with the limits of /send-message (2026-11-24,
 * spec section 31). A member gives a message of their own a new text,
 * until EDIT_MINUTES minutes after it was sent, by the database's clock.
 * Off in a room about a listing, in an old marketplace room, in a room
 * about an attestor case and in a help chat. Answers the new row's id and
 * position.
 */
export async function editMessage(anopod, body) {
  if (
    !isObject(body) ||
    typeof body.chatRoomId !== 'string' ||
    typeof body.messageId !== 'string' ||
    typeof body.message !== 'string'
  ) {
    return refuse(400, BAD_SHAPE);
  }
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const messageId = decodeId(body.messageId);
  if (messageId === null) return refuse(400, 'invalid messageId');
  const message = decodeBase64(body.message, MESSAGE_MAX_BYTES);
  if (message === null) return refuse(400, `message must be base64 of 1 to ${MESSAGE_MAX_BYTES} bytes`);

  return changeMessage(anopod, chatRoomId, messageId, 'edit', message);
}

/**
 * POST /delete-message. Body { chatRoomId, messageId } (2026-11-24, spec
 * section 31). A member deletes a message of their own, at any time. Off
 * in the same four kinds of room as /edit-message. Answers the new row's
 * id and position. The photo that the message was sent with, when it has
 * one, is deleted with it (changeMessage).
 */
export async function deleteMessage(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string' || typeof body.messageId !== 'string') {
    return refuse(400, BAD_SHAPE);
  }
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const messageId = decodeId(body.messageId);
  if (messageId === null) return refuse(400, 'invalid messageId');

  return changeMessage(anopod, chatRoomId, messageId, 'delete', null);
}

/**
 * POST /mark-messages-seen. Body { chatRoomId, position }. Members
 * only. The caller's seen position in the room rises to `position`,
 * never above the room's newest message; a lower position changes
 * nothing. Since spec section 31 the room's newest row can be an edit or
 * a delete of a message, and the position rises up to that row's.
 */
export async function markSeen(anopod, body) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string') return refuse(400, BAD_SHAPE);
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const position = integerOption(body.position, undefined, 1, Number.MAX_SAFE_INTEGER);
  if (position === undefined) return refuse(400, 'invalid position');
  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');

  const seenPosition = await withTransaction((client) =>
    raiseSeenPosition(client, chatRoomId, anopod.anopodId, position),
  );
  if (seenPosition === null) return refuse(403, 'not a member');
  return ok(200, { chatRoomId: toHex(chatRoomId), seenPosition });
}

/** POST /get-chat-public-keys. Body { anopodIds }, 1 to 50; pods without setup are left out. */
export async function getChatPublicKeys(body) {
  if (!isObject(body) || !Array.isArray(body.anopodIds)) return refuse(400, BAD_SHAPE);
  if (body.anopodIds.length < 1 || body.anopodIds.length > MAX_KEY_LOOKUPS) return refuse(400, 'invalid anopodIds');
  const anopodIds = body.anopodIds.map(decodeId);
  if (anopodIds.includes(null)) return refuse(400, 'invalid anopodIds');

  return ok(200, { keys: await findChatPublicKeys(anopodIds) });
}
