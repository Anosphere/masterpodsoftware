import { callsAreOn, findRooms } from './calls.livekit.js';
import { listRunningCalls } from './calls.queries.js';
import { writeEnd } from './calls.service.js';
import { liveRoomsOfTick, lookAfterLiveStreams } from '../live/live.timer.js';
import { toHex } from '../util/ids.js';

/**
 * The timer of the calls, in the shape of src/help/help.timer.js: one
 * tick at boot, then every TIMER_EVERY_MS, started from src/server.js
 * after listen and stopped in its shutdown. With calls off it is not
 * started.
 *
 * It is how this server finds out that a call has ended by itself. A
 * call is over for its people when the last of them has left it, and
 * LiveKit closes it some seconds later; a call that the person in charge
 * of it ended for everybody has its end written by that request
 * (calls.service.js). A tick reads the calls whose end is not written
 * yet. When there are none, it sends nothing. Otherwise it asks LiveKit,
 * in one request, which of them LiveKit still has, and writes the end of
 * each call that LiveKit no longer has, each in a transaction of its own
 * (writeEnd in calls.service.js). While LiveKit gives no answer, a tick
 * changes nothing: the calls stay as they are written until LiveKit
 * answers again.
 *
 * Three masterpods run the timer at once on prod1, prod2 and prod3. An
 * end is written by whichever comes to the call first, and the others
 * find it written.
 *
 * The same tick looks after the live streams of the sites
 * (src/live/live.timer.js, which says what it does for each). It reads
 * the live streams whose room LiveKit may still have, asks for their
 * rooms in the one ListRooms request, together with the calls, and
 * hands LiveKit's answer on. When there are neither running calls nor
 * such live streams, it sends nothing.
 *
 * One tick at a time in a process: a tick that comes while one is under
 * way does nothing. A tick in which a write failed logs one line and the
 * next tick runs. The log gets one line for a tick that wrote an end,
 * with the number alone, for the calls and for the live streams each: no
 * id of a call, of a chat, of a live stream or of a pod goes into it.
 */

/** How often the timer ticks, in milliseconds. */
const TIMER_EVERY_MS = 15_000;

/** How many running calls one tick asks LiveKit about at the most, the oldest first. */
const CALLS_AT_A_TICK = 500;

let timer = null;
let ticking = false;

/**
 * One tick. Returns { ended, liveEnded }, how many calls' ends and how
 * many live streams' ends this tick wrote; both 0 for a tick that came
 * while one was under way, for one that found neither a running call
 * nor a live stream to look after, and for one that LiveKit did not
 * answer. Never throws.
 */
export async function tick() {
  const done = { ended: 0, liveEnded: 0 };
  if (ticking) return done;
  ticking = true;
  let notWritten = 0;
  let why = null;
  let live = { ended: 0, failed: 0, why: null };
  try {
    const [running, open] = await Promise.all([listRunningCalls(CALLS_AT_A_TICK), liveRoomsOfTick()]);
    if (running.length === 0 && open.length === 0) return done;
    const rooms = await findRooms([...running, ...open.map((one) => one.liveStreamId)]);
    if (rooms === null) return done;
    for (const callId of running) {
      if (rooms.has(toHex(callId))) continue;
      try {
        if (await writeEnd(callId)) done.ended += 1;
      } catch (err) {
        notWritten += 1;
        why ??= said(err);
      }
    }
    live = await lookAfterLiveStreams(open, rooms, said);
    done.liveEnded = live.ended;
  } catch (err) {
    console.error(`calls timer: failed: ${said(err)}`);
  } finally {
    ticking = false;
  }
  if (notWritten > 0) console.error(`calls timer: the end of ${notWritten} calls was not written: ${why}`);
  if (live.failed > 0) console.error(`calls timer: ${live.failed} live streams were not looked after: ${live.why}`);
  if (done.ended > 0) console.log(`calls timer: ${done.ended} calls ended`);
  if (done.liveEnded > 0) console.log(`calls timer: ${done.liveEnded} live streams ended`);
  return done;
}

/** What a log line says of an error: PostgreSQL's code for it, or the error's name, and never its words. */
function said(err) {
  return typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error');
}

/** Starts the timer: once now, then every TIMER_EVERY_MS. With calls off, and when it is started already, it does nothing. */
export function startCallsTimer() {
  if (timer !== null || !callsAreOn()) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer; a tick already running finishes on its own. */
export function stopCallsTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
