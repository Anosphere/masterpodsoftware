import { findById, setVouched } from '../anopods/anopods.queries.js';
import { withTransaction } from '../db/transaction.js';
import { notify } from '../notifications/notifications.queries.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  findBusinessPod,
  listOpenRequests,
  lockBusinessPod,
  writeDecline,
  writeFirstApproval,
  writeRequest,
  writeSecondApproval,
} from './business-pods.queries.js';

/**
 * The business pods feature (spec section 39). A business pod is an anoPod
 * of its own, made at the wallet's business address by /create-anopod with
 * a `business` in its payload, and it has one row more, in business_pods.
 * No seed vouches for it. It asks the moderators, naming the personal
 * anoPod of the person behind it; a moderator writes to that person in an
 * ordinary chat; two different moderators approve, and the second approval
 * vouches the pod. One moderator can decline, and the pod can ask again.
 * From the second approval the pod is "pending anoCheck", and three months
 * later "anoChecked": nothing runs on that day, the answer is worked out
 * from the moment of the second approval each time it is asked. (Since
 * spec section 41 a report about the business that a moderator upheld
 * starts the three months again, from the moment the report was closed.)
 *
 * Here: the checks of the business's facts for /create-anopod, the pod's
 * own request, the moderators' three routes, and the `business` of
 * /check-anopod-status. Each function runs its route's checks in the spec's
 * order and returns ok(status, body) or refuse(status, reason).
 */

const BAD_SHAPE = 'bad request shape';

/** The two kinds of a business: a person who runs a business as themselves, or a business that is registered with a government. */
export const BUSINESS_KINDS = ['solo', 'registered'];

/** A business's name is 1 to 100 characters, as a first name is. */
const NAME_MAX_CHARS = 100;

/** A registration number is 1 to 100 characters. */
const REGISTRATION_MAX_CHARS = 100;

/**
 * The bar that no part of a public ledger id may hold (wallet
 * docs/public-ledger-id.md): the business's name is a part of its pod's
 * id. The wallet puts the name's NFKC form into the id and looks for the
 * bar there, and that form turns the full-width bar (U+FF5C) into the bar.
 * So the same form is looked at here: a name that this server takes is a
 * name the wallet can make an id from.
 */
const BAR = '|';

/** The moment of a request in the form the list gives it, to the millisecond. */
const MOMENT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A time in its wire form, or null. */
function iso(time) {
  return time === null ? null : time.toISOString();
}

/**
 * True when the `business` of a /create-anopod payload has its shape: an
 * object with string kind, name and country, and a registrationNumber that
 * is absent, null or a string.
 */
export function hasBusinessShape(business) {
  return (
    isObject(business) &&
    typeof business.kind === 'string' &&
    typeof business.name === 'string' &&
    typeof business.country === 'string' &&
    (business.registrationNumber === undefined || business.registrationNumber === null || typeof business.registrationNumber === 'string')
  );
}

/**
 * The checks of a business's facts, in the spec's order (39.3): { facts }
 * with { kind, name, country, registrationNumber }, or { reason }. The kind
 * is solo or registered. The name is 1 to 100 characters with no space at
 * either end and no bar, the full-width bar included (BAR above). The
 * country is two capital letters; this server
 * keeps no list of countries. A registered business has a registration
 * number of 1 to 100 characters with no space at either end; a solo
 * business has none.
 */
