/**
 * The arithmetic of the business license (spec section 40): a calendar
 * month, the price of a day, how many months fit, and what a pod's
 * payments bought. Pure functions: no database, no call, no clock of their
 * own. An amount and a price are millionths of an anos as a BigInt. A
 * moment is a Date. A month is a calendar month in UTC.
 */

/** What a license payment carries in its paymentFor. */
export const LICENSE_PURPOSE = 'businessLicense';

/** A pod is paid at most this many months ahead, and one payment buys at most this many. */
export const MAX_MONTHS = 12;

/** A payment's own date in the one form this server reads: ISO 8601 in UTC with milliseconds, as the wallet writes it. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * A payment's createdAt as a Date, or null when it is not a string of the
 * wallet's form or names no real day (the 31st of February). A validator
 * takes any text that JavaScript reads as a date; this server counts by
 * one form alone, so a payment counts the same whoever reads it.
 */
export function momentOf(text) {
  if (typeof text !== 'string' || !MOMENT.test(text)) return null;
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return null;
  const moment = new Date(ms);
  return moment.toISOString() === text ? moment : null;
}

/**
 * `date` plus `months` calendar months, in UTC, the time of day kept;
 * `months` below zero goes back. A day that the target month does not have
 * becomes that month's last day: one month after the 31st of January is
 * the 28th of February, or the 29th in a leap year.
 */
export function addMonths(date, months) {
  const target = new Date(date.getTime());
  const day = target.getUTCDate();
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target;
}

/**
 * The price in force at `moment`: of `prices` (the record, the oldest
 * first, each { startsAt, price }) the row with the latest first day that
 * is not after it. Null when no price has started by then.
 */
export function priceAt(prices, moment) {
  let found = null;
  for (const row of prices) {
    if (row.startsAt.getTime() <= moment.getTime()) found = row;
  }
  return found;
}

/** The first price of the record whose first day is after `moment`, or null. */
export function priceAfter(prices, moment) {
  return prices.find((row) => row.startsAt.getTime() > moment.getTime()) ?? null;
}

/**
 * True when a pod may be paid until `until` at `moment`: at most
 * MAX_MONTHS months ahead. It is judged from the date back: `until` less
 * MAX_MONTHS months must not be after `moment`. Judged that way, a date
 * that is allowed at one moment is allowed at every later one. Judged
 * forward, from the moment plus MAX_MONTHS months, it would not be: on the
 * 29th of February that sum steps back to the 28th.
 */
function withinReach(until, moment) {
  return addMonths(until, -MAX_MONTHS).getTime() <= moment.getTime();
}

/**
 * How many whole months can be added at `moment` to a pod that is paid
 * until `paidUntil` (a Date, or null for a pod that never paid): the most
 * that is not above `wanted` and leaves the pod paid at most MAX_MONTHS
 * months ahead (withinReach). The time starts at the later of the two: a
 * pod whose date has passed pays from now, and a pod that is still paid
 * adds to its date. Returns { months, start, until }, until null for 0
 * months.
 */
export function monthsThatFit(paidUntil, moment, wanted = MAX_MONTHS) {
  const start = paidUntil !== null && paidUntil.getTime() > moment.getTime() ? paidUntil : moment;
  let months = Math.min(wanted, MAX_MONTHS);
  while (months > 0 && !withinReach(addMonths(start, months), moment)) months -= 1;
  return { months, start, until: months > 0 ? addMonths(start, months) : null };
}

/**
 * For a pod that is paid until `paidUntil` and to which no month can be
 * added at `moment`: the first moment at which one can, which is the date
 * one month on, less MAX_MONTHS months. A payment of one month dated that
 * moment fits, and one dated a millisecond before it does not. Null when a
 * month fits at `moment` already.
 */
export function addableFrom(paidUntil, moment) {
  if (paidUntil === null) return null;
  const from = addMonths(addMonths(paidUntil, 1), -MAX_MONTHS);
  return from.getTime() > moment.getTime() ? from : null;
}

/**
 * What a pod's license payments bought. `payments` are items of a
 * validator's /list-fund-payments, from all of the pod's spending
 * accounts, each with its accountId; `prices` is the record of prices, the
 * oldest first. The payments whose paymentFor is the license are gone
 * through in the order of the chain (their position). Each buys the whole
 * months that its amount covers at the price of its own day, at most what
 * fits (monthsThatFit); the time starts at the later of the payment's own
 * date and the date the payments before it reached. A payment whose date
 * cannot be read, or that was made on a day with no price, buys nothing.
 *
 * Returns { paidUntil, payments }: the date the pod is paid until (null
 * when nothing was bought), and each license payment with what it bought:
 * { transactionId, accountId, amount, createdAt, months, from, until },
 * months 0 and both dates null when it bought nothing. The same payments
 * and the same prices always give the same answer.
 */
export function countLicense(payments, prices) {
  const license = payments
    .filter((payment) => payment.paymentFor === LICENSE_PURPOSE)
    .sort((a, b) => a.position - b.position);
  let paidUntil = null;
  const counted = [];
  for (const payment of license) {
    const at = momentOf(payment.createdAt);
    const price = at === null ? null : priceAt(prices, at);
    let bought = { months: 0, start: null, until: null };
    if (price !== null) {
      const covered = BigInt(payment.amount) / price.price;
      const wanted = covered > BigInt(MAX_MONTHS) ? MAX_MONTHS : Number(covered);
      const fit = monthsThatFit(paidUntil, at, wanted);
      if (fit.months > 0) {
        bought = fit;
        paidUntil = fit.until;
      }
    }
    counted.push({
      transactionId: payment.transactionId,
      accountId: payment.accountId,
      amount: payment.amount,
      createdAt: payment.createdAt,
      months: bought.months,
      from: bought.months > 0 ? bought.start : null,
      until: bought.until,
    });
  }
  return { paidUntil, payments: counted };
}
