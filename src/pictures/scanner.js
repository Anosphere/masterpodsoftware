import { env } from '../config/env.js';
import { decodeBase64, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { refuse } from '../util/result.js';

/**
 * The image scanner (spec section 38): a picture that other people will
 * see is first drawn again as a fresh JPEG by the redraw server and then
 * judged by the AI server. This server makes both calls itself: the
 * redrawn picture comes back here, and the verdict never passes through
 * the redraw server. No package: fetch, Node's own, as in
 * src/alerts/email.js.
 *
 * The scanner is on when both settings lines are there (PICTURE_REDRAW_URL
 * and PICTURE_CHECK_URL) and off when neither is. Each call is made once:
 * this code has no second try. (Node's fetch itself sends a request once
 * more when a server answers 421, inside the same time limit.) Neither
 * server is believed: an answer is read only up to the length a right
 * answer can have, the words of its error reach the log only when they
 * are plain lowercase words, and what the redraw server hands back is
 * checked as the upload was.
 */

/** How long the redraw server and the AI server each get to answer, in milliseconds. The doormen wait 30 seconds for this server. */
const REDRAW_TIMEOUT_MS = 5_000;
const CHECK_TIMEOUT_MS = 15_000;

/** What a route answers when either server gave no answer that can be used. */
const UNAVAILABLE = 'picture check unavailable';

/** A rule's name as the AI server sends it: a short lowercase word. */
const RULE = /^[a-z]{2,20}$/;

/** The most bytes of an answer that are read: the AI server's answer is a few words, the redraw server's is one picture as base64. */
const CHECK_ANSWER_MAX_BYTES = 1024;
const redrawAnswerMaxBytes = () => Math.ceil(env.maxImageBytes / 3) * 4 + 1024;

/** True when the scanner is on. */
export function scannerIsOn() {
  return env.scanner.redrawUrl !== null;
}

/** One line for the log at the start: whether the scanner is on, and where its two servers are called. */
export function whetherPicturesAreScanned() {
  return scannerIsOn()
    ? `image scanner: on, redraw at ${env.scanner.redrawUrl}, check at ${env.scanner.checkUrl}`
    : 'image scanner: off (PICTURE_REDRAW_URL and PICTURE_CHECK_URL are not set)';
}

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
    return typeof err.cause?.code === 'string' ? `${err.message} ${err.cause.code}` : err.message;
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

/** One log line for a call that gave nothing usable, and the route's refusal. The line holds no picture and nothing of who sent it. */
function unavailable(which, why) {
  console.log(`scanner: ${which} failed: ${why}`);
  return { refusal: refuse(503, UNAVAILABLE) };
}

/**
 * Sends one picture through the scanner. `picture` is what decodeImage
 * returns and has passed the route's own checks; `maxSide` and `maxBytes`
 * are the route's limits, which the redrawn picture must keep too. Three
 * routes call it: /set-chat-room-picture; /create-site-post (spec
 * section 41), which sends the pictures of one post one after the other;
 * and /send-chat-photo, for a photo that a member sends into a chat
 * (src/chat/chat-photos.service.js). The timer of the videos calls it
 * too, for the six pictures of a post's video and of a chat's
 * (src/videos/videos.timer.js).
 *
 * Returns { picture: { contentType: 'image/jpeg', bytes } }, the redrawn
 * picture, when the AI server passed it: that one is stored, never the
 * bytes that were uploaded. (For a post of a personal site, spec section
 * 43, the route encrypts that picture to the site's key first and stores
 * the encrypted bytes.) A photo and a picture of an anoCloudTool do not
 * come through here: the redraw server draws their sizes in one call of
 * their own, and only the second half of this is asked for them
 * (judgePicture). Otherwise { refusal }, what the route answers:
 *
 *   400 invalid picture: image could not be read      the redraw server could not open it
 *   400 invalid picture: image must be at most <n> bytes   the redrawn JPEG is heavier than the route allows
 *   422 picture stopped: <rule>                       the AI server stopped it
 *   503 picture check unavailable                     either server gave no usable answer in time
 */
export async function scanPicture(picture, maxSide, maxBytes) {
  const drawn = await post(`${env.scanner.redrawUrl}/redraw`, { contentType: picture.contentType, image: picture.bytes.toString('base64') }, REDRAW_TIMEOUT_MS, redrawAnswerMaxBytes());
  if (typeof drawn === 'string') return unavailable('redraw', drawn);
  if (drawn.status === 422) return { refusal: refuse(400, 'invalid picture: image could not be read') };
  if (drawn.status !== 200) return unavailable('redraw', told(drawn));
  if (!isObject(drawn.body) || drawn.body.contentType !== 'image/jpeg') return unavailable('redraw', 'bad shape');
  const bytes = decodeBase64(drawn.body.image, env.maxImageBytes);
  if (bytes === null) return unavailable('redraw', 'bad shape');
  const redrawn = { contentType: 'image/jpeg', bytes };
  // The redraw server is not believed: what it hands back is read as the upload was.
  if (pictureProblem(redrawn, maxSide) !== null) return unavailable('redraw', 'not a JPEG within the limits');
  if (bytes.length > maxBytes) return { refusal: refuse(400, `invalid picture: image must be at most ${maxBytes} bytes`) };
  const refusal = await judgePicture(bytes, CHECK_TIMEOUT_MS);
  return refusal === null ? { picture: redrawn } : { refusal };
}

/**
 * The second half of the scanner by itself: the AI server judges one
 * redrawn picture. `bytes` are a JPEG that the redraw server drew, and
 * `timeoutMs` is how long the AI server gets. Returns null when the
 * picture passed, or the refusal: 422 picture stopped: <rule>, or 503
 * picture check unavailable.
 */
export async function judgePicture(bytes, timeoutMs) {
  const judged = await post(`${env.scanner.checkUrl}/check-picture`, { contentType: 'image/jpeg', image: bytes.toString('base64') }, timeoutMs, CHECK_ANSWER_MAX_BYTES);
  if (typeof judged === 'string') return unavailable('check', judged).refusal;
  if (judged.status !== 200) return unavailable('check', told(judged)).refusal;
  if (!isObject(judged.body)) return unavailable('check', 'bad shape').refusal;
  // Only an answer that is exactly a pass is a pass.
  if (judged.body.verdict === 'pass' && Object.keys(judged.body).length === 1) return null;
  if (judged.body.verdict === 'stop' && typeof judged.body.rule === 'string' && RULE.test(judged.body.rule) && Object.keys(judged.body).length === 2) {
    return refuse(422, `picture stopped: ${judged.body.rule}`);
  }
  return unavailable('check', 'bad shape').refusal;
}
