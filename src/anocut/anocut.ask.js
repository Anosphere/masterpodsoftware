import { costOfSentenceRequest, takeCostOff } from '../cost-limits/cost-limits.service.js';
import { toHex } from '../util/ids.js';
import { closest, forTheModel, sendFailed, sendLines, smallVideo } from './anocut.editing.js';
import { FLEX, STANDARD, askGemini } from './anocut.google.js';
import { recordLines } from './anocut.queries.js';
import { firstRequest, readFirstAnswer, readSecondAnswer, secondRequest, wantedOf } from './anocut.words.js';

/**
 * The asking: what the timer of anoCut does for an edit with a sentence
 * when the editing server has read the videos and waits for the lines
 * of the list of edits.
 *
 *   1. It fetches from the editing server what the model is sent: what
 *      is said in the joined video, the editing server's own lists, and
 *      the small copy of the video without sound.
 *   2. The first request to Google: the model reads the member's
 *      sentence with those, and writes the lines of the list of edits
 *      and two sentences of its own: what the list does, and what could
 *      not be done.
 *   3. For each line that asks for a picture of the library by a few
 *      words: the editing server finds the thirty assets that are
 *      closest to those words. It makes the numbers of the words itself:
 *      no other server is asked.
 *   4. The second request to Google, one for all such lines: the model
 *      reads the thirty lines about the assets of each, and writes
 *      which of them fit.
 *   5. The lines go to the editing server, with the ids that fit, and
 *      the edit's row gets the model's two sentences.
 *
 * A request goes out on Google's Flex tier. While Google has no room
 * for it there, the timer tries again at its next turns, until
 * ANOCUT_FLEX_MINUTES have passed since the edit was first asked about:
 * from then on a request goes out once on the standard tier.
 *
 * When a part that the edit needs fails, the edit fails: no video is
 * made from the clicks alone. That is: the editing server does not hand
 * over what the model is sent, or its search gives nothing usable, for
 * those same minutes; Google gives no usable answer to the first or to
 * the second request, on the standard tier too, or turns one down, or
 * an answer cannot be read; or the editing server does not take the
 * lines. The editing server is then told so in the place of the lines
 * (sendFailed) and ends the edit as failed. This file writes nothing for
 * it: the timer's next turn reads `failed` from the editing server and
 * writes the row and the notification, as for any failed edit.
 *
 * A wish that cannot be done though nothing broke is no failure: a
 * wanted picture for which the search finds no asset, or of whose thirty
 * the model says that none fits, goes to the editing server with no id,
 * which leaves the line out and names it under the finished video.
 *
 * What each request cost is worked out from Google's own count and
 * taken off the pod's total limit as soon as its answer has come, a
 * usable one or not (src/cost-limits/).
 *
 * Nothing of a try is written anywhere before the lines are sent: what
 * the model wrote is held in this process's memory between two tries,
 * and so are the found assets and whether the lines are sent. A process
 * that ends in the middle leaves the edit as it was, and the next timer
 * that takes it begins the asking anew.
 *
 * The log gets counts and never a word: no sentence, no heard line, no
 * line of the list and no id.
 */

/** The time limits of the calls, in milliseconds. One request to Google gets GOOGLE_MS, and the search of all the wanted pictures of one edit SEARCH_MS together. One search gets CLOSEST_MS, and no more than is left of SEARCH_MS: the editing server starts the model's word half anew for each. A try makes each of its steps once, so it takes no longer than the six limits together. */
const MODEL_MS = 5_000;
const SMALL_VIDEO_MS = 20_000;
const GOOGLE_MS = 100_000;
const CLOSEST_MS = 20_000;
const SEARCH_MS = 120_000;
const LINES_MS = 10_000;

/** How many assets the search finds for one wanted picture. */
const CLOSEST = 30;

/** After how many seconds a try is made again when a server of ours gave no usable answer. When Google has no room on the Flex tier, the next try is at the timer's next turn. */
const SERVER_AGAIN_SECONDS = 60;

