import { timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { HANDED_KEY_BYTES, HEAD_BYTES, openWithHandedKey } from '../crypto/handed-key.js';
import { VIDEO_KEY_BYTES, keyCheck } from '../crypto/video-pieces.js';
import { withTransaction } from '../db/transaction.js';
import { readRange } from '../keepers/keepers.buckets.js';
import { findKeeper } from '../keepers/keepers.queries.js';
import { SIZES, closedTo, startClock } from '../keepers/keepers.service.js';
import { judgePicture } from '../pictures/scanner.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { deleteUpload } from '../videos/videos.convert.js';
import { videosAreOn } from '../videos/videos.service.js';
import {
  circlesWith,
  deleteShared,
  dropCirclesOfCheck,
  endPlaysOfOthers,
  findCheckOf,
  findKeeperFile,
  findOwnCircle,
  findProfile,
  findSharedFor,
  findVideoOfKeeper,
  insertCheck,
  insertShared,
  likes,
  listSharedOf,
  listSharedWith,
  lockOwner,
  notifyPeopleOfShare,
  peopleOf,
  raiseNumbers,
} from './anoshare.queries.js';

/**
 * anoShare: the sharing of a keeper with circles, and what a person in a
 * circle is handed of a shared keeper. Six routes: the heads of a
 * keeper's sizes, from which its owner's wallet derives their keys; the
 * sharing of a keeper with circles, and the taking of it out of circles;
 * which circles a keeper is shared with; the keepers that a member
 * shares with the caller; and one size of one shared keeper. What a
 * circle is stands in anoshare.circles.js.
 *
 * A shared keeper is not copied. Its file stays the one file that it is
 * among its owner's keepers, in the keepers' two buckets, and for a video
 * keeper the two files. What is written for a circle is one row of
 * shared_keepers: the circle, the keeper, and `keys`, the keys of the
 * keeper's three sizes, and for a video keeper also the video's key,
 * which the owner's wallet derived and encrypted with a key that it
 * derives from the circle's secret. This server cannot decrypt `keys`.
 * It hands the row to the owner and to the people in that circle, and
 * reads a size for them from the owner's own file. A wallet that has the
 * circle's secret decrypts `keys` and with them the size, and for a
 * video it hands the video's key over at the start of a play
 * (src/videos/videos.service.js), as the owner's wallet does.
 *
 * A keeper is put through the picture check when it is shared, because
 * from then on other people are handed it. The owner's wallet sends
 * `checkKey`, the key of the keeper's 720-pixel size: this server reads
 * that size from the bucket at Cloudflare, decrypts it in its memory
 * (src/crypto/handed-key.js) and has the AI server judge it
 * (judgePicture, src/pictures/scanner.js): the second half of the check
 * alone, because the redraw server drew that size when the keeper was
 * saved. Neither the key nor the picture is written to a table, a log or
 * a disk. A keeper whose picture the AI server stops is not shared. For
 * a video keeper that picture is the video's still picture, and the
 * video itself is checked after it, by six pictures from inside it
 * (anoshare.checks.js): the request carries the video's key too, and the
 * keeper is shared when that check has ended.
 *
 * A keeper that is shared with a circle already was checked then, and
 * its file never changes: sharing it with one more circle asks for no
 * key, checks nothing and is written at once. The check looks at the
 * 720-pixel size and the six pictures alone. A keeper that was saved by
 * a hand-built /add-keeper with three different drawings in a body as
 * JSON could have another picture as its thumbnail or as its original,
 * and would be shared past the check.
 *
 * All six are for a personal anoPod with a finished setup, and are off
 * while keepers are. Each function runs its route's checks in their
 * order and returns ok(status, body) or refuse(status, reason).
 */

/** What a route answers when a bucket gave no answer that can be used, or the request's time was over; the handlers answer a database that does not answer with the same words (anoshare.handlers.js). */
export const UNAVAILABLE = 'anoshare unavailable';

/**
 * The label of a keeper's encryption, as src/keepers/keepers.service.js
 * has it, which does not hand it out: it stands in front of the
 * authenticated data of each size, which is this label, the keeper's id
 * and the size's number, one byte.
 */
const KEEPER_LABEL_BYTES = Buffer.from('masterpod/keeper/v1', 'utf8');

/**
 * The keys of a shared keeper as they come: iv (12) || ciphertext || tag
 * (16), made by the owner's wallet with the circle's key. Inside are the
 * keys of the keeper's three sizes, 32 bytes each, and for a video keeper
 * the video's key behind them.
 */
const KEYS_BYTES = Object.freeze({ photo: 3 * HANDED_KEY_BYTES + 28, video: 3 * HANDED_KEY_BYTES + VIDEO_KEY_BYTES + 28 });

/** How many shared keepers one answer of /list-shared-keepers holds. */
const PAGE = 30;

/**
 * The time limits, in milliseconds. The doormen in front of this server
 * wait 30 seconds for its answer, so the sharing of one keeper gets 25,
 * counted from the moment this server has the request: the read of the
 * 720-pixel size, and the AI server's judging, which can wait there
 * behind six other pictures.
 */
const SHARE_MS = 25_000;
const ONE_SIZE_MS = 8_000;
const JUDGE_MS = 15_000;
const HEADS_MS = 5_000;
const THUMBNAILS_MS = 5_000;
const DELETE_MS = 6_000;

/** The authenticated data of one size of a keeper. */
function sizeAad(keeperId, number) {
  return Buffer.concat([KEEPER_LABEL_BYTES, keeperId, Buffer.from([number])]);
}

/** Where the size `number` lies in a keeper's file whose three sizes have the lengths `lengths`: { start, length }. */
function placeOf(lengths, number) {
  return { start: lengths.slice(0, number - 1).reduce((sum, one) => sum + one, 0), length: lengths[number - 1] };
}

/** A key out of its field, 32 bytes as 64 hex characters: a Buffer; null for a field that is not there; undefined for anything else. */
function decodeKey(value) {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? Buffer.from(value, 'hex') : undefined;
}

/** A shared keeper's row in its wire form, as its owner and the people in its circle are handed it. */
function wireOf(row) {
  return { sharedId: toHex(row.sharedId), circleId: toHex(row.circleId), keeperId: toHex(row.keeperId), sharedAt: row.sharedAt.toISOString(), keys: toHex(row.keys), likes: row.likes, comments: row.comments, seq: row.seq };
}

/**
 * POST /get-keeper-heads (setup). Body { keeperId }: a keeper of the
 * caller's own. 200 { keeperId, heads, videoHead }: the head of each of
 * the keeper's three sizes, in the order in which they lie in its file,
 * each as base64; and for a video keeper the head of its video, null for
 * a photo. A head is the first 1,601 bytes of an encrypted size, or of
 * an encrypted video: the one-time public key and the ML-KEM ciphertext.
 * From it and the private half of the pod's key the wallet derives the
 * key that the size was encrypted under. The owner's wallet asks for
 * them when the keeper is shared: it encrypts the keys for a circle, and
 * hands this server the key of the 720-pixel size for the picture check
 * (/share-keeper). The refusals, in the order of the checks: those of
 * closedTo; 400 invalid keeperId; 404 keeper not found; 503 anoshare
 * unavailable when a read from Cloudflare failed, or Cloudflare does not
 * have the file.
 */
export async function heads(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const keeperId = decodeId(body.keeperId);
  if (keeperId === null) return refuse(400, 'invalid keeperId');
  const keeper = await findKeeper(anopod.anopodId, keeperId);
  if (keeper === null) return refuse(404, 'keeper not found');
  const lengths = [keeper.thumbnailBytes, keeper.mediumBytes, keeper.originalBytes];
  const [read, video] = await Promise.all([Promise.all(SIZES.map((size) => readRange(keeper.fileName, placeOf(lengths, size.number).start, HEAD_BYTES, HEADS_MS))), keeper.videoMs === null ? null : findVideoOfKeeper(keeperId)]);
  if (read.some((one) => one.bytes === undefined)) return refuse(503, UNAVAILABLE);
  return ok(200, { keeperId: toHex(keeperId), heads: read.map((one) => one.bytes.toString('base64')), videoHead: video === null ? null : video.head.toString('base64') });
}

/**
 * POST /share-keeper (setup). Body { keeperId, circles, checkKey,
 * videoKey }:
 *
 *   keeperId  a keeper of the caller's own
 *   circles   the circles that the keeper is shared with by this request,
 *             1 to ANOSHARE_CIRCLES of the caller's own, each once, each
 *             { circleId, keys }: `keys` is the keys of the keeper's
 *             three sizes, and for a video keeper the video's key behind
 *             them, encrypted by the wallet with that circle's key, as
 *             hex: 124 bytes for a photo, 156 for a video
 *   checkKey  the key of the keeper's 720-pixel size, 32 bytes as 64 hex
 *             characters, for the picture check; left out for a keeper
 *             that is shared with a circle already
 *   videoKey  for a video keeper, the video's key, 32 bytes as 64 hex
 *             characters, for the check of the video; left out for a
 *             photo, and for a video that is shared with a circle already
 *
 * 200 { keeperId, shared } when the keeper is shared: `shared` is one
 * { circleId, sharedId } for each circle of the request, with the id of
 * that circle's row. A circle that the keeper is shared with already
 * keeps its row. Each person in a circle that the keeper was not shared
 * with before is notified, unless they have an unread notification of
 * an earlier keeper that the caller shared.
 *
 * 202 { keeperId, checking: true } for a video keeper that is shared
 * with no circle yet: its still picture has passed the check, the
 * video's key and the circles are written for the timer of the videos
 * (anoshare.checks.js), and the keeper is shared when the check of the
 * video has ended. The caller is notified of the end.
 *
 * The refusals, in the order of the checks:
 *
 *   503 keepers are off
 *   403 not for a business pod
 *   400 invalid keeperId, 400 invalid circles, 400 invalid checkKey,
 *       400 invalid videoKey
 *   404 keeper not found         no keeper of the caller's own
 *   400 invalid circles          `keys` has not the length of that kind
 *                                of keeper
 *   404 circle not found         a circle that is not the caller's own
 *   409 being checked            a check of this video is under way
 *   400 check key needed         the keeper is shared with no circle,
 *                                and no checkKey came
 *   400 video key needed         the same for a video's videoKey
 *   503 videos are off           a video keeper while videos are off
 *   400 wrong video key          the key is not that video's
 *   409 wrong check key          the 720-pixel size does not decrypt
 *                                with the key
 *   422 picture stopped: <rule>  the AI server stopped the picture
 *   503 picture check unavailable the AI server gave no answer that can
 *                                be used in time, or its line was full
 *   503 anoshare unavailable     the bucket or the database gave no
 *                                answer that can be used, in time
 *
 * The handed keys are in this request's memory alone, apart from a
 * video's key during its check, and their bytes are written over with
 * zeros when the request is answered.
 */
export async function share(anopod, body) {
  const left = startClock(SHARE_MS);
  const closed = closedTo(anopod);
  if (closed) return closed;
  const keeperId = decodeId(body.keeperId);
  if (keeperId === null) return refuse(400, 'invalid keeperId');
  const asked = body.circles;
  if (!Array.isArray(asked) || asked.length < 1 || asked.length > env.anoshare.circles || !asked.every(isObject)) return refuse(400, 'invalid circles');
  const circles = asked.map((one) => ({ circleId: decodeId(one.circleId), keys: decodeBytes(one.keys, Object.values(KEYS_BYTES)) }));
  if (circles.some((one) => one.circleId === null || one.keys === null) || new Set(circles.map((one) => toHex(one.circleId))).size !== circles.length) return refuse(400, 'invalid circles');
  const checkKey = decodeKey(body.checkKey);
  if (checkKey === undefined) return refuse(400, 'invalid checkKey');
  const videoKey = decodeKey(body.videoKey);
  if (videoKey === undefined) {
    checkKey?.fill(0);
    return refuse(400, 'invalid videoKey');
  }
  try {
    return await withKeys(anopod, keeperId, circles, checkKey, videoKey, left);
  } finally {
    checkKey?.fill(0);
    videoKey?.fill(0);
  }
}

/** What share does once the request's own shape is checked. `checkKey` and `videoKey` are the handed keys, or null, which share writes over when this has answered or thrown. */
async function withKeys(anopod, keeperId, circles, checkKey, videoKey, left) {
  const ownerId = anopod.anopodId;
  const keeper = await findKeeper(ownerId, keeperId);
  if (keeper === null) return refuse(404, 'keeper not found');
  const video = keeper.videoMs !== null;
  if (circles.some((one) => one.keys.length !== (video ? KEYS_BYTES.video : KEYS_BYTES.photo))) return refuse(400, 'invalid circles');
  for (const one of circles) if ((await findOwnCircle(ownerId, one.circleId)) === null) return refuse(404, 'circle not found');
  if ((await findCheckOf(keeperId)) !== null) return refuse(409, 'being checked');

  // A keeper that is shared with a circle already was checked when it was first shared, and its file has not changed since.
  const checked = (await listSharedOf(keeperId)).length > 0;
  if (!checked) {
    if (checkKey === null) return refuse(400, 'check key needed');
    if (video) {
      if (videoKey === null) return refuse(400, 'video key needed');
      if (!videosAreOn()) return refuse(503, 'videos are off');
      // The video's key is held against the video's row before anything is read or written with it.
      const stored = await findVideoOfKeeper(keeperId);
      if (stored === null || stored.keyCheck === null || !timingSafeEqual(keyCheck(videoKey, stored.videoId), stored.keyCheck)) return refuse(400, 'wrong video key');
    }
    // The 720-pixel size, read from Cloudflare, decrypted in this request's memory and judged by the AI server.
    const place = placeOf([keeper.thumbnailBytes, keeper.mediumBytes, keeper.originalBytes], 2);
    const readMs = left(ONE_SIZE_MS);
    if (readMs === 0) return refuse(503, UNAVAILABLE);
    const read = await readRange(keeper.fileName, place.start, place.length, readMs);
    if (read.bytes === undefined) return refuse(503, UNAVAILABLE);
    const picture = openWithHandedKey(read.bytes, checkKey, sizeAad(keeperId, 2));
    if (picture === null) return refuse(409, 'wrong check key');
    const judgeMs = left(JUDGE_MS);
    const stopped = judgeMs === 0 ? refuse(503, UNAVAILABLE) : await judgePicture(picture, judgeMs);
    picture.fill(0);
    if (stopped !== null) return stopped;
  }

  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    for (const one of circles) if ((await findOwnCircle(ownerId, one.circleId, client)) === null) return refuse(404, 'circle not found');
    const now = await listSharedOf(keeperId, client);
    // The keeper was taken out of its last circle while this request was on its way: it is checked anew, with the key that the wallet then sends.
    if (checked && now.length === 0) return refuse(400, 'check key needed');
    if (video && now.length === 0) {
      // The video is checked by the timer of the videos, and shared when that check has ended.
      const written = await insertCheck(client, { checkId: randomId(), keeperId, ownerId, username: anopod.username, key: videoKey, circles: circles.map((one) => ({ circleId: toHex(one.circleId), keys: toHex(one.keys) })) });
      if (!written) return refuse(409, 'being checked');
      await raiseNumbers(client, [ownerId]);
      return ok(202, { keeperId: toHex(keeperId), checking: true });
    }
    const outcome = await writeShared(client, { ownerId, username: anopod.username, keeperId, circles });
    return ok(200, { keeperId: toHex(keeperId), shared: outcome.shared });
  });
}

