import { dayNumberOf, dayText } from './active-daily-users.js';
import { deleteDaysBefore } from './analytics.queries.js';
import { DAYS_BEFORE } from './analytics.service.js';

/**
 * The timer of the analytics, in the shape of
 * src/anoscore/anoscore.timer.js: one tick at boot, then every
 * TIMER_EVERY_MS, started from src/server.js after listen and stopped in
 * its shutdown.
 *
 * A tick deletes the rows of active_daily_users that /get-active-daily-users
 * no longer answers: the rows of every day before the DAYS_BEFORE days
 * that precede the current UTC day. So a day's rows are deleted in the
 * first hour of the third UTC day after it: the rows of 22 December in
 * the first hour of 25 December. The rows are deleted by this timer and
 * never by whoever asks for the numbers.
 *
 * Three masterpods run the timer at once on prod1, prod2 and prod3, each
 * from its own start on. The one that comes first deletes the rows, and
 * the others find none. The statement names no row of the current day or
 * of the two before it, so it does not wait for the statements that
 * write those rows.
 *
 * One tick at a time in a process: a tick that comes while one is under
 * way does nothing. A tick that fails logs one line and the next tick
 * runs. The log gets one line for a tick that deleted something, with the
 * number of rows alone: no pod's id and no day goes into it.
 */

/** How often the timer ticks, in milliseconds: once an hour. */
const TIMER_EVERY_MS = 3_600_000;

let timer = null;
let ticking = false;

/**
 * One tick: the rows of the days that are no longer answered are deleted.
 * Returns { deleted }, how many rows this tick deleted; 0 for a tick that
 * came while one was under way. Never throws: a failure is one line in
 * the log.
 */
export async function tick() {
  const done = { deleted: 0 };
  if (ticking) return done;
  ticking = true;
  try {
    done.deleted = await deleteDaysBefore(dayText(dayNumberOf(Date.now()) - DAYS_BEFORE));
  } catch (err) {
    console.error(`analytics timer: failed: ${said(err)}`);
  } finally {
    ticking = false;
  }
  if (done.deleted > 0) console.log(`analytics timer: ${done.deleted} rows of older days deleted`);
  return done;
}

/** What a log line says of an error: PostgreSQL's code for an error that PostgreSQL sent (such an error has a severity; one of the operating system has none), or the error's name, and never its words. */
function said(err) {
  return typeof err?.severity === 'string' && typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error');
}

/** Starts the timer: once now, then every TIMER_EVERY_MS. Starting it twice does nothing. */
export function startAnalyticsTimer() {
  if (timer !== null) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer; a tick already running finishes on its own. */
export function stopAnalyticsTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
