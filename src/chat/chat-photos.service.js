import { addChatDay } from '../anoscore/anoscore.queries.js';
import { env } from '../config/env.js';
import { encryptToAnopodKey, freshKeyTo } from '../crypto/anopod-key.js';
import { decodeBytes } from '../crypto/bytes.js';
import { decodeDigest, sha256 } from '../crypto/hash.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { findHelpRequest, lockChatRoomsForWrite, lockHelpRequest } from '../help/help.queries.js';
import { scanPicture, scannerIsOn } from '../pictures/scanner.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { decodeBase64, pictureKind, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { chatOfMessagePhoto, findPhoto, findPhotoOfMessage, insertPhoto, lockSender, photosOfLastDay } from './chat-photos.queries.js';
import { insertMessage, isMember, positionOf, roomForMessage } from './chat.queries.js';

/**
 * The photos of the chats: a photo that a member sends into a chat, in
 * every kind of chat that takes a message. A photo is two rows: a chat
 * message, which is ciphertext like every message, and the photo itself,
 * a row of chat_photos that names that message. Both are written by one
 * request, /send-chat-photo, in one transaction, so there is no photo
 * without its message and no such message without its photo.
 *
 * The photo arrives in the clear, as bytes in a form upload
 * (src/auth/photo-upload.js): a JPEG that the sender's wallet drew, with
 * its longer side at PHOTO_MAX_SIDE pixels at the most. With the image
 * scanner on (src/pictures/scanner.js) the redraw server draws it again
 * and the AI server judges it, inside the request, and the redrawn JPEG
 * is what is kept; a photo that is stopped writes nothing. This server
 * then encrypts the kept JPEG to a public key that the sender's wallet
 * sent with the photo (src/crypto/anopod-key.js): the public half of a
 * key pair that the wallets of the chat's members each work out from the
 * room's key and the photo's id. This server has no room's key but an
 * event room's, so in every other chat it cannot decrypt what it
 * encrypted. The plain photo is gone when the request ends.
 *
 * The message that comes with the photo is ciphertext that the sender's
 * wallet made under the room's key, and this server writes it as
 * /send-message writes a message. The message's text holds no id of the
 * photo: a wallet asks for a photo by its message's id
 * (/get-chat-photo), and is handed it while its pod is a member of the
 * photo's chat.
 *
 * A photo is deleted with its message: /delete-message deletes the
 * photo's row in the transaction that writes the delete
 * (src/chat/chat.service.js), so a photo can be deleted exactly where a
 * message can. The timer of the help chats deletes the photos of a help
 * chat with the chat (src/help/help.queries.js).
 *
 * No line of the log names a pod, a chat, a message or a photo.
 */

const BAD_SHAPE = 'bad request shape';

/** The message that comes with a photo is at most this many bytes of ciphertext, as a message of /send-message is. */
const MESSAGE_MAX_BYTES = 65536;

/** A chat's photo is a JPEG of at most this many pixels wide and high and at most this many bytes: the limits of a post's picture (src/sites/posts.service.js). The wallet sends a photo with its longer side at 720 pixels. */
const PHOTO_MAX_SIDE = 720;
const PHOTO_MAX_BYTES = 600_000;

/** What is answered for a photo that is not the one that the signed request names, and for one that is no JPEG within the limits. */
const INVALID_PHOTO = 'invalid photo';

/**
 * The label of a chat photo's encryption: the HKDF info of its key, and
 * what stands in front of the photo's id in its authenticated data. A
 * wallet builds the same bytes to decrypt the photo (openChatPhoto in
 * web_app src/app/services/crypto.service.ts), so a photo that is handed
 * out under another photo's id does not open.
 */
const PHOTO_LABEL = 'masterpod/chat-photo/v1';

/** One line for the log at the start: how many photos a pod sends into chats in 24 hours, and whether each is checked. */
export function whetherChatPhotosAreChecked() {
  return `chat photos: ${env.chatPhotosPerDay} a pod in 24 hours; each is ${scannerIsOn() ? 'checked before it is saved' : 'NOT checked (the image scanner is off)'}`;
}