/**
 * Writes on `client`, whose transaction holds the owner's lock, that the
 * keeper is shared with each of `circles`, { circleId, keys } as
 * Buffers, notifies the people in the circles that it was not shared
 * with before, each once while they have an unread notification of the
 * owner's shared keepers, and raises the numbers. The check of a video
 * writes its outcome through here too (anoshare.checks.js). Returns
 * { shared, written }: one { circleId, sharedId } for each circle, and
 * how many rows this call wrote.
 */
export async function writeShared(client, { ownerId, username, keeperId, circles }) {
  const shared = [];
  const fresh = [];
  for (const one of circles) {
    const row = await insertShared(client, { circleId: one.circleId, keeperId, ownerId, keys: one.keys });
    shared.push({ circleId: toHex(one.circleId), sharedId: toHex(row.sharedId) });
    if (row.written) fresh.push(one.circleId);
  }
  const people = fresh.length === 0 ? [] : await peopleOf(client, fresh);
  await notifyPeopleOfShare(client, people, ownerId, username);
  await raiseNumbers(client, [ownerId, ...people]);
  return { shared, written: fresh.length };
}

/**
 * POST /unshare-keeper (setup). Body { keeperId, circleIds }: a keeper of
 * the caller's own, and 1 to ANOSHARE_CIRCLES circles that it is taken
 * out of, each once. The keeper's row for each of those circles is
 * deleted, with its likes and its comments, and a play of the video that
 * somebody has under way who is then no longer handed it is ended. The
 * keeper itself stays as it is. A check of the video that is under way
 * loses those circles; when none is left, its row is deleted, with the
 * key, and the converting server is told to delete what it has of it.
 * Nobody is told. 200 { keeperId }, also when the keeper was shared with
 * none of them. The refusals, in the order of the checks: those of
 * closedTo; 400 invalid keeperId; 400 invalid circleIds; 404 keeper not
 * found.
 */