export function businessFactsOf(business) {
  const { kind, name, country } = business;
  if (!BUSINESS_KINDS.includes(kind)) return { reason: 'invalid business kind' };
  const nameChars = Array.from(name).length;
  if (nameChars < 1 || nameChars > NAME_MAX_CHARS || name.trim() !== name || name.normalize('NFKC').includes(BAR)) {
    return { reason: 'invalid business name' };
  }
  if (!/^[A-Z]{2}$/.test(country)) return { reason: 'invalid business country' };
  const registrationNumber = business.registrationNumber ?? null;
  if (kind === 'registered') {
    const chars = registrationNumber === null ? 0 : Array.from(registrationNumber).length;
    if (chars < 1 || chars > REGISTRATION_MAX_CHARS || registrationNumber.trim() !== registrationNumber) {
      return { reason: 'invalid business registrationNumber' };
    }
  } else if (registrationNumber !== null) {
    return { reason: 'invalid business registrationNumber' };
  }
  return { facts: { kind, name, country, registrationNumber } };
}

/**
 * The `business` of /check-anopod-status (spec 39.6): null for a personal
 * anoPod; for a business pod its facts and where its vouching stands.
 * `person` is the personal anoPod of the open request or, once the pod is
 * vouched, of the request that was approved. `approvals` is 0, 1 or 2.
 * `anoCheck` is null until the pod is vouched, then pending, and checked
 * from `anoCheckedAt` on, which is three months after the second approval
 * or, since spec section 41, after the newest report about the business
 * that a moderator upheld. `paidUntil` and `active` are the pod's license
 * (spec section 40): the date it is paid until, as its row has it, and
 * whether that date is still ahead. No validator is asked for them here;
 * /check-business-license brings the date up to date.
 */
export async function businessStatusOf(anopod) {
  if (!anopod.business) return null;
  const row = await findBusinessPod(anopod.anopodId);
  if (row === null) return null;
  const person = row.personAnopodId === null ? null : await findById(row.personAnopodId);
  return {
    kind: row.kind,
    name: anopod.firstName,
    country: row.country,
    registrationNumber: row.registrationNumber,
    person: person === null ? null : { anopodId: toHex(person.anopodId), username: person.username },
    requestedAt: iso(row.requestedAt),
    approvals: row.vouchedAt !== null ? 2 : row.firstApprovedAt !== null ? 1 : 0,
    declinedAt: iso(row.declinedAt),
    vouchedAt: iso(row.vouchedAt),
    anoCheckedAt: iso(row.anoCheckedAt),
    anoCheck: row.vouchedAt === null ? null : row.anoChecked ? 'checked' : 'pending',
    paidUntil: iso(row.paidUntil),
    active: row.active,
  };
}

/**
 * POST /request-business-vouch (session). Body { anopodId }: the personal
 * anoPod of the person behind the business, which the person found by its
 * username. The checks of spec 39.4, then the request written on the
 * caller's row, with the row locked. A new request starts with no approval.
 */
export async function requestVouch(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  if (!anopod.business) return refuse(403, 'not a business pod');
  if (anopod.vouched) return refuse(409, 'already vouched');
  const personId = decodeId(body.anopodId);
  if (personId === null) return refuse(400, 'invalid anopodId');
  const person = await findById(personId);
  if (person === null) return refuse(404, 'anopod not found');
  if (person.business || !person.setupComplete) return refuse(409, 'not a personal anopod with setup complete');

  return withTransaction(async (client) => {
    const row = await lockBusinessPod(client, anopod.anopodId);
    if (row === null || row.vouchedAt !== null) return refuse(409, 'already vouched');
    if (row.requestedAt !== null) return refuse(409, 'request already open');
    const requestedAt = await writeRequest(client, anopod.anopodId, personId);
    return ok(201, { anopodId: toHex(personId), requestedAt: requestedAt.toISOString() });
  });
}

/** POST /list-business-vouch-requests (moderator). Body { }. The open requests, the oldest first. */
export async function listVouchRequests() {
  return ok(200, { requests: await listOpenRequests() });
}

/**
 * The request a moderator's body names: `anopodId` (hex), the business pod,
 * and `requestedAt`, the moment of the request as the list gave it. A
 * request has no id of its own, and a pod that was declined can ask again,
 * naming another anoPod: the moment says which request the moderator
 * looked at. { businessId, requestedAt } with a Buffer and the moment in
 * milliseconds, or { result } with the refusal.
 */
