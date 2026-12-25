import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { encryptToAnopodKey } from '../crypto/anopod-key.js';
import { withTransaction } from '../db/transaction.js';
import { PHOTO_MAX_PIXELS, UNREADABLE, checkPhotoFile } from '../pictures/photo-file.js';
import { scannerIsOn } from '../pictures/scanner.js';
import { decodeId, toHex } from '../util/ids.js';
import { decodeBase64, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { videoLimits } from '../videos/videos.service.js';
import { translatesSearches } from './keepers.anthropic.js';
import { bucketsAreSet, deleteFile, readRange, writeFile } from './keepers.buckets.js';
import { countKeepers, findKeeper, findKeeperOwner, insertKeeper, keepersOfLastDay, listKeepers, listOwnTags, lockAnopod } from './keepers.queries.js';
import { DESCRIBE_MAX_BYTES, describeKeeper, redrawPhoto, redrawPicture } from './keepers.servers.js';

/**
 * Keepers: the photos that a member keeps on their anoPod for a long
 * time. Four of the five routes are here: a pod's own tags with what it
 * can still save, the saving of one photo, the list of a pod's keepers,
 * and one size of one keeper. The fifth, the search, is in
 * keepers.search.js.
 *
 * What happens to one photo (add, below). The wallet sends the photo's
 * file as the phone has it, as bytes, in the clear, in a form upload
 * (src/auth/photo-upload.js). This server has the redraw server draw the
 * three kept pictures from that file, each a fresh JPEG: a thumbnail, a
 * picture of 720 pixels and the original at 4,096 pixels at the most. It
 * has the AI server's two models write about the redrawn 720-pixel
 * picture (keepers.servers.js), encrypts the three redrawn pictures to
 * the pod's own public key (src/crypto/anopod-key.js) and joins them
 * into one file. A wallet page that was loaded before the upgrade sends
 * the three sizes itself, drawn by the wallet, in a body as JSON: each
 * of those is drawn again by the redraw server, and the rest is the
 * same. This server writes
 * that file to the bucket at Cloudflare and then to the bucket at Google
 * (keepers.buckets.js), and last it writes the keeper's row. From then on
 * this server cannot open the photo: the pod's wallet can, and so can
 * the wallets of the people in a circle that the pod shares the keeper
 * with, which the pod's wallet sends the keeper's keys (src/anoshare/).
 * The rules of the picture check are not asked when a keeper is saved,
 * since nobody but its own pod is handed it then; they are asked when
 * the pod shares it (src/anoshare/anoshare.keepers.js).
 *
 * This server keeps no photo. The photo's file and the three pictures
 * are in its memory while the request runs, and what stays is the row:
 * the file's name, the
 * three lengths, the day and the place that the wallet read from the
 * photo's file, the member's tags, the model's words and the numbers.
 *
 * A video can be a keeper too. Its row is not written here: the timer of
 * the videos writes it when a video is converted, with the video's still
 * picture as the keeper's three sizes (src/videos/videos.timer.js), so
 * the list, the search and /get-keeper hand a video keeper out as they
 * hand a photo out, with its length beside it (videoMs). The video
 * itself is played through the routes of the videos.
 *
 * All five routes are for a personal anoPod with a finished setup. They
 * are on when the seven settings of the two buckets are there and the
 * image scanner is on, whose two settings name the redraw server and the
 * AI server. Each function runs its route's checks in their order and
 * returns ok(status, body) or refuse(status, reason).
 */

/** What every route answers while keepers are off, and what a business pod is answered. */
const OFF = 'keepers are off';
const BUSINESS = 'not for a business pod';

/** What a route answers when the AI server's line is full, and when a server, a bucket or the database gave no answer that can be used in time. */
export const BUSY = 'keepers busy';
export const UNAVAILABLE = 'keepers unavailable';

/**
 * The three sizes of a keeper, in the order in which they lie in its
 * file: the size's name, which is also the field of an /add-keeper as
 * JSON that carries the size, the number that is bound into its
 * encryption, the most pixels a side, and the most bytes. The redraw
 * server draws them from the photo's file with the longer side at 320,
 * 720 and 4,096 pixels at the most, and never larger than the file's
 * picture. The 720-pixel picture is also what the AI server is sent,
 * which takes no longer one than DESCRIBE_MAX_BYTES.
 */
export const SIZES = Object.freeze([
  Object.freeze({ name: 'thumbnail', number: 1, maxSide: 320, maxBytes: env.maxImageBytes }),
  Object.freeze({ name: 'medium', number: 2, maxSide: 720, maxBytes: Math.min(env.maxImageBytes, DESCRIBE_MAX_BYTES) }),
  Object.freeze({ name: 'original', number: 3, maxSide: 4096, maxBytes: env.maxImageBytes }),
]);

/**
 * The label of a keeper's encryption: it makes the key, and it goes in
 * front of the authenticated data of each size, which is this label, the
 * keeper's id and the size's number, one byte. A wallet builds the same
 * bytes to open a size, so a size that is handed out as another keeper's
 * or as another size does not open.
 */
const KEEPER_LABEL = 'masterpod/keeper/v1';
const KEEPER_LABEL_BYTES = Buffer.from(KEEPER_LABEL, 'utf8');

/** A keeper has at most this many tags of the member's own, each of at most this many characters. */
const TAGS_MAX = 10;
const TAG_MAX_CHARS = 40;

/** A control character or a line break of any kind: no tag holds one. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** How many of a pod's own tags /list-keeper-tags hands out, the most used first. */
const TAGS_LISTED = 100;

/** How many keepers one answer of /list-keepers holds. */
const PAGE = 30;

/**
 * The time limits, in milliseconds. The doormen in front of this server
 * wait 30 seconds for its answer, so one photo gets 25, counted from the
 * moment this server has the request. Each call gets its own limit or
 * what is left of the 25 seconds, whichever is less. The limits of the
 * two writes and of the reads are estimates. The redraw server gets
 * REDRAW_PHOTO_MS for the kept pictures of one photo's file: it gives
 * the process of one file 15 seconds (its PHOTO_MS), and a file can wait
 * there behind others. REDRAW_MS is for one size of a keeper that came
 * in a body as JSON.
 */
const PHOTO_MS = 25_000;
export const REDRAW_PHOTO_MS = 20_000;
const REDRAW_MS = 5_000;
const DESCRIBE_MS = 10_000;
const CLOUDFLARE_WRITE_MS = 6_000;
const GOOGLE_WRITE_MS = 8_000;
const DELETE_MS = 6_000;
const THUMBNAILS_MS = 5_000;
const ONE_SIZE_MS = 8_000;

/** True when keepers are on: the two buckets are set, and the image scanner is on. */
export function keepersAreOn() {
  return bucketsAreSet() && scannerIsOn();
}

/** One line for the log at the start: whether keepers are on, and why. It names the two buckets and no key. */
export function whetherKeepersAreOn() {
  if (!bucketsAreSet()) return "keepers: off (the seven settings of the keepers' buckets, KEEPERS_R2_... and KEEPERS_GOOGLE_..., are not set)";
  if (!scannerIsOn()) return 'keepers: off (the buckets are set, but the image scanner is off: PICTURE_REDRAW_URL and PICTURE_CHECK_URL are not set)';
  const search = translatesSearches() ? 'a search is translated by Anthropic' : 'a search is taken as typed (ANTHROPIC_API_KEY is not set)';
  return `keepers: on, ${env.keepers.perDay} a pod in 24 hours; files at ${env.keepers.r2.endpoint} in ${env.keepers.r2.bucket} and at Google in ${env.keepers.google.bucket}; ${search}`;
}

/** What a route answers before it looks at the request: keepers are off, or the caller is a business pod. Null when the route goes on. */
export function closedTo(anopod) {
  if (!keepersAreOn()) return refuse(503, OFF);
  if (anopod.business) return refuse(403, BUSINESS);
  return null;
}

/**
 * A request's clock: a function that says how many milliseconds a call
 * may take, which is the call's own limit or what is left of `totalMs`
 * since this moment, whichever is less, and 0 when the time is over.
 */
export function startClock(totalMs) {
  const startedAt = Date.now();
  return (limitMs) => Math.max(0, Math.min(limitMs, totalMs - (Date.now() - startedAt)));
}

/** One log line for a call that was not made because its request's time was over, and the route's refusal. */
export function outOfTime(which) {
  console.log(`keepers: ${which} was not started: the request's time was over`);
  return refuse(503, UNAVAILABLE);
}

/**
 * Runs one route's function and answers `503 keepers unavailable` when
 * it throws, which is what a database that does not answer makes it do.
 * The log gets one line: PostgreSQL's code for the error, or for any
 * other error its name and where it was thrown. Never the error's own
 * words, which can hold a tag or a file's name.
 */
export async function attempt(route, run) {
  try {
    return await run();
  } catch (err) {
    const where = typeof err?.stack === 'string' ? err.stack.split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 2).map((line) => line.trim()).join(' ') : '';
    console.log(`keepers: ${route} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : `${err?.name ?? 'Error'} ${where}`}`);
    return refuse(503, UNAVAILABLE);
  }
}

