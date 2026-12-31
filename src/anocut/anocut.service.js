import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { costLimitRefusal } from '../cost-limits/cost-limits.service.js';
import { decodeDigest, sha256 } from '../crypto/hash.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { START_REFUSALS, VIDEOS_MAX, addPart as passPartOn, deleteEdit, deleteVideo, faceEffects, isName, library, readFinished, start, stateOf } from './anocut.editing.js';
import { backToUploading, deleteEditRow, deletePlay, editIdIsTaken, endReadyAsGone, findEdit, insertEdit, insertPlay, readPlay, replaceEdit, undoStart, writeStart } from './anocut.queries.js';

/**
 * anoCut, the wallet's video editor. A member picks up to five videos,
 * clicks common edits, may write one sentence for anything else, waits,
 * and gets one edited video back.
 *
 * The wallet sends each video as the file that the phone hands its page,
 * in parts. This server writes no part anywhere: it passes each one on
 * to the editing server (anocut.editing.js), a machine of its own that
 * holds the files, converts and joins the videos, and makes the edited
 * video with programs of ours. Nothing of a video is encrypted there,
 * and nothing of one is kept here.
 *
 * A pod has one edit at the most, and one row for it (anocut_edits):
 * whose the edit is, where it stands, the member's clicks and sentence,
 * and, once the video is made, the editing server's own facts about it.
 * All of that is in the clear. A new edit of a pod takes the old one's
 * place, and the timer of anoCut deletes an edit that nothing has used
 * for 24 hours, with its files on the editing server.
 *
 * Only a sentence goes to an AI model: Google's Gemini reads it, with
 * what is said in the video and the video's pictures, and writes lines
 * for the list of edits, from which the editing server makes the video
 * (anocut.ask.js, anocut.google.js). The timer of anoCut (anocut.timer.js)
 * does that, and carries a started edit to its end with no request
 * waiting for it. What Google charges for a sentence counts toward the
 * pod's total limit (src/cost-limits/): a pod with nothing left of it
 * starts no edit with a sentence.
 *
 * The finished video is played by the player that is built into the
 * member's browser, which sends no signature. So the wallet starts a
 * play, and the play's 32 random bytes are its address at the wallet's
 * server program: this server answers a request that names them with a
 * range of the finished video, which it reads from the editing server.
 * The wallet's download reads the whole video from the same address.
 *
 * No line of the log names a pod, an edit or a play, and none holds a
 * sentence.
 */

const OFF = 'anocut is off';
const NOT_FOUND = 'edit not found';
const UNDER_WAY = 'edit under way';
const ID_TAKEN = 'edit id taken';

/** What a route answers when the editing server's disk is full, and when it or the database gave no answer that can be used. */
const BUSY = 'anocut busy';
export const UNAVAILABLE = 'anocut unavailable';

/** The longest that the videos of one edit may be together, in seconds, which the wallet is handed for its own look at the picked files. The editing server holds that rule. */
const MAX_SECONDS = 300;

/** The most characters of a sentence, and how many music categories a member clicks at the most. */
const SENTENCE_MAX_CHARS = 1000;
const MUSIC_CATEGORIES_MAX = 3;

/** How many ids of face effects that its page has shown already a request for more can name. */
const SHOWN_MAX = 240;

/** How many bytes one answer to a player holds at the most. A player asks for a range that is open at its end, and is answered with its first bytes: it asks for what follows when it needs it. */
const PLAY_RANGE_MAX_BYTES = 2_097_152;

/** The time limits of the calls to the editing server, in milliseconds. */
const STATE_MS = 5_000;
const LIBRARY_MS = 5_000;
const FACE_EFFECTS_MS = 10_000;
const PART_MS = 20_000;
const START_MS = 10_000;
const DELETE_MS = 6_000;
const PLAY_READ_MS = 15_000;

/** For how many seconds the timer passes over an edit whose start is on its way to the editing server: more than START_MS. */
const START_HOLD_SECONDS = 30;

