import { addPoints, removePoints } from '../anoscore/anoscore.queries.js';
import { decodeBytes } from '../crypto/bytes.js';
import { ML_KEM_1024_PUBLIC_BYTES, X25519_PUBLIC_BYTES, isHybridPublicKey } from '../crypto/hybrid.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { notify } from '../notifications/notifications.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  countFollowRequests,
  deleteFollower,
  deleteFollowRequest,
  findPersonalSite,
  followRequestOpen,
  insertApprovedFollow,
  insertFollowRequest,
  insertPersonalSite,
  isFollower,
  listFollowRequests,
  listFollowers as readFollowers,
  lockFollowRequest,
} from './personal.queries.js';
import { countFollowers } from './sites.queries.js';
import { BAD_SHAPE, integerOption } from './sites.service.js';

/**
 * The personal sites (spec section 43). A personal anoPod can make a
 * site of its own, with one request. It is free. Everybody with a
 * finished setup can find it and sees whose it is, the few lines its
 * owner wrote and how many follow it. Its posts are for its followers
 * alone, and nobody follows it with one tap: a pod asks, and the owner
 * approves or rejects. That is how a chat room takes a new member, and
 * the keys go the same way.
 *
 * The site has a key pair, X25519 with ML-KEM-1024, which the owner's
 * wallet makes. This server holds the public halves, so that it can
 * encrypt a checked picture to the site (posts.service.js), and never
 * the secret. The owner's wallet wraps the secret to the chat key of
 * each pod it approves, as a room's creator wraps the room's key for a
 * new member; the wrapped copy travels in the approval and lies in the
 * follower's row of site_follows. This server stores it and cannot open
 * it. So an approval can only come from the owner's own wallet, and a
 * request waits until the owner opens it.
 *
 * The owner can take a follower out again. The site's key stays as it
 * is: this server no longer hands the site's posts to that pod, and that
 * is what keeps it out.
 *
 * Here: making a site, asking to follow, the owner's list of who asks,
 * the two answers, the owner's list of followers, and the removal of
 * one. The site as a reader is handed it, the few lines and Unfollow are
 * in sites.service.js; the posts in posts.service.js. Each function runs
 * its route's checks in the spec's order and returns ok(status, body) or
 * refuse(status, reason).
 */

/**
 * A wrapped copy of a site's secret is exactly this long (spec 43.2): the
 * wallet's wrap of 96 bytes. Any other length is no copy that a wallet
 * can open, and a copy that cannot be opened is worst for an owner: the
 * owner's own copy is written once, with the site, and a site cannot be
 * made a second time. The two columns take up to 4096 bytes, for a wrap
 * of another form one day.
 */
const WRAPPED_KEY_BYTES = 1725;

/** Thrown inside the transaction of a request to follow when the pod turns out to follow the site already, so that the notification written before it is rolled back. */
const ALREADY_FOLLOWING = new Error('already following');

/** One answer of /list-site-follow-requests holds at most this many requests, the oldest. */
const REQUESTS_LIMIT = 100;

/** Defaults and ceilings of the owner's list of followers. */
const FOLLOWERS_DEFAULT_LIMIT = 50;
const FOLLOWERS_MAX_LIMIT = 200;

/** Decodes a wrapped site key from hex or base64; null when it is not one of WRAPPED_KEY_BYTES bytes. */
function decodeWrappedKey(value) {
  return decodeBytes(value, [WRAPPED_KEY_BYTES]);
}

/**
 * POST /create-personal-site (setup). Body { publicKey: { x25519, mlkem },
 * siteKey }: the public halves of the site's key, and the site's secret
 * wrapped to the caller's own chat key. Only a personal anoPod, and only
 * one that has no site yet. The public halves have to be a key that this
 * server can encrypt to: one encryption of nothing is tried.
 */
