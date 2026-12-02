import { findAccount } from '../anos-accounts/anos-accounts.queries.js';
import { findBusinessPod } from '../business/business-pods.queries.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { notifyOnce } from '../notifications/notifications.queries.js';
import { BAD_SHAPE, integerOption, isSiteText, ownBusiness } from '../sites/sites.service.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { askValidators } from './confirm.client.js';
import {
  claimOne,
  clearPayAccount,
  countPayButtons,
  countPaymentsSince,
  deleteGivenUp,
  deletePayButton,
  findPayAccount,
  findPayButton,
  findPayment,
  insertPayButton,
  insertPayment,
  listPayButtons,
  listPaymentsOf,
  lockPayment,
  lockPod,
  markBefore,
  markComplete,
  releaseClaim,
  setPayAccount,
  updatePayButton,
} from './site-payments.queries.js';

/**
 * Paying on a business site (spec section 45). A pod pays a business on
 * the business's site, with anos. The payment is a plain transfer between
 * two anos accounts, built and signed by the payer's wallet and written
 * by the validators. This server never moves anos. It keeps the record of
 * who paid which business, what for and how much, so that a business is
 * never paid by somebody it cannot name.
 *
 * How one payment goes:
 *
 *   1. The payer's wallet builds the transfer, and so knows its id.
 *      /start-site-payment writes the payment's row, as "processing",
 *      and answers ready. The business sees the row from that moment.
 *   2. Only then the wallet sends the transfer to a validator.
 *   3. The validators write the transfer.
 *   4. The row becomes "complete", and the business is told once. Two
 *      things bring that about. /confirm-site-payment, which the payer's
 *      wallet sends once the transfer has left its account's waiting
 *      list: the fast way. And this server's own clock, once a minute
 *      (payment-clock.js): the last resort, which needs nobody's page.
 *
 * A business takes payments once it has picked the account that receives
 * (/set-site-pay-account) and while its license is paid. It can make pay
 * buttons, each with what a payment is for and what one of it costs; a
 * payer picks a button and a quantity, or pays an amount of their own
 * with the open Pay.
 *
 * Whether a transfer is written is asked of three validators, picked by
 * chance (confirm.client.js); a payment is complete only when all three
 * say so, and say that it was written after the payment began: a
 * transfer that was sent before is no payment on a site.
 *
 * Each function runs its route's checks in the spec's order and returns
 * ok(status, body) or refuse(status, reason).
 */

/** What a payment is for has at most this many characters: a pay button's words, and what a payer types with the open Pay. */
const WHAT_MAX_CHARS = 100;

/** A business has at most this many pay buttons. */
const BUTTONS_MAX = 20;

/** A payer picks at most this many of what a pay button names. */
const QUANTITY_MAX = 99;

/** One pod starts at most this many payments in PAYMENTS_WINDOW_MINUTES minutes, over all sites. */
const PAYMENTS_MAX = 20;
const PAYMENTS_WINDOW_MINUTES = 60;

/**
 * The clock's beat, and how long a payment that is not complete is kept
 * (site-payments.queries.js claimDue reads it): a payment is asked about
 * once it began more than `afterSeconds` seconds ago; in its first
 * `shownMinutes` minutes whenever its last ask is more than
 * `everySeconds` seconds old, which is every run of the clock, a minute
 * apart, unless its payer's wallet asked meanwhile; once more right
 * after those minutes; and from then on whenever its last ask is more
 * than `laterEveryMinutes` minutes old. An ask that settled nothing is
 * followed by the next `everySeconds` seconds later, at any age.
 * `shownMinutes` is also how long a payment that is not complete is
 * handed to the business, and how long its payer's own question makes
 * this server ask the validators.
 */
export const BEAT = Object.freeze({ afterSeconds: 30, shownMinutes: 10, everySeconds: 50, laterEveryMinutes: 60 });

/** A payment that is still not complete this long after it began is deleted at the next ask that finds no transfer: the ten minutes, and seven days more. */
const KEPT_MINUTES = BEAT.shownMinutes + 7 * 24 * 60;

/** A payer's question about one payment makes this server ask the validators once in this many seconds at the most. The wallet asks every five seconds. */
const CONFIRM_EVERY_SECONDS = 3;

