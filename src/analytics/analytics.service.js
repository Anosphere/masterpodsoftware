import { env } from '../config/env.js';
import { ok } from '../util/result.js';
import { dayNumberOf, dayText } from './active-daily-users.js';
import { countActiveDays } from './analytics.queries.js';

/**
 * The analytics: numbers about the use of the wallet, for the anoPods of
 * ANALYTICS_ANOPODS, which the analytics page shows them. For now one
 * thing: the active daily users. The counting itself is in
 * active-daily-users.js, and the delete of older days in
 * analytics.timer.js.
 */

/** How many UTC days before the current one the numbers are answered for. The timer deletes the rows of every day before them. */
export const DAYS_BEFORE = 2;

/**
 * POST /get-active-daily-users (level analytics). An empty body. The
 * number of active daily users of the current UTC day and of each of the
 * DAYS_BEFORE days before it, the newest first: a day with no row is 0.
 * `countedAt` is the moment of the counting, by this server's clock, from
 * which the three days are worked out too. Beyond the nonce's row of
 * every signed request it writes nothing, and it hands out no row and no
 * pod's id.
 */
export async function activeDailyUsers() {
  const now = Date.now();
  const today = dayNumberOf(now);
  const days = [];
  for (let back = 0; back <= DAYS_BEFORE; back += 1) days.push(dayText(today - back));
  const counted = await countActiveDays(days[days.length - 1], days[0]);
  return ok(200, {
    days: days.map((day) => ({ day, activeDailyUsers: counted.get(day) ?? 0 })),
    countedAt: new Date(now).toISOString(),
  });
}

/**
 * The line that the start prints about the analytics page: its address
 * and how many anoPods it is for, or that the two settings are not set,
 * with which no login is taken from such a page and nobody is answered
 * the numbers. The active daily users are counted either way. No pod's id
 * goes into the line.
 */
export function whetherAnalyticsIsOn() {
  if (env.analytics.origin === null) return 'analytics: no page (ANALYTICS_ORIGIN and ANALYTICS_ANOPODS are not set); the active daily users are counted';
  const pods = env.analytics.anopods.size;
  return `analytics: the page at ${env.analytics.origin}, for ${pods} ${pods === 1 ? 'anoPod' : 'anoPods'}; the active daily users are counted`;
}