export async function unshare(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const keeperId = decodeId(body.keeperId);
  if (keeperId === null) return refuse(400, 'invalid keeperId');
  const asked = body.circleIds;
  if (!Array.isArray(asked) || asked.length < 1 || asked.length > env.anoshare.circles) return refuse(400, 'invalid circleIds');
  const circleIds = asked.map(decodeId);
  if (circleIds.includes(null) || new Set(circleIds.map(toHex)).size !== circleIds.length) return refuse(400, 'invalid circleIds');
  const ownerId = anopod.anopodId;
  if ((await findKeeper(ownerId, keeperId)) === null) return refuse(404, 'keeper not found');
  let ended = null;
  const result = await withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    ended = await dropCirclesOfCheck(client, keeperId, circleIds.map(toHex));
    const gone = await deleteShared(client, keeperId, circleIds);
    if (gone.length > 0) await endPlaysOfOthers(client, ownerId);
    await raiseNumbers(client, [ownerId, ...(gone.length === 0 ? [] : await peopleOf(client, gone))]);
    return ok(200, { keeperId: toHex(keeperId) });
  });
  // A check that was deleted here: the converting server is told to delete what it has of it. The answer does not wait for it; what a delete that fails leaves there, the converting server deletes by itself a day after the last request about it.
  if (ended !== null) deleteUpload(toHex(ended), DELETE_MS).catch(() => {});
  return result;
}