/** Defaults and ceilings of the list of a business's payments. */
const PAYMENTS_DEFAULT_LIMIT = 20;
const PAYMENTS_MAX_LIMIT = 50;

/** The largest amount a transfer carries: what a BIGINT holds (anossoftware spec 9). */
const MAX_AMOUNT = 2n ** 63n - 1n;

/** An amount on the wire: millionths of an anos as a decimal string, above zero, at most 19 digits. */
const AMOUNT = /^[1-9][0-9]{0,18}$/;

/** The amount of a wire value as a BigInt, or null when it is no amount a transfer can carry. */
function amountOf(value) {
  if (typeof value !== 'string' || !AMOUNT.test(value)) return null;
  const amount = BigInt(value);
  return amount <= MAX_AMOUNT ? amount : null;
}

/** True for what a payment is for: a text of 1 to WHAT_MAX_CHARS characters that is not blank. */
function isWhat(value) {
  return isSiteText(value, WHAT_MAX_CHARS) && value.trim() !== '';
}

/** True when the wire value is there: not undefined and not null. */
function named(value) {
  return value !== undefined && value !== null;
}

/** A time in its wire form. */
function iso(time) {
  return time.toISOString();
}

/**
 * POST /set-site-pay-account (setup). Body { accountId }: the anos
 * account that the caller, a business pod, is paid into on its site, or
 * null, which takes the pick away, so that nobody can pay there. The
 * account is one of the caller's own, of any type. 403 not a business
 * pod for anybody else; 404 account not found for an account that is not
 * the caller's.
 */
export async function setAccount(anopod, body) {
  if (!isObject(body) || !(body.accountId === null || typeof body.accountId === 'string')) return refuse(400, BAD_SHAPE);
  const { result } = await ownBusiness(anopod, false);
  if (result) return result;
  if (body.accountId === null) {
    await clearPayAccount(anopod.anopodId);
    return ok(200, { anopodId: toHex(anopod.anopodId), payTo: null });
  }
  const accountId = decodeId(body.accountId);
  if (accountId === null) return refuse(400, 'invalid accountId');
  const account = await findAccount(accountId);
  if (account === null || !account.anopodId.equals(anopod.anopodId)) return refuse(404, 'account not found');
  await setPayAccount(anopod.anopodId, accountId);
  return ok(200, { anopodId: toHex(anopod.anopodId), payTo: toHex(accountId) });
}

/** The amount of a pay button from its wire value, as a BigInt: an amount of which QUANTITY_MAX still fit a transfer. Null otherwise. */
function buttonAmountOf(value) {
  const amount = amountOf(value);
  return amount !== null && amount * BigInt(QUANTITY_MAX) <= MAX_AMOUNT ? amount : null;
}

/**
 * POST /create-site-pay-button (setup). Body { what, amount }: what a
 * payment by this button is for, 1 to 100 characters, and what one of it
 * costs, millionths of an anos as a decimal string. Only a business pod
 * whose license is paid; it has BUTTONS_MAX buttons at the most (403 pay
 * button limit reached). The count and the write are one transaction
 * under the pod's lock, so two buttons made at the same moment cannot
 * both pass on the same count. Answers the new button's id and the
 * business's buttons as they then stand.
 */
