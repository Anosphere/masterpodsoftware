import { closePool, pool } from '../src/db/pool.js';
import { momentOf, priceAt } from '../src/license/license-count.js';
import { listPrices, putPrice, removePrice } from '../src/license/license.queries.js';

/**
 * The record of prices of the business license (spec section 40): what one
 * month costs, in anos, from which day on. No route writes it. With no
 * word it prints the record:
 *
 *   npm run license-price
 *
 * With a first day and a price it writes one price and prints the record:
 *
 *   npm run license-price -- <first day> <anos for one month>
 *
 * With a first day and the word remove it takes that price out again:
 *
 *   npm run license-price -- <first day> remove
 *
 * The first day is a day, 2027-03-01, and the price holds from 00:00 UTC
 * of it. That moment must be at least 15 minutes ahead. A price whose
 * first day has come is what payments were counted by, and a validator
 * takes a payment dated up to ten minutes ahead of its own clock; such a
 * price is not written, not replaced and not taken out here. A price that
 * is still ahead can be written again with the same first day, and the new
 * one takes its place. The price is a number of anos above zero and below
 * one thousand million, with at most six decimals: 1, 2.5, 0.25.
 *
 * Exits 2 on a wrong word, 1 on a first day that is not ahead or, with
 * remove, has no price, and 3 when the database gave an error.
 */

/** A day: the price holds from 00:00 UTC of it. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Anos below one thousand million, with at most six decimals. Twelve months of the highest price still fit a payment's amount. */
const ANOS = /^(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$/;

/** Millionths in one anos. */
const MILLIONTHS = 1_000_000n;

/** How far ahead a first day must be. A validator takes a payment dated up to ten minutes ahead of its clock. */
const MIN_AHEAD_MS = 15 * 60_000;

const USAGE = 'usage: npm run license-price -- <first day, as 2027-03-01> <anos for one month, as 1 or 2.5, or the word remove>';

/** Anos as typed, in millionths as a BigInt; null for anything else, and for zero. */
function millionthsOf(text) {
  if (typeof text !== 'string' || !ANOS.test(text)) return null;
  const [whole, decimals = ''] = text.split('.');
  const millionths = BigInt(whole) * MILLIONTHS + BigInt(decimals.padEnd(6, '0'));
  return millionths > 0n ? millionths : null;
}

/** Millionths as anos in words: 1000000n is "1", 2500000n is "2.5". */
function anosOf(millionths) {
  const whole = millionths / MILLIONTHS;
  const rest = (millionths % MILLIONTHS).toString().padStart(6, '0').replace(/0+$/, '');
  return rest === '' ? `${whole}` : `${whole}.${rest}`;
}

/** The record, one line a price, with the one in force marked. */
async function printRecord() {
  const prices = await listPrices();
  const now = new Date();
  const inForce = priceAt(prices, now);
  if (prices.length === 0) console.log('The record of prices is empty: no license payment is taken.');
  for (const row of prices) {
    const mark = row === inForce ? 'in force' : row.startsAt.getTime() > now.getTime() ? 'ahead' : 'past';
    console.log(`from ${row.startsAt.toISOString()}: ${anosOf(row.price)} anos for one month (${mark})`);
  }
}

/** Runs the words of the command line and returns the exit code. */
async function run([dayWord, priceWord, ...more]) {
  if (dayWord === undefined) {
    await printRecord();
    return 0;
  }
  const startsAt = typeof dayWord === 'string' && DAY.test(dayWord) ? momentOf(`${dayWord}T00:00:00.000Z`) : null;
  const price = priceWord === 'remove' ? null : millionthsOf(priceWord);
  if (startsAt === null || (priceWord !== 'remove' && price === null) || more.length > 0) {
    console.error(USAGE);
    return 2;
  }
  if (startsAt.getTime() < Date.now() + MIN_AHEAD_MS) {
    console.error(`${startsAt.toISOString()} is not at least 15 minutes ahead: a price is written or taken out only while its first day has not come. Nothing was changed.`);
    return 1;
  }
  if (priceWord === 'remove') {
    if (!(await removePrice(pool, startsAt))) {
      console.error(`No price starts at ${startsAt.toISOString()}. Nothing was changed.`);
      return 1;
    }
    console.log(`Taken out: the price from ${startsAt.toISOString()}.`);
  } else {
    await putPrice(pool, startsAt, price);
    console.log(`Written: from ${startsAt.toISOString()} one month costs ${anosOf(price)} anos.`);
  }
  await printRecord();
  return 0;
}

let exitCode;
try {
  exitCode = await run(process.argv.slice(2));
} catch (err) {
  console.error(`The database gave an error: ${err.message}`);
  exitCode = 3;
} finally {
  await closePool();
}
process.exit(exitCode);
