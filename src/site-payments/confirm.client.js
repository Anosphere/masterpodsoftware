import { randomInt } from 'node:crypto';
import { env } from '../config/env.js';
import { isObject } from '../util/is-object.js';

/**
 * The third call this server makes to the validators: POST
 * /confirm-transaction (anossoftware spec 35; through a doorman,
 * doormansoftware spec 12), a yes or a no to one transfer that the asker
 * describes, public and unsigned. The other two are /list-dao-stakes
 * (src/dao/validators.client.js) and /list-fund-payments
 * (src/license/fund-payments.client.js), and both take the first
 * validator that answers. This one does not: a business acts on its
 * answer. It asks VALIDATORS_ASKED validators, picked by chance from
 * env.validatorUrls at each ask, and a transfer counts as written only
 * when every one of them says so. The anoScore asks the same question
 * about the escrow transfer of a marketplace chat's trade
 * (src/anoscore/anoscore.service.js): it names that type, and the
 * moment its trade was recorded where a payment has the moment it began.
 *
 * Picked by chance: nobody can tell beforehand which validators are
 * asked, and the questions spread over all the doormen, each of which
 * counts the requests of this server's address.
 *
 * A validator that gives no answer that can be read is replaced by
 * another, picked the same way, while the ask's time lasts: a doorman or
 * a validator that has not the route (a 404), a joiner (503 not counted
 * yet), a refusal (a doorman's 429 among them), a redirect, which is not
 * followed, a timeout or a body of the wrong shape, each with one log
 * line. At most REPLACED_MAX validators are asked in the place of
 * others in one ask. Without that bound an ask would go through the
 * whole list while every doorman refuses, and a doorman shuts an address
 * out that it has refused twenty times in a minute.
 *
 * A yes counts only for a transfer that was written after its payment
 * began. A validator says when it wrote the link (writtenAt, by its own
 * clock; a validator that joined late and replayed the chain answers
 * the first writer's moment). A link that is older than the payment's
 * row, by more than CLOCK_SLACK_MS, is a transfer that was sent before
 * and for something else: its yes is no yes. It is no "not written"
 * either. When all three validators have the transfer and every one of
 * them wrote it before the payment began, the ask says "before": three
 * clocks agree that this is no payment of this kind (what the caller
 * does with it is site-payments.service.js settle). One or two that
 * say so, beside others that have not written it, settle nothing: one
 * validator's clock may be wrong.
 */

/** How many validators have to answer one ask, and agree. With fewer in the list, all of them. */
const VALIDATORS_ASKED = 3;

/** How many validators one ask asks at the most in the place of ones that gave no answer. */
const REPLACED_MAX = 3;

/** How long a validator has for its answer. */
const TIMEOUT_MS = 5_000;

/** How long one whole ask has: every validator of it, the ones that replace another among them. */
const ASK_LIMIT_MS = 8_000;

/** The type of a plain transfer on the validators' chain: what a payment on a site is. */
const PLAIN_TRANSFER = 'anosTransfer';

/** The type of an escrow transfer on the validators' chain: what the trade of a marketplace chat is, once its anos are released. */
export const ESCROW_TRANSFER = 'escrowTransfer';

/** How far a validator's clock may stand behind this server's database: a link that a validator wrote up to this long before the payment began still counts as written after it. Ten minutes, which is how far a transfer's own date may lie from a validator's clock (the validators' LOCK_OFFSET_MINUTES): a validator whose clock is further off than that takes no transfer from a phone either. */
const CLOCK_SLACK_MS = 10 * 60_000;

/** The list in an order that chance picked (Fisher and Yates), as a new list. */
function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** True for an answer of the right shape (anossoftware spec 35): { written: false }, or { written: true, type, position, writtenAt }, the last a moment that can be read. */
function hasAnswerShape(body) {
  if (!isObject(body)) return false;
  if (body.written === false) return true;
  return (
    body.written === true &&
    typeof body.type === 'string' &&
    Number.isSafeInteger(body.position) &&
    body.position >= 0 &&
    typeof body.writtenAt === 'string' &&
    !Number.isNaN(Date.parse(body.writtenAt))
  );
}

/** A failure's words for the log line: one line of plain characters, at most 200. */
function forLog(text) {
  return String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
}

/**
 * Asks one validator. Returns its answer, { written: false } or
 * { written: true, type, position, writtenAt }, on a 200 of the right
 * shape, else a string saying what went wrong, for the log line.
 * `deadline` is the moment the whole ask ends: the answer has
 * TIMEOUT_MS, or what is left until then.
 */