/** The type of a finished video, which a player is told. */
const VIDEO_TYPE = 'video/mp4';

/** The character that PostgreSQL takes in no text. */
const NUL = String.fromCharCode(0);

/** True when anoCut is on: the editing server's address is set. */
export function anocutIsOn() {
  return env.anocut.url !== null;
}

/** True when an edit takes a sentence: anoCut is on, and Google's key is set. */
export function sentencesAreOn() {
  return anocutIsOn() && env.anocut.geminiApiKey !== null;
}

/** One line for the log at the start: whether anoCut is on, where the editing server is, and whether an edit takes a sentence and with which model. */
export function whetherAnocutIsOn() {
  if (!anocutIsOn()) return 'anocut: off (ANOCUT_URL is not set)';
  const on = `anocut: on, the editing server at ${env.anocut.url}`;
  if (!sentencesAreOn()) return `${on}; no sentences (GEMINI_API_KEY is not set)`;
  return `${on}; sentences by ${env.anocut.model} on Flex (ANOCUT_FLEX_MINUTES: ${env.anocut.flexMinutes}), then once on the standard tier`;
}

/**
 * Runs one route's function and answers `503 anocut unavailable` when it
 * throws, which is what a database that does not answer makes it do.
 * The log gets one line: PostgreSQL's code for the error, or for any
 * other error its name. Never the error's own words.
 */
