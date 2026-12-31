import { env } from '../config/env.js';
import { decodeBase64, pictureKind } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { KINDS } from './anocut.words.js';

/**
 * This server's calls to the editing server, at the address of the
 * setting ANOCUT_URL, over the private network. The editing server is a
 * machine of its own with one job (the repository anocutsoftware): it
 * takes the phone's files of the videos of an edit in parts, converts
 * each, joins them, hears what is said in them, finds the face, and
 * makes one edited video from the clicks and from the lines of the list
 * of edits. It writes the files to its own disk until this server has
 * it delete them, and deletes them by itself 24 hours after anything
 * last asked about the edit. It also holds the library, the pictures
 * and the tracks that an edit can use. It has no key and no database
 * and knows nothing of who sent a video: an edit is named by its id
 * alone.
 *
 * Thirteen calls. addPart passes one part of a phone's file on, and
 * deleteVideo takes one video out of an edit. start has an edit made.
 * stateOf asks where an edit stands. forTheModel and smallVideo fetch
 * what Google's model is sent for an edit with a sentence, closest
 * finds the assets of the library that are closest to a few words,
 * sendLines hands the lines of the list of edits over, and sendFailed
 * says in their place that the edit fails. readFinished
 * fetches one byte range of the finished video. deleteEdit has the
 * editing server delete everything of an edit. library fetches the
 * library's categories, and faceEffects a page of the face effects of
 * one category.
 *
 * As in src/videos/videos.convert.js: fetch, Node's own, each call made
 * once, and the editing server not believed. An answer is read only up
 * to the length that a right answer can have, and it is taken only in
 * its exact form. The log gets one line for a call that gave nothing
 * usable: which call it was and its status, with the server's own error
 * words when they are plain lowercase words. No id of an edit goes into
 * it, and nothing that an answer holds.
 */

/** The most bytes that are read of an answer which is JSON: of a short one, of the state of an edit, of what the model is sent, of the closest assets, of the library's categories, and of a page of face effects with their small pictures. */
const JSON_ANSWER_MAX_BYTES = 4096;
const STATE_ANSWER_MAX_BYTES = 65_536;
const MODEL_ANSWER_MAX_BYTES = 1_048_576;
const CLOSEST_ANSWER_MAX_BYTES = 131_072;
const LIBRARY_ANSWER_MAX_BYTES = 262_144;
const FACE_EFFECTS_ANSWER_MAX_BYTES = 1_179_648;

/** The error words of our own programs: plain lowercase words. Anything else a server says is kept out of the log. */
const ERROR_WORDS = /^[a-z ]{1,40}$/;

/** The states that the editing server names for an edit, and for one video of an edit. */
const EDIT_STATES = ['open', 'waiting', 'reading', 'asking', 'making', 'done', 'failed'];
const VIDEO_STATES = ['receiving', 'waiting', 'converting', 'done', 'refused', 'failed'];

/** How many videos an edit has at the most: a video has a place, 1 to this number. */
export const VIDEOS_MAX = 5;

/** The reasons for which the editing server refuses to start an edit, each with the status 409. */
export const START_REFUSALS = ['edit under way', 'no video', 'videos not ready', 'video refused', 'videos too long'];

/** Why a line that was asked for was not made, as the editing server words it. */
const LEFT_OUT_WHYS = ['nothing like it', 'no such asset', 'no face found', 'never happens', 'not in the video', 'no track', 'not known'];

/** What the kinds of the library's assets are called at the search. */
export const ASSET_KINDS = ['face', 'sprite', 'overlay'];

/**
 * The limits that an answer is held to. A joined video is under 301
 * seconds, and a finished one can be longer, because a line can slow a
 * stretch down: SECONDS_MAX is far above both. A finished video has at
 * most as many bytes as PostgreSQL's whole number takes, and a picture
 * at most SIDE_MAX pixels a side. An edit has at most LINES_MAX heard
 * lines, a list at most NAMES_MAX names, a category list at most
 * CATEGORIES_MAX categories, and a count is at most COUNT_MAX.
 */
