import { countNewPosts } from '../anobox/anobox.service.js';
import { levelOf } from '../anoscore/anoscore.queries.js';
import { findNumber as findShareNumber } from '../anoshare/anoshare.queries.js';
import { findNews } from '../anotools/anocloudtools.queries.js';
import { findLiveRole } from '../appointments/appointments.queries.js';
import { countPendingHelpRequests } from '../help/help.queries.js';
import { find as findChallenge, take as takeChallenge } from '../auth/challenges.queries.js';
import { insertBusinessPod } from '../business/business-pods.queries.js';
import { businessFactsOf, businessStatusOf, hasBusinessShape } from '../business/business.service.js';
import { statusOfLive } from '../live/live.service.js';
import { NOT_FOR_THIS_ANOPOD, isAnalyticsAnopod } from '../auth/require-analytics.js';
import { hasSignatureShape, verifySignatures } from '../auth/signed-request.js';
import {
  decodeBase64Url,
  prfEnabled,
  prfResultsPresent,
  verifyAuthentication,
  verifyRegistration,
} from '../auth/webauthn.js';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { ECDSA_P256, ML_DSA_87, decodePublicKey } from '../crypto/signatures.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { findAddedByCredentialId } from '../passkeys/added-passkeys.queries.js';
import { findByCredentialId as findRecoveryPodByCredentialId } from '../recovery/recovery-pods.queries.js';
import { decodeId, toHex } from '../util/ids.js';
import { decodeImage, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  completeSetup as writeSetup,
  countBucketRows,
  countVouches,
  findByCredentialId,
  findById,
  findByUsername,
  insertAnopod,
  profileOf,
  replaceEphemeralKeys,
  searchAnopods,
  seedStatus,
  usernameTaken,
} from './anopods.queries.js';
import { findSelfie, insertSelfie } from './public-selfies.queries.js';

/**
 * The anoPods feature: creating a pod, opening a session, the username
 * check, status, profile and setup, and the search of the pods by a part
 * of a name or of a username. Each function runs its route's checks in
 * the spec's order (section 5) and returns ok(status, body) or
 * refuse(status, reason), so the handlers only log and answer. A business
 * pod (spec section 39) is created here too, by /create-anopod with a
 * `business` in its payload.
 */

/** A username: 3 to 32 of a-z, 0-9 and underscore. The phone lowercases before signing. */
export const USERNAME_PATTERN = /^[a-z0-9_]{3,32}$/;

const USERNAME_RULE = 'invalid username: 3 to 32 characters, a-z, 0-9 and _';
const BAD_SHAPE = 'bad request shape';

/** First and last names are 1 to 100 characters. */
const NAME_MAX_CHARS = 100;

/** The search of /search-anopods has 2 to 100 characters: one character is held by nearly every name, and no name is longer than 100. */
const SEARCH_MIN_CHARS = 2;
const SEARCH_MAX_CHARS = 100;

/** How many pods /search-anopods answers when the request names no number, and the most that it answers. */
const SEARCH_DEFAULT_LIMIT = 20;
const SEARCH_MAX_LIMIT = 50;

/** The character that PostgreSQL takes in no text. A search that holds it is refused here and never reaches the database. */
const NUL = String.fromCharCode(0);

/** A selfie's width and its height are each at most this many pixels (2026-11-12). The wallet sends a square of at most 320 since 2026-11-21, and sent one of about 1280 before. */
const SELFIE_MAX_SIDE = 4096;

/** The credential id column takes 16 to 1023 bytes. */
const credentialIdLength = (n) => n >= 16 && n <= 1023;

/**
 * The eight setup fields and the byte lengths each accepts (spec section 7;
 * blobs up to the column limits), checked in this order. identityBlob is
 * the wallet's (wallet spec 4.1): the public ledger id and lookup id under
 * the encryption key, 92 bytes in practice.
 */