/** What the kinds of a line that can ask for a picture by words are called in the library. */
const LIBRARY_KIND = { face: 'face', sticker: 'sprite', overlay: 'overlay' };

/** The most characters of a sentence of the model's that the row keeps: the bound of the columns joy_did and joy_could_not. */
const SENTENCE_MAX_CHARS = 1000;

/** The character that PostgreSQL takes in no text. */
const NUL = String.fromCharCode(0);

/** What a try returns when the asking of the edit has ended here, and when it is to be made again after `seconds`. */
const ENDED = Object.freeze({ done: true });
const again = (seconds) => ({ done: false, wait: seconds });

/** What a try holds as its end when a part that the edit needs has failed: the editing server is told that the edit fails, and gets no line. */
const FAILS = Object.freeze({ fails: true });

/** A sentence of the model's as the row keeps it: with no character that the database refuses, and SENTENCE_MAX_CHARS characters at the most. Null stays null. */
function kept(sentence) {
  if (sentence === null) return null;
  const text = Array.from(sentence.toWellFormed().replaceAll(NUL, '')).slice(0, SENTENCE_MAX_CHARS).join('').trim();
  return text === '' ? null : text;
}

/** Two sentences as one text, either of which can be null. */
function both(first, second) {
  return first === null ? second : second === null ? first : `${first} ${second}`;
}

/**
 * One request to Google, with its cost taken off the pod's total limit
 * when the answer names its count. Returns { text }, what the model
 * wrote; { again: true } when Google had no room on the Flex tier; or
 * { } when the request gave nothing usable.
 */
async function request(edit, words, video, tier) {
  const answer = await askGemini(words, video, tier, GOOGLE_MS);
  if (answer.tokens !== undefined) {
    const cost = costOfSentenceRequest(answer.tier, answer.tokens);
    await takeCostOff(edit.anopodId, cost);
    console.log(`anocut: Google answered on the ${answer.tier ?? 'unnamed'} tier: ${answer.tokens.input} tokens in, ${answer.tokens.output} out, ${cost} millionths of a US dollar`);
  }
  if (answer.noRoom) return tier === FLEX ? { again: true } : {};
  return answer.text === undefined ? {} : { text: answer.text };
}

/**
 * Finds the assets for the wanted pictures of one edit, one picture
 * after the other: the editing server is asked with the words of each.
 * `wants` is what wantedOf hands out. Returns { wants, missed }: each
 * wanted picture with `assets`, the assets that the search found for
 * it, the closest first; and whether a call gave nothing usable, so
 * that a picture, and every one after it, has no assets for that
 * reason.
 */
async function search(wants) {
  const found = wants.map((want) => ({ ...want, assets: [] }));
  const until = Date.now() + SEARCH_MS;
  for (const want of found) {
    const left = until - Date.now();
    if (left <= 0) return { wants: found, missed: true };
    const near = await closest(LIBRARY_KIND[want.kind], CLOSEST, want.find, Math.min(CLOSEST_MS, left));
    if (near.failed) return { wants: found, missed: true };
    want.assets = near.assets;
  }
  return { wants: found, missed: false };
}

/**
 * One try at the asking of one edit. `edit` is the edit's row, with
 * `flexOver`: whether the minutes of the Flex tier have passed for it.
 * `held` is what the earlier tries of this process have of the edit,
 * { lines, found, final, sent }, the first three null until a try has
 * them, and this try fills it further: `lines` is what the model's
 * first answer gave, `found` the wanted pictures with their assets,
 * `final` what the editing server gets and the row, or FAILS, and
 * `sent` whether the editing server has taken the lines or the word that
 * the edit fails.
 *
 * Returns { done: true } when the asking has ended here: the lines are
 * sent and the row is written, or the editing server is told that the
 * edit fails, or the edit waits for no lines any more.
 * Returns { done: false, wait } when a step could not be done now: the
 * timer tries again after `wait` seconds, at its next turn for 0. It
 * throws when the database fails: what the try has by then stays in
 * `held`, and the next try goes on from there.
 */