const SECONDS_MAX = 36_000;
const FINISHED_MAX_BYTES = 2_147_483_647;
const SIDE_MAX = 8192;
const LINES_MAX = 5000;
const LINE_MAX_CHARS = 2000;
const NAMES_MAX = 500;
const CATEGORIES_MAX = 500;
const COUNT_MAX = 100_000;

/** The small copy of a joined video that Google is sent has at most this many bytes: about four times what a video of five minutes gives. */
const SMALL_VIDEO_MAX_BYTES = 8_388_608;

/** A name of the library and of the editing server's own lists: small letters, digits, the underscore and the hyphen. */
const NAME = /^[a-z0-9][a-z0-9_-]{0,79}$/;

/** True for a name of the library, as a request of the wallet names a category or a face effect. */
export function isName(value) {
  return typeof value === 'string' && NAME.test(value);
}

/** What one line about an asset may be long, in characters, and a category's or a face effect's name in a language. */
const WHAT_MAX_CHARS = 500;
const TITLE_MAX_CHARS = 100;

/** The small picture of a face effect is a WebP file of at most this many bytes. */
const SMALL_PICTURE_MAX_BYTES = 65_536;

/** How many face effects one page holds at the most. */
const FACE_EFFECTS_A_PAGE = 12;

/** One log line for a call that gave nothing usable, and what the caller gets for it. */
function unavailable(which, why) {
  console.log(`anocut: ${which} failed: ${why}`);
  return { failed: true };
}

/** What went wrong with a call that got no answer, in a few fixed words. */
function noAnswer(err, timeoutMs) {
  return err.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `no answer (${typeof err.cause?.code === 'string' ? err.cause.code : err.name})`;
}

/**
 * One call. Returns { status, bytes }: the answer's status and its body,
 * read up to `maxBytes`; or a string saying what went wrong, for the log
 * line. `bytes` is a body of bytes and `json` a body that is sent as
 * JSON. A redirect is not followed. The time limit covers the whole
 * call, the reading of the answer included.
 */