function namedRequest(body) {
  if (!isObject(body) || typeof body.anopodId !== 'string' || typeof body.requestedAt !== 'string') {
    return { result: refuse(400, BAD_SHAPE) };
  }
  const businessId = decodeId(body.anopodId);
  if (businessId === null) return { result: refuse(400, 'invalid anopodId') };
  if (!MOMENT_PATTERN.test(body.requestedAt) || Number.isNaN(Date.parse(body.requestedAt))) {
    return { result: refuse(400, 'invalid requestedAt') };
  }
  return { businessId, requestedAt: Date.parse(body.requestedAt) };
}

/** True when the row holds a request that is open: asked for, and the pod not vouched yet. */
function requestOpen(row) {
  return row !== null && row.requestedAt !== null && row.vouchedAt === null;
}

/** True when the open request of the row is the one of that moment (milliseconds). */
function sameRequest(row, requestedAt) {
  return row.requestedAt.getTime() === requestedAt;
}

/**
 * POST /approve-business-pod (moderator). Body { anopodId, requestedAt }:
 * the business pod and the moment of the request the moderator looked at.
 * With the row locked: 404 when no request is open; 409 when the open
 * request is another one than the body names (the pod was declined and
 * asked again in between); 403 when the request names the caller's own
 * anoPod, or the caller is the business pod itself; 409 when the caller
 * gave the first approval. Then the first approval, with its notification
 * to the pod, or the second, which sets the pod's vouched, writes the
 * moment down and notifies the pod with a kind of its own,
 * businessPodApproved: a business pod is approved by the moderators and
 * never gets the kind vouched, which is a person's. Each approval is one
 * signed session request; no anos account signs it.
 */
export async function approve(anopod, body) {
  const { businessId, requestedAt, result } = namedRequest(body);
  if (result) return result;

  return withTransaction(async (client) => {
    const row = await lockBusinessPod(client, businessId);
    if (!requestOpen(row)) return refuse(404, 'request not found');
    if (!sameRequest(row, requestedAt)) return refuse(409, 'request changed');
    if (row.personAnopodId.equals(anopod.anopodId) || businessId.equals(anopod.anopodId)) return refuse(403, 'your own business');
    if (row.firstApprovedBy !== null && row.firstApprovedBy.equals(anopod.anopodId)) return refuse(409, 'already approved by you');

    if (row.firstApprovedBy === null) {
      await writeFirstApproval(client, businessId, anopod.anopodId);
      await notify(client, businessId, 'businessVouchApproved', businessId);
      return ok(200, { anopodId: toHex(businessId), approvals: 1, vouched: false });
    }
    await writeSecondApproval(client, businessId, anopod.anopodId);
    await setVouched(client, businessId);
    await notify(client, businessId, 'businessPodApproved', businessId);
    return ok(200, { anopodId: toHex(businessId), approvals: 2, vouched: true });
  });
}

/**
 * POST /decline-business-pod (moderator). Body { anopodId, requestedAt },
 * as for an approval. With the row locked: 404 when no request is open;
 * 409 when the open request is another one than the body names; then the
 * request and its first approval are taken off the row, the decline is
 * written down and the pod is notified. One moderator is enough. The pod
 * stays, not vouched, and can ask again.
 */
export async function decline(anopod, body) {
  const { businessId, requestedAt, result } = namedRequest(body);
  if (result) return result;

  return withTransaction(async (client) => {
    const row = await lockBusinessPod(client, businessId);
    if (!requestOpen(row)) return refuse(404, 'request not found');
    if (!sameRequest(row, requestedAt)) return refuse(409, 'request changed');
    await writeDecline(client, businessId, anopod.anopodId);
    await notify(client, businessId, 'businessVouchDeclined', businessId);
    return ok(200, { anopodId: toHex(businessId), declined: true });
  });
}