export async function createSite(anopod, body) {
  if (
    !isObject(body) ||
    !isObject(body.publicKey) ||
    typeof body.publicKey.x25519 !== 'string' ||
    typeof body.publicKey.mlkem !== 'string' ||
    typeof body.siteKey !== 'string'
  ) {
    return refuse(400, BAD_SHAPE);
  }
  if (anopod.business) return refuse(403, 'not a personal anopod');
  const keyX25519 = decodeBytes(body.publicKey.x25519, [X25519_PUBLIC_BYTES]);
  const keyMlkem = decodeBytes(body.publicKey.mlkem, [ML_KEM_1024_PUBLIC_BYTES]);
  if (keyX25519 === null || keyMlkem === null || !isHybridPublicKey({ x25519: keyX25519, mlkem: keyMlkem })) return refuse(400, 'invalid publicKey');
  const ownerKey = decodeWrappedKey(body.siteKey);
  if (ownerKey === null) return refuse(400, 'invalid siteKey');

  try {
    await withTransaction((client) => insertPersonalSite(client, { anopodId: anopod.anopodId, keyX25519, keyMlkem, ownerKey }));
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'site already made');
    throw err;
  }
  return ok(201, { anopodId: toHex(anopod.anopodId) });
}

/**
 * POST /request-site-follow (setup). Body { anopodId }: the personal
 * anoPod whose site the caller asks to follow. The request carries no
 * key. The owner is notified. One caller has one open request for one
 * site at a time.
 */
export async function requestFollow(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const siteId = decodeId(body.anopodId);
  if (siteId === null) return refuse(400, 'invalid anopodId');
  if ((await findPersonalSite(siteId)) === null) return refuse(404, 'site not found');
  if (siteId.equals(anopod.anopodId)) return refuse(400, 'your own site');
  if (await isFollower(siteId, anopod.anopodId)) return refuse(409, 'already following');
  if (await followRequestOpen(siteId, anopod.anopodId)) return refuse(409, 'request already open');

  // The two reads above and the write below are not one moment. An
  // approval of an earlier request of this pod can be committed between
  // them: the request is then gone and the follow is there. So the follow
  // is read once more inside the transaction, after the notification's
  // write, which is the order of db/schema.sql (personal.queries.js), and
  // a pod that follows by now is refused with nothing written. Without
  // it the pod would follow and have an open request at once, which no
  // approval could ever end.
  const requestId = randomId();
  try {
    await withTransaction(async (client) => {
      await notify(client, siteId, 'siteFollowRequest', siteId);
      if (await isFollower(siteId, anopod.anopodId, client)) throw ALREADY_FOLLOWING;
      await insertFollowRequest(client, { requestId, siteId, requesterId: anopod.anopodId });
    });
  } catch (err) {
    if (err === ALREADY_FOLLOWING) return refuse(409, 'already following');
    if (isUniqueViolation(err)) return refuse(409, 'request already open');
    throw err;
  }
  return ok(201, { requestId: toHex(requestId) });
}

/**
 * POST /list-site-follow-requests (setup). Body { }. The open requests
 * to follow the caller's own site, the oldest first, at most 100, and
 * `open`, how many there are in all. A pod that has no personal site is
 * answered with none.
 */
export async function listRequests(anopod) {
  const [requests, open] = await Promise.all([listFollowRequests(anopod.anopodId, REQUESTS_LIMIT), countFollowRequests(anopod.anopodId)]);
  return ok(200, { open, requests });
}

/**
 * POST /approve-site-follow (setup). Body { requestId, siteKey }: a
 * request to follow the caller's own site, and the site's secret wrapped
 * to the chat key of the pod that asked. The request is taken off, the
 * pod follows the site from now on, with that key in its row, and it is
 * notified. The site's posts of after this moment arrive in its anoBox
 * (spec section 42); on the site's own page it reads the earlier posts
 * too. The three writes come in the order of db/schema.sql, the
 * notification, the follow, the request (personal.queries.js says why).
 * After them the number of followers is read for the answer, and then
 * the points of a follower of the anoScore are written for the caller,
 * as the transaction's last statement (src/anoscore/anoscore.queries.js).
 */