async function call(method, path, { bytes = null, json = null, range = null, maxBytes, timeoutMs }) {
  const headers = {};
  if (bytes !== null) headers['content-type'] = 'application/octet-stream';
  if (json !== null) headers['content-type'] = 'application/json';
  if (range !== null) headers.range = `bytes=${range[0]}-${range[1]}`;
  try {
    const response = await fetch(`${env.anocut.url}${path}`, { method, headers, body: bytes ?? (json === null ? undefined : JSON.stringify(json)), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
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

/** The error words of an answer, when it has the status `status` and its words are plain; null otherwise. */
function errorOf(answer, status) {
  if (answer.status !== status) return null;
  const body = jsonOf(answer);
  return isObject(body) && typeof body.error === 'string' && ERROR_WORDS.test(body.error) ? body.error : null;
}

/** `status <n>` and the answer's own error words when they are plain words, for the log line. */
function told(answer) {
  const words = errorOf(answer, answer.status);
  return `status ${answer.status}${words === null ? '' : ` ${words}`}`;
}

/** A whole number from 0 to `max`, or null. */
function wholeOf(value, max) {
  return Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

/** A number from 0 to `max`, rounded to its thousandths, or null. */
function secondsOf(value, max = SECONDS_MAX) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value * 1000) / 1000 : null;
}

/** A text of 1 to `max` characters that holds more than spaces, or null. */
function textOf(value, max) {
  return typeof value === 'string' && value.length <= max * 2 && value.isWellFormed() && value.trim() !== '' && Array.from(value).length <= max ? value : null;
}

/** A heard line's text, which can be empty: a text of at most `max` characters, or null. */
function heardOf(value, max) {
  return typeof value === 'string' && value.length <= max * 2 && value.isWellFormed() && Array.from(value).length <= max ? value : null;
}

/** A list of at most `max` names, each once, or null. */
function namesOf(value, max) {
  return Array.isArray(value) && value.length <= max && value.every(isName) && new Set(value).size === value.length ? value : null;
}

/**
 * Passes one part of a phone's file on. `editId` is the edit's id in
 * hex, `place` the video's place in the edit, `at` the byte at which the
 * part begins, `of` the length of the whole file, and `bytes` the part.
 * Returns { received }, how many bytes of the file the editing server
 * has after it; { place }, the same number, when the part does not begin
 * where the file ends there; { anotherFile: true } when the place holds
 * a file of another length; { underWay: true } when the edit is being
 * made; { full: true } when the editing server's disk has no room;
 * { tooLarge: true } when it takes no file of that length; or
 * { failed: true } for anything else, after one line in the log.
 */
export async function addPart(editId, place, at, of, bytes, timeoutMs) {
  const answer = await call('POST', `/add-part?edit=${editId}&video=${place}&at=${at}&of=${of}`, { bytes, maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('a part', answer);
  const body = jsonOf(answer);
  const received = isObject(body) ? wholeOf(body.received, of) : null;
  if (answer.status === 200 && received !== null) return { received };
  const refused = errorOf(answer, 409);
  if (refused === 'wrong place' && received !== null) return { place: received };
  if (refused === 'another file') return { anotherFile: true };
  if (refused === 'edit under way') return { underWay: true };
  if (answer.status === 507) return { full: true };
  if (answer.status === 413) return { tooLarge: true };
  return unavailable('a part', told(answer));
}

/**
 * Takes one video out of an edit. Returns { deleted: true }, also for an
 * edit that the editing server does not have; { underWay: true } when
 * the edit is being made; or { failed: true } after one line in the log.
 */
export async function deleteVideo(editId, place, timeoutMs) {
  const answer = await call('POST', `/delete-video?edit=${editId}&video=${place}`, { maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the delete of a video', answer);
  if (answer.status === 200 || errorOf(answer, 404) === 'unknown edit') return { deleted: true };
  if (errorOf(answer, 409) === 'edit under way') return { underWay: true };
  return unavailable('the delete of a video', told(answer));
}

/**
 * Has the editing server make an edit. `clicks` is the member's clicks,
 * { pauses, noise, captions, music, face }, and `sentence` whether the
 * edit has a sentence: the editing server then waits for the lines of
 * the list of edits when it has read the videos. Returns { started:
 * true }; { refused }, one of START_REFUSALS or `bad clicks`, as the
 * editing server says it; { unknown: true } when it has no such edit; or
 * { failed: true } after one line in the log.
 */
export async function start(editId, clicks, sentence, timeoutMs) {
  const answer = await call('POST', `/start?edit=${editId}`, { json: { clicks, sentence }, maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the start', answer);
  if (answer.status === 200) {
    const body = jsonOf(answer);
    return isObject(body) && EDIT_STATES.includes(body.state) ? { started: true } : unavailable('the start', 'bad shape');
  }
  const refused = errorOf(answer, 409);
  if (START_REFUSALS.includes(refused)) return { refused };
  if (errorOf(answer, 400) === 'bad clicks') return { refused: 'bad clicks' };
  if (errorOf(answer, 404) === 'unknown edit') return { unknown: true };
  return unavailable('the start', told(answer));
}

/** One video of an edit as the editing server names it, in the names of this server: { place, bytes, received, state, seconds, width, height, reason }; null for anything that is not in the form. `maxFileBytes` is the most bytes of a phone's file. */
function videoOf(value, maxFileBytes) {
  if (!isObject(value) || !Number.isInteger(value.video) || value.video < 1 || value.video > VIDEOS_MAX || !VIDEO_STATES.includes(value.state)) return null;
  const bytes = wholeOf(value.of, maxFileBytes);
  const received = bytes === null ? null : wholeOf(value.received, bytes);
  if (!bytes || received === null) return null;
  const video = { place: value.video, bytes, received, state: value.state, seconds: null, width: null, height: null, reason: null };
  if (value.state === 'refused') {
    if (!['not a video', 'too long'].includes(value.reason)) return null;
    video.reason = value.reason;
  }
  if (value.state === 'done') {
    video.seconds = secondsOf(value.seconds);
    video.width = wholeOf(value.width, SIDE_MAX);
    video.height = wholeOf(value.height, SIDE_MAX);
    if (!video.seconds || !video.width || !video.height) return null;
  }
  return video;
}

/**
 * The editing server's own facts about a finished video, taken field by
 * field: what this server keeps in the edit's row and hands the wallet.
 * The result has every field of the form. A field that the answer leaves
 * out, or names as null, is taken as nothing done: a count of 0, false,
 * an empty list. `music` alone is null then: no music was asked for.
 * Otherwise it is { found, missing }: whether a track was found, and the
 * ids of the asked categories that the taken track does not carry. A
 * field of another kind than the form's makes the whole answer unusable:
 * null. A field that the form does not have is not taken along.
 */
function madeOf(value) {
  if (!isObject(value)) return null;
  const missing = (one) => one === null || one === undefined;
  const count = (one) => (missing(one) ? 0 : wholeOf(one, COUNT_MAX));
  const seconds = (one) => (missing(one) ? 0 : secondsOf(one));
  const list = (one, each) => (missing(one) ? [] : Array.isArray(one) && one.length <= COUNT_MAX ? one.map(each) : null);
  const pauses = missing(value.pauses) ? {} : value.pauses;
  const asked = !missing(value.music);
  const music = asked ? value.music : {};
  if (!isObject(pauses) || !isObject(music)) return null;
  const made = {
    secondsIn: secondsOf(value.secondsIn),
    secondsOut: secondsOf(value.secondsOut),
    pauses: { count: count(pauses.count), seconds: seconds(pauses.seconds) },
    cuts: list(value.cuts, (cut) => (isObject(cut) ? { from: secondsOf(cut.from), to: secondsOf(cut.to) } : null)),
    noise: missing(value.noise) ? false : typeof value.noise === 'boolean' ? value.noise : null,
    music: { found: missing(music.found) ? false : typeof music.found === 'boolean' ? music.found : null, missing: list(music.missing, (id) => (isName(id) ? id : null)) },
  };
  for (const name of ['face', 'stickers', 'overlays', 'texts', 'captions', 'looks', 'speeds', 'changes']) made[name] = count(value[name]);
  made.leftOut = list(value.leftOut, (line) => (isObject(line) && KINDS.includes(line.kind) && LEFT_OUT_WHYS.includes(line.why) ? { kind: line.kind, why: line.why } : null));
  // Every value that could not be taken is null by now, at whatever depth.
  const whole = (one) => one !== null && (!Array.isArray(one) || one.every(whole)) && (!isObject(one) || Object.values(one).every(whole));
  if (!whole(made)) return null;
  // No music was asked for: the form names that as null, which is no field that could not be taken.
  if (!asked) made.music = null;
  return made;
}

/**
 * Asks where an edit stands. Returns { state, before, videos }: `state`
 * is one of `open`, `waiting`, `reading`, `asking`, `making`, `done` and
 * `failed`; `before` how many edits stand in front of one that waits,
 * null otherwise; and `videos` the edit's videos in the order of their
 * places, each { place, bytes, received, state, seconds, width, height,
 * reason }. With `done` also { made, finished: { bytes, milliseconds,
 * width, height } }: the editing server's own facts about the finished
 * video, and its length in bytes, its length in time and its picture's
 * width and height. { unknown: true } when the editing server has no
 * such edit. { failed: true } for anything else, after one line in the
 * log. `maxFileBytes` is the most bytes that a phone's file can have.
 */
export async function stateOf(editId, maxFileBytes, timeoutMs) {
  const answer = await call('GET', `/state?edit=${editId}`, { maxBytes: STATE_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the state', answer);
  if (errorOf(answer, 404) === 'unknown edit') return { unknown: true };
  const body = jsonOf(answer);
  if (answer.status !== 200 || !isObject(body) || !EDIT_STATES.includes(body.state)) return unavailable('the state', answer.status === 200 ? 'bad shape' : told(answer));
  const videos = Array.isArray(body.videos) && body.videos.length <= VIDEOS_MAX ? body.videos.map((video) => videoOf(video, maxFileBytes)) : [null];
  if (videos.includes(null) || new Set(videos.map((video) => video.place)).size !== videos.length) return unavailable('the state', 'bad shape');
  videos.sort((a, b) => a.place - b.place);
  const stands = { state: body.state, before: body.state === 'waiting' ? wholeOf(body.before, COUNT_MAX) : null, videos };
  if (body.state !== 'done') return stands;
  const made = madeOf(body.made);
  const finished = isObject(body.finished) ? body.finished : {};
  const bytes = wholeOf(finished.bytes, FINISHED_MAX_BYTES);
  const seconds = secondsOf(finished.seconds);
  const width = wholeOf(finished.width, SIDE_MAX);
  const height = wholeOf(finished.height, SIDE_MAX);
  if (made === null || !bytes || !seconds || !width || !height) return unavailable('the state', 'a finished video that is not in the form');
  return { ...stands, made, finished: { bytes, milliseconds: Math.round(seconds * 1000), width, height } };
}

/**
 * Fetches what Google's model is sent for an edit that waits for its
 * lines. Returns { model, smallVideoBytes }: `model` is { seconds, heard:
 * [{ line, from, to, text }], videos: [{ video, from, to }], lists:
 * { music, faceDoes, looks, changes, places } }, the joined video's
 * length, what is said in it as numbered lines with their times, the
 * videos that it was joined from, and the editing server's own lists of
 * names; `smallVideoBytes` is the length of the small copy of the joined
 * video. { notAsking: true } when the edit does not wait for lines, and
 * when the editing server has no such edit. { failed: true } for
 * anything else, after one line in the log.
 */
export async function forTheModel(editId, timeoutMs) {
  const answer = await call('GET', `/for-the-model?edit=${editId}`, { maxBytes: MODEL_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('what the model is sent', answer);
  if (errorOf(answer, 409) === 'not asking' || errorOf(answer, 404) === 'unknown edit') return { notAsking: true };
  const body = jsonOf(answer);
  if (answer.status !== 200 || !isObject(body)) return unavailable('what the model is sent', answer.status === 200 ? 'bad shape' : told(answer));
  const seconds = secondsOf(body.seconds);
  const heard = Array.isArray(body.heard) && body.heard.length <= LINES_MAX
    ? body.heard.map((line) => (isObject(line) ? { line: wholeOf(line.line, COUNT_MAX), from: secondsOf(line.from), to: secondsOf(line.to), text: heardOf(line.text, LINE_MAX_CHARS) } : { line: null }))
    : [{ line: null }];
  const videos = Array.isArray(body.videos) && body.videos.length >= 1 && body.videos.length <= VIDEOS_MAX
    ? body.videos.map((video) => (isObject(video) ? { video: wholeOf(video.video, VIDEOS_MAX), from: secondsOf(video.from), to: secondsOf(video.to) } : { video: null }))
    : [{ video: null }];
  const given = isObject(body.lists) ? body.lists : {};
  const lists = { music: namesOf(given.music, NAMES_MAX), faceDoes: namesOf(given.faceDoes, NAMES_MAX), looks: namesOf(given.looks, NAMES_MAX), changes: namesOf(given.changes, NAMES_MAX), places: namesOf(given.places, NAMES_MAX) };
  const smallVideoBytes = wholeOf(body.smallVideoBytes, SMALL_VIDEO_MAX_BYTES);
  const whole = !seconds || !smallVideoBytes ? false : [...heard, ...videos, lists].every((one) => Object.values(one).every((value) => value !== null));
  if (!whole) return unavailable('what the model is sent', 'bad shape');
  return { model: { seconds, heard, videos, lists }, smallVideoBytes };
}

/**
 * Fetches the small copy of an edit's joined video, without sound, an
 * MP4 of `size` bytes as forTheModel named it. Returns { bytes }; or
 * { failed: true } after one line in the log.
 */
export async function smallVideo(editId, size, timeoutMs) {
  const answer = await call('GET', `/small-video?edit=${editId}`, { maxBytes: size, timeoutMs });
  if (typeof answer === 'string') return unavailable('the small video', answer);
  if (answer.status !== 200 || answer.bytes.length !== size) return unavailable('the small video', answer.status === 200 ? 'another length than was named' : told(answer));
  return { bytes: answer.bytes };
}

/**
 * Finds the assets of the library that are closest to a few words.
 * `kind` is one of ASSET_KINDS, `count` how many are wanted, and `words`
 * the words, 1 to 200 characters. The editing server makes the numbers
 * of the words itself, with the model that made the numbers of its
 * library's pictures. Returns { assets }, at most `count` of them, the
 * closest first, each { id, what }: the asset's id and one line that
 * says what it shows; an empty list when the library has nothing of
 * that kind. { failed: true } after one line in the log.
 */
export async function closest(kind, count, words, timeoutMs) {
  const answer = await call('POST', `/closest?kind=${kind}&count=${count}`, { json: { words }, maxBytes: CLOSEST_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the search of the library', answer);
  const body = jsonOf(answer);
  if (answer.status !== 200 || !isObject(body) || !Array.isArray(body.assets) || body.assets.length > count) return unavailable('the search of the library', answer.status === 200 ? 'bad shape' : told(answer));
  const assets = body.assets.map((asset) => (isObject(asset) && isName(asset.id) && textOf(asset.what, WHAT_MAX_CHARS) !== null ? { id: asset.id, what: asset.what } : null));
  if (assets.includes(null) || new Set(assets.map((asset) => asset.id)).size !== assets.length) return unavailable('the search of the library', 'bad shape');
  return { assets };
}

/**
 * Hands the lines of the list of edits over for an edit that waits for
 * them. `edits` is the lines, and `fits` has, under the place of each
 * line that asks for a picture of the library by words, the ids of the
 * assets that fit. Returns { sent: true }; { notAsking: true } when
 * the edit does not wait for lines, and when the editing server has no
 * such edit; { badLines: true } when it does not take the lines; or
 * { failed: true } after one line in the log.
 */
export async function sendLines(editId, edits, fits, timeoutMs) {
  const answer = await call('POST', `/lines?edit=${editId}`, { json: { edits, fits }, maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the lines', answer);
  if (answer.status === 200) {
    const body = jsonOf(answer);
    return isObject(body) && ['making', 'waiting'].includes(body.state) ? { sent: true } : unavailable('the lines', 'bad shape');
  }
  if (errorOf(answer, 409) === 'not asking' || errorOf(answer, 404) === 'unknown edit') return { notAsking: true };
  if (errorOf(answer, 400) === 'bad lines') return { badLines: true };
  return unavailable('the lines', told(answer));
}

/**
 * Tells the editing server, in the place of the lines, that an edit
 * which waits for them gets none: the edit ends as failed there, and no
 * video is made. Returns { sent: true }; { notAsking: true } when the
 * edit does not wait for lines, and when the editing server has no such
 * edit; or { failed: true } after one line in the log.
 */
export async function sendFailed(editId, timeoutMs) {
  const answer = await call('POST', `/lines?edit=${editId}`, { json: { failed: true }, maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the word that an edit fails', answer);
  if (answer.status === 200) {
    const body = jsonOf(answer);
    return isObject(body) && body.state === 'failed' ? { sent: true } : unavailable('the word that an edit fails', 'bad shape');
  }
  if (errorOf(answer, 409) === 'not asking' || errorOf(answer, 404) === 'unknown edit') return { notAsking: true };
  return unavailable('the word that an edit fails', told(answer));
}

/**
 * Fetches the bytes `first` to `last` of an edit's finished video.
 * Returns { bytes }, exactly that many; or { failed: true } after one
 * line in the log.
 */
export async function readFinished(editId, first, last, timeoutMs) {
  const answer = await call('GET', `/finished?edit=${editId}`, { range: [first, last], maxBytes: last - first + 1, timeoutMs });
  if (typeof answer === 'string') return unavailable('the finished video', answer);
  if (answer.status !== 206 || answer.bytes.length !== last - first + 1) return unavailable('the finished video', answer.status === 206 ? 'fewer bytes than were asked for' : told(answer));
  return { bytes: answer.bytes };
}

/** Has the editing server delete everything of an edit, and stop it if it is being made. True when it answered that the edit is gone, which it also answers for an edit that it does not have; false otherwise, after one line in the log. */
export async function deleteEdit(editId, timeoutMs) {
  const answer = await call('POST', `/delete?edit=${editId}`, { maxBytes: JSON_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer !== 'string' && answer.status === 200) return true;
  unavailable('the delete', typeof answer === 'string' ? answer : told(answer));
  return false;
}

/** One category of the library, { id, en, th } and with `grouped` also { group }: its id and its name in English and in Thai, and for a music category the group that it stands in. Null for anything that is not in the form. */
function categoryOf(value, grouped) {
  if (!isObject(value) || !isName(value.id) || textOf(value.en, TITLE_MAX_CHARS) === null || textOf(value.th, TITLE_MAX_CHARS) === null) return null;
  if (!grouped) return { id: value.id, en: value.en, th: value.th };
  return isName(value.group) ? { id: value.id, group: value.group, en: value.en, th: value.th } : null;
}

/**
 * Fetches the categories of the library that a member picks from: the
 * categories of the face effects and those of the music, each of which
 * holds at least one asset. Returns { categories: { face: [{ id, en,
 * th }], music: [{ id, group, en, th }] } }; or { failed: true } after
 * one line in the log.
 */
export async function library(timeoutMs) {
  const answer = await call('GET', '/library', { maxBytes: LIBRARY_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the library', answer);
  const body = jsonOf(answer);
  const given = answer.status === 200 && isObject(body) && isObject(body.categories) ? body.categories : null;
  if (given === null || !Array.isArray(given.face) || !Array.isArray(given.music) || given.face.length > CATEGORIES_MAX || given.music.length > CATEGORIES_MAX) return unavailable('the library', answer.status === 200 ? 'bad shape' : told(answer));
  const face = given.face.map((category) => categoryOf(category, false));
  const music = given.music.map((category) => categoryOf(category, true));
  if (face.includes(null) || music.includes(null)) return unavailable('the library', 'bad shape');
  return { categories: { face, music } };
}

/**
 * Fetches a page of the face effects of one category. `category` is the
 * category's id and `shown` the ids of the face effects that the page
 * has shown already. Returns { effects, total }: at most
 * FACE_EFFECTS_A_PAGE face effects, each { id, en, th, picture }, its
 * id, its name in English and in Thai and its small picture, a WebP
 * file as base64; and how many face effects the category holds: no
 * effect and 0 for a category that the library has not. { notFound:
 * true } when the editing server answers that it has no such thing.
 * { failed: true } for anything else, after one line in the log.
 */
export async function faceEffects(category, shown, timeoutMs) {
  const answer = await call('POST', `/face-effects?category=${category}`, { json: { shown }, maxBytes: FACE_EFFECTS_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer === 'string') return unavailable('the face effects', answer);
  if (errorOf(answer, 404) === 'not found') return { notFound: true };
  const body = jsonOf(answer);
  const total = isObject(body) ? wholeOf(body.total, COUNT_MAX) : null;
  if (answer.status !== 200 || total === null || !Array.isArray(body.effects) || body.effects.length > FACE_EFFECTS_A_PAGE) return unavailable('the face effects', answer.status === 200 ? 'bad shape' : told(answer));
  const effects = body.effects.map((effect) => {
    if (!isObject(effect) || !isName(effect.id) || textOf(effect.en, TITLE_MAX_CHARS) === null || textOf(effect.th, TITLE_MAX_CHARS) === null) return null;
    const picture = decodeBase64(effect.picture, SMALL_PICTURE_MAX_BYTES);
    return picture !== null && pictureKind(picture) === 'image/webp' ? { id: effect.id, en: effect.en, th: effect.th, picture: picture.toString('base64') } : null;
  });
  if (effects.includes(null)) return unavailable('the face effects', 'bad shape');
  return { effects, total };
}