async function askOne(url, question, deadline) {
  const left = deadline - Date.now();
  if (left <= 0) return `no time left of the ${ASK_LIMIT_MS / 1000} seconds of one ask`;
  let response;
  try {
    response = await fetch(`${url}/confirm-transaction`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(question),
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left)),
    });
  } catch (err) {
    return err.message;
  }
  let body;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (response.status !== 200) {
    return `status ${response.status}${typeof body?.error === 'string' ? ` ${body.error}` : ''}`;
  }
  if (!hasAnswerShape(body)) return 'bad shape';
  return body;
}

/**
 * Asks the validators whether one plain transfer is written:
 * `question` is { transactionId, accountId, accountIdTo, amount }, the
 * three ids as 64 hex characters and the amount a decimal string of
 * millionths, and `begun` is the moment the payment began, a Date. The
 * answer is one of
 *
 *   { asked: false }                        fewer than VALIDATORS_ASKED
 *                                           validators answered, in the
 *                                           ask's time and its six requests
 *   { asked: true, written: 'all', position }   every one of them says that
 *                                           a plain transfer with that id,
 *                                           those two accounts and that
 *                                           amount is written, since the
 *                                           payment began, and all name the
 *                                           same position of the chain
 *   { asked: true, written: 'none' }        none of them says that such a
 *                                           plain transfer is written at
 *                                           all, at any time
 *   { asked: true, written: 'before', early }   every one of them says that
 *                                           such a plain transfer is
 *                                           written, and that it was
 *                                           written before the payment
 *                                           began; `early` is who named
 *                                           which moment, for the log
 *   { asked: true, written: 'some' }        anything else: they do not
 *                                           agree
 *
 * A link of another type than a plain transfer is no yes: a payment on a
 * site is a plain transfer and nothing else. Only 'all' makes a payment
 * complete, and only 'none' lets an old one be given up: a payment for
 * which one of the three asked has a plain transfer, at whatever time,
 * is not deleted by that ask.
 *
 * The third argument is given by a caller that asks about something
 * else than a payment: { type, name }, the type of transfer that alone
 * is a yes, in the place of a plain transfer, and the first word of this
 * ask's log lines. The anoScore names ESCROW_TRANSFER and 'anoscore'.
 */
export async function askValidators(question, begun, { type = PLAIN_TRANSFER, name = 'site payments' } = {}) {
  const order = shuffled(env.validatorUrls);
  const needed = Math.min(VALIDATORS_ASKED, order.length);
  const last = Math.min(order.length, needed + REPLACED_MAX);
  const deadline = Date.now() + ASK_LIMIT_MS;
  const answers = [];
  let next = 0;
  while (answers.length < needed && next < last && Date.now() < deadline) {
    const asked = order.slice(next, Math.min(last, next + (needed - answers.length)));
    next += asked.length;
    const outcomes = await Promise.all(asked.map((url) => askOne(url, question, deadline)));
    outcomes.forEach((outcome, i) => {
      if (typeof outcome === 'string') console.log(`${name}: ${asked[i]}/confirm-transaction failed: ${forLog(outcome)}`);
      else answers.push({ url: asked[i], written: outcome.written, type: outcome.type, position: outcome.position, writtenAt: outcome.writtenAt });
    });
  }
  if (needed === 0 || answers.length < needed) return { asked: false };
  const earliest = begun.getTime() - CLOCK_SLACK_MS;
  const plain = answers.filter((answer) => answer.written === true && answer.type === type);
  const yes = plain.filter((answer) => Date.parse(answer.writtenAt) >= earliest);
  if (plain.length === 0) return { asked: true, written: 'none' };
  if (yes.length === answers.length && yes.every((answer) => answer.position === yes[0].position)) return { asked: true, written: 'all', position: yes[0].position };
  if (yes.length === 0 && plain.length === answers.length) {
    return { asked: true, written: 'before', early: plain.map((answer) => `${answer.url} at ${forLog(answer.writtenAt)}`).join(', ') };
  }
  return { asked: true, written: 'some' };
}

/** One line for the log at the start (src/server.js): how many validators one ask goes to, and among how many they are picked. A list that names fewer than VALIDATORS_ASKED shows here. */
export function howPaymentsAreConfirmed() {
  const listed = env.validatorUrls.length;
  if (listed === 0) return 'site payments: VALIDATOR_URLS names no validator, so no payment on a site can be marked complete';
  if (listed < VALIDATORS_ASKED) {
    return `site payments: VALIDATOR_URLS names ${listed} of the ${VALIDATORS_ASKED} validators that one ask goes to: a payment is complete when all ${listed} say that its transfer is written`;
  }
  return `site payments: a payment is complete when ${VALIDATORS_ASKED} validators say that its transfer is written, picked by chance at each ask from the ${listed} of VALIDATOR_URLS`;
}