/**
 * POST /list-keeper-circles (setup). Body { keeperId }: a keeper of the
 * caller's own. 200 { keeperId, shared, checking }: the circles that the
 * keeper is shared with, in the order in which it was shared, each
 * { circleId, sharedId, sharedAt, likes, comments }; and `checking`, for
 * a video whose check is under way the ids of the circles that it will
 * be shared with, null otherwise. The refusals: those of closedTo; 400
 * invalid keeperId; 404 keeper not found.
 */
export async function circlesOf(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const keeperId = decodeId(body.keeperId);
  if (keeperId === null) return refuse(400, 'invalid keeperId');
  if ((await findKeeper(anopod.anopodId, keeperId)) === null) return refuse(404, 'keeper not found');
  const [rows, checking] = await Promise.all([listSharedOf(keeperId), findCheckOf(keeperId)]);
  return ok(200, {
    keeperId: toHex(keeperId),
    shared: rows.map((row) => ({ circleId: toHex(row.circleId), sharedId: toHex(row.sharedId), sharedAt: row.sharedAt.toISOString(), likes: row.likes, comments: row.comments })),
    checking,
  });
}

/**
 * POST /list-shared-keepers (setup). Body { anopodId, before, thumbnails }:
 * a member who shares with the caller; nothing or null in `before` for
 * the keepers that were shared last, or what the answer before handed
 * out as `next`, for the keepers before those; and `thumbnails`, false
 * for an answer without the thumbnails, true when it is left out.
 *
 * 200 { owner, keepers, secrets, total, next }: the member's profile; 30
 * shared keepers at the most, of all of that member's circles that the
 * caller is in, the one that was shared last first, each { sharedId,
 * circleId, keeperId, sharedAt, keys, likes, comments, seq, videoMs,
 * thumbnail }: the row's id, the id of its circle, the keeper, when it
 * was shared, the keeper's keys as the owner's wallet encrypted them for
 * that circle, as hex, the two numbers, the row's running number, the
 * length of a video keeper's video in thousandths of a second, null for
 * a photo, and the keeper's thumbnail as it lies in the owner's file,
 * encrypted, as base64; `secrets`, the caller's own copy of the secret
 * of each of those circles, by the circle's id, 1,725 bytes as hex;
 * how many keepers those circles hold in all; and `next`, null when no
 * keeper is left. A keeper that is shared with two of those circles
 * comes twice, once for each. A keeper whose file Cloudflare does not
 * have comes with a thumbnail of null. An answer without thumbnails has
 * no field `thumbnail` and no `secrets`: a wallet asks for it when its
 * pod's number has risen, and fetches the thumbnail of a keeper that is
 * new to it by /get-shared-keeper, which also hands it its copy of that
 * keeper's circle's secret.
 *
 * Nothing else of a keeper's row is handed out: not its owner's tags,
 * not the place, and not the day the photo was taken.
 *
 * The refusals, in the order of the checks: those of closedTo; 400
 * invalid anopodId; 400 invalid before; 400 invalid thumbnails; 404 not
 * shared with you for a member in none of whose circles the caller is;
 * 503 anoshare unavailable when a read from Cloudflare failed.
 */