/** True for a tag as a member types one: 1 to TAG_MAX_CHARS characters, with no space around it, no line break and no control character. */
export function isTag(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= TAG_MAX_CHARS * 2 && value.isWellFormed() && !CONTROL.test(value) && value === value.trim() && Array.from(value).length <= TAG_MAX_CHARS;
}

/** True for a day and time as a camera writes them, YYYY-MM-DDTHH:MM:SS with no time zone, that the calendar and the clock have, of the years 1000 to 9999. */
export function isTakenAt(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(value)) return false;
  const date = new Date(`${value}Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value;
}

/** One size of a keeper out of its field: the JPEG's bytes, or null when the field is not base64 of a JPEG within that size's bytes and pixels. */
function decodePicture(value, size) {
  const bytes = decodeBase64(value, size.maxBytes);
  return bytes !== null && pictureProblem({ contentType: 'image/jpeg', bytes }, size.maxSide) === null ? bytes : null;
}

/** The place out of its field: { latitude, longitude }, null when the request names none, undefined when the field is no place on the earth. */
function decodePlace(value) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return undefined;
  const { latitude, longitude } = value;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : undefined;
}

/** The refusal of a pod that has saved its keepers of 24 hours: with `nextAt`, the moment at which it can save one more. */
function tooMany(day) {
  return { ...refuse(429, 'too many keepers today'), nextAt: day.nextAt.toISOString() };
}

/**
 * The three redrawn pictures of one keeper, the thumbnail first, each
 * encrypted to the pod's own key, `recipient`, { p256, mlkem } as raw
 * Buffers: { sealed, file }, the three encrypted sizes and the one file
 * that they are, joined in that order. A video keeper's three pictures
 * are sealed here too (src/videos/videos.timer.js). Throws when a half
 * of the pod's key is not a key of its kind.
 */
export function sealKeeper(recipient, keeperId, redrawn) {
  const sealed = redrawn.map((bytes, index) => encryptToAnopodKey(recipient, bytes, KEEPER_LABEL, Buffer.concat([KEEPER_LABEL_BYTES, keeperId, Buffer.from([SIZES[index].number])])));
  return { sealed, file: Buffer.concat(sealed) };
}

/** Deletes the file of a try that did not end in a row, at Cloudflare. The answer does not wait for it; a delete that fails leaves its line in the log and the file where it is. */
function dropFile(fileName) {
  deleteFile(fileName, DELETE_MS).catch(() => {});
}

/**
 * POST /list-keeper-tags (setup). No body. What the wallet's page for an
 * upload needs: { tags, perUpload, perDay, left, nextAt, maxPhotoBytes,
 * maxPhotoPixels, video }. `tags` is the pod's own tags, each as it was typed,
 * the most used first, 100 at the most. `perUpload` and `perDay` are the
 * two limits: how many photos one upload takes, which the wallet holds,
 * and how many keepers a pod saves in any 24 hours. `left` is how many
 * the pod can still save now. `nextAt` is the moment at which it can
 * save one more than that, null for a pod that saved none in the last
 * 24 hours. `maxPhotoBytes` and `maxPhotoPixels` are the most bytes and
 * the most pixels that a photo's file may have (MAX_PHOTO_BYTES, and
 * PHOTO_MAX_PIXELS of src/pictures/photo-file.js): the wallet refuses a
 * file of more bytes before it sends it. `video` is null while videos
 * are off, and the wallet then shows no way to pick a video; otherwise
 * it is what the page needs for a video keeper (videoLimits,
 * src/videos/videos.service.js). The photos' numbers count no video
 * keeper.
 */
export async function listTags(anopod) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const [tags, day, video] = await Promise.all([listOwnTags(anopod.anopodId, TAGS_LISTED), keepersOfLastDay(anopod.anopodId, env.keepers.perDay), videoLimits(anopod)]);
  return ok(200, {
    tags,
    perUpload: env.keepers.perUpload,
    perDay: env.keepers.perDay,
    left: Math.max(0, env.keepers.perDay - day.saved),
    nextAt: day.nextAt === null ? null : day.nextAt.toISOString(),
    maxPhotoBytes: env.maxPhotoBytes,
    maxPhotoPixels: PHOTO_MAX_PIXELS,
    video,
  });
}

/**
 * POST /add-keeper (setup). One photo becomes a keeper. The request is a
 * form upload (src/auth/photo-upload.js): the signed request in its part
 * `request`, and the photo's file, as the phone has it, in its part
 * `photo`. The route's object is { keeperId, photoBytes, photoSha256,
 * takenAt, takenKnown, place, tags }:
 *
 *   keeperId    32 random bytes that the wallet makes for this photo
 *   photoBytes, photoSha256
 *               the file's number of bytes and the SHA-256 of its bytes,
 *               which the part `photo` is held against
 *               (src/pictures/photo-file.js checkPhotoFile)
 *   takenAt     the day and time the photo was taken, as the camera
 *               wrote them, YYYY-MM-DDTHH:MM:SS with no time zone; the
 *               phone's own day and time when the file named none
 *   takenKnown  whether the photo's file named that day and time
 *   place       { latitude, longitude } when the file named a place;
 *               absent or null otherwise
 *   tags        the member's own tags for the keeper, 10 at the most,
 *               each of 1 to 40 characters and each once
 *
 * A wallet page that was loaded before the upgrade sends the body as
 * JSON, with the photo in three sizes that the wallet drew in the place
 * of photoBytes and photoSha256: `thumbnail`, `medium` and `original`,
 * each a JPEG as base64, the longer side at most 320, 720 and 4,096
 * pixels. Both forms are taken, and the request's Content-Type header
 * tells them apart. `photo` is the bytes of the part `photo`, null for a
 * form upload that brought none, and undefined for a body as JSON.
 *
 * 201 { keeperId } when the keeper is saved; 200 { keeperId } when this
 * pod has a keeper with that id already, which is how a photo that was
 * sent a second time is answered, before any call goes out. The
 * refusals, in the order of the checks:
 *
 *   503 keepers are off          the settings for keepers are not there
 *   403 not for a business pod
 *   400 invalid <field>          a field has a wrong shape; in a body as
 *                                JSON also a size that the redraw server
 *                                could not open
 *   400 invalid photo            a form upload brought no photo, or not
 *                                the one that its signed request names
 *   400 wrong photo kind         the file is no JPEG, PNG or WebP
 *   400 photo unreadable         the file cannot be read as a picture:
 *                                by its own header, or by the redraw
 *                                server
 *   413 photo too large          the file's header names more pixels
 *                                than a photo may have. A file of more
 *                                than MAX_PHOTO_BYTES bytes is answered
 *                                so before the route
 *   409 keeper id taken          another pod has a keeper with that id
 *   429 too many keepers today   the pod saved KEEPERS_PER_DAY keepers in
 *                                the last 24 hours; with `nextAt`
 *   503 keepers busy             the AI server's line is full
 *   503 keepers unavailable      the redraw server, the AI server, a
 *                                bucket or the database gave no answer
 *                                that can be used, in time
 *
 * The steps: the checks; the pod's keepers of the last 24 hours are
 * counted; the photo's file goes to the redraw server, which draws the
 * three kept pictures from it (the three sizes of a body as JSON go to
 * the redraw server at the same moment, one call each);
 * the redrawn 720-pixel picture goes to the AI server; the three redrawn
 * pictures are encrypted and joined, the thumbnail first, then the
 * 720-pixel picture, then the original; the file is written to
 * Cloudflare and then to Google; and the row is written. A step that
 * fails ends the request, and the database has nothing of the photo.
 *
 * The file's name is the pod's id, the keeper's id and 8 random bytes of
 * this try, so that a second try never writes over a file at Google,
 * where this server's key can only add. When a write to one of the two
 * buckets or the row fails, the file at Cloudflare is deleted. A file at
 * Google stays: it belongs to no keeper then.
 */
export async function add(anopod, body, photo) {
  const left = startClock(PHOTO_MS);
  const closed = closedTo(anopod);
  if (closed) return closed;
  const keeperId = decodeId(body.keeperId);
  if (keeperId === null) return refuse(400, 'invalid keeperId');
  // What the request brought: the photo's file, or, in a body as JSON, the three sizes that the wallet drew.
  let kind = null;
  const pictures = [];
  if (photo !== undefined) {
    const file = checkPhotoFile(photo, body);
    if (file.refusal) return file.refusal;
    kind = file.kind;
  } else {
    for (const size of SIZES) {
      const bytes = decodePicture(body[size.name], size);
      if (bytes === null) return refuse(400, `invalid ${size.name}`);
      pictures.push(bytes);
    }
  }
  if (!isTakenAt(body.takenAt)) return refuse(400, 'invalid takenAt');
  if (typeof body.takenKnown !== 'boolean') return refuse(400, 'invalid takenKnown');
  const place = decodePlace(body.place);
  if (place === undefined) return refuse(400, 'invalid place');
  const tags = body.tags;
  if (!Array.isArray(tags) || tags.length > TAGS_MAX || !tags.every(isTag) || new Set(tags).size !== tags.length) return refuse(400, 'invalid tags');

  // A keeper with this id: this pod's own is the same photo sent again, another pod's is a refusal.
  const answered = (holder) => (holder.anopodId.equals(anopod.anopodId) ? ok(200, { keeperId: toHex(keeperId) }) : refuse(409, 'keeper id taken'));
  const holder = await findKeeperOwner(keeperId);
  if (holder !== null) return answered(holder);

  // The day's count, once before the slow work. It is asked again below, with the pod's row locked.
  const day = await keepersOfLastDay(anopod.anopodId, env.keepers.perDay);
  if (day.saved >= env.keepers.perDay) return tooMany(day);

  // The redraw server. It draws the three kept pictures from the photo's
  // file, in one call. The three sizes of a body as JSON go there at the
  // same moment, one call each: a size that it could not open refuses the
  // photo by that size's name, whatever became of the other two calls.
  let redrawn;
  if (photo !== undefined) {
    const drawn = await redrawPhoto(photo, kind, SIZES, left(REDRAW_PHOTO_MS));
    if (drawn.notAPicture) return refuse(400, UNREADABLE);
    if (drawn.failed) return refuse(503, UNAVAILABLE);
    redrawn = drawn.pictures;
  } else {
    const drawn = await Promise.all(SIZES.map((size, index) => redrawPicture(pictures[index], size.maxSide, size.maxBytes, left(REDRAW_MS))));
    const unread = drawn.findIndex((one) => one.notAPicture);
    if (unread !== -1) return refuse(400, `invalid ${SIZES[unread].name}`);
    if (drawn.some((one) => one.failed)) return refuse(503, UNAVAILABLE);
    redrawn = drawn.map((one) => one.bytes);
  }

  // The AI server: the model's tags and text and SigLIP 2's numbers, of the redrawn 720-pixel picture.
  const describeMs = left(DESCRIBE_MS);
  if (describeMs === 0) return outOfTime('describe');
  const described = await describeKeeper(redrawn[1], describeMs);
  if (described.busy) return refuse(503, BUSY);
  if (described.failed) return refuse(503, UNAVAILABLE);

  // The lock of each size, and the one file.
  let sealed;
  let file;
  try {
    ({ sealed, file } = sealKeeper({ p256: anopod.chatPublicKey, mlkem: anopod.chatPublicKeyPq }, keeperId, redrawn));
  } catch {
    console.log("keepers: the encryption failed: the pod's own key is no key");
    return refuse(503, UNAVAILABLE);
  }
  const fileName = `${toHex(anopod.anopodId)}/${toHex(keeperId)}-${randomBytes(8).toString('hex')}`;

  // Cloudflare, then Google.
  const cloudflareMs = left(CLOUDFLARE_WRITE_MS);
  if (cloudflareMs === 0) return outOfTime('the write to Cloudflare');
  if (!(await writeFile('cloudflare', fileName, file, cloudflareMs))) {
    // Cloudflare can have taken the file although its answer never came.
    dropFile(fileName);
    return refuse(503, UNAVAILABLE);
  }
  const googleMs = left(GOOGLE_WRITE_MS);
  if (googleMs === 0 || !(await writeFile('google', fileName, file, googleMs))) {
    dropFile(fileName);
    return googleMs === 0 ? outOfTime('the write to Google') : refuse(503, UNAVAILABLE);
  }

  // The row. The slow work can take its seconds, so the id and the day's
  // count are read once more here, with the pod's row locked: two photos
  // of one pod come one after the other at this lock, and the day's
  // number holds for photos that are sent at the same moment too.
  let outcome;
  try {
    outcome = await withTransaction(async (client) => {
      await lockAnopod(client, anopod.anopodId);
      const now = await findKeeperOwner(keeperId, client);
      if (now !== null) return answered(now);
      const again = await keepersOfLastDay(anopod.anopodId, env.keepers.perDay, client);
      if (again.saved >= env.keepers.perDay) return tooMany(again);
      await insertKeeper(client, {
        keeperId,
        anopodId: anopod.anopodId,
        fileName,
        thumbnailBytes: sealed[0].length,
        mediumBytes: sealed[1].length,
        originalBytes: sealed[2].length,
        takenAt: body.takenAt,
        takenKnown: body.takenKnown,
        latitude: place === null ? null : place.latitude,
        longitude: place === null ? null : place.longitude,
        gemmaTags: described.tags,
        gemmaText: described.text,
        numbers: described.numbers,
        tags,
      });
      return ok(201, { keeperId: toHex(keeperId) });
    });
  } catch (err) {
    // The write threw. When that was at its very end, the row can be
    // there all the same: one look tells. Only a row that is not there
    // lets the file go; while the look itself fails, the file stays,
    // since a keeper may stand on it.
    console.log(`keepers: the row failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    let now;
    try {
      now = await findKeeperOwner(keeperId);
    } catch {
      return refuse(503, UNAVAILABLE);
    }
    if (now !== null && now.fileName === fileName) return ok(201, { keeperId: toHex(keeperId) });
    dropFile(fileName);
    return now === null ? refuse(503, UNAVAILABLE) : answered(now);
  }
  if (outcome.status !== 201) dropFile(fileName);
  return outcome;
}

