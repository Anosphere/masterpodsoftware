import { env } from '../config/env.js';
import { isObject } from '../util/is-object.js';

/**
 * This server's calls to the converting server, at the address of the
 * setting VIDEO_CONVERT_URL, over the private network. The converting
 * server is a machine of its own with one job (the repository
 * convertsoftware): it takes a phone's video file in parts, converts it
 * to one MP4 that every major browser plays, and takes pictures out of
 * the converted file. It writes the files to its own disk until this
 * server has it delete them. It has no key and no database and knows
 * nothing of who sent a video: an upload is named by its id alone.
 *
 * Five calls. addPart passes one part of a phone's file on. stateOf asks
 * where an upload stands. readConverted fetches one byte range of the
 * converted file. readPicture fetches one picture. deleteUpload has the
 * converting server delete an upload's files.
 *
 * The converting server also takes pictures from a video that is
 * converted already, with no conversion: the check of a shared video
 * keeper passes that video on with addPart and `converted`
 * (src/anoshare/anoshare.checks.js). The converting server deletes such a
 * file as soon as its pictures are taken, and has no converted file of
 * it to hand out.
 *
 * As in src/keepers/keepers.servers.js: fetch, Node's own, each call made
 * once, and the converting server not believed. An answer is read only
 * up to the length that a right answer can have, and it is taken only in
 * its exact form. The log gets one line for a call that gave nothing
 * usable: which call it was and its status, with the server's own error
 * words when they are plain lowercase words. No id of an upload goes
 * into it.
 */

/** The most bytes that are read of an answer which is JSON. */
const JSON_ANSWER_MAX_BYTES = 4096;

/** The error words of our own programs: plain lowercase words. Anything else a server says is kept out of the log. */
const ERROR_WORDS = /^[a-z ]{1,40}$/;

/** The states that the converting server names for an upload. */
const STATES = ['receiving', 'waiting', 'converting', 'done', 'refused', 'failed'];

/** One log line for a call that gave nothing usable, and what the caller gets for it. */
function unavailable(which, why) {
  console.log(`videos: ${which} failed: ${why}`);
  return { failed: true };
}

/** What went wrong with a call that got no answer, in a few fixed words. */
function noAnswer(err, timeoutMs) {
  return err.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `no answer (${typeof err.cause?.code === 'string' ? err.cause.code : err.name})`;
}

/**
 * One call. Returns { status, bytes }: the answer's status and its body,
 * read up to `maxBytes`; or a string saying what went wrong, for the log
 * line. A redirect is not followed. The time limit covers the whole
 * call, the reading of the answer included.
 */
