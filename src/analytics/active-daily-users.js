import { toHex } from '../util/ids.js';
import { WRITE_WAIT_MS, insertActiveDay } from './analytics.queries.js';

/**
 * The counting of the active daily users.
 *
 * A day is a UTC day, from 00:00:00 to 23:59:59 UTC, read from the clock
 * of the machine that this process runs on. An anoPod is an active daily
 * user of a day when its wallet sent at least one signed request on that
 * day. So the session check calls countActive for every signed request
 * that has passed its eight checks (src/auth/require-session.js), but for
 * one: the analytics page's own request for the numbers,
 * ACTIVE_DAILY_USERS_PATH, so that looking at the numbers makes nobody an
 * active daily user.
 *
 * The table active_daily_users needs one row for an anoPod and a day, and
 * a wallet that is open sends a signed request every few seconds. So this
 * process keeps a list in its own memory: the anoPods for which it has
 * already sent the statement that writes the row of the current day. An
 * anoPod that is in the list costs one look into the list and no
 * statement. One that is not is put into the list, and the statement is
 * sent. The request does not wait for it.
 *
 * The list is this process's own, and it is gone when the process ends.
 * With the setting WORKERS each worker has one, so on a day on which no
 * worker starts anew and no statement fails, the statement for one anoPod
 * is sent once at the most by each worker: the first writes the row, and
 * the others find it there (ON CONFLICT DO NOTHING). The list is emptied
 * when the day changes, so it never holds more than the anoPods of one
 * day: about 105 bytes for each.
 *
 * A statement that fails is one line in the log, and its anoPod leaves the
 * list again, so that the statement is sent at that anoPod's next signed
 * request. PostgreSQL's error, a connection that was lost and no answer
 * within WRITE_WAIT_MS all end that way. The line names no anoPod.
 */

/** The path of the one signed request that makes nobody an active daily user: the analytics page's request for the numbers. */
export const ACTIVE_DAILY_USERS_PATH = '/get-active-daily-users';

/** A day, in milliseconds. */
const DAY_MS = 86_400_000;

/** The UTC day of a moment, given in milliseconds since 1970: the number of whole days since 1970-01-01. */
export function dayNumberOf(moment) {
  return Math.floor(moment / DAY_MS);
}

/** A day's number as text, YYYY-MM-DD. */
export function dayText(dayNumber) {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);
}

/** The day that the list is of, as its number; null until the first signed request. */
let listDay = null;

/** The list: the ids, as hex, of the anoPods for which this process has sent the statement of listDay. */
const sent = new Set();

/**
 * A signed request of the pod `anopodId` (a Buffer) has passed its checks.
 * Returns at once: the statement, when one is sent, is waited for by
 * nobody. The key of the list is the id as hex of its 32 bytes, never the
 * text that the request carried: a request may spell an id as hex or as
 * base64.
 */
export function countActive(anopodId) {
  const day = dayNumberOf(Date.now());
  if (day !== listDay) {
    sent.clear();
    listDay = day;
  }
  const key = toHex(anopodId);
  if (sent.has(key)) return;
  sent.add(key);
  void writeRow(day, key, anopodId);
}

/** Sends the statement for one anoPod and one day. Never throws and never rejects: a failure is one line in the log, and the anoPod leaves the list when the list is still that day's. */
async function writeRow(day, key, anopodId) {
  try {
    await insertActiveDay(dayText(day), anopodId);
  } catch (err) {
    if (listDay === day) sent.delete(key);
    console.error(`active daily users: a row was not written: ${said(err)}`);
  }
}

/** What a log line says of an error: PostgreSQL's code for an error that PostgreSQL sent (such an error has a severity; one of the operating system has none), that no answer came, or the error's name, and never its words. */
function said(err) {
  if (typeof err?.severity === 'string' && typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code)) return `the database said ${err.code}`;
  if (err?.message === 'Query read timeout') return `no answer in ${WRITE_WAIT_MS / 1000} seconds`;
  return err?.name ?? 'Error';
}