/**
 * The keepers `rows` in the form in which a list hands them out, each
 * with its encrypted thumbnail: { keeperId, takenAt, takenKnown, tags,
 * videoMs, thumbnail }, the thumbnail as base64. `videoMs` is null for a
 * photo; for a video keeper it is the video's length in thousandths of a
 * second, and the keeper's pictures are the video's still picture. The thumbnails are read from
 * Cloudflare at the same moment, each the first bytes of its keeper's
 * file. A keeper whose file Cloudflare does not have is handed out with
 * a thumbnail of null, so that one lost file does not take a whole list
 * away. Null when a read failed in any other way. /search-keepers hands
 * its keepers out through here too.
 */
export async function withThumbnails(rows, timeoutMs) {
  const read = await Promise.all(rows.map((row) => readRange(row.fileName, 0, row.thumbnailBytes, timeoutMs)));
  if (read.some((one) => one.failed)) return null;
  return rows.map((row, index) => ({
    keeperId: toHex(row.keeperId),
    takenAt: row.takenAt,
    takenKnown: row.takenKnown,
    tags: row.tags,
    videoMs: row.videoMs,
    thumbnail: read[index].missing ? null : read[index].bytes.toString('base64'),
  }));
}

/**
 * POST /list-keepers (setup). Body { after }: nothing or null for the
 * newest keepers, or what the answer before handed out as `next`,
 * { takenAt, keeperId }, for the keepers after those. 200 { keepers,
 * total, next }: 30 keepers at the most, the newest first by the day and
 * time each photo was taken, each { keeperId, takenAt, takenKnown, tags,
 * videoMs, thumbnail }, the thumbnail encrypted, as base64; how many keepers the
 * pod has in all; and `next`, null when no keeper is left.
 */
