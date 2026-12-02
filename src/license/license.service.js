import { findAccountOf } from '../anos-accounts/anos-accounts.queries.js';
import { findBusinessPod } from '../business/business-pods.queries.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { fetchFundPayments } from './fund-payments.client.js';
import { LICENSE_PURPOSE, MAX_MONTHS, addableFrom, countLicense, momentOf, monthsThatFit, priceAfter, priceAt } from './license-count.js';
import { listPrices, listSpendingAccountIdsOf, writePaidUntil } from './license.queries.js';

/**
 * The business license (spec section 40). A business pod is active while
 * it is paid. It pays into the fund from a spending account of its own,
 * with a payment of the validators' type paymentToFund whose paymentFor is
 * "businessLicense" (anossoftware spec 35). The payment carries an amount
 * and no months. What it buys is worked out here, from the record of
 * prices: whole calendar months at the price of the payment's own day, at
 * most 12 months ahead. It comes down to one date on the pod's row in
 * business_pods, paid_until.
 *
 * Two routes. /check-fund-payment is the question a validator asks before
 * it takes a payment to the fund: may this account pay this, for this
 * purpose? /check-business-license is the business pod's own: this server
 * reads the pod's payments from a validator, works the date out, writes it
 * on the pod's row and answers what the wallet's License page shows. No
 * timer runs for any of it: a pod's date is brought up to date when its
 * wallet asks, and whether a pod is active is the date held against the
 * clock each time it is read.
 *
 * Each function runs its route's checks in the spec's order and returns
 * ok(status, body) or refuse(status, reason).
 */

const BAD_SHAPE = 'bad request shape';

/** An amount as a payment carries it: millionths of an anos as a decimal string, above zero, at most 19 digits. */
const AMOUNT = /^[1-9][0-9]{0,18}$/;

/** How many of a pod's license payments /check-business-license answers at most: the newest. */
const PAYMENTS_SHOWN = 50;

/** A time in its wire form, or null. */
function iso(time) {
  return time === null ? null : time.toISOString();
}

/** A no to a validator's question: a 200 with the reason. A validator passes a reason on only when it is 1 to 60 letters, digits and spaces (anossoftware spec 35), so every reason here is such a phrase. */
function no(reason) {
  return ok(200, { ok: false, reason });
}

/**
 * What a payment to the fund may be for, and who judges each purpose. A
 * Map, never a plain object: paymentFor is any word of the validators'
 * form, "constructor" and "toString" among them. A new purpose is one
 * entry here and its function, with no change on a validator.
 */
const PURPOSES = new Map([[LICENSE_PURPOSE, judgeLicensePayment]]);

/**
 * POST /check-fund-payment (none). Body { payload }: a payment to the fund
 * as its sender signed it, without the signatures. Asked by the validator
 * that receives the payment, after its own checks and before it stores
 * anything; anybody can ask it, and nothing is written. The answer is a
 * 200 either way: { ok: true }, or { ok: false, reason }. A body that is
 * no { payload: object } is 400 bad request shape, which a validator
 * reads as no answer. The purpose is looked up first; the purpose's own
 * function judges the rest.
 */
export async function checkFundPayment(body) {
  if (!isObject(body) || !isObject(body.payload)) return refuse(400, BAD_SHAPE);
  const { payload } = body;
  const judge = typeof payload.paymentFor === 'string' ? PURPOSES.get(payload.paymentFor) : undefined;
  if (judge === undefined) return no('this purpose is not known');
  return judge(payload);
}

/**
 * Judges a payment for the business license, in this order: the paying
 * account, the amount and the payment's date can be read; the account
 * belongs to a business pod; two moderators approved that pod; a price was
 * in force on the payment's day; the amount is that price times a whole
 * number of months, 1 to 12; and those months leave the pod paid at most
 * 12 months ahead of the payment's day. The date judged by is the pod's
 * paid_until as its row has it, which is as fresh as the pod's last
 * /check-business-license. No validator is asked here: the validator that
 * asks waits five seconds for this answer.
 */