export async function ask(edit, held) {
  const id = toHex(edit.editId);
  const tier = edit.flexOver ? STANDARD : FLEX;

  // An edit that was started with no sentence waits for lines only when the editing server was told otherwise: it gets none.
  if (edit.sentence === '' && held.final === null) held.final = { edits: [], fits: {}, joy: null };

  // 1 and 2. What the model is sent, and the first request.
  if (held.final === null && held.lines === null) {
    const got = await forTheModel(id, MODEL_MS);
    if (got.notAsking) return ENDED;
    const video = got.failed ? got : await smallVideo(id, got.smallVideoBytes, SMALL_VIDEO_MS);
    if (video.failed) {
      // The editing server does not hand over what the model is sent. Past the minutes the edit fails, so that it does not wait for good.
      if (!edit.flexOver) return again(SERVER_AGAIN_SECONDS);
      held.final = FAILS;
    } else {
      const answer = await request(edit, firstRequest({ sentence: edit.sentence, model: got.model }), video.bytes, tier);
      if (answer.again) return again(0);
      const lines = answer.text === undefined ? null : readFirstAnswer(answer.text);
      // No usable answer to the first request: the edit fails.
      if (lines === null) held.final = FAILS;
      else held.lines = lines;
    }
  }

  // 3 and 4. The search for the wanted pictures, and the second request.
  if (held.final === null) {
    const { lines } = held;
    const wants = wantedOf(lines.edits);
    const fits = Object.fromEntries(wants.map((want) => [want.place, []]));
    let couldNot = lines.couldNot;
    if (wants.length > 0) {
      if (held.found === null) {
        const found = await search(wants);
        if (found.missed) {
          // The search gave nothing usable. Past the minutes the edit fails.
          if (!edit.flexOver) return again(SERVER_AGAIN_SECONDS);
          held.final = FAILS;
        } else {
          held.found = found.wants;
        }
      }
      // A wanted picture for which the search found no asset is no failure: its line goes with no id.
      const withAssets = held.final === null ? held.found.filter((want) => want.assets.length > 0) : [];
      if (withAssets.length > 0) {
        const answer = await request(edit, secondRequest({ sentence: edit.sentence, wants: withAssets }), null, tier);
        if (answer.again) return again(0);
        const picked = answer.text === undefined ? null : readSecondAnswer(answer.text, withAssets);
        if (picked === null) {
          // No usable answer to the second request: the edit fails.
          held.final = FAILS;
        } else {
          Object.assign(fits, picked.fits);
          couldNot = both(couldNot, picked.couldNot);
        }
      }
    }
    if (held.final === null) held.final = { edits: lines.edits, fits, joy: { did: kept(lines.did), couldNot: kept(couldNot) } };
  }

  // 5. The lines, or the word that the edit fails; and then the row.
  if (!held.sent) {
    const sent = held.final === FAILS ? await sendFailed(id, LINES_MS) : await sendLines(id, held.final.edits, held.final.fits, LINES_MS);
    if (sent.badLines) {
      // The editing server does not take these lines: the edit fails, and the next try, at the timer's next turn, tells the editing server so.
      held.final = FAILS;
      return again(0);
    }
    if (sent.notAsking) return ENDED;
    if (!sent.sent) return again(SERVER_AGAIN_SECONDS);
    // From here on a try that is made again writes the row and sends nothing: the editing server has the lines, and would refuse them a second time.
    held.sent = true;
  }
  if (held.final === FAILS) {
    // Nothing is written here: the timer's next turn reads from the editing server that the edit has failed.
    console.log('anocut: a sentence was not read: the edit fails');
    return ENDED;
  }
  const { edits, fits, joy } = held.final;
  if (joy !== null && (await recordLines(edit.editId, joy))) {
    const wanted = Object.keys(fits).length;
    const fitting = Object.values(fits).filter((ids) => ids.length > 0).length;
    console.log(`anocut: a sentence was read: lines sent: ${edits.length}; pictures of the library wanted: ${wanted}, found: ${fitting}`);
  }
  return ENDED;
}
