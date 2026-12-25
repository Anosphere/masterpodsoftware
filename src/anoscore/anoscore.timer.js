import { workOutLevels } from './anoscore.queries.js';

/**
 * The timer of the anoScore, in the shape of src/help/help.timer.js: one
 * tick at boot, then every TIMER_EVERY_MS, started from src/server.js
 * after listen and stopped in its shutdown.
 *
 * A tick works every pod's anoScore and level out again, from all rows
 * of anoscore_points that are older than 48 hours, and writes a row of
 * anoscore_levels only where the anoScore or the level is another than
 * the row holds (workOutLevels in anoscore.queries.js has the
 * statement). So points come into an anoScore within the hour after
 * their 48 hours are over, and a row of points that was deleted leaves
 * the anoScore within the hour after its delete.
 *
 * Three masterpods run the timer at once on prod1, prod2 and prod3, each
 * from its own start on. Each tick works the same sums out from the same
 * rows: the first one that finds a change writes it, and the others
 * find nothing to write. The statement writes its rows in the order of
 * the pods' ids, so two ticks at the same moment do not wait for each
 * other in a ring.
 *
 * One tick at a time in a process: a tick that comes while one is under
 * way does nothing. A tick that fails logs one line and the next tick
 * runs. The log gets one line for a tick that wrote something, with the
 * number of rows alone: no pod's id, anoScore or level goes into it.
 */

/** How often the timer ticks, in milliseconds: once an hour. */
const TIMER_EVERY_MS = 3_600_000;

let timer = null;
let ticking = false;

/**
 * One tick: every pod's anoScore and level are worked out again. Returns
 * { changed }, how many rows of anoscore_levels this tick wrote; 0 for a
 * tick that came while one was under way. Never throws: a failure is one
 * line in the log.
 */
export async function tick() {
  const done = { changed: 0 };
  if (ticking) return done;
  ticking = true;
  try {
    done.changed = await workOutLevels();
  } catch (err) {
    console.error(`anoscore timer: failed: ${said(err)}`);
  } finally {
    ticking = false;
  }
  if (done.changed > 0) console.log(`anoscore timer: ${done.changed} pods have another anoScore or level`);
  return done;
}

/** What a log line says of an error: PostgreSQL's code for it, or the error's name, and never its words. */
function said(err) {
  return typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error');
}

/** Starts the timer: once now, then every TIMER_EVERY_MS. Starting it twice does nothing. */
export function startAnoscoreTimer() {
  if (timer !== null) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer; a tick already running finishes on its own. */
export function stopAnoscoreTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
