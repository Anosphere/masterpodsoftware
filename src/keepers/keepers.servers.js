import { env } from '../config/env.js';
import { decodeBase64, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';

/**
 * The keepers' calls to the two servers of the image scanner, at the
 * addresses of its two settings (PICTURE_REDRAW_URL and
 * PICTURE_CHECK_URL), over the private network.
 *
 * The redraw server draws the kept pictures of a photo from the photo's
 * file, by its route /redraw-sizes: the file goes there as bytes, and one
 * fresh JPEG for each kept size comes back as bytes (redrawPhoto). A
 * keeper that a wallet page of before the upgrade sends arrives as three
 * sizes that the wallet drew: each of those is drawn again as a fresh
 * JPEG by the route that the redraw server has for every picture,
 * /redraw (redrawPicture).
 *
 * The AI server has three routes for keepers. /describe-keeper takes the
 * redrawn 720-pixel picture: its model Gemma 4 writes a few tags and a
 * short text about it, and its second model SigLIP 2 makes 1,152 numbers
 * of it. /number-search-words has SigLIP 2 make the numbers of a search's
 * words. /read-keepers has Gemma 4 read what the rows of some keepers
 * hold and name the rows that fit a search. The rules of the picture
 * check are not asked for a keeper.
 *
 * As in src/pictures/scanner.js: fetch, Node's own, each call made once,
 * and neither server believed. An answer is read only up to the length a
 * right answer can have, and it is taken only in its exact form. The log
 * gets one line for a call that gave nothing usable: which call it was
 * and its status, with the server's own error words when they are plain
 * lowercase words. No picture, no word of the model and no word of a
 * search or of a tag goes into it.
 */

/** What the AI server's routes take, which this server keeps what it sends inside: the longest picture of a keeper, in bytes; the most characters of a search's words; the most tags a reading names; the most rows of one reading. */
export const DESCRIBE_MAX_BYTES = 4_194_304;
export const WORDS_MAX_CHARS = 1000;
export const NAMED_TAGS_MAX = 20;
export const ROWS_MAX = 35;

/** The form of the model's words about a keeper: 1 to 12 tags of at most 60 characters, and a text of at most 1,000. */
const MODEL_TAGS_MAX = 12;
const MODEL_TAG_MAX_CHARS = 60;
const MODEL_TEXT_MAX_CHARS = 1000;

/** SigLIP 2's numbers: 1,152 of 32 bits each, the low byte first, which travel as 6,144 characters of base64. */
export const NUMBERS = 1152;
export const NUMBERS_BYTES = 4608;
const NUMBERS_BASE64 = /^[A-Za-z0-9+/]{6144}$/;

/** The most bytes of an answer that are read: the redraw server's is one picture as base64, the AI server's are a few words, the numbers, or a list of places. */
const redrawAnswerMaxBytes = () => Math.ceil(env.maxImageBytes / 3) * 4 + 1024;
/** And of the redraw server's answer with the kept pictures of a photo: each picture at the most bytes of its size, and 4,096 bytes for the lines between them. */
const photoAnswerMaxBytes = (sizes) => sizes.reduce((sum, size) => sum + size.maxBytes, 0) + 4096;
const DESCRIBE_ANSWER_MAX_BYTES = 32_768;
const WORDS_ANSWER_MAX_BYTES = 8192;
const READ_ANSWER_MAX_BYTES = 1024;

/** The character that PostgreSQL takes in no text. */
const NUL = String.fromCharCode(0);

/**
 * One POST of JSON. Returns { status, body }, body undefined when the
 * answer is no JSON; or a string saying what went wrong, for the log
 * line. A redirect is not followed. The time limit covers the whole call,
 * the reading of the answer included, and no more than `maxBytes` of the
 * answer are taken.
 */
async function post(url, body, timeoutMs, maxBytes) {
  let status;
  let text;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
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
    text = Buffer.concat(pieces).toString('utf8');
  } catch (err) {
    // fetch says "fetch failed" for a server that is not there; the cause's code says why.
    return err.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `no answer (${typeof err.cause?.code === 'string' ? err.cause.code : err.name})`;
  }
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = undefined;
  }
  return { status, body: answer };
}

/** The error words of our own two programs: plain lowercase words. Anything else a server says is kept out of the log. */
const ERROR_WORDS = /^[a-z ]{1,40}$/;

/** `status <n>` and the answer's own error words when they are plain words, for the log line. */
function told({ status, body }) {
  return `status ${status}${isObject(body) && typeof body.error === 'string' && ERROR_WORDS.test(body.error) ? ` ${body.error}` : ''}`;
}

/** One log line for a call that gave nothing usable, and what the caller gets for it. */
function unavailable(which, why) {
  console.log(`keepers: ${which} failed: ${why}`);
  return { failed: true };
}

/** True when the AI server said that its line is full: a keeper, a reading and a picture to check wait in one line there. */
function isBusy({ status, body }) {
  return status === 503 && isObject(body) && body.error === 'busy';
}

