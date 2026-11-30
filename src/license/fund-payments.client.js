import { env } from '../config/env.js';
import { isObject } from '../util/is-object.js';

/**
 * The second call this server makes to the validators: POST
 * /list-fund-payments (anossoftware spec 35; through a doorman,
 * doormansoftware spec 12), what one anos account paid into the fund with
 * the type paymentToFund, public and unsigned. Shaped like
 * src/dao/validators.client.js: a fetch with a timeout, every failure one
 * outcome. The URLs are env.validatorUrls, tried in order, and here only
 * the first MAX_VALIDATORS of them, with one limit of time for the whole
 * read: a person waits for this answer on a page. Everything of one read
 * comes from ONE validator, every account and every page of it, so the
 * payments are one chain's. A doorman or a validator that has not the
 * route (a 404), a joiner (503 not counted yet), a refusal (a doorman's
 * 429 among them), a redirect, which is not followed, a timeout or a body
 * of the wrong shape moves to the next URL with one log line.
 */

/** How long a validator has for each answer. */
const TIMEOUT_MS = 5_000;

/** How long one whole read has: every account, every page and every validator of it. */
const READ_LIMIT_MS = 10_000;

/** How many validators are tried before the read is given up. */
const MAX_VALIDATORS = 3;

/** How many payments one answer holds at most (anossoftware spec 35). A full answer is followed by a question for the next ones. */
const PAGE = 200;

/** The most full answers read for one account: 10,000 payments. */
const MAX_PAGES = 50;

/** A decimal string of millionths: digits only. */
const AMOUNT = /^(0|[1-9][0-9]*)$/;

/** An id as the validators answer it: 64 lowercase hex characters. */
const ID = /^[0-9a-f]{64}$/;

/**
 * True for an answer of the right shape: asOf a time, payments a list of
 * at most PAGE { transactionId, position, amount, paymentFor, createdAt }.
 * paymentFor and createdAt are whatever the payment's sender signed, a
 * string or null; the count reads them (license-count.js).
 */
function hasPaymentsShape(body) {
  return isObject(body)
    && typeof body.asOf === 'string' && !Number.isNaN(Date.parse(body.asOf))
    && Array.isArray(body.payments) && body.payments.length <= PAGE
    && body.payments.every((payment) => isObject(payment)
      && typeof payment.transactionId === 'string' && ID.test(payment.transactionId)
      && Number.isSafeInteger(payment.position) && payment.position >= 0
      && typeof payment.amount === 'string' && AMOUNT.test(payment.amount)
      && (payment.paymentFor === null || typeof payment.paymentFor === 'string')
      && (payment.createdAt === null || typeof payment.createdAt === 'string'));
}

/** A failure's words for the log line: one line of plain characters, at most 200. */
function forLog(text) {
  return String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
}

/**
 * One answer of one validator: the payments of `accountId` (64 hex) above
 * `afterPosition` (null for the first), the oldest first. `deadline` is
 * the moment the whole read ends: the answer has TIMEOUT_MS, or what is
 * left until then. Returns the list on a 200 of the right shape, else a
 * string saying what went wrong, for the log line.
 */
async function askPage(url, accountId, afterPosition, deadline) {
  const left = deadline - Date.now();
  if (left <= 0) return `no time left of the ${READ_LIMIT_MS / 1000} seconds of one read`;
  let response;
  try {
    response = await fetch(`${url}/list-fund-payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(afterPosition === null ? { accountId, limit: PAGE } : { accountId, afterPosition, limit: PAGE }),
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
  if (!hasPaymentsShape(body)) return 'bad shape';
  return body.payments;
}

/**
 * Every payment of every one of `accountIds` from one validator: a list of
 * { transactionId, position, amount, paymentFor, createdAt, accountId },
 * or a string saying what went wrong. An account's payments must come in
 * the order of the chain, each position above the one before, and no
 * payment twice: an answer that breaks that is not counted from.
 */
async function askAll(url, accountIds, deadline) {
  const payments = [];
  const seen = new Set();
  for (const accountId of accountIds) {
    let afterPosition = null;
    for (let page = 0; ; page += 1) {
      const outcome = await askPage(url, accountId, afterPosition, deadline);
      if (typeof outcome === 'string') return outcome;
      if (page === MAX_PAGES && outcome.length > 0) return `more than ${MAX_PAGES * PAGE} payments of one account`;
      for (const payment of outcome) {
        if (afterPosition !== null && payment.position <= afterPosition) return 'payments out of order';
        if (seen.has(payment.transactionId)) return 'the same payment twice';
        seen.add(payment.transactionId);
        afterPosition = payment.position;
        payments.push({ ...payment, accountId });
      }
      if (outcome.length < PAGE) break;
    }
  }
  return payments;
}

/**
 * What these anos accounts (64 lowercase hex each) paid into the fund with
 * the type paymentToFund, from the first of the first MAX_VALIDATORS
 * validators of env.validatorUrls that answers all of it: a list of
 * { transactionId, position, amount, paymentFor, createdAt, accountId },
 * amount a decimal string of millionths, paymentFor and createdAt as the
 * payment's sender signed them. An empty list for no account, with no
 * validator asked. Null when none of those validators answered all of it
 * within READ_LIMIT_MS.
 */
export async function fetchFundPayments(accountIds) {
  if (accountIds.length === 0) return [];
  const deadline = Date.now() + READ_LIMIT_MS;
  for (const url of env.validatorUrls.slice(0, MAX_VALIDATORS)) {
    const outcome = await askAll(url, accountIds, deadline);
    if (typeof outcome !== 'string') return outcome;
    console.log(`license: ${url}/list-fund-payments failed: ${forLog(outcome)}`);
    if (Date.now() >= deadline) break;
  }
  return null;
}