const SETUP_FIELDS = [
  ['blob1', (n) => n >= 1 && n <= 1024],
  ['blob2', (n) => n >= 1 && n <= 1024],
  ['backupCodePublicKey', [33, 65]],
  ['backupCodePublicKeyPq', [2592]],
  ['chatPublicKey', [33, 65]],
  ['chatPublicKeyPq', [1568]],
  ['chatPrivateKeyBlob', (n) => n >= 1 && n <= 16384],
  ['identityBlob', (n) => n >= 1 && n <= 1024],
];

/** When a session opened now stops verifying: now + EPHEMERAL_KEY_HOURS. */
function sessionExpiry() {
  return new Date(Date.now() + env.ephemeralKeyHours * 3_600_000);
}

/**
 * The ephemeral keys inside a /create-anopod or /unlock payload, as Buffers:
 * { ephemeralAuthKey, ephemeralAuthKeyPq }, or null when either does not
 * decode to a key of its algorithm.
 */
function ephemeralKeysOf(payload) {
  const ephemeralAuthKey = decodePublicKey(ECDSA_P256, payload.ephemeralAuthKey);
  const ephemeralAuthKeyPq = decodePublicKey(ML_DSA_87, payload.ephemeralAuthKeyPq);
  if (ephemeralAuthKey === null || ephemeralAuthKeyPq === null) return null;
  return { ephemeralAuthKey, ephemeralAuthKeyPq };
}

/** True for a first or last name: a string of 1 to 100 characters. */
function isName(value) {
  if (typeof value !== 'string') return false;
  const chars = Array.from(value).length;
  return chars >= 1 && chars <= NAME_MAX_CHARS;
}

/** True when the body is a self-signed envelope: an object payload and a {ecdsa, mldsa} pair. */
function hasEnvelopeShape(body) {
  return isObject(body) && isObject(body.payload) && hasSignatureShape(body.signatures);
}

/**
 * POST /create-anopod. The six checks of the spec and a seventh (spec 19.3:
 * the credential id is no added passkey's and no recovery pod's), then the
 * three writes in one transaction: the pod, its selfie, and the challenge
 * consumed.
 *
 * With `business` in the payload (spec 39.3) the pod is a business pod. The
 * payload then carries no firstName and no lastName: the business's name
 * is written as the pod's first name, and its last name is empty. The
 * passkey is verified under the business address's name (BUSINESS_RP_ID),
 * the business's facts are checked where a personal anoPod's two names
 * are, and the same transaction writes a fourth row, in business_pods, so
 * a business pod never stands without it.
 */