export async function attempt(route, run) {
  try {
    return await run();
  } catch (err) {
    console.log(`anocut: ${route} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return refuse(503, UNAVAILABLE);
  }
}

/** True for the place of a video in an edit: a whole number from 1 to VIDEOS_MAX. */
function isPlace(value) {
  return Number.isInteger(value) && value >= 1 && value <= VIDEOS_MAX;
}

/** The member's clicks out of a request, field by field: { pauses, noise, captions, music, face }; null for anything that is not in the form. Whether the library has the named categories and the named face effect is the editing server's to say. */
function clicksOf(value) {
  if (!isObject(value) || typeof value.pauses !== 'boolean' || typeof value.noise !== 'boolean' || typeof value.captions !== 'boolean') return null;
  const { music, face } = value;
  if (!Array.isArray(music) || music.length > MUSIC_CATEGORIES_MAX || !music.every(isName) || new Set(music).size !== music.length) return null;
  if (face !== null && !isName(face)) return null;
  return { pauses: value.pauses, noise: value.noise, captions: value.captions, music, face };
}

/** The member's sentence out of a request, without the spaces around it: a text of 0 to SENTENCE_MAX_CHARS characters that can be stored; null for anything else. */
function sentenceOf(value) {
  if (typeof value !== 'string') return null;
  const sentence = value.trim();
  // A character can be two units of a JavaScript text: the units are counted first, so that no long text is taken apart.
  return sentence.length <= SENTENCE_MAX_CHARS * 2 && sentence.isWellFormed() && !sentence.includes(NUL) && Array.from(sentence).length <= SENTENCE_MAX_CHARS ? sentence : null;
}

/** Where the making of an edit stands, as the wallet is told it, from what the editing server says: `waiting`, `reading`, `asking` or `making`. A video that is made counts as `making` until the timer has written that it is ready. Null for every other state. */
function stepOf(state) {
  if (state === 'done') return 'making';
  return ['waiting', 'reading', 'asking', 'making'].includes(state) ? state : null;
}

/**
 * An edit as its routes hand it out. `edit` is the pod's row, and
 * `stands` what the editing server says of the edit (stateOf).
 *
 *   editId    the edit's id, 64 hex characters
 *   state     `uploading`: videos can be sent and taken out, and the edit
 *             started. `working`: it is started, and nothing can be
 *             changed until it is `ready`, the video is made, or
 *             `failed`, it could not be made
 *   videos    the edit's videos as the editing server has them, in the
 *             order of their places, each { place, bytes, received,
 *             state, seconds, width, height, reason }; an empty list
 *             when it has nothing of the edit; null when it could not be
 *             asked
 *   clicks    the clicks of the last start, { pauses, noise, captions,
 *             music, face }; null before the first one
 *   sentence  the sentence of the last start
 *   step      only while `working`: `waiting`, `reading`, `asking` or
 *             `making`; null when the editing server could not be asked
 *   before    with the step `waiting`, how many edits stand in front
 *   joy       while `working` and when `ready`, once the lines of an
 *             edit with a sentence are sent: { did, couldNot }, the
 *             model's sentence about what the list does and its
 *             sentence about what could not be done
 *   made      when `ready`: the editing server's own facts about the
 *             finished video
 *   video     when `ready`: { bytes, seconds, width, height }
 *   why       when `failed`: `failed`, or `gone` when the editing server
 *             has the edit's files no more
 */
function handedOut(edit, stands) {
  const told = stands.failed !== true && stands.unknown !== true;
  const working = edit.state === 'working';
  return {
    editId: toHex(edit.editId),
    state: edit.state,
    videos: stands.failed === true ? null : stands.unknown === true ? [] : stands.videos,
    clicks: edit.clicks,
    sentence: edit.sentence,
    step: working && told ? stepOf(stands.state) : null,
    before: working && told && stands.state === 'waiting' ? stands.before : null,
    joy: edit.linesSent && (working || edit.state === 'ready') ? { did: edit.joyDid, couldNot: edit.joyCouldNot } : null,
    made: edit.state === 'ready' ? edit.made : null,
    video: edit.state === 'ready' ? { bytes: edit.videoBytes, seconds: edit.videoMilliseconds / 1000, width: edit.videoWidth, height: edit.videoHeight } : null,
    why: edit.state === 'failed' ? edit.why : null,
  };
}

/** Asks the editing server where an edit stands. */
function standing(edit) {
  return stateOf(toHex(edit.editId), env.videos.maxFileBytes, STATE_MS);
}

/**
 * The pod's edit as it is handed out, with what the editing server says
 * of it. A row that says `ready` while the editing server has the edit
 * no more is written `failed` with why `gone` here, and handed out so:
 * its finished video cannot be played. No notification is written for
 * it: the pod reads it in this answer.
 */
async function handOut(edit) {
  const stands = await standing(edit);
  if (edit.state === 'ready' && stands.unknown === true) {
    const gone = await endReadyAsGone(edit.anopodId, edit.editId);
    if (gone !== null) {
      console.log('anocut: a finished video is gone at the editing server');
      return handedOut(gone, stands);
    }
  }
  return handedOut(edit, stands);
}

/**
 * POST /get-anocut (setup). Body { }. What the editor's page needs when
 * it opens. 200 { sentences, limits, categories, edit }:
 *
 *   sentences   whether an edit takes a sentence: false while
 *               GEMINI_API_KEY is not set, and the page then shows no
 *               box for one
 *   limits      { videos, maxSeconds, maxFileBytes, partBytes,
 *               sentenceChars, musicCategories }: how many videos an
 *               edit takes, how long they may be together in seconds,
 *               the most bytes of a phone's file, how many bytes one
 *               part of an upload holds, the most characters of a
 *               sentence, and how many music categories a member clicks
 *               at the most
 *   categories  { face: [{ id, en, th }], music: [{ id, group, en,
 *               th }] }: the library's categories of face effects and of
 *               music that hold at least one asset, as the editing
 *               server names them
 *   edit        the pod's edit (handedOut above), or null
 *
 * 503 anocut is off while ANOCUT_URL is not set. 503 anocut unavailable
 * when the editing server did not hand the categories out.
 */
export async function get(anopod) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const edit = await findEdit(anopod.anopodId, { used: true });
  const [shelves, handed] = await Promise.all([library(LIBRARY_MS), edit === null ? null : handOut(edit)]);
  if (shelves.failed) return refuse(503, UNAVAILABLE);
  return ok(200, {
    sentences: sentencesAreOn(),
    limits: { videos: VIDEOS_MAX, maxSeconds: MAX_SECONDS, maxFileBytes: env.videos.maxFileBytes, partBytes: env.videos.partBytes, sentenceChars: SENTENCE_MAX_CHARS, musicCategories: MUSIC_CATEGORIES_MAX },
    categories: shelves.categories,
    edit: handed,
  });
}

/**
 * POST /get-anocut-edit (setup). Body { }. Where the pod's edit stands:
 * 200 { edit }, the edit as handedOut says it, or null for a pod that
 * has none. The editing server is asked at each request, for the videos
 * and for the step of an edit that is being made. Whether an edit is
 * `ready` or `failed` is the row's to say: the timer of anoCut writes
 * both, each with its notification. One thing is written here, as in
 * /get-anocut: a `ready` edit that the editing server has no more
 * becomes `failed` with why `gone` (handOut). 503 anocut is off.
 */
export async function getEdit(anopod) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const edit = await findEdit(anopod.anopodId, { used: true });
  if (edit === null) return ok(200, { edit: null });
  return ok(200, { edit: await handOut(edit) });
}

/**
 * The row of the edit `editId` for a pod that is about to send a video:
 * a pod with no edit gets its row here, and a pod whose edit has another
 * id gets the new edit in the old one's place, after the editing server
 * has deleted the old one's files. Returns { } when the pod's edit is
 * `editId` and can take a video, or { result } with the refusal.
 */
async function rowFor(anopodId, editId) {
  // Two rounds: a request of the same pod that wrote a row between two statements of this one is met by reading again.
  for (let round = 0; round < 2; round += 1) {
    const edit = await findEdit(anopodId, { used: true });
    if (edit === null) {
      if (await insertEdit(anopodId, editId)) return {};
      // Nothing was written: the pod has an edit by now, or another pod's edit has that id.
      if ((await findEdit(anopodId)) === null) return { result: refuse(409, ID_TAKEN) };
    } else if (edit.state === 'working') {
      return { result: refuse(409, UNDER_WAY) };
    } else if (edit.editId.equals(editId)) {
      return {};
    } else {
      if (await editIdIsTaken(editId)) return { result: refuse(409, ID_TAKEN) };
      // The old edit's files go first: its row is the only place that names them.
      if (!(await deleteEdit(toHex(edit.editId), DELETE_MS))) return { result: refuse(503, UNAVAILABLE) };
      if (await replaceEdit(anopodId, edit.editId, editId)) return {};
    }
  }
  return { result: refuse(503, UNAVAILABLE) };
}

/**
 * POST /start-anocut-video (setup). Body { editId, place, fileBytes }:
 * before the first part of a video.
 *
 *   editId     the edit's id, 32 random bytes that the wallet makes for
 *              the edit
 *   place      the video's place in the edit, 1 to 5: the videos are
 *              joined in the order of their places
 *   fileBytes  how many bytes the phone's file has
 *
 * 201 { received, partBytes } for a video that the editing server has
 * nothing of: `received` is 0, and `partBytes` how many bytes each part
 * holds, the last one what is left. 200 with the same two fields for a
 * video that it has parts of already: `received` is the byte at which
 * the next part begins. A pod with no edit gets its row here. A pod
 * whose edit has another id gets the new edit in the old one's place:
 * the old one is deleted, with its files. The refusals, in the order of
 * the checks:
 *
 *   503 anocut is off
 *   400 invalid editId, invalid place, invalid fileBytes
 *   413 video too large       the phone's file has more bytes than
 *                             VIDEO_MAX_FILE_BYTES
 *   409 edit under way        the pod's edit is being made, this one or
 *                             another
 *   409 edit id taken         another pod's edit has that id
 *   503 anocut unavailable    the editing server or the database gave no
 *                             answer that can be used
 *   409 another file          the place holds a file of another length:
 *                             the wallet takes it out first
 */
export async function startVideo(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const editId = decodeId(body.editId);
  if (editId === null) return refuse(400, 'invalid editId');
  if (!isPlace(body.place)) return refuse(400, 'invalid place');
  if (!Number.isSafeInteger(body.fileBytes) || body.fileBytes < 1) return refuse(400, 'invalid fileBytes');
  if (body.fileBytes > env.videos.maxFileBytes) return refuse(413, 'video too large');

  const row = await rowFor(anopod.anopodId, editId);
  if (row.result) return row.result;
  const stands = await stateOf(toHex(editId), env.videos.maxFileBytes, STATE_MS);
  if (stands.failed) return refuse(503, UNAVAILABLE);
  const video = stands.unknown ? undefined : stands.videos.find((one) => one.place === body.place);
  if (video === undefined) return ok(201, { received: 0, partBytes: env.videos.partBytes });
  if (video.bytes !== body.fileBytes) return refuse(409, 'another file');
  return ok(200, { received: video.received, partBytes: env.videos.partBytes });
}

/**
 * POST /add-anocut-part (setup). One part of the phone's file of a
 * video. The request is a form upload (src/auth/photo-upload.js): the
 * signed request in its part `request`, and the bytes in its part
 * `part`. The route's object is { editId, place, at, partBytes,
 * partSha256, fileBytes }: the edit, the video's place, the byte of the
 * phone's file at which this part begins, the part's number of bytes
 * and the SHA-256 of its bytes, which the part is held against, and the
 * length of the whole file. Every part has VIDEO_PART_BYTES bytes and
 * the last one what is left of the file. `part` is the bytes of the
 * part, or null for a request that brought none.
 *
 * 200 { received, state }: how many bytes of the file the editing
 * server has, and `receiving`, or `waiting` when that is the whole
 * file: the video is converted then. A part that had arrived before and
 * is sent again is answered so too, and is not written a second time.
 * This server writes nothing to the database for a part, but for the
 * first part that an edit which is `ready` or `failed` gets: that edit
 * is `uploading` again. The refusals:
 *
 *   503 anocut is off
 *   400 invalid <field>       a field has a wrong shape, or partBytes is
 *                             not the size this part has to have
 *   413 video too large
 *   400 invalid part          no part, or not the one that the signed
 *                             request names
 *   404 edit not found        the pod has no edit of that id
 *   409 edit under way        the edit is being made
 *   409 wrong place           the part begins behind the byte at which
 *                             the file stands; with `received`, the
 *                             byte at which the next part has to begin
 *   409 another file          the place holds a file of another length
 *   503 anocut busy           the editing server's disk is full
 *   503 anocut unavailable    the editing server or the database gave no
 *                             answer that can be used
 *
 * A part that is larger than VIDEO_PART_BYTES is answered 413 before the
 * route.
 */
export async function addPart(anopod, body, part) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const editId = decodeId(body.editId);
  if (editId === null) return refuse(400, 'invalid editId');
  if (!isPlace(body.place)) return refuse(400, 'invalid place');
  if (!Number.isSafeInteger(body.fileBytes) || body.fileBytes < 1) return refuse(400, 'invalid fileBytes');
  if (body.fileBytes > env.videos.maxFileBytes) return refuse(413, 'video too large');
  if (!Number.isSafeInteger(body.at) || body.at < 0 || body.at >= body.fileBytes) return refuse(400, 'invalid at');
  if (!Number.isInteger(body.partBytes) || body.partBytes !== Math.min(env.videos.partBytes, body.fileBytes - body.at)) return refuse(400, 'invalid partBytes');
  const digest = decodeDigest(body.partSha256);
  if (digest === null) return refuse(400, 'invalid partSha256');
  if (part === null || part === undefined || part.length !== body.partBytes || !sha256(part).equals(digest)) return refuse(400, 'invalid part');

  const edit = await findEdit(anopod.anopodId);
  if (edit === null || !edit.editId.equals(editId)) return refuse(404, NOT_FOUND);
  if (edit.state === 'working') return refuse(409, UNDER_WAY);
  // A finished edit gets a video: it is uploading again from here, before the part goes on, so that the row never says ready for a video that the editing server has no more.
  if (edit.state !== 'uploading') await backToUploading(anopod.anopodId, editId);

  const passed = await passPartOn(toHex(editId), body.place, body.at, body.fileBytes, part, PART_MS);
  if (passed.full) return refuse(503, BUSY);
  if (passed.failed) return refuse(503, UNAVAILABLE);
  if (passed.tooLarge) return refuse(413, 'video too large');
  if (passed.underWay) return refuse(409, UNDER_WAY);
  if (passed.anotherFile) return refuse(409, 'another file');
  if (passed.place !== undefined) return { ...refuse(409, 'wrong place'), received: passed.place };
  return ok(200, { received: passed.received, state: passed.received === body.fileBytes ? 'waiting' : 'receiving' });
}

/**
 * POST /remove-anocut-video (setup). Body { editId, place }: takes one
 * video out of the edit. 200 { }, also for a place that holds no video.
 * An edit that is `ready` or `failed` is `uploading` again. 503 anocut
 * is off; 400 invalid editId, invalid place; 404 edit not found; 409
 * edit under way while the edit is being made; 503 anocut unavailable.
 */
export async function removeVideo(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const editId = decodeId(body.editId);
  if (editId === null) return refuse(400, 'invalid editId');
  if (!isPlace(body.place)) return refuse(400, 'invalid place');
  const edit = await findEdit(anopod.anopodId, { used: true });
  if (edit === null || !edit.editId.equals(editId)) return refuse(404, NOT_FOUND);
  if (edit.state === 'working') return refuse(409, UNDER_WAY);
  if (edit.state !== 'uploading') await backToUploading(anopod.anopodId, editId);
  const taken = await deleteVideo(toHex(editId), body.place, DELETE_MS);
  if (taken.underWay) return refuse(409, UNDER_WAY);
  if (taken.failed) return refuse(503, UNAVAILABLE);
  return ok(200, {});
}

/**
 * POST /start-anocut-edit (setup). Body { editId, clicks, sentence }:
 * has the edit made.
 *
 *   clicks    { pauses, noise, captions, music, face }: whether the
 *             pauses in the speech are cut out, whether the background
 *             noise is removed, whether what is said is shown as
 *             captions, the ids of 0 to 3 music categories, and the id
 *             of a face effect or null
 *   sentence  the member's sentence for anything else, 0 to 1,000
 *             characters; a sentence of spaces alone is none
 *
 * 200 { state }, which is `working`. An edit that is `ready` or
 * `failed` is made anew with the new clicks and the new sentence. The
 * refusals, in the order of the checks:
 *
 *   503 anocut is off
 *   400 invalid editId, invalid clicks, invalid sentence
 *   404 edit not found
 *   409 edit under way        the edit is being made
 *   503 sentences are off     a sentence, while GEMINI_API_KEY is not set
 *   429 total limit reached   a sentence from a pod that has nothing
 *                             left of its total limit; with `nextAt`, as
 *                             /ask-joy gives it. An edit of clicks alone
 *                             is not held to the limit: no model is
 *                             asked for it
 *   409 no video, 409 videos not ready, 409 video refused, 409 videos
 *   too long, 400 invalid clicks
 *                             the editing server's own refusals: the
 *                             edit has no video; a video is still
 *                             received or converted; a refused or
 *                             failed video has to be taken out first;
 *                             the videos are 301 seconds or more
 *                             together; the clicks are not in the
 *                             editing server's form. A category or a
 *                             face effect that the library has not is
 *                             no refusal: the video is made without
 *                             it, and its facts name it as left out
 *   503 anocut unavailable    the editing server or the database gave no
 *                             answer that can be used
 *
 * The row is written as started before the editing server is asked, and
 * is put back as it was when the editing server refuses. So the timer
 * has the edit from the first moment at which the editing server can
 * have begun it: when the editing server's answer to the start is lost,
 * the timer finds out whether the edit is being made, and writes how it
 * ends, or that it was not started.
 */
export async function startEdit(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const editId = decodeId(body.editId);
  if (editId === null) return refuse(400, 'invalid editId');
  const clicks = clicksOf(body.clicks);
  if (clicks === null) return refuse(400, 'invalid clicks');
  const sentence = sentenceOf(body.sentence);
  if (sentence === null) return refuse(400, 'invalid sentence');
  const edit = await findEdit(anopod.anopodId, { used: true });
  if (edit === null || !edit.editId.equals(editId)) return refuse(404, NOT_FOUND);
  if (edit.state === 'working') return refuse(409, UNDER_WAY);
  if (sentence !== '') {
    if (!sentencesAreOn()) return refuse(503, 'sentences are off');
    const refusal = await costLimitRefusal(anopod.anopodId);
    if (refusal !== null) return refusal;
  }

  const startedAt = await writeStart(anopod.anopodId, editId, clicks, sentence, START_HOLD_SECONDS);
  // No row was written: another request of the pod started the edit in between.
  if (startedAt === null) return refuse(409, UNDER_WAY);
  const started = await start(toHex(editId), clicks, sentence !== '', START_MS);
  if (started.started) return ok(200, { state: 'working' });
  // No usable answer: the editing server can have begun the edit all the same. The row stays as started, and the timer finds out.
  if (started.failed) return refuse(503, UNAVAILABLE);
  // The editing server says that the edit is being made: its word holds, and the row stays as started.
  if (started.refused === 'edit under way') return refuse(409, UNDER_WAY);
  await undoStart(anopod.anopodId, editId, startedAt, edit);
  if (started.unknown) return refuse(409, 'no video');
  return START_REFUSALS.includes(started.refused) ? refuse(409, started.refused) : refuse(400, 'invalid clicks');
}

/**
 * POST /list-anocut-face-effects (setup). Body { category, shown }: a
 * page of the face effects of one category of the library. `category`
 * is the category's id, and `shown` the ids that the page has shown
 * already, 0 to 240 of them. 200 { effects, total }: up to twelve face
 * effects of that category that are not in `shown`, taken by chance,
 * and when fewer than twelve are left, filled up from the shown ones;
 * each { id, en, th, picture }, its id, its name in English and in Thai
 * and its small picture, a WebP file as base64; and `total`, how many
 * face effects the category holds: no effect and 0 for a category that
 * the library has not. The editing server picks them. 503 anocut is
 * off; 400 invalid category, invalid shown; 404 category not found when
 * the editing server answers that it has no such thing; 503 anocut
 * unavailable.
 */
export async function listFaceEffects(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  if (!isName(body.category)) return refuse(400, 'invalid category');
  if (!Array.isArray(body.shown) || body.shown.length > SHOWN_MAX || !body.shown.every(isName)) return refuse(400, 'invalid shown');
  const page = await faceEffects(body.category, body.shown, FACE_EFFECTS_MS);
  if (page.notFound) return refuse(404, 'category not found');
  if (page.failed) return refuse(503, UNAVAILABLE);
  return ok(200, { effects: page.effects, total: page.total });
}

/**
 * POST /start-anocut-play (setup). Body { editId }: starts a play of the
 * finished video of the pod's edit. 200 { playId, bytes }: the play's 32
 * random bytes, which are what a request of the player names (GET
 * /anocut-play), and the video's length in bytes. The pod's other plays
 * of an edit are ended by it. 503 anocut is off; 400 invalid editId; 404
 * edit not found; 409 not ready for an edit that is not `ready`.
 */
export async function startPlay(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const editId = decodeId(body.editId);
  if (editId === null) return refuse(400, 'invalid editId');
  const edit = await findEdit(anopod.anopodId, { used: true });
  if (edit === null || !edit.editId.equals(editId)) return refuse(404, NOT_FOUND);
  if (edit.state !== 'ready') return refuse(409, 'not ready');
  const playId = randomBytes(32);
  await insertPlay(playId, editId, anopod.anopodId);
  return ok(200, { playId: toHex(playId), bytes: edit.videoBytes });
}

/** POST /end-anocut-play (setup). Body { playId }: a play of the caller's own. 200 { ended: true }, also for a play that was over already. 503 anocut is off; 400 invalid playId. */
export async function endPlay(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const playId = decodeId(body.playId);
  if (playId === null) return refuse(400, 'invalid playId');
  await deletePlay(playId, anopod.anopodId);
  return ok(200, { ended: true });
}

/**
 * POST /delete-anocut-edit (setup). Body { editId }: deletes the pod's
 * edit in whatever state. The editing server deletes the edit's files
 * first, and stops an edit that is being made; then the row and the
 * pod's plays are deleted. 200 { }. 503 anocut is off; 400 invalid
 * editId; 404 edit not found; 503 anocut unavailable when the editing
 * server did not answer that the files are gone: nothing is deleted
 * here then, so that the row still names what is to be deleted.
 */
export async function remove(anopod, body) {
  if (!anocutIsOn()) return refuse(503, OFF);
  const editId = decodeId(body.editId);
  if (editId === null) return refuse(400, 'invalid editId');
  const edit = await findEdit(anopod.anopodId);
  if (edit === null || !edit.editId.equals(editId)) return refuse(404, NOT_FOUND);
  if (!(await deleteEdit(toHex(editId), DELETE_MS))) return refuse(503, UNAVAILABLE);
  await deleteEditRow(anopod.anopodId, editId);
  return ok(200, {});
}

/** The bytes that a Range header asks for of a video of `total` bytes: { first, last }, with `last` the video's last byte for a range that is open at its end; null for a header that names no one range inside the video. */
function rangeOf(header, total) {
  const match = typeof header === 'string' ? /^bytes=([0-9]{0,15})-([0-9]{0,15})$/.exec(header.trim()) : null;
  if (match === null || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') {
    // The last so many bytes.
    const count = Number(match[2]);
    return count === 0 ? null : { first: Math.max(0, total - count), last: total - 1 };
  }
  const first = Number(match[1]);
  const last = match[2] === '' ? total - 1 : Math.min(Number(match[2]), total - 1);
  return first >= total || last < first ? null : { first, last };
}

/**
 * GET /anocut-play (no session: the player that is built into a browser
 * sends no signature, and the play's 32 random bytes are what lets a
 * request in). `playIdHex` is the request's header X-Anocut-Play, in
 * which the wallet's server program hands the play's bytes on, and
 * `range` its Range header. Returns { status, headers, bytes }:
 *
 *   206   the first bytes of the asked range, PLAY_RANGE_MAX_BYTES at
 *         the most, with Content-Range naming what is sent and the
 *         video's whole length. The player asks for what follows
 *   404   the play is not there, or its time is over; no body
 *   416   no Range header, or a range that is not inside the video; with
 *         Content-Range naming the video's length
 *   503   the editing server did not hand the bytes out; no body
 *
 * Nothing of an answer is kept by a browser or by a server between
 * (Cache-Control: no-store).
 */
export async function play(playIdHex, range) {
  const none = (status, headers = {}) => ({ status, headers: { 'cache-control': 'no-store', ...headers }, bytes: null });
  const playId = decodeId(playIdHex);
  if (playId === null || !anocutIsOn()) return none(404);
  const found = await readPlay(playId);
  if (found === null) return none(404);
  const asked = rangeOf(range, found.bytes);
  if (asked === null) return none(416, { 'content-range': `bytes */${found.bytes}` });
  const last = Math.min(asked.last, asked.first + PLAY_RANGE_MAX_BYTES - 1);
  const read = await readFinished(toHex(found.editId), asked.first, last, PLAY_READ_MS);
  if (read.failed) return none(503);
  return {
    status: 206,
    headers: {
      'content-type': VIDEO_TYPE,
      'content-length': String(read.bytes.length),
      'content-range': `bytes ${asked.first}-${last}/${found.bytes}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    },
    bytes: read.bytes,
  };
}
