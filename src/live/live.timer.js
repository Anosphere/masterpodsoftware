import { findPerson } from '../calls/calls.livekit.js';
import { toHex } from '../util/ids.js';
import { closeRoom, endLiveStream } from './live.ends.js';
import { listOpenRooms, writeRoomClosed, writeSeen } from './live.queries.js';

/**
 * What the timer of the calls (src/calls/calls.timer.js) does for the
 * live streams at each of its ticks, every 15 seconds. The live streams
 * have no timer of their own: their rooms are asked for in the one
 * ListRooms request that the tick sends for the calls.
 *
 * A tick reads the live streams whose room LiveKit may still have
 * (liveRoomsOfTick): the running ones, and the ended ones whose room
 * this server has not yet seen gone. With LiveKit's answer, for each of
 * them (lookAfterLiveStreams):
 *
 * - LiveKit no longer has the room: that is written, and the end too
 *   when none is written. A restart of LiveKit ends every live stream
 *   this way.
 * - The end is written and LiveKit still has the room: DeleteRoom is
 *   sent again.
 * - It is not announced two minutes after its row was written: its end
 *   is written, and DeleteRoom is sent.
 * - It runs and is announced: LiveKit is asked with GetParticipant
 *   whether the streamer is in the room. The number of viewers is
 *   written when it has changed: LiveKit's number of people, less the
 *   streamer while LiveKit counts somebody who sends, which only the
 *   streamer can. The
 *   streamer is gone when LiveKit's record says so and LiveKit counts
 *   nobody who sends. The moment at which the timer first finds the
 *   streamer gone is written (gone_since) and is emptied when the
 *   streamer is back. Once it is GONE_SECONDS old, the end is written,
 *   with that moment as the time of the end, and DeleteRoom is sent.
 *
 * LiveKit's record of a person is written at events and is not behind
 * its count; the count is taken from the room itself and can be some
 * seconds old. The two can differ for those seconds, and the timer then
 * takes the streamer for there. One case is watched by a clock of its
 * own (no_sender_since): the record says that the streamer is there,
 * and nobody sends. When that has lasted GONE_SECONDS, the live stream
 * is ended too, with the moment at which it began as the time of the
 * end. It covers a record that an event left behind, and a streamer
 * who is connected and hands LiveKit nothing.
 *
 * Three masterpods run the timer at once on prod1, prod2 and prod3. Each
 * write is one statement or one transaction that changes a row only
 * while it has no end, so an end is written by whichever comes to the
 * live stream first, and the others find it written. While LiveKit gives
 * no answer to ListRooms, a tick changes nothing; when it gives no
 * answer to GetParticipant for one live stream, that live stream is left
 * as it is until the next tick. No id of a live stream, of a site or of
 * a pod goes into the log.
 */

/** How many seconds a live stream waits for a streamer who dropped out before this server ends it. */
const GONE_SECONDS = 120;

/** How many live streams one tick looks after at the most, the oldest first. */
const LIVE_STREAMS_AT_A_TICK = 500;

/** How many GetParticipant requests of one tick are on their way at the same moment. */
const ASKS_AT_ONCE = 10;

/** The live streams that a tick looks after, each with its row's values (live.queries.js, listOpenRooms). Their ids go into the tick's ListRooms request. */
export async function liveRoomsOfTick() {
  return listOpenRooms(LIVE_STREAMS_AT_A_TICK, GONE_SECONDS);
}

/**
 * Looks after one live stream of a tick. `room` is what LiveKit said of
 * its room, { people, senders }, or undefined when LiveKit does not have
 * it. Returns true when this call wrote the live stream's end.
 */
async function lookAfter(live, room) {
  if (room === undefined) {
    const ended = live.endedAt === null && (await endLiveStream(live.liveStreamId, 'room gone')) !== null;
    await writeRoomClosed(live.liveStreamId);
    return ended;
  }
  if (live.endedAt !== null) {
    await closeRoom(live.liveStreamId);
    return false;
  }
  if (live.postId === null) return live.overdue && (await endLiveStream(live.liveStreamId, 'not announced')) !== null;

  const streamer = await findPerson(live.liveStreamId, live.anopodId);
  if (streamer === null) return false;
  const senders = room.senders > 0;
  const watching = Math.max(0, room.people - (senders ? 1 : 0));
  // What the row holds is written again only when it differs from what LiveKit says now.
  const asWritten = live.watching === watching && (live.goneSince !== null) === (!streamer.there && !senders) && (live.noSenderSince !== null) === (streamer.there && !senders);
  const gone = asWritten ? live.gone : ((await writeSeen(live.liveStreamId, { watching, there: streamer.there, senders }, GONE_SECONDS))?.gone ?? false);
  if (!gone) return false;
  return (await endLiveStream(live.liveStreamId, 'streamer gone', GONE_SECONDS)) !== null;
}

/**
 * Looks after the live streams `open` of a tick, with `rooms`, the Map
 * that findRooms resolved with for their ids. At most ASKS_AT_ONCE of
 * them are under way at the same moment. Returns { ended, failed, why }:
 * how many ends this call wrote, for how many live streams a write
 * failed, and what the first of those failures was, as the timer's log
 * words it. Never throws.
 */
export async function lookAfterLiveStreams(open, rooms, said) {
  const done = { ended: 0, failed: 0, why: null };
  let next = 0;
  const worker = async () => {
    while (next < open.length) {
      const live = open[next];
      next += 1;
      try {
        if (await lookAfter(live, rooms.get(toHex(live.liveStreamId)))) done.ended += 1;
      } catch (err) {
        done.failed += 1;
        done.why ??= said(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(ASKS_AT_ONCE, open.length) }, worker));
  return done;
}