export async function createAnopod(body) {
  // 1. Shape. A personal anoPod names firstName and lastName; a business
  //    pod names `business` and neither of the two.
  if (!hasEnvelopeShape(body)) return refuse(400, BAD_SHAPE);
  const { payload, signatures } = body;
  const isBusiness = payload.business !== undefined;
  const names = isBusiness ? [] : ['firstName', 'lastName'];
  for (const field of ['anopodId', 'challenge', ...names, 'username', 'ephemeralAuthKey', 'ephemeralAuthKeyPq']) {
    if (typeof payload[field] !== 'string') return refuse(400, BAD_SHAPE);
  }
  if (isBusiness && (!hasBusinessShape(payload.business) || payload.firstName !== undefined || payload.lastName !== undefined)) {
    return refuse(400, BAD_SHAPE);
  }
  if (!isObject(payload.selfie) || !isObject(payload.passkey)) return refuse(400, BAD_SHAPE);

  // 2. The challenge: issued for a sign-up, unexpired, minted with this id.
  const anopodId = decodeId(payload.anopodId);
  const challenge = decodeId(payload.challenge);
  const issued = anopodId !== null && challenge !== null ? await findChallenge(challenge, 'create') : null;
  if (issued === null || issued.anopodId === null || !issued.anopodId.equals(anopodId)) {
    return refuse(401, 'unknown or expired challenge');
  }

  // 3. Both signatures, by the ephemeral keys inside the payload.
  const keys = ephemeralKeysOf(payload);
  if (keys === null || !verifySignatures(payload, signatures, keys.ephemeralAuthKey, keys.ephemeralAuthKeyPq)) {
    return refuse(401, 'bad signature');
  }

  // 4. The passkey supports PRF, and its output stayed on the phone.
  if (!prfEnabled(payload.passkey) || prfResultsPresent(payload.passkey)) {
    return refuse(400, 'passkey without prf');
  }

  // 5. The registration itself, under the name of the pod's kind.
  const registration = await verifyRegistration(payload.passkey, challenge, isBusiness);
  if (!registration.ok || !credentialIdLength(registration.credentialId.length)) {
    console.log('passkey verification failed:', registration.reason ?? 'credential id length');
    return refuse(401, 'passkey verification failed');
  }

  // 6. The profile. For a business pod the business's facts stand where
  //    the two names are, and its name becomes the pod's first name.
  const { username } = payload;
  if (!USERNAME_PATTERN.test(username)) return refuse(400, USERNAME_RULE);
  let firstName;
  let lastName;
  let business = null;
  if (isBusiness) {
    const checked = businessFactsOf(payload.business);
    if (checked.reason) return refuse(400, checked.reason);
    business = checked.facts;
    firstName = business.name;
    lastName = '';
  } else {
    ({ firstName, lastName } = payload);
    if (!isName(firstName)) return refuse(400, 'invalid firstName');
    if (!isName(lastName)) return refuse(400, 'invalid lastName');
  }
  const selfie = decodeImage(payload.selfie);
  if (selfie.reason) return refuse(400, `invalid selfie: ${selfie.reason}`);
  const selfieProblem = pictureProblem(selfie, SELFIE_MAX_SIDE);
  if (selfieProblem) return refuse(400, `invalid selfie: ${selfieProblem}`);
  if (await usernameTaken(username)) return refuse(409, 'username taken');

  // 7. The passkey is nobody's yet (spec 19.3): not an added passkey, not a
  //    recovery pod's. A pod's main passkey is refused by the unique key at
  //    the write, with the same words.
  if ((await findAddedByCredentialId(registration.credentialId)) !== null
    || (await findRecoveryPodByCredentialId(registration.credentialId)) !== null) {
    return refuse(409, 'key already registered');
  }

  // The writes. The challenge is taken first; if another write got it
  // meanwhile, nothing is written.
  const ephemeralExpiresAt = sessionExpiry();
  try {
    const written = await withTransaction(async (client) => {
      if ((await takeChallenge(client, challenge, 'create')) === null) return false;
      await insertAnopod(client, {
        anopodId,
        firstName,
        lastName,
        username,
        passKeyCredentialId: registration.credentialId,
        passKeyPublicKey: registration.publicKey,
        ephemeralAuthKey: keys.ephemeralAuthKey,
        ephemeralAuthKeyPq: keys.ephemeralAuthKeyPq,
        ephemeralExpiresAt,
      });
      await insertSelfie(client, anopodId, selfie.contentType, selfie.bytes);
      if (business !== null) {
        await insertBusinessPod(client, { anopodId, kind: business.kind, country: business.country, registrationNumber: business.registrationNumber });
      }
      return true;
    });
    if (!written) return refuse(401, 'unknown or expired challenge');
  } catch (err) {
    if (isUniqueViolation(err)) {
      return refuse(409, err.constraint === 'anopods_username_key' ? 'username taken' : 'key already registered');
    }
    throw err;
  }

  return ok(201, {
    anopodId: toHex(anopodId),
    username,
    vouched: false,
    ephemeralExpiresAt: ephemeralExpiresAt.toISOString(),
    success: true,
  });
}

/**
 * POST /unlock. The six checks of the spec, then the new session keys
 * written and the challenge consumed in one transaction. The passkey is the
 * pod's main one, on its anopods row, or one the pod added (spec section
 * 19), found in added_passkeys when no anopods row has the credential id.
 * An added passkey is verified against its own row and answered its own
 * blob1 and its wrappedKeyBlobKey, which is null for the main passkey; from
 * a payload whose addedPasskeys is not true it is refused with 409 reload
 * the wallet.
 *
 * This route alone also takes a passkey that was used at the analytics
 * page (ANALYTICS_ORIGIN), and only for a pod of ANALYTICS_ANOPODS. Any
 * other pod that logs in there is answered 403 not for this anopod, and
 * nothing is written: its session keys stay as they are, so its wallet
 * stays logged in, and the challenge is not consumed.
 */