async function judgeLicensePayment(payload) {
  const accountId = decodeId(payload.accountId);
  if (accountId === null) return no('the paying account cannot be read');
  if (typeof payload.amount !== 'string' || !AMOUNT.test(payload.amount)) return no('the amount cannot be read');
  const amount = BigInt(payload.amount);
  const at = momentOf(payload.createdAt);
  if (at === null) return no('the payment date cannot be read');

  const account = await findAccountOf(accountId);
  const pod = account === null ? null : await findBusinessPod(account.anopodId);
  if (pod === null) return no('this account does not belong to a business pod');
  if (pod.vouchedAt === null) return no('this business pod is not approved');

  const price = priceAt(await listPrices(), at);
  if (price === null) return no('there is no license price for this day');
  if (amount % price.price !== 0n || amount / price.price > BigInt(MAX_MONTHS)) {
    return no('the amount is not the price of 1 to 12 months');
  }
  const months = Number(amount / price.price);
  if (monthsThatFit(pod.paidUntil, at, months).months < months) return no('this would pay more than 12 months ahead');
  return ok(200, { ok: true });
}

/**
 * What a pod that is paid until `paidUntil` can pay at `now`, at `price`
 * (a row of the record, or null): one offer for each number of months that
 * fits, from 1 up, each { months, amount, until }, the amount as a decimal
 * string of millionths. The wallet's page shows these and works nothing
 * out itself, so the rule of the months stands in this server alone.
 */
function offersOf(paidUntil, price, now) {
  const offers = [];
  if (price === null) return offers;
  for (let months = 1; months <= MAX_MONTHS; months += 1) {
    const fit = monthsThatFit(paidUntil, now, months);
    if (fit.months < months) break;
    offers.push({ months, amount: (price.price * BigInt(months)).toString(), until: fit.until.toISOString() });
  }
  return offers;
}

/**
 * POST /check-business-license (setup). Body { }. For a business pod
 * alone: 403 not a business pod for anybody else. This server asks a
 * validator what each spending account of the pod paid into the fund
 * (fund-payments.client.js), works out what the license payments among
 * them bought (license-count.js) and writes the date on the pod's row,
 * where it only moves on (license.queries.js). Then it answers what the
 * wallet's License page shows:
 *
 *   checked     true when the payments were read: a validator answered,
 *               or the pod has no spending account and there was nothing
 *               to ask. False when no validator answered in time; what
 *               follows is then the row as it was, with no payments
 *   active      whether the pod is paid now
 *   paidUntil   the date, as the row has it after this count; null for a
 *               pod that has bought nothing
 *   price       { amount, since }: what one month costs today, millionths
 *               of an anos as a decimal string, and the price's first day
 *   nextPrice   { amount, from }: the next price of the record and its
 *               first day, or null when none is ahead
 *   offers      what can be paid at this moment: for 1 month, 2 months and
 *               so on, as many as fit, each { months, amount, until }:
 *               what it costs and the date the pod would then be paid
 *               until. Empty when no month fits, or no price is in force
 *   canAddFrom  for a pod to which no month can be added now: the moment
 *               from which one can; else null
 *   payments    the pod's license payments as this count read them, the
 *               newest first, at most 50: { transactionId, accountId,
 *               amount, createdAt, months, from, until }
 */
export async function checkBusinessLicense(anopod) {
  if (!anopod.business) return refuse(403, 'not a business pod');

  const accountIds = await listSpendingAccountIdsOf(anopod.anopodId);
  const read = await fetchFundPayments(accountIds.map(toHex));
  const prices = await listPrices();
  let payments = [];
  if (read !== null) {
    const counted = countLicense(read, prices);
    await writePaidUntil(anopod.anopodId, counted.paidUntil);
    payments = counted.payments;
  }

  const pod = await findBusinessPod(anopod.anopodId);
  const now = new Date();
  const price = priceAt(prices, now);
  const next = priceAfter(prices, now);
  return ok(200, {
    checked: read !== null,
    active: pod.active,
    paidUntil: iso(pod.paidUntil),
    price: price === null ? null : { amount: price.price.toString(), since: price.startsAt.toISOString() },
    nextPrice: next === null ? null : { amount: next.price.toString(), from: next.startsAt.toISOString() },
    offers: offersOf(pod.paidUntil, price, now),
    canAddFrom: iso(addableFrom(pod.paidUntil, now)),
    payments: payments
      .slice(-PAYMENTS_SHOWN)
      .reverse()
      .map((payment) => ({ ...payment, from: iso(payment.from), until: iso(payment.until) })),
  });
}