/** True when `recipient`, { p256, mlkem } as raw Buffers, is a public key that a photo can be encrypted to: a point of the curve P-256 and an ML-KEM-1024 key of the right length. One key is made to it and let go. */
function isRecipient(recipient) {
  try {
    freshKeyTo(recipient, PHOTO_LABEL).key.fill(0);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when `photo`, the bytes of the form upload's part `photo` (null
 * when no such part came), is the photo that the route's object `body`
 * names by `photoBytes` and `photoSha256`, and is a JPEG of at most
 * PHOTO_MAX_SIDE pixels a side and PHOTO_MAX_BYTES bytes. Both fields
 * stand inside the signed request, so a photo that passes is the one
 * that the two signatures were made over. Only the JPEG's header is
 * read here.
 */
function isChatPhoto(photo, body) {
  if (!Number.isInteger(body.photoBytes) || body.photoBytes < 1 || body.photoBytes > PHOTO_MAX_BYTES) return false;
  const digest = decodeDigest(body.photoSha256);
  if (digest === null || photo === null || photo === undefined) return false;
  if (photo.length !== body.photoBytes || !sha256(photo).equals(digest)) return false;
  return pictureKind(photo) === 'image/jpeg' && pictureProblem({ contentType: 'image/jpeg', bytes: photo }, PHOTO_MAX_SIDE) === null;
}

/** The refusal of a pod that has sent its photos of 24 hours: with `nextAt`, the moment at which it can send one more, and `perDay`, the number. */
function tooMany(day) {
  return { ...refuse(429, 'too many photos'), nextAt: day.nextAt.toISOString(), perDay: env.chatPhotosPerDay };
}

/**
 * What a request is answered whose photo id this server already has, in
 * `held` (what findPhoto returns): 200 with the message's id and
 * position when it is the caller's own photo in the same chat, which is
 * how a request that came a second time is answered; 409 photo id taken
 * for every other.
 */
async function answerHeld(anopod, chatRoomId, held) {
  if (!held.anopodId.equals(anopod.anopodId) || !held.chatRoomId.equals(chatRoomId)) return refuse(409, 'photo id taken');
  const position = await positionOf(held.messageId);
  if (position === null) return refuse(409, 'photo id taken');
  return ok(200, { messageId: toHex(held.messageId), position });
}

/**
 * POST /send-chat-photo (setup). A form upload (src/auth/photo-upload.js):
 * the signed request in its part `request`, and the photo's bytes in its
 * part `photo`. `photo` is those bytes, or null for a request that
 * brought none. The route's object:
 *
 *   chatRoomId   the chat that the photo is sent into
 *   photoId      32 random bytes that the sender's wallet makes for this
 *                photo
 *   publicKey    { p256, mlkem }, as hex: the public key that the photo is
 *                encrypted to, the P-256 half compressed, 33 bytes, and
 *                the ML-KEM-1024 half, 1568 bytes, of a key pair that the
 *                sender's wallet works out for this one photo from the
 *                room's key
 *   message      the ciphertext of the message that the photo is sent
 *                with, as base64, with the limits of /send-message
 *   photoBytes   the photo's number of bytes
 *   photoSha256  the SHA-256 of the photo's bytes, as 64 hex characters
 *
 * 201 { messageId, position } when the photo and its message are written.
 * 200 with the same two fields when this pod has sent a photo with that
 * id into that chat already: a request that came a second time writes
 * nothing. The checks, in their order:
 *
 *   400 bad request shape, invalid chatRoomId, invalid photoId, message
 *       must be base64 of 1 to 65536 bytes, invalid publicKey
 *   409 photo id taken           another pod's photo has that id, or one
 *                                of this pod's in another chat
 *   403 not a member             as /send-message
 *   409 chat closed              as /send-message: a marketplace chat
 *                                whose listing is closed, and a help
 *                                chat that has ended
 *   400 invalid photo            no photo came, it is not the one that
 *                                the signed request names, or it is no
 *                                JPEG of at most 720 pixels a side and
 *                                600,000 bytes; also when the redraw
 *                                server could not draw it. (A part
 *                                `photo` above MAX_PHOTO_BYTES is
 *                                answered 413 photo too large by the
 *                                form upload itself, before this route.)
 *   429 too many photos          the pod has sent CHAT_PHOTOS_PER_DAY
 *                                photos in the last 24 hours; with
 *                                `nextAt`, the moment at which it can
 *                                send one more, and `perDay`
 *   422 picture stopped: <rule>  the AI server stopped the photo
 *   503 picture check unavailable
 *                                the redraw server or the AI server gave
 *                                no answer that can be used in time
 *
 * The picture check can take its seconds. So the write's transaction
 * looks once more at everything that could have changed meanwhile: at
 * the photo's id, at the sender, at the chat and at the day's number.
 * It takes its locks in this order, which the head of the block of the
 * chats' photos in db/schema.sql gives: in a help chat the help
 * request's row, as a share, which /end-help-chat waits for (the timer
 * of the help chats passes over a row that is locked); then the
 * sender's advisory lock (lockSender), which makes two requests of one
 * pod come one after the other; then the lock on chat_rooms that an
 * ordinary write takes (lockChatRoomsForWrite), before any chat table is
 * read or written. It looks for the photo's id before it looks at the
 * help request's state, so that a request which came a second time is
 * answered 200 also when its help chat was ended meanwhile. Then it
 * writes the photo's row, the message's row and, in a public room, the
 * anoScore's point of a day of chatting, as /send-message does. Two pods that send the same photo id at the same moment: the
 * second one's row is refused by the table, and it is answered 409
 * photo id taken.
 */
export async function sendPhoto(anopod, body, photo) {
  if (!isObject(body) || typeof body.chatRoomId !== 'string' || typeof body.photoId !== 'string' || typeof body.message !== 'string') {
    return refuse(400, BAD_SHAPE);
  }
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return refuse(400, 'invalid chatRoomId');
  const photoId = decodeId(body.photoId);
  if (photoId === null) return refuse(400, 'invalid photoId');
  const message = decodeBase64(body.message, MESSAGE_MAX_BYTES);
  if (message === null) return refuse(400, `message must be base64 of 1 to ${MESSAGE_MAX_BYTES} bytes`);
  const p256 = isObject(body.publicKey) ? decodeBytes(body.publicKey.p256, [33]) : null;
  const mlkem = isObject(body.publicKey) ? decodeBytes(body.publicKey.mlkem, [1568]) : null;
  if (p256 === null || mlkem === null || !isRecipient({ p256, mlkem })) return refuse(400, 'invalid publicKey');

  // A photo id that this server has: the request came a second time, or the id is another photo's. It is looked for before the day's photos are counted, so that the second arrival of the request that brought a pod's last photo of the day is not refused for the number.
  const sent = await findPhoto(photoId);
  if (sent !== null) return answerHeld(anopod, chatRoomId, sent);

  if (!(await isMember(chatRoomId, anopod.anopodId))) return refuse(403, 'not a member');
  const room = await roomForMessage(chatRoomId);
  // The room is gone: the timer of the help chats deleted this help chat after the check above.
  if (room === null) return refuse(403, 'not a member');
  if (room.closed) return refuse(409, 'chat closed');
  if (room.helpRequestId !== null) {
    // An ended help chat is refused before its photo is checked. The write's transaction looks again, with the help request's row locked.
    const request = await findHelpRequest(room.helpRequestId);
    if (request === null || request.status !== 'current') return refuse(409, 'chat closed');
  }
  if (!isChatPhoto(photo, body)) return refuse(400, INVALID_PHOTO);
  const day = await photosOfLastDay(anopod.anopodId, env.chatPhotosPerDay);
  if (day.sent >= env.chatPhotosPerDay) return tooMany(day);

  // The image scanner, when it is on: the photo is drawn again and judged, and the redrawn JPEG is what is kept.
  let kept = photo;
  if (scannerIsOn()) {
    const scanned = await scanPicture({ contentType: 'image/jpeg', bytes: photo }, PHOTO_MAX_SIDE, PHOTO_MAX_BYTES);
    if (scanned.refusal) return scanned.refusal.status === 400 ? refuse(400, INVALID_PHOTO) : scanned.refusal;
    kept = scanned.picture.bytes;
  }
  const sealed = encryptToAnopodKey({ p256, mlkem }, kept, PHOTO_LABEL, Buffer.concat([Buffer.from(PHOTO_LABEL, 'utf8'), photoId]));

  const messageId = randomId();
  let outcome;
  try {
    outcome = await withTransaction(async (client) => {
      let ended = false;
      if (room.helpRequestId !== null) {
        const request = await lockHelpRequest(client, room.helpRequestId, 'share');
        ended = request === null || request.status !== 'current';
      }
      await lockSender(client, anopod.anopodId);
      await lockChatRoomsForWrite(client);
      const held = await findPhoto(photoId, client);
      if (held !== null) return { held };
      if (ended) return refuse(409, 'chat closed');
      if (!(await isMember(chatRoomId, anopod.anopodId, client))) return refuse(403, 'not a member');
      const now = await roomForMessage(chatRoomId, client);
      if (now === null) return refuse(403, 'not a member');
      if (now.closed) return refuse(409, 'chat closed');
      const count = await photosOfLastDay(anopod.anopodId, env.chatPhotosPerDay, client);
      if (count.sent >= env.chatPhotosPerDay) return tooMany(count);
      await insertPhoto(client, { photoId, chatRoomId, messageId, anopodId: anopod.anopodId, photo: sealed });
      const position = await insertMessage(client, { messageId, chatRoomId, senderAnopodId: anopod.anopodId, message });
      if (now.isPublic) await addChatDay(client, anopod.anopodId);
      return ok(201, { messageId: toHex(messageId), position });
    });
  } catch (err) {
    // Another pod wrote a photo with the same id at the same moment, and its row came first.
    if (!isUniqueViolation(err)) throw err;
    const held = await findPhoto(photoId);
    if (held === null) throw err;
    outcome = { held };
  }
  return outcome.held === undefined ? outcome : answerHeld(anopod, chatRoomId, outcome.held);
}

/**
 * POST /get-chat-photo (setup). Body { messageId }: the photo that was
 * sent with that message. Answers { bytes }, which the handler sends as
 * bytes and not as JSON: the photo's id, 32 bytes, and behind it the
 * photo as it is stored, encrypted, which a wallet that holds the room's
 * key decrypts (the photo's key pair is worked out from the room's key
 * and the photo's id). Only a pod that is a member of the photo's chat
 * at this moment is handed it: a pod that has left the chat is not, and
 * neither is one that holds the room's key from the time when it was a
 * member. 400 invalid messageId; 404 photo not found for a message that
 * has no photo, for a message of a chat that the caller is not in, and
 * for an id that names no message.
 */
export async function getPhoto(anopod, body) {
  if (!isObject(body) || typeof body.messageId !== 'string') return refuse(400, BAD_SHAPE);
  const messageId = decodeId(body.messageId);
  if (messageId === null) return refuse(400, 'invalid messageId');
  // The photo's chat first, without the photo's bytes: they are read only for a member of that chat.
  const chatRoomId = await chatOfMessagePhoto(messageId);
  if (chatRoomId === null || !(await isMember(chatRoomId, anopod.anopodId))) return refuse(404, 'photo not found');
  const found = await findPhotoOfMessage(messageId);
  // The photo was deleted between the two reads.
  if (found === null) return refuse(404, 'photo not found');
  return ok(200, { bytes: Buffer.concat([found.photoId, found.photo]) });
}