export async function unlock(body) {
  // 1. Shape.
  if (!hasEnvelopeShape(body)) return refuse(400, BAD_SHAPE);
  const { payload, signatures } = body;
  for (const field of ['challenge', 'ephemeralAuthKey', 'ephemeralAuthKeyPq']) {
    if (typeof payload[field] !== 'string') return refuse(400, BAD_SHAPE);
  }
  if (!isObject(payload.assertion) || !isObject(payload.assertion.response)) return refuse(400, BAD_SHAPE);
  const { assertion } = payload;

  // 2. The challenge: issued for an unlock, unexpired.
  const challenge = decodeId(payload.challenge);
  if (challenge === null || (await findChallenge(challenge, 'unlock')) === null) {
    return refuse(401, 'unknown or expired challenge');
  }

  // 3. The PRF output stayed on the phone.
  if (prfResultsPresent(assertion)) return refuse(400, 'prf output in request');

  // 4. The pod, by the passkey's credential id; its user handle is the pod's id.
  //    When no anopods row has the credential id, the passkey may be one a
  //    pod added (spec section 19): its added_passkeys row names the pod. An
  //    added passkey is refused unless the payload says addedPasskeys: true
  //    (409 reload the wallet): a wallet page of before that build would
  //    make a key blob key of its own from this passkey's PRF output, one
  //    that nothing of the pod is locked with.
  const credentialId = decodeBase64Url(assertion.rawId);
  let anopod = credentialId === null ? null : await findByCredentialId(credentialId);
  let added = null;
  if (anopod === null && credentialId !== null) {
    added = await findAddedByCredentialId(credentialId);
    if (added !== null) anopod = await findById(added.anopodId);
  }
  if (anopod === null) return refuse(401, 'unknown passkey');
  if (added !== null && payload.addedPasskeys !== true) return refuse(409, 'reload the wallet');
  const userHandle = decodeBase64Url(assertion.response.userHandle);
  if (userHandle === null || !userHandle.equals(anopod.anopodId)) return refuse(401, 'user handle mismatch');

  // 5. Both signatures, by the new ephemeral keys inside the payload.
  const keys = ephemeralKeysOf(payload);
  if (keys === null || !verifySignatures(payload, signatures, keys.ephemeralAuthKey, keys.ephemeralAuthKeyPq)) {
    return refuse(401, 'bad signature');
  }

  // 6. The assertion, against the stored passkey: the added row's for an
  //    added passkey, the anopods row's for the main one.
  const passkey = added ?? anopod;
  const verified = await verifyAuthentication(assertion, challenge, passkey.passKeyCredentialId, passkey.passKeyPublicKey, anopod.business, env.analytics.origin);
  if (!verified.ok) {
    console.log('passkey verification failed:', verified.reason);
    return refuse(401, 'passkey verification failed');
  }

  // The analytics page: a login that was made at its origin is for the
  // pods of ANALYTICS_ANOPODS alone.
  if (env.analytics.origin !== null && verified.origin === env.analytics.origin && !isAnalyticsAnopod(anopod.anopodId)) {
    return refuse(403, NOT_FOR_THIS_ANOPOD);
  }

  // The writes.
  const ephemeralExpiresAt = sessionExpiry();
  try {
    const written = await withTransaction(async (client) => {
      if ((await takeChallenge(client, challenge, 'unlock')) === null) return false;
      await replaceEphemeralKeys(client, anopod.anopodId, keys, ephemeralExpiresAt);
      return true;
    });
    if (!written) return refuse(401, 'unknown or expired challenge');
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'key already registered');
    throw err;
  }

  return ok(200, {
    anopodId: toHex(anopod.anopodId),
    username: anopod.username,
    vouched: anopod.vouched,
    setupComplete: anopod.setupComplete,
    blob1: toHex(passkey.encryptionKeyBlob1),
    wrappedKeyBlobKey: added === null ? null : toHex(added.wrappedKeyBlobKey),
    chatPrivateKeyBlob: toHex(anopod.chatPrivateKeyBlob),
    identityBlob: toHex(anopod.identityBlob),
    ephemeralExpiresAt: ephemeralExpiresAt.toISOString(),
  });
}