/** True for a text of 1 to `max` characters that can be stored and holds more than spaces. */
function isModelText(value, max) {
  return typeof value === 'string' && value.length <= max * 2 && value.isWellFormed() && !value.includes(NUL) && value.trim() !== '' && Array.from(value).length <= max;
}

/**
 * SigLIP 2's numbers out of an answer: the 4,608 bytes as a Buffer, or
 * null when the value is not 6,144 characters of base64, a number among
 * the 1,152 is none, or their length is not one. A row of numbers that
 * passes here can be summed with another without a check.
 */
function numbersFrom(value) {
  if (typeof value !== 'string' || !NUMBERS_BASE64.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== NUMBERS_BYTES) return null;
  let squares = 0;
  for (let at = 0; at < NUMBERS_BYTES; at += 4) {
    const number = bytes.readFloatLE(at);
    if (!Number.isFinite(number)) return null;
    squares += number * number;
  }
  return Math.abs(squares - 1) < 0.01 ? bytes : null;
}

/**
 * Has the redraw server draw one size of a keeper again. `bytes` is the
 * JPEG as it was uploaded and has passed the route's own checks;
 * `maxSide` and `maxBytes` are that size's limits, which the redrawn
 * picture must keep too. Returns { bytes }, the fresh JPEG;
 * { notAPicture: true } when the redraw server could not open the
 * picture, the one answer that says for certain that the picture is at
 * fault; or { failed: true } for anything else, after one line in the
 * log. What the redraw server hands back is read as the upload was.
 */
export async function redrawPicture(bytes, maxSide, maxBytes, timeoutMs) {
  const drawn = await post(`${env.scanner.redrawUrl}/redraw`, { contentType: 'image/jpeg', image: bytes.toString('base64') }, timeoutMs, redrawAnswerMaxBytes());
  if (typeof drawn === 'string') return unavailable('redraw', drawn);
  if (drawn.status === 422) return { notAPicture: true };
  if (drawn.status !== 200) return unavailable('redraw', told(drawn));
  if (!isObject(drawn.body) || drawn.body.contentType !== 'image/jpeg') return unavailable('redraw', 'bad shape');
  const redrawn = decodeBase64(drawn.body.image, maxBytes);
  if (redrawn === null) return unavailable('redraw', 'bad shape');
  if (pictureProblem({ contentType: 'image/jpeg', bytes: redrawn }, maxSide) !== null) return unavailable('redraw', 'not a JPEG within the limits');
  return { bytes: redrawn };
}

/**
 * Has the redraw server draw the kept pictures of one photo from the
 * photo's file. `bytes` is the file as it was uploaded, `contentType` its
 * kind by its own first bytes, and `sizes` the kept sizes, the smallest
 * first, each with its most pixels a side and its most bytes. One call:
 * the file goes as the request's body, as bytes, with the sides in the
 * address, and the answer brings one fresh JPEG for each size, as bytes,
 * in the format of a form upload (multipart/form-data), each part named
 * by its side. Returns { pictures }, the fresh JPEGs in the order of the
 * sizes; { notAPicture: true } when the redraw server could not read the
 * file as a picture, the one answer that says for certain that the file
 * is at fault; or { failed: true } for anything else, after one line in
 * the log. The redraw server is not believed: its answer is read only up
 * to the length that a right answer can have, it has to hold exactly one
 * part for each size, and each part is read as an upload is: a JPEG
 * within its size's pixels and bytes.
 */
