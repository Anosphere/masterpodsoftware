import { pool } from '../db/pool.js';

/**
 * SQL for the photos of the chats: the table chat_photos (db/schema.sql,
 * the block of the chats' photos). Ids are 32-byte Buffers. Reads take an
 * optional `db` (a client inside a transaction; the pool by default);
 * writes take the transaction's client first. Each statement names one
 * table, chat_photos, so none of them holds one table while it waits for
 * another. The timer of the help chats deletes the photos of a help chat
 * with a statement of its own (deleteHelpChat in
 * src/help/help.queries.js).
 */

/**
 * The number that names this file's advisory locks among all advisory
 * locks of the database. src/sites/feedback.queries.js has 44,
 * src/site-payments/site-payments.queries.js has 45,
 * src/chat/chat.queries.js has 46, src/anotools/anotools.queries.js has
 * 47, src/anoshare/anoshare.queries.js has 48 and 49 and
 * src/events/events.queries.js has 50.
 */
const PHOTO_LOCKS = 51;

/**
 * Makes the photos of one sender come one after the other: an advisory
 * lock of PostgreSQL, named by the first four bytes of the pod's id and
 * held until the transaction ends. /send-chat-photo takes it before it
 * looks for the photo's id and counts the sender's photos once more,
 * which makes the day's number exact and lets a request that came twice
 * write one photo. It locks no row and no table, so no run of
 * db/schema.sql waits for it. Two pods whose ids begin with the same four
 * bytes wait for each other, which costs a moment and nothing else.
 */
export async function lockSender(client, anopodId) {
  await client.query(`SELECT pg_advisory_xact_lock($1::int, ('x' || encode(substring($2::bytea from 1 for 4), 'hex'))::bit(32)::int)`, [PHOTO_LOCKS, anopodId]);
}

/** The photo with this id, as { chatRoomId, messageId, anopodId }, without its bytes, or null. */
export async function findPhoto(photoId, db = pool) {
  const { rows } = await db.query('SELECT chat_room_id, message_id, anopod_id FROM chat_photos WHERE photo_id = $1', [photoId]);
  return rows.length === 0 ? null : { chatRoomId: rows[0].chat_room_id, messageId: rows[0].message_id, anopodId: rows[0].anopod_id };
}

/** The chat of the photo that was sent with the message `messageId`, without the photo's bytes; null for a message that has no photo. /get-chat-photo reads it first, so that the bytes are read only for a member of that chat. */
export async function chatOfMessagePhoto(messageId, db = pool) {
  const { rows } = await db.query('SELECT chat_room_id FROM chat_photos WHERE message_id = $1', [messageId]);
  return rows.length === 0 ? null : rows[0].chat_room_id;
}

/** The photo that was sent with the message `messageId`, as { photoId, chatRoomId, photo }, the photo as it is stored, encrypted; null for a message that has no photo. */
export async function findPhotoOfMessage(messageId, db = pool) {
  const { rows } = await db.query('SELECT photo_id, chat_room_id, photo FROM chat_photos WHERE message_id = $1', [messageId]);
  return rows.length === 0 ? null : { photoId: rows[0].photo_id, chatRoomId: rows[0].chat_room_id, photo: rows[0].photo };
}

/**
 * The photos that the pod sent into chats in the last 24 hours, and the
 * moment at which it can send one more: { sent, nextAt }. Counted are the
 * rows of chat_photos that were written for the pod in that time. A
 * photo whose message its sender has deleted has no row any more and is
 * not counted. `nextAt` is the moment at which the pod has fewer than
 * `perDay` of them again: 24 hours after the oldest one that still has
 * to leave the count; null for a pod below the number.
 */
export async function photosOfLastDay(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT created_at FROM chat_photos
       WHERE anopod_id = $1 AND created_at > now() - interval '24 hours'
     )
     SELECT (SELECT count(*)::int FROM recent) AS sent,
            (SELECT created_at + interval '24 hours' FROM recent
             ORDER BY created_at
             OFFSET greatest((SELECT count(*) FROM recent) - $2::int, 0) LIMIT 1) AS next_at`,
    [anopodId, perDay],
  );
  return { sent: rows[0].sent, nextAt: rows[0].sent >= perDay ? rows[0].next_at : null };
}

/** Writes a photo's row on `client`: `photo` is the photo as it is stored, encrypted. */
export async function insertPhoto(client, { photoId, chatRoomId, messageId, anopodId, photo }) {
  await client.query('INSERT INTO chat_photos (photo_id, chat_room_id, message_id, anopod_id, photo) VALUES ($1, $2, $3, $4, $5)', [
    photoId,
    chatRoomId,
    messageId,
    anopodId,
    photo,
  ]);
}

/** Deletes the photo that was sent with the message `messageId`, on `client`; a message that has no photo deletes nothing. /delete-message calls it in the transaction that writes the delete's row. */
export async function deletePhotoOfMessage(client, messageId) {
  await client.query('DELETE FROM chat_photos WHERE message_id = $1', [messageId]);
}
