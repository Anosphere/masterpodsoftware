import { toHex } from '../util/ids.js';
import { claimDue } from './site-payments.queries.js';
import { BEAT, settle } from './site-payments.service.js';

/**
 * The payment clock (spec section 45), in the shape of
 * src/dao/dao-clock.js: one tick at boot, then every CLOCK_EVERY_MS,
 * started from src/server.js after listen and stopped in its shutdown.
 *
 * It is the last resort that records a payment on a business site. The
 * payer's wallet asks for the check itself, right after the transfer
 * (/confirm-site-payment), and that is the fast way. But a wallet can be
 * closed and a phone can die, and no record may hang on whose page is
 * open. So once a minute this server takes every payment that is still
 * processing, began more than half a minute ago and is due, asks three
 * validators about each (site-payments.service.js settle), and marks the
 * ones complete whose transfer is written. In a payment's first ten
 * minutes it is due at every run, unless its payer's wallet asked in the
 * last fifty seconds, which is an ask as good as the clock's.
 *
 * A payment that is not complete after ten minutes is no longer handed
 * to the business. The clock still takes it, once right after those ten
 * minutes and then once an hour, for seven more days: the validators keep a transfer that they have approved
 * until they write again, however long they stand still, so a transfer
 * can be written late, and its payment is then complete after all. After
 * those days a payment whose transfer is still not written is deleted.
 *
 * A tick makes up to ROUNDS rounds. A round takes up to ROUND_SIZE
 * payments that are due, in one statement that marks each as taken now,
 * and asks about them side by side; a round that took fewer is the last.
 * Nothing is held while the validators are asked. Each payment is asked
 * about on its own: whatever throws for one is that payment's failure
 * and no other's. An ask that settles nothing, because fewer than three
 * validators answered or they do not agree, is written on its payment
 * (site-payments.service.js settle, releaseClaim): such a payment is due
 * again fifty seconds after it was taken, at any age, so the next tick
 * takes it anew, or the one after it when its own tick ran long, and no
 * round of the same tick does. An ask that got no
 * answer never counts as the ask, and a tick asks about one payment
 * once.
 *
 * Three masterpods run the clock at once on prod1, prod2 and prod3: a
 * payment that one of them took is not due for the others for the next
 * fifty seconds, and the write
 * that makes a payment complete locks the row and looks at it again. One
 * tick at a time in a process: a tick that comes while one is under way
 * does nothing. A tick that throws logs the error and the next one runs.
 */

/** How often the clock ticks, in milliseconds. */
const CLOCK_EVERY_MS = 60_000;

/** How many rounds one tick makes at most, and how many payments one round takes. */
const ROUNDS = 5;
const ROUND_SIZE = 20;

let timer = null;
let ticking = false;

/** One payment of a round: the validators are asked and the outcome written. An error is logged with the payment's id, not thrown. */
async function ask(payment) {
  try {
    await settle(payment, true);
  } catch (err) {
    console.error(`payment clock: payment ${toHex(payment.transactionId)} failed: ${err.message}`);
  }
}

/** One tick: the rounds. An error is logged, not thrown: the next tick runs. Returns how many payments it took. */
export async function tick() {
  if (ticking) return 0;
  ticking = true;
  let taken = 0;
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const due = await claimDue(ROUND_SIZE, BEAT);
      taken += due.length;
      await Promise.all(due.map(ask));
      if (due.length < ROUND_SIZE) break;
    }
  } catch (err) {
    console.error(`payment clock tick failed: ${err.message}`);
  } finally {
    ticking = false;
  }
  return taken;
}

/** Starts the clock: once now, then every CLOCK_EVERY_MS. Starting it twice does nothing. */
export function startPaymentClock() {
  if (timer !== null) return;
  timer = setInterval(tick, CLOCK_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the clock; a tick already running finishes on its own. */
export function stopPaymentClock() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