/** POST /check-username. Body { username }; lowercased, checked against the rule, looked up. */
export async function checkUsername(body) {
  if (!isObject(body) || typeof body.username !== 'string') return refuse(400, BAD_SHAPE);
  const username = body.username.toLowerCase();
  if (!USERNAME_PATTERN.test(username)) return refuse(400, USERNAME_RULE);
  return ok(200, { username, available: !(await usernameTaken(username)) });
}

/**
 * POST /check-anopod-status. Read only; the caller is req.anopod. The three
 * counts (wallet spec 4.3) are the caller's rows in each bucket; the
 * wallet's next-step rule reads them. role (spec section 16) is the pod's
 * live appointment, "moderator", "attestor", "validator", "masterPod" or
 * null; the wallet's Stake for list reads it. business (spec 39.6) is null
 * for a personal anoPod; for a business pod it is the business's facts,
 * where its vouching by the moderators stands and, since spec section 40,
 * until when its license is paid. anoBoxNew (spec section 42) is how many
 * posts arrived in the caller's anoBox since the caller last opened it,
 * counted to 100 at the most: the number on the wallet's menu. A post
 * that the caller moved or deleted counts as seen with every post before
 * it, so the number is exactly how many posts of the anoBox have a
 * running number above the caller's mark. anoShare is the caller's
 * number of changes in what members share with each other
 * (src/anoshare/): it rises whenever something changes in the caller's
 * own circles, in who shares with the caller, in the keepers that the
 * caller shares or is shown, or in their likes and comments, and it says
 * nothing else. A wallet that shows something of anoShare reads it again
 * when the number is another one than before; it is one more read beside
 * the six, and 0 for a pod that nothing of anoShare has touched.
 * helpPending is there for a
 * moderator alone, and no other caller's answer has the field: how many
 * help requests are pending, which is how many members wait for a
 * moderator (src/help/help.service.js). It is the number on the
 * moderators' menu entry, the same for every moderator; it is read after
 * the six reads, by a statement that only a moderator's request makes.
 *
 * Body { anocloudtool }, the id of the anoCloudTool that the wallet shows
 * at this moment; absent while it shows none. Every logged-in wallet sends
 * this request every few seconds, so it is also how a wallet learns that
 * something has changed in such a tool. The answer to a body that names
 * one has the field anocloudtool: { toolChanges, entriesChange,
 * documentsChange, people }, how often the tool itself was changed, the
 * numbers of the last change of an entry and of a document in it that the
 * caller can see, and how many people are in it; or null when the caller
 * is not in such a tool, or no longer. The wallet holds the three numbers
 * against the ones that it knows. For a tool that was added from the
 * anoStore the field has two numbers more, dataChange and dataRestores:
 * the number of the last change of the tool's data store, and how often
 * an earlier save of it was restored. It is one more statement, after the
 * six reads, which no other request makes.
 *
 * For a pod that has finished its setup the answer also says what is
 * live (src/live/live.service.js, statusOfLive, which names every field):
 * `live`, the running live streams whose posts are in the caller's
 * anoBox, which is one more read beside the six; `siteLive`, when the
 * body names `site`, the site whose page the wallet shows; and
 * `liveStreams`, when the body names `liveStreams`, the live streams
 * whose posts the page on the screen shows, each with its number of
 * viewers, its end and where its comments stand. So a live stream's post
 * appears, changes its number and changes to its end in an open wallet
 * with no request of its own.
 */