export async function createButton(anopod, body) {
  if (!isObject(body) || typeof body.what !== 'string' || typeof body.amount !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = await ownBusiness(anopod, true);
  if (result) return result;
  if (!isWhat(body.what)) return refuse(400, 'invalid what');
  const amount = buttonAmountOf(body.amount);
  if (amount === null) return refuse(400, 'invalid amount');

  const buttonId = randomId();
  const written = await withTransaction(async (client) => {
    await lockPod(client, anopod.anopodId);
    if ((await countPayButtons(client, anopod.anopodId)) >= BUTTONS_MAX) return false;
    await insertPayButton(client, { anopodId: anopod.anopodId, buttonId, what: body.what, amount });
    return true;
  });
  if (!written) return refuse(403, 'pay button limit reached');
  return ok(201, { buttonId: toHex(buttonId), buttons: await listPayButtons(anopod.anopodId) });
}

/**
 * POST /edit-site-pay-button (setup). Body { buttonId, what, amount }:
 * new words and a new amount for one of the caller's pay buttons. Only a
 * business pod whose license is paid. 404 pay button not found. A
 * payment that was made by the button before keeps the words and the
 * amount it was made with. Answers the business's buttons as they then
 * stand.
 */
export async function editButton(anopod, body) {
  if (!isObject(body) || typeof body.buttonId !== 'string' || typeof body.what !== 'string' || typeof body.amount !== 'string') {
    return refuse(400, BAD_SHAPE);
  }
  const { result } = await ownBusiness(anopod, true);
  if (result) return result;
  const buttonId = decodeId(body.buttonId);
  if (buttonId === null) return refuse(400, 'invalid buttonId');
  if (!isWhat(body.what)) return refuse(400, 'invalid what');
  const amount = buttonAmountOf(body.amount);
  if (amount === null) return refuse(400, 'invalid amount');

  if (!(await updatePayButton(anopod.anopodId, buttonId, body.what, amount))) return refuse(404, 'pay button not found');
  return ok(200, { buttonId: toHex(buttonId), buttons: await listPayButtons(anopod.anopodId) });
}

/**
 * POST /delete-site-pay-button (setup). Body { buttonId }. A business
 * pod deletes one of its pay buttons, also while its license is not
 * paid. 404 pay button not found. Answers the business's buttons as they
 * then stand.
 */
export async function deleteButton(anopod, body) {
  if (!isObject(body) || typeof body.buttonId !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = await ownBusiness(anopod, false);
  if (result) return result;
  const buttonId = decodeId(body.buttonId);
  if (buttonId === null) return refuse(400, 'invalid buttonId');

  if (!(await deletePayButton(anopod.anopodId, buttonId))) return refuse(404, 'pay button not found');
  return ok(200, { buttonId: toHex(buttonId), deleted: true, buttons: await listPayButtons(anopod.anopodId) });
}

/** True when the row that is there for a transfer is this very payment, sent a second time: the same payer, business, accounts, amount, button, quantity and words. */
function isSamePayment(row, wanted) {
  return (
    row.anopodId.equals(wanted.anopodId) &&
    row.anopodIdTo.equals(wanted.anopodIdTo) &&
    row.accountId.equals(wanted.accountId) &&
    row.accountIdTo.equals(wanted.accountIdTo) &&
    row.amount === wanted.amount &&
    (row.buttonId === null ? wanted.buttonId === null : wanted.buttonId !== null && row.buttonId.equals(wanted.buttonId)) &&
    row.quantity === wanted.quantity &&
    row.what === wanted.what
  );
}

/**
 * POST /start-site-payment (setup). The payer's wallet has built the
 * payment's transfer and tells this server before it sends it. Body
 * { anopodIdTo, transactionId, accountId, accountIdTo, amount } and
 * either { buttonId, quantity, what }, for a payment by one of the
 * business's pay buttons, with the button's words as the payer's wallet
 * showed them, or { what }, optional, for a payment by the open Pay:
 * the business that is paid, the transfer's id, the account it leaves,
 * the account it arrives in and its amount, millionths of an anos as a
 * decimal string. The payer is the caller, never a value of the body,
 * so nobody pays under another pod's name.
 *
 * The checks, in order: the shape; the four ids and the amount; the
 * button's id and the quantity, 1 to 99; the words, at most 100
 * characters; the business has a site (404 site not found), it is
 * not the caller's own (400 your own site), and its license is paid
 * (403 business not active); the account that pays is the caller's (403
 * not your account) and a spending account, the one kind that sends a
 * plain transfer (403 not a spending account); the account that
 * receives is the one the business picked (409 pay account changed,
 * also when it has picked none); for a button, the business has it,
 * its words are the ones the payer was shown, and the amount is the
 * button's amount times the quantity (409 pay button changed for all
 * three: the wallet read the buttons before the business changed them).
 * Then, in one transaction under the caller's lock: a
 * transfer that has a row already is answered ready again when it is
 * this very payment and still processing, and 409 payment already
 * started otherwise, also for this very payment once it is complete or
 * marked as no payment: its transfer is with the validators then; the
 * caller has started fewer than PAYMENTS_MAX payments in the last hour
 * (429 too many payments this hour); the row is written, as processing.
 *
 * 201 { ready: true }, or 200 { ready: true } for a payment that was
 * started before. Only then does the wallet send the transfer.
 */
export async function start(anopod, body) {
  if (!isObject(body) || ['anopodIdTo', 'transactionId', 'accountId', 'accountIdTo', 'amount'].some((field) => typeof body[field] !== 'string')) {
    return refuse(400, BAD_SHAPE);
  }
  const byButton = named(body.buttonId);
  if (byButton ? typeof body.buttonId !== 'string' || typeof body.what !== 'string' : named(body.quantity) && body.quantity !== 1) return refuse(400, BAD_SHAPE);
  if (!byButton && named(body.what) && typeof body.what !== 'string') return refuse(400, BAD_SHAPE);

  const anopodIdTo = decodeId(body.anopodIdTo);
  if (anopodIdTo === null) return refuse(400, 'invalid anopodIdTo');
  const transactionId = decodeId(body.transactionId);
  if (transactionId === null) return refuse(400, 'invalid transactionId');
  const accountId = decodeId(body.accountId);
  if (accountId === null) return refuse(400, 'invalid accountId');
  const accountIdTo = decodeId(body.accountIdTo);
  if (accountIdTo === null) return refuse(400, 'invalid accountIdTo');
  const amount = amountOf(body.amount);
  if (amount === null) return refuse(400, 'invalid amount');
  const buttonId = byButton ? decodeId(body.buttonId) : null;
  if (byButton && buttonId === null) return refuse(400, 'invalid buttonId');
  const quantity = byButton ? body.quantity : 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > QUANTITY_MAX) return refuse(400, 'invalid quantity');
  let what = null;
  if (byButton) {
    if (!isWhat(body.what)) return refuse(400, 'invalid what');
  } else if (named(body.what) && body.what.trim() !== '') {
    if (!isWhat(body.what)) return refuse(400, 'invalid what');
    what = body.what;
  }

  const business = await findBusinessPod(anopodIdTo);
  if (business === null || business.paidUntil === null) return refuse(404, 'site not found');
  if (anopodIdTo.equals(anopod.anopodId)) return refuse(400, 'your own site');
  if (!business.active) return refuse(403, 'business not active');

  const account = await findAccount(accountId);
  if (account === null || !account.anopodId.equals(anopod.anopodId)) return refuse(403, 'not your account');
  if (account.accountType !== 'spending') return refuse(403, 'not a spending account');

  const payTo = await findPayAccount(anopodIdTo);
  if (payTo === null || !payTo.equals(accountIdTo)) return refuse(409, 'pay account changed');

  if (byButton) {
    const button = await findPayButton(anopodIdTo, buttonId);
    if (button === null || button.what !== body.what || button.amount * BigInt(quantity) !== amount) return refuse(409, 'pay button changed');
    what = button.what;
  }

  const wanted = { transactionId, anopodIdTo, anopodId: anopod.anopodId, accountId, accountIdTo, amount, buttonId, what, quantity };
  let outcome;
  try {
    outcome = await withTransaction(async (client) => {
      await lockPod(client, anopod.anopodId);
      const there = await findPayment(transactionId, client);
      if (there !== null) return isSamePayment(there, wanted) && there.state === 'processing' ? 'again' : 'taken';
      if ((await countPaymentsSince(client, anopod.anopodId, PAYMENTS_WINDOW_MINUTES)) >= PAYMENTS_MAX) return 'full';
      await insertPayment(client, wanted);
      return 'new';
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    outcome = 'taken';
  }
  if (outcome === 'taken') return refuse(409, 'payment already started');
  if (outcome === 'full') return refuse(429, 'too many payments this hour');
  return ok(outcome === 'new' ? 201 : 200, { ready: true });
}

/**
 * Marks a payment complete, in one transaction: the lock of the business
 * that is paid, then the payment's row, locked, then the business's
 * notification, then the mark, in that order (site-payments.queries.js
 * says why). The business is told once: a second payment that completes
 * while the first one's notification is unread writes none. Returns the
 * moment the payment was completed, which is an earlier one when it was
 * complete already, or null when the row is gone.
 *
 * `payment` is the row as it was when the validators were asked. A row
 * that is processing now has to be that one, by its running number: a
 * row can be given up and deleted, and another payment started under
 * the same transfer's id, with another business, another amount or
 * other words, while an ask about the first is under way. Such a row is
 * not the payment that the validators said yes to, and is left as it
 * is. A row that is complete is looked at first, and answered as
 * complete: another ask has completed the payment meanwhile, and it has
 * a new running number since then. (Were it another payment under the
 * same transfer's id, three validators have said yes for it to this
 * very transfer, with these accounts and this amount: the answer is
 * true of it too.) A row in the state "before" that three validators
 * now say yes to is completed like one that is processing: their
 * moments lay around the edge of the clocks' room.
 */
async function complete(payment, position) {
  return withTransaction(async (client) => {
    await lockPod(client, payment.anopodIdTo);
    const row = await lockPayment(client, payment.transactionId);
    if (row === null) return null;
    if (row.state === 'complete') return row.completedAt;
    if (row.seq !== payment.seq) return null;
    await notifyOnce(client, row.anopodIdTo, 'sitePaymentReceived', row.anopodIdTo);
    const completedAt = await markComplete(client, row.transactionId, position);
    console.log(`site payments: payment ${toHex(row.transactionId)} complete, its transfer is at position ${position}`);
    return completedAt;
  });
}

/**
 * Asks three validators about a payment that is processing, and acts on
 * what they say (confirm.client.js): all three say that the transfer is
 * written, and the payment is complete; none says that such a transfer
 * is written at all, and a payment that began more than KEPT_MINUTES
 * minutes ago is given up and its row deleted; all three have it, written
 * before the payment began, and the row is marked as no payment; anything
 * else leaves the payment as it is, but for the clock's mark that the ask
 * settled nothing. /confirm-site-payment and the clock both come through
 * here, each with a row that it has just taken (claimOne, claimDue).
 * Returns { state: 'complete', completedAt }; { state: 'processing',
 * checked: false } when fewer than three validators answered;
 * { state: 'processing', checked: true, written } with what the three
 * said, 'none', 'some' or 'before'; or { state: 'gone' } for a row that
 * is deleted, or that is no longer the payment that was asked about.
 *
 * `byClock` is true for the clock's ask. An ask of the clock's that
 * settles nothing, because fewer than three validators answered or they
 * do not agree, must not count as its ask: the row is marked as
 * unanswered, and the clock's next run takes it anew. A payer's own ask
 * writes no such mark: the clock takes the payment within a minute
 * anyway, since a payer's question is taken in the payment's first ten
 * minutes alone.
 *
 * 'before': all three validators have the transfer, and every one of
 * them wrote it before the payment began. That is no yes and no "not
 * written". The row gets the state "before", once, with one loud line
 * in the log that names the validators and their moments: it is an old
 * transfer that somebody started as a payment afterwards, or this
 * server's database and the validators stand more than ten minutes
 * apart. Such a row is no payment: no list hands it out, nobody asks
 * about it again, and it is never deleted, so that a row of a real
 * payment that a wrong clock put there is still there to be put right
 * by hand.
 */
export async function settle(payment, byClock = false) {
  const answer = await askValidators(
    {
      transactionId: toHex(payment.transactionId),
      accountId: toHex(payment.accountId),
      accountIdTo: toHex(payment.accountIdTo),
      amount: payment.amount.toString(),
    },
    payment.createdAt,
  );
  if (!answer.asked) {
    if (byClock) await releaseClaim(payment.transactionId, payment.seq);
    return { state: 'processing', checked: false };
  }
  if (answer.written === 'all') {
    const completedAt = await complete(payment, answer.position);
    return completedAt === null ? { state: 'gone' } : { state: 'complete', completedAt };
  }
  if (answer.written === 'some') {
    console.log(`site payments: the validators do not agree whether the transfer ${toHex(payment.transactionId)} is written`);
    if (byClock) await releaseClaim(payment.transactionId, payment.seq);
    return { state: 'processing', checked: true, written: 'some' };
  }
  if (answer.written === 'before') {
    if (await markBefore(payment.transactionId, payment.seq)) {
      console.error(`site payments: THE TRANSFER ${toHex(payment.transactionId)} WAS WRITTEN BEFORE ITS PAYMENT BEGAN (${iso(payment.createdAt)}): ${answer.early}. The row is marked "before" and is no payment. Either an old transfer was started as a payment, or the clocks stand more than ten minutes apart`);
    }
    return { state: 'processing', checked: true, written: 'before' };
  }
  if (await deleteGivenUp(payment.transactionId, payment.seq, KEPT_MINUTES)) {
    console.log(`site payments: payment ${toHex(payment.transactionId)} given up, its transfer was never written`);
    return { state: 'gone' };
  }
  return { state: 'processing', checked: true, written: 'none' };
}

/**
 * POST /confirm-site-payment (setup). Body { transactionId }. The
 * payer's wallet says that it has sent the payment's transfer and that
 * the transfer has left its account's waiting list. Only the payer's own
 * payment: 404 payment not found for any other, and for one that is
 * deleted. A payment that is complete is answered at once. For one that
 * is processing this server asks three validators now (settle), unless
 * the payment was asked about in the last CONFIRM_EVERY_SECONDS seconds
 * or began more than ten minutes ago: then it answers from the row
 * alone, as processing and not checked, and no validator is asked. So a
 * payer cannot make this server flood the validators' doormen, whatever
 * it sends; after a payment's ten minutes the clock alone asks about it.
 *
 * 200 { state: "complete", completedAt }, or 200 { state: "processing",
 * checked, written }: `checked` is false when no validator was asked or
 * fewer than three answered. When it is true, `written` says what the
 * three said: "none", not one of them has such a transfer; "some", at
 * least one has it and they do not all agree, as for a moment after
 * every write; "before", all three have it, written before the payment
 * began, and the row is no payment (it is answered so from then on, with
 * no validator asked). A
 * wallet may tell its payer that a payment was not written on "none"
 * alone. The wallet asks again; and whether it does or not, the clock
 * asks once a minute in a payment's first ten minutes.
 */
export async function confirm(anopod, body) {
  if (!isObject(body) || typeof body.transactionId !== 'string') return refuse(400, BAD_SHAPE);
  const transactionId = decodeId(body.transactionId);
  if (transactionId === null) return refuse(400, 'invalid transactionId');
  const payment = await findPayment(transactionId);
  if (payment === null || !payment.anopodId.equals(anopod.anopodId)) return refuse(404, 'payment not found');
  if (payment.state === 'complete') return ok(200, { state: 'complete', completedAt: iso(payment.completedAt) });
  if (payment.state === 'before') return ok(200, { state: 'processing', checked: true, written: 'before' });

  const taken = await claimOne(transactionId, CONFIRM_EVERY_SECONDS, BEAT.shownMinutes);
  if (taken === null) return ok(200, { state: 'processing', checked: false });
  const outcome = await settle(taken);
  if (outcome.state === 'gone') return refuse(404, 'payment not found');
  if (outcome.state === 'complete') return ok(200, { state: 'complete', completedAt: iso(outcome.completedAt) });
  return ok(200, outcome.checked ? { state: 'processing', checked: true, written: outcome.written } : { state: 'processing', checked: false });
}

/**
 * POST /list-site-payments (setup). Body { before, limit }, both
 * optional. For a business pod alone: 403 not a business pod for anybody
 * else. Everything the wallet's Payments page shows, in one answer:
 *
 *   payTo     the account the business picked to be paid into, or null
 *   buttons   its pay buttons, in the order they were made
 *   payments  its payments, the newest first, `limit` at the most (20 by
 *             default, 50 at the most), below the running number
 *             `before` when that is given: the complete ones, and the
 *             ones that are still processing and began less than ten
 *             minutes ago (site-payments.queries.js listPaymentsOf has a
 *             payment's wire form)
 *
 * A payment that is complete stands where it was completed, so one that
 * is completed late is the newest of the list then.
 *
 * This read asks no validator and changes nothing: what makes a payment
 * complete is the payer's /confirm-site-payment and the clock.
 */
export async function list(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const { result } = await ownBusiness(anopod, false);
  if (result) return result;
  const limit = integerOption(body.limit, PAYMENTS_DEFAULT_LIMIT, 1, PAYMENTS_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const before = integerOption(body.before, null, 1, Number.MAX_SAFE_INTEGER);
  if (before === undefined) return refuse(400, 'invalid before');

  const [payTo, buttons, payments] = await Promise.all([
    findPayAccount(anopod.anopodId),
    listPayButtons(anopod.anopodId),
    listPaymentsOf(anopod.anopodId, before, limit, BEAT.shownMinutes),
  ]);
  return ok(200, { payTo: toHex(payTo), buttons, payments });
}