export async function list(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  let after = null;
  if (body.after !== undefined && body.after !== null) {
    const keeperId = isObject(body.after) ? decodeId(body.after.keeperId) : null;
    if (keeperId === null || !isTakenAt(body.after.takenAt)) return refuse(400, 'invalid after');
    after = { takenAt: body.after.takenAt, keeperId };
  }
  // One more than a page is read, which tells whether a keeper is left after it.
  const [rows, total] = await Promise.all([listKeepers(anopod.anopodId, after, PAGE + 1), countKeepers(anopod.anopodId)]);
  const page = rows.slice(0, PAGE);
  const keepers = await withThumbnails(page, THUMBNAILS_MS);
  if (keepers === null) return refuse(503, UNAVAILABLE);
  const last = page.at(-1);
  return ok(200, { keepers, total, next: rows.length > PAGE ? { takenAt: last.takenAt, keeperId: toHex(last.keeperId) } : null });
}

/**
 * POST /get-keeper (setup). Body { keeperId, size }: a keeper of the
 * caller's own, and which size, `thumbnail`, `medium` or `original`.
 * 200 { keeperId, size, takenAt, takenKnown, tags, videoMs, picture }:
 * that size as it lies in the keeper's file, encrypted, as base64, and
 * `videoMs` as a list hands it out. A video keeper's video is played
 * through the routes of the videos, under the keeper's id
 * (src/videos/videos.service.js). 404 keeper not
 * found for an id that names no keeper of this pod.
 */
export async function get(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const keeperId = decodeId(body.keeperId);
  if (keeperId === null) return refuse(400, 'invalid keeperId');
  const size = SIZES.find((one) => one.name === body.size);
  if (size === undefined) return refuse(400, 'invalid size');
  const keeper = await findKeeper(anopod.anopodId, keeperId);
  if (keeper === null) return refuse(404, 'keeper not found');

  const lengths = [keeper.thumbnailBytes, keeper.mediumBytes, keeper.originalBytes];
  const start = lengths.slice(0, size.number - 1).reduce((sum, length) => sum + length, 0);
  const read = await readRange(keeper.fileName, start, lengths[size.number - 1], ONE_SIZE_MS);
  if (read.bytes === undefined) return refuse(503, UNAVAILABLE);
  return ok(200, {
    keeperId: toHex(keeperId),
    size: size.name,
    takenAt: keeper.takenAt,
    takenKnown: keeper.takenKnown,
    tags: keeper.tags,
    videoMs: keeper.videoMs,
    picture: read.bytes.toString('base64'),
  });
}