export async function status(anopod, body) {
  const [vouchCount, seeds, buckets, role, business, anoBoxNew, live, anoShare] = await Promise.all([
    countVouches(anopod.anopodId),
    seedStatus(anopod.anopodId),
    countBucketRows(anopod.anopodId),
    findLiveRole(anopod.anopodId),
    businessStatusOf(anopod),
    countNewPosts(anopod),
    statusOfLive(anopod, body),
    findShareNumber(anopod.anopodId),
  ]);
  const help = role === 'moderator' ? { helpPending: await countPendingHelpRequests() } : {};
  const shownTool = isObject(body) && body.anocloudtool !== undefined && body.anocloudtool !== null ? decodeId(body.anocloudtool) : undefined;
  const news = shownTool === undefined ? {} : { anocloudtool: shownTool === null ? null : await findNews(shownTool, anopod.anopodId) };
  return ok(200, {
    anopodId: toHex(anopod.anopodId),
    vouched: anopod.vouched,
    vouchCount,
    setupComplete: anopod.setupComplete,
    isSeed: seeds.isSeed,
    isSuperSeed: seeds.isSuperSeed,
    role,
    bucketOneImages: buckets.bucketOneImages,
    bucketTwoImages: buckets.bucketTwoImages,
    bucketTwoInfos: buckets.bucketTwoInfos,
    business,
    anoBoxNew,
    anoShare,
    ...help,
    ...news,
    ...live,
  });
}

/**
 * POST /get-anopod-id (spec 39.7, level none). Body { username }: lowercased,
 * checked against the rule, looked up. The id of the anoPod with that
 * username. The locked-out page of the wallet's business address asks it:
 * a business pod's public ledger id holds the id of the personal anoPod
 * its request named, and a person who is locked out can type that
 * anoPod's username and not its id. It tells nothing that
 * /search-usernames does not tell every logged-in pod.
 */
export async function anopodIdOf(body) {
  if (!isObject(body) || typeof body.username !== 'string') return refuse(400, BAD_SHAPE);
  const username = body.username.toLowerCase();
  if (!USERNAME_PATTERN.test(username)) return refuse(400, USERNAME_RULE);
  const anopod = await findByUsername(username);
  if (anopod === null) return refuse(404, 'username not found');
  return ok(200, { username, anopodId: toHex(anopod.anopodId) });
}

/**
 * POST /get-anopod-profile. Body { anopodId }. The pod's profile with its
 * selfie, and `level`: the level that the pod's anoScore gives it, a
 * number from 1 on (src/anoscore/anoscore.queries.js). No other answer
 * that holds a profile has the level, and nothing hands out the points
 * behind it.
 */
export async function profile(body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const anopodId = decodeId(body.anopodId);
  const anopod = anopodId === null ? null : await findById(anopodId);
  if (anopod === null) return refuse(404, 'anopod not found');
  const [found, level] = await Promise.all([profileWithSelfie(anopod), levelOf(anopod.anopodId)]);
  return ok(200, { ...found, level });
}