export async function listShared(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const ownerId = decodeId(body.anopodId);
  if (ownerId === null) return refuse(400, 'invalid anopodId');
  const before = body.before ?? null;
  if (before !== null && !(Number.isSafeInteger(before) && before >= 1)) return refuse(400, 'invalid before');
  const thumbnails = body.thumbnails ?? true;
  if (typeof thumbnails !== 'boolean') return refuse(400, 'invalid thumbnails');
  const mine = await circlesWith(ownerId, anopod.anopodId);
  if (mine.length === 0) return refuse(404, 'not shared with you');
  const [owner, found] = await Promise.all([findProfile(ownerId), listSharedWith(mine.map((one) => one.circleId), before, PAGE + 1)]);
  const page = found.rows.slice(0, PAGE);
  let read = null;
  if (thumbnails) {
    read = await Promise.all(page.map((row) => readRange(row.fileName, 0, row.thumbnailBytes, THUMBNAILS_MS)));
    if (read.some((one) => one.failed)) return refuse(503, UNAVAILABLE);
  }
  return ok(200, {
    owner,
    keepers: page.map((row, index) => ({ ...wireOf(row), videoMs: row.videoMs, ...(read === null ? {} : { thumbnail: read[index].missing ? null : read[index].bytes.toString('base64') }) })),
    ...(read === null ? {} : { secrets: Object.fromEntries(mine.map((one) => [toHex(one.circleId), toHex(one.secret)])) }),
    total: found.total,
    next: found.rows.length > PAGE ? page.at(-1).seq : null,
  });
}