export async function redrawPhoto(bytes, contentType, sizes, timeoutMs) {
  const maxBytes = photoAnswerMaxBytes(sizes);
  let status;
  let type;
  let answer;
  try {
    const response = await fetch(`${env.scanner.redrawUrl}/redraw-sizes?sides=${sizes.map((size) => size.maxSide).join(',')}`, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: bytes,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    type = response.headers.get('content-type') ?? '';
    const pieces = [];
    let size = 0;
    if (response.body !== null) {
      for await (const piece of response.body) {
        size += piece.length;
        // Leaving the loop ends the reading: the rest of the answer is not taken.
        if (size > maxBytes) return unavailable('redraw sizes', 'an answer that is too long');
        pieces.push(piece);
      }
    }
    answer = Buffer.concat(pieces);
  } catch (err) {
    return unavailable('redraw sizes', err.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `no answer (${typeof err.cause?.code === 'string' ? err.cause.code : err.name})`);
  }
  if (status === 422) return { notAPicture: true };
  if (status !== 200) {
    let body;
    try {
      body = JSON.parse(answer.toString('utf8'));
    } catch {
      body = undefined;
    }
    return unavailable('redraw sizes', told({ status, body }));
  }
  // The parts, by Node's own reading of a form upload.
  let form;
  try {
    form = await new Response(answer, { headers: { 'content-type': type } }).formData();
  } catch {
    return unavailable('redraw sizes', 'bad shape');
  }
  if ([...form.keys()].length !== sizes.length) return unavailable('redraw sizes', 'bad shape');
  const pictures = [];
  for (const size of sizes) {
    const part = form.get(String(size.maxSide));
    if (!(part instanceof Blob)) return unavailable('redraw sizes', 'bad shape');
    if (part.size < 1 || part.size > size.maxBytes) return unavailable('redraw sizes', 'not a JPEG within the limits');
    const jpeg = Buffer.from(await part.arrayBuffer());
    if (pictureProblem({ contentType: 'image/jpeg', bytes: jpeg }, size.maxSide) !== null) return unavailable('redraw sizes', 'not a JPEG within the limits');
    pictures.push(jpeg);
  }
  return { pictures };
}

/**
 * Has the AI server's two models work on one keeper's redrawn 720-pixel
 * picture, a JPEG of at most DESCRIBE_MAX_BYTES bytes. Returns { tags,
 * text, numbers }: the model's tags and text as it wrote them, and
 * SigLIP 2's numbers as their 4,608 bytes; { busy: true } when the AI
 * server's line is full; or { failed: true } for anything else, after
 * one line in the log. The answer is taken only in its exact form: the
 * three fields and no fourth, 1 to 12 tags of at most 60 characters, a
 * text of at most 1,000, none of them of spaces alone, and numbers of
 * the length one.
 */
export async function describeKeeper(jpeg, timeoutMs) {
  const answer = await post(`${env.scanner.checkUrl}/describe-keeper`, { contentType: 'image/jpeg', image: jpeg.toString('base64') }, timeoutMs, DESCRIBE_ANSWER_MAX_BYTES);
  if (typeof answer === 'string') return unavailable('describe', answer);
  if (isBusy(answer)) return { busy: true };
  if (answer.status !== 200) return unavailable('describe', told(answer));
  const { body } = answer;
  if (!isObject(body) || Object.keys(body).length !== 3) return unavailable('describe', 'bad shape');
  if (!Array.isArray(body.tags) || body.tags.length < 1 || body.tags.length > MODEL_TAGS_MAX || !body.tags.every((tag) => isModelText(tag, MODEL_TAG_MAX_CHARS))) return unavailable('describe', 'bad shape');
  if (!isModelText(body.text, MODEL_TEXT_MAX_CHARS)) return unavailable('describe', 'bad shape');
  const numbers = numbersFrom(body.numbers);
  if (numbers === null) return unavailable('describe', 'bad shape');
  return { tags: body.tags, text: body.text, numbers };
}

/**
 * Has SigLIP 2 make the numbers of a search's words: a text of 1 to
 * WORDS_MAX_CHARS characters that holds more than spaces. The model is
 * not asked. Returns { numbers }, their 4,608 bytes; { busy: true } when
 * as many searches are at SigLIP 2 as may be; or { failed: true } after
 * one line in the log.
 */
export async function numberWords(words, timeoutMs) {
  const answer = await post(`${env.scanner.checkUrl}/number-search-words`, { words }, timeoutMs, WORDS_ANSWER_MAX_BYTES);
  if (typeof answer === 'string') return unavailable('number words', answer);
  if (isBusy(answer)) return { busy: true };
  if (answer.status !== 200) return unavailable('number words', told(answer));
  if (!isObject(answer.body) || Object.keys(answer.body).length !== 1) return unavailable('number words', 'bad shape');
  const numbers = numbersFrom(answer.body.numbers);
  if (numbers === null) return unavailable('number words', 'bad shape');
  return { numbers };
}

/**
 * Has the model read the rows of some keepers. `reading` is { words,
 * tags, rows }: what is looked for, the member's tags that the search
 * names (NAMED_TAGS_MAX at the most), and 1 to ROWS_MAX rows, each
 * { memberTags, tags, text }. Returns { fit }, the places of the rows
 * that the model names, counted from 1, each once and none beyond the
 * rows that were sent; { busy: true } when the AI server's line is full;
 * or { failed: true } after one line in the log. A reading that is too
 * long for the model is refused there and is a failed call here: the
 * caller keeps a reading short enough.
 */
export async function readRows(reading, timeoutMs) {
  const answer = await post(`${env.scanner.checkUrl}/read-keepers`, reading, timeoutMs, READ_ANSWER_MAX_BYTES);
  if (typeof answer === 'string') return unavailable('read', answer);
  if (isBusy(answer)) return { busy: true };
  if (answer.status !== 200) return unavailable('read', told(answer));
  const { body } = answer;
  if (!isObject(body) || Object.keys(body).length !== 1 || !Array.isArray(body.fit) || !body.fit.every((place) => Number.isInteger(place))) return unavailable('read', 'bad shape');
  const fit = [];
  for (const place of body.fit) {
    if (place >= 1 && place <= reading.rows.length && !fit.includes(place)) fit.push(place);
  }
  return { fit };
}