async function call(method, path, { body = null, range = null, maxBytes, timeoutMs }) {
  const headers = {};
  if (body !== null) headers['content-type'] = 'application/octet-stream';
  if (range !== null) headers.range = `bytes=${range[0]}-${range[1]}`;
  try {
    const response = await fetch(`${env.videos.convertUrl}${path}`, { method, headers, body: body ?? undefined, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const pieces = [];
    let size = 0;
    if (response.body !== null) {
      for await (const piece of response.body) {
        size += piece.length;
        // Leaving the loop ends the reading: the rest of the answer is not taken.
        if (size > maxBytes) return 'an answer that is too long';
        pieces.push(piece);
      }
    }
    return { status: response.status, bytes: Buffer.concat(pieces) };
  } catch (err) {
    return noAnswer(err, timeoutMs);
  }
}

/** An answer's body as JSON, or undefined. */
function jsonOf(answer) {
  try {
    return JSON.parse(answer.bytes.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** `status <n>` and the answer's own error words when they are plain words, for the log line. */
function told(answer) {
  const body = jsonOf(answer);
  return `status ${answer.status}${isObject(body) && typeof body.error === 'string' && ERROR_WORDS.test(body.error) ? ` ${body.error}` : ''}`;
}

/** A whole number from 0 to `max`, or null. */
function wholeOf(value, max) {
  return Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

/**
 * Passes one part of a phone's file on. `uploadId` is the upload's id in
 * hex, `at` the byte at which the part begins, `of` the length of the
 * whole file, `pictures` how many pictures are wanted of the video,
 * `still` the moment of the still picture in thousandths of a second, or
 * null when it comes from the video's first second, and
 * `bytes` the part. With `converted`, the file is a video that is
 * converted already: the converting server takes the pictures from it
 * and converts nothing. Returns { received }, how many bytes of the file the
 * converting server has after it; { place }, the same number, when the
 * part does not begin where the file ends there; { full: true } when the
 * converting server has no room for one more upload; or { failed: true }
 * for anything else, after one line in the log.
 */
export async function addPart(uploadId, at, of, pictures, still, bytes, timeoutMs, converted = false) {
  const answer = await call('POST', `/add-part?upload=${uploadId}&at=${at}&of=${of}&pictures=${pictures}${still === null ? '' : `&still=${still}`}${converted ? '&converted=1' : ''}`, { body: bytes, maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('a part', answer);
  const body = jsonOf(answer);
  const received = isObject(body) ? wholeOf(body.received, of) : null;
  if (answer.status === 200 && received !== null) return { received };
  if (answer.status === 409 && received !== null) return { place: received };
  if (answer.status === 507) return { full: true };
  return unavailable('a part', told(answer));
}

/**
 * Asks where an upload stands. Returns { state }, one of `receiving`,
 * `waiting`, `converting`, `done`, `refused` and `failed`; with `done`
 * also { video: { bytes, milliseconds, width, height }, pictures }, the
 * converted file's length in bytes, the video's length, its picture's
 * width and height, and the length of each picture in bytes; with
 * `refused` also { reason }, `not a video` or `too long`. { unknown:
 * true } when the converting server has no such upload. { failed: true }
 * for anything else, after one line in the log. `limits` is { maxBytes,
 * maxSeconds, maxSide, pictureMaxBytes }: a converted video outside of
 * them is a failed call.
 */
export async function stateOf(uploadId, pictures, limits, timeoutMs) {
  const answer = await call('GET', `/state?upload=${uploadId}`, { maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the state', answer);
  if (answer.status === 404) return { unknown: true };
  const body = jsonOf(answer);
  if (answer.status !== 200 || !isObject(body) || !STATES.includes(body.state)) return unavailable('the state', answer.status === 200 ? 'bad shape' : told(answer));
  if (body.state === 'refused') return ['not a video', 'too long'].includes(body.reason) ? { state: 'refused', reason: body.reason } : unavailable('the state', 'bad shape');
  if (body.state !== 'done') return { state: body.state };
  const video = isObject(body.video) ? body.video : {};
  const bytes = wholeOf(video.bytes, limits.maxBytes);
  const width = wholeOf(video.width, limits.maxSide);
  const height = wholeOf(video.height, limits.maxSide);
  const seconds = typeof video.seconds === 'number' && video.seconds > 0 && video.seconds < limits.maxSeconds + 2 ? video.seconds : null;
  const sizes = Array.isArray(body.pictures) && body.pictures.length === pictures ? body.pictures.map((size) => wholeOf(size, limits.pictureMaxBytes)) : [null];
  if (!bytes || !width || !height || seconds === null || sizes.some((size) => !size)) return unavailable('the state', 'a converted video outside the limits');
  return { state: 'done', video: { bytes, milliseconds: Math.round(seconds * 1000), width, height }, pictures: sizes };
}

/**
 * Fetches the bytes `first` to `last` of an upload's converted file.
 * Returns { bytes }, exactly that many; or { failed: true } after one
 * line in the log.
 */
export async function readConverted(uploadId, first, last, timeoutMs) {
  const answer = await call('GET', `/converted?upload=${uploadId}`, { range: [first, last], maxBytes: last - first + 1, timeoutMs });
  if (typeof answer === 'string') return unavailable('the converted file', answer);
  if (answer.status !== 206 || answer.bytes.length !== last - first + 1) return unavailable('the converted file', answer.status === 206 ? 'fewer bytes than were asked for' : told(answer));
  return { bytes: answer.bytes };
}

/**
 * Fetches the picture `number` of an upload, a JPEG of `size` bytes as
 * the state named it. Returns { bytes }; or { failed: true } after one
 * line in the log.
 */
export async function readPicture(uploadId, number, size, timeoutMs) {
  const answer = await call('GET', `/picture?upload=${uploadId}&number=${number}`, { maxBytes: size, timeoutMs });
  if (typeof answer === 'string') return unavailable('a picture', answer);
  if (answer.status !== 200 || answer.bytes.length !== size) return unavailable('a picture', answer.status === 200 ? 'another length than the state named' : told(answer));
  return { bytes: answer.bytes };
}

/** Has the converting server delete an upload's files. True when it answered that they are gone, which it also answers for an upload that it does not have; false otherwise, after one line in the log. */
export async function deleteUpload(uploadId, timeoutMs) {
  const answer = await call('POST', `/delete?upload=${uploadId}`, { maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer !== 'string' && answer.status === 200) return true;
  unavailable('the delete', typeof answer === 'string' ? answer : told(answer));
  return false;
}
