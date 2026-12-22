import { callsAreOn, deleteRoom } from '../calls/calls.livekit.js';
import { withTransaction } from '../db/transaction.js';
import { findRunningOfPost, writeEnd, writeRoomClosed } from './live.queries.js';

/**
 * How a live stream of a site ends. There are six ways, and each writes
 * the same things in one transaction (writeEnd in live.queries.js): the
 * end and how it came, and the number of different members who watched,
 * which is the number of the viewers' rows; those rows are deleted in
 * the same transaction.
 *
 * After the end is written, LiveKit is asked to close the room
 * (DeleteRoom): everybody in it is put out, and each wallet is told that
 * the room was deleted, so the live picture stops at once on every
 * screen. When LiveKit gives no answer, the end stays written, and the
 * timer of the calls sends DeleteRoom again at each of its runs until
 * LiveKit no longer has the room (live.timer.js). So a live stream
 * whose end is written can go on at LiveKit only for as long as LiveKit
 * does not answer this server.
 *
 * The file stands apart from live.service.js because the delete and the
 * take-down of a post (src/sites/) end a live stream too, and
 * live.service.js itself leans on src/sites/.
 */

/**
 * Asks LiveKit to close the room of the live stream `liveStreamId` (a
 * Buffer), and writes that the room is closed when LiveKit says so or
 * says that it does not have it. When LiveKit gives no answer nothing is
 * written, and the timer asks again. With live streams off this server
 * has no address to ask and sends nothing. Never throws: the end that
 * came before it is written, and its request is answered.
 */
export async function closeRoom(liveStreamId) {
  if (!callsAreOn()) return;
  try {
    if (await deleteRoom(liveStreamId)) await writeRoomClosed(liveStreamId);
  } catch (err) {
    console.error(`live streams: a closed room was not written: ${typeof err?.code === 'string' ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
  }
}

/**
 * Ends the live stream `liveStreamId` in a transaction of its own, and
 * then has LiveKit close its room. `by` is how it ended. With
 * `goneSeconds`, the timer's end for a streamer who is gone, the end is
 * written only while the row still says so (writeEnd). Returns
 * { endedAt, watched }, or null when no end was written.
 */
export async function endLiveStream(liveStreamId, by, goneSeconds = null) {
  const ended = await withTransaction((client) => writeEnd(client, liveStreamId, by, goneSeconds));
  if (ended !== null) await closeRoom(liveStreamId);
  return ended;
}

/**
 * On `client`, inside the transaction that has just removed the post
 * `postId`: ends the running live stream of that post, if it is one's.
 * `by` is post deleted or post taken down. Returns the live stream's id,
 * a Buffer, when an end was written, and null otherwise. The caller has
 * LiveKit close the room with closeRoom once its transaction is
 * committed.
 */
export async function endLiveStreamOfPost(client, postId, by) {
  const liveStreamId = await findRunningOfPost(client, postId);
  if (liveStreamId === null) return null;
  return (await writeEnd(client, liveStreamId, by)) === null ? null : liveStreamId;
}
