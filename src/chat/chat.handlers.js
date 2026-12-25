import { answer } from '../util/result.js';
import { getPhoto, sendPhoto } from './chat-photos.service.js';
import {
  acceptInvite,
  approveJoin,
  createRoom,
  declineInvite,
  declineJoin,
  deleteMessage,
  editMessage,
  getChatPublicKeys,
  getRoomPicture,
  invite,
  leave,
  listPublicRooms,
  listRoomMessages,
  listRooms,
  markSeen,
  recordTrade,
  requestToJoin,
  sendMessage,
  setRoomPicture,
} from './chat.service.js';

/**
 * Route handlers for the chat feature. HTTP in and out only: the caller is
 * req.anopod (requireSetup), the route's object is req.body; the service
 * checks and answers.
 */

/** POST /create-chat-room */
export async function createChatRoom(req, res) {
  answer(res, await createRoom(req.anopod, req.body));
}

/** POST /invite-to-chat-room */
export async function inviteToChatRoom(req, res) {
  answer(res, await invite(req.anopod, req.body));
}

/** POST /accept-invite */
export async function acceptInviteHandler(req, res) {
  answer(res, await acceptInvite(req.anopod, req.body));
}

/** POST /decline-invite */
export async function declineInviteHandler(req, res) {
  answer(res, await declineInvite(req.anopod, req.body));
}

/** POST /request-to-join */
export async function requestToJoinHandler(req, res) {
  answer(res, await requestToJoin(req.anopod, req.body));
}

/** POST /approve-join */
export async function approveJoinHandler(req, res) {
  answer(res, await approveJoin(req.anopod, req.body));
}

/** POST /decline-join */
export async function declineJoinHandler(req, res) {
  answer(res, await declineJoin(req.anopod, req.body));
}

/** POST /leave-chat-room */
export async function leaveChatRoom(req, res) {
  answer(res, await leave(req.anopod, req.body));
}

/** POST /list-chat-rooms */
export async function listChatRooms(req, res) {
  answer(res, await listRooms(req.anopod, req.body));
}

/** POST /list-public-chat-rooms */
export async function listPublicChatRooms(req, res) {
  answer(res, await listPublicRooms(req.body));
}

/** POST /set-chat-room-picture */
export async function setChatRoomPicture(req, res) {
  answer(res, await setRoomPicture(req.anopod, req.body));
}

/** POST /get-chat-room-picture */
export async function getChatRoomPicture(req, res) {
  answer(res, await getRoomPicture(req.body));
}

/** POST /list-messages */
export async function listMessagesHandler(req, res) {
  answer(res, await listRoomMessages(req.anopod, req.body));
}

/** POST /send-message */
export async function sendMessageHandler(req, res) {
  answer(res, await sendMessage(req.anopod, req.body));
}

/**
 * POST /send-chat-photo. A form upload brings the photo as bytes, in
 * req.photo (src/auth/photo-upload.js); a body as JSON brings none, and
 * is refused for that. One refusal carries two fields beside its reason:
 * a pod that has sent its photos of 24 hours is told `nextAt`, the moment
 * at which it can send one more, and `perDay`, the number.
 */
export async function sendChatPhotoHandler(req, res) {
  const result = await sendPhoto(req.anopod, req.body, req.formUpload ? req.photo : null);
  if (!result.ok && result.nextAt !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, nextAt: result.nextAt, perDay: result.perDay });
    return;
  }
  answer(res, result);
}

/**
 * POST /get-chat-photo. The answer is no JSON: the photo's id and the
 * encrypted photo, as bytes, with the word to a browser that it is to
 * take them as bytes and as nothing else, and to keep no copy. A refusal
 * is JSON like every other.
 */
export async function getChatPhotoHandler(req, res) {
  const result = await getPhoto(req.anopod, req.body);
  if (!result.ok) return answer(res, result);
  res.status(result.status).set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }).type('application/octet-stream').send(result.body.bytes);
}

/** POST /record-chat-trade */
export async function recordChatTradeHandler(req, res) {
  answer(res, await recordTrade(req.anopod, req.body));
}

/** POST /edit-message */
export async function editMessageHandler(req, res) {
  answer(res, await editMessage(req.anopod, req.body));
}

/** POST /delete-message */
export async function deleteMessageHandler(req, res) {
  answer(res, await deleteMessage(req.anopod, req.body));
}

/** POST /mark-messages-seen */
export async function markSeenHandler(req, res) {
  answer(res, await markSeen(req.anopod, req.body));
}

/** POST /get-chat-public-keys */
export async function getChatPublicKeysHandler(req, res) {
  answer(res, await getChatPublicKeys(req.body));
}