/** A whole number from `value` within [min, max], `fallback` when absent; undefined when invalid. */
function integerOption(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** An optional true or false of a body: false when absent, undefined when it is anything else. */
function flagOption(value) {
  if (value === undefined || value === null) return false;
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * The search of /search-anopods: a string that, with the spaces around it
 * taken off, has SEARCH_MIN_CHARS to SEARCH_MAX_CHARS characters and
 * holds no NUL. Undefined for anything else. A text that is too long by
 * any count is told before its characters are counted: a character
 * outside the basic plane is one character and two units of the
 * string's own length.
 */
function searchOf(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text.length > SEARCH_MAX_CHARS * 2 || text.includes(NUL)) return undefined;
  const chars = Array.from(text).length;
  return chars >= SEARCH_MIN_CHARS && chars <= SEARCH_MAX_CHARS ? text : undefined;
}

/**
 * POST /search-anopods. Body { search, limit, offset, canVouch, personal }:
 * the pods whose name or username holds `search`, as a list of profiles
 * with no selfie, `limit` of them at most (20 when it is absent, 50 at
 * the most) from the `offset`-th on. The wallet shows the list while a
 * person types a name, and reads each selfie by /get-anopod-profile.
 * The caller's own pod is never in the list, and nothing of a search is
 * written anywhere.
 *
 * The route's level hangs on `canVouch`, so it is checked here and not
 * by a middleware in front of the route.
 *
 * - With `canVouch` true the list holds the pods that can vouch, the
 *   seeds and the super seeds, and every pod with a session is answered:
 *   a new pod, which nobody has vouched for yet, finds the people whom
 *   it can ask.
 * - Without it the list holds the pods that have finished their setup,
 *   and only a pod that has finished its own is answered: 403 anopod
 *   not vouched, 403 setup not complete, the refusals of level "setup".
 *   So a pod that is not vouched reads no list of people but that of
 *   the pods that can vouch.
 *
 * With `personal` true no business pod is in the list: the people whom
 * the owner of an anoCloudTool can invite.
 *
 * The answer is { anopods }, each { anopodId, username, firstName,
 * lastName, vouched, isSeed, isSuperSeed }, in the order of
 * searchAnopods (anopods.queries.js). 400 invalid canVouch, invalid
 * personal, invalid search, invalid limit, invalid offset.
 */
export async function search(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const canVouch = flagOption(body.canVouch);
  if (canVouch === undefined) return refuse(400, 'invalid canVouch');
  if (!canVouch) {
    if (!anopod.vouched) return refuse(403, 'anopod not vouched');
    if (!anopod.setupComplete) return refuse(403, 'setup not complete');
  }
  const personal = flagOption(body.personal);
  if (personal === undefined) return refuse(400, 'invalid personal');
  const text = searchOf(body.search);
  if (text === undefined) return refuse(400, 'invalid search');
  const limit = integerOption(body.limit, SEARCH_DEFAULT_LIMIT, 1, SEARCH_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const offset = integerOption(body.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === undefined) return refuse(400, 'invalid offset');

  return ok(200, { anopods: await searchAnopods(anopod.anopodId, text, limit, offset, { canVouch, personal }) });
}

/**
 * POST /get-anopod-session-keys (spec 5.10, level none). Body { anopodId }.
 * The pod's current session public keys and their expiry, for the keyholders,
 * which verify a pod's signature against them. Public keys are public.
 */
export async function sessionKeys(body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null) return refuse(400, BAD_SHAPE);
  const anopod = await findById(anopodId);
  if (anopod === null) return refuse(404, 'unknown anopod');
  return ok(200, {
    anopodId: toHex(anopod.anopodId),
    ephemeralAuthKey: toHex(anopod.ephemeralAuthKey),
    ephemeralAuthKeyPq: toHex(anopod.ephemeralAuthKeyPq),
    ephemeralExpiresAt: anopod.ephemeralExpiresAt.toISOString(),
  });
}

/** A pod's profile with its selfie, as /search-usernames answers, and /get-anopod-profile with the pod's level beside it. */
export async function profileWithSelfie(anopod) {
  const [seeds, selfie] = await Promise.all([seedStatus(anopod.anopodId), findSelfie(anopod.anopodId)]);
  return { ...profileOf(anopod, seeds), selfie };
}

/** POST /complete-setup. The eight fields of spec section 7 (identityBlob the wallet's), written once. */
export async function completeSetup(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  if (anopod.setupComplete) return refuse(409, 'setup already complete');

  const fields = {};
  for (const [name, accept] of SETUP_FIELDS) {
    const bytes = decodeBytes(body[name], accept);
    if (bytes === null) return refuse(400, `invalid ${name}`);
    fields[name] = bytes;
  }

  try {
    await withTransaction((client) => writeSetup(client, anopod.anopodId, fields));
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'key already registered');
    throw err;
  }
  return ok(200, { anopodId: toHex(anopod.anopodId), setupComplete: true });
}