export async function approve(anopod, body) {
  if (!isObject(body) || typeof body.requestId !== 'string' || typeof body.siteKey !== 'string') return refuse(400, BAD_SHAPE);
  const requestId = decodeId(body.requestId);
  if (requestId === null) return refuse(400, 'invalid requestId');
  const siteKey = decodeWrappedKey(body.siteKey);
  if (siteKey === null) return refuse(400, 'invalid siteKey');

  try {
    return await withTransaction(async (client) => {
      const requesterId = await lockFollowRequest(client, requestId, anopod.anopodId);
      if (requesterId === null) return refuse(404, 'request not found');
      await notify(client, requesterId, 'siteFollowApproved', anopod.anopodId);
      await insertApprovedFollow(client, anopod.anopodId, requesterId, siteKey);
      await deleteFollowRequest(client, requestId);
      const followers = await countFollowers(anopod.anopodId, client);
      await addPoints(client, anopod.anopodId, 'follower', anopod.anopodId, requesterId);
      return ok(200, { anopodId: toHex(requesterId), followers });
    });
  } catch (err) {
    // The pod follows the site already: nothing is written. One order of two requests of one pod at the same moment brings that about (spec 43.7).
    if (isUniqueViolation(err)) return refuse(409, 'already following');
    throw err;
  }
}

/**
 * POST /reject-site-follow (setup). Body { requestId }: a request to
 * follow the caller's own site. The request is taken off and the pod
 * that asked is notified. It can ask again.
 */
export async function reject(anopod, body) {
  if (!isObject(body) || typeof body.requestId !== 'string') return refuse(400, BAD_SHAPE);
  const requestId = decodeId(body.requestId);
  if (requestId === null) return refuse(400, 'invalid requestId');

  return withTransaction(async (client) => {
    const requesterId = await lockFollowRequest(client, requestId, anopod.anopodId);
    if (requesterId === null) return refuse(404, 'request not found');
    await notify(client, requesterId, 'siteFollowRejected', anopod.anopodId);
    await deleteFollowRequest(client, requestId);
    return ok(200, { anopodId: toHex(requesterId) });
  });
}

/**
 * POST /list-site-followers (setup). Body { limit, offset }, both
 * optional. The pods that follow the caller's own personal site, the one
 * that began last first, 50 unless `limit` says another number from 1 to
 * 200. Only the owner of a personal site is handed this list: a
 * business site says how many follow it and never who. A follower who
 * writes a comment under a post of the site is named to the other
 * followers by that comment (feedback.service.js).
 */
export async function listFollowers(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const limit = integerOption(body.limit, FOLLOWERS_DEFAULT_LIMIT, 1, FOLLOWERS_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const offset = integerOption(body.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === undefined) return refuse(400, 'invalid offset');
  if ((await findPersonalSite(anopod.anopodId)) === null) return refuse(403, 'no personal site');

  return ok(200, { followers: await readFollowers(anopod.anopodId, limit, offset) });
}

/**
 * POST /remove-site-follower (setup). Body { anopodId }: a pod that
 * follows the caller's own personal site. Its row is deleted, and its
 * wrapped copy of the site's secret with it: what its own Unfollow
 * deletes, done by the owner. From then on this server hands it no post
 * of the site. Nobody is notified. The pod can ask to follow again. The
 * points of the anoScore that the follower earned the caller are
 * deleted in the same transaction.
 */
export async function removeFollower(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const followerId = decodeId(body.anopodId);
  if (followerId === null) return refuse(400, 'invalid anopodId');
  if ((await findPersonalSite(anopod.anopodId)) === null) return refuse(403, 'no personal site');

  const removed = await withTransaction(async (client) => {
    const followed = await deleteFollower(client, anopod.anopodId, followerId);
    if (followed) await removePoints(client, anopod.anopodId, 'follower', anopod.anopodId, followerId);
    return followed;
  });
  if (!removed) return refuse(404, 'not a follower');
  return ok(200, { anopodId: toHex(followerId), removed: true, followers: await countFollowers(anopod.anopodId) });
}
