import { query } from '../db/pool.js';

/**
 * SQL for the active_daily_users table (db/schema.sql, the block of the
 * active daily users): one row says that an anoPod's wallet sent a signed
 * request on a UTC day.
 *
 * A day is handed over and handed back as text, YYYY-MM-DD. The pg package
 * makes a JavaScript Date at midnight of the process's own time zone out
 * of a DATE, which read as UTC is the day before on a machine east of
 * UTC, so no statement here hands a DATE back as it is.
 */

/**
 * How long the statement that writes a row waits for PostgreSQL's answer,
 * in milliseconds. No request waits for that statement, so nothing else
 * would end it when no answer comes: after this long the pg package ends
 * it with an error. The pool closes the connection of a statement that
 * ended with an error, this one and every other, and opens a new one
 * when it needs one.
 */
export const WRITE_WAIT_MS = 10_000;

/**
 * Writes the row of `anopodId` (a Buffer) for `day` when it is not there,
 * and writes nothing when it is. Resolves when PostgreSQL has answered;
 * rejects on its error, on a connection that was lost, and after
 * WRITE_WAIT_MS with no answer.
 */
export function insertActiveDay(day, anopodId) {
  return query({
    text: `INSERT INTO active_daily_users (day, anopod_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
    values: [day, anopodId],
    query_timeout: WRITE_WAIT_MS,
  });
}

/**
 * How many anoPods have a row on each day from `first` to `last`, both
 * included. Returns a Map from a day to its number; a day with no row is
 * not in it.
 */
export async function countActiveDays(first, last) {
  const { rows } = await query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, count(*)::int AS active
       FROM active_daily_users
      WHERE day BETWEEN $1 AND $2
      GROUP BY day`,
    [first, last],
  );
  return new Map(rows.map((row) => [row.day, row.active]));
}

/** Deletes the rows of every day before `day`. Returns how many rows it deleted. */
export async function deleteDaysBefore(day) {
  const { rowCount } = await query('DELETE FROM active_daily_users WHERE day < $1', [day]);
  return rowCount;
}