/**
 * POST /get-shared-keeper (setup). Body { sharedId, size }: a shared
 * keeper, by the id of its row, and which size, `thumbnail`, `medium` or
 * `original`. For the keeper's owner and for a person in the circle that
 * it is shared with. 200 { sharedId, circleId, keeperId, sharedAt, keys,
 * likes, comments, seq, owner, mine, secret, liked, videoMs, size,
 * picture }: the row as /list-shared-keepers hands it out; the owner's
 * profile; whether the caller is the owner; the caller's own copy of the
 * circle's secret, as hex; whether the caller likes the keeper; and that
 * size as it lies in the owner's file, encrypted, as base64. A shared
 * video is played through the routes of the videos, under the keeper's
 * id. The refusals, in the order of the checks: those of closedTo; 400
 * invalid sharedId; 400 invalid size; 404 shared keeper not found for an
 * id that names no shared keeper that the caller is handed at this
 * moment; 503 anoshare unavailable when the read from Cloudflare failed,
 * or Cloudflare does not have the file.
 */
export async function getShared(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const sharedId = decodeId(body.sharedId);
  if (sharedId === null) return refuse(400, 'invalid sharedId');
  const size = SIZES.find((one) => one.name === body.size);
  if (size === undefined) return refuse(400, 'invalid size');
  const row = await findSharedFor(sharedId, anopod.anopodId);
  const file = row === null ? null : await findKeeperFile(row.keeperId);
  if (file === null) return refuse(404, 'shared keeper not found');
  const place = placeOf(file.lengths, size.number);
  const [read, owner, liked] = await Promise.all([readRange(file.fileName, place.start, place.length, ONE_SIZE_MS), findProfile(row.ownerId), likes(sharedId, anopod.anopodId)]);
  if (read.bytes === undefined) return refuse(503, UNAVAILABLE);
  return ok(200, { ...wireOf(row), owner, mine: row.ownerId.equals(anopod.anopodId), secret: toHex(row.secret), liked, videoMs: file.videoMs, size: size.name, picture: read.bytes.toString('base64') });
}
