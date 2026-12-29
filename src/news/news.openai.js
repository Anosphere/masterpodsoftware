import { env } from '../config/env.js';
import { pictureKind } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { answerForm, itemsFor, wordsFor } from './news.words.js';

/**
 * The two requests that an edition of the news sends to OpenAI. No
 * package: fetch, Node's own.
 *
 * The first puts the edition together: one request to the Responses API
 * for one country, with the words of news.words.js and that country's
 * items. It takes minutes, and nobody waits at a connection for it: it
 * is sent in OpenAI's background mode, in which OpenAI answers at once
 * with the request's id, and this server then asks for the answer by
 * that id until it is there. The request names no most number of tokens
 * for the answer, so the model's own applies: an answer that a smaller
 * number cut off would be paid for and would be no edition. And it asks
 * OpenAI to write nothing of it into its prompt cache (the mode
 * explicit, with no breakpoint in the request): an edition's items are
 * new each time, so nothing would be read from the cache again, and
 * OpenAI charges more for a token that it writes there than for one that
 * it only reads.
 *
 * The second draws one picture, from the description that the first
 * request's answer gave for it.
 *
 * What leaves for OpenAI: the words, the items that the news program
 * read from the sites' feeds, and the pictures' descriptions. Nothing of
 * a member, and no code that stands for one. OpenAI keeps no answer for
 * later reading: `store` is false.
 */

/** Where an edition is asked for, and where a picture is. */
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const IMAGES_URL = 'https://api.openai.com/v1/images/generations';

/** How long one request to OpenAI may take to answer, in milliseconds: the one that sends an edition's items, and each one that asks for its answer. */
const REQUEST_MS = 120_000;

/** How long this server waits between two asks for an edition's answer, and how long it asks at the most, in milliseconds. */
const ASK_AGAIN_MS = 10_000;
const LONGEST_MS = 1_800_000;

/** The request that sends an edition's items is sent again, twice at the most, after these waits, when OpenAI was out of reach or too busy. */
const RETRY_WAITS_MS = Object.freeze([1000, 5000]);

/** How long OpenAI gets to draw one picture, in milliseconds. OpenAI's page names two minutes as the longest case. */
const PICTURE_MS = 150_000;

/** The JPEG quality of a picture, 0 to 100: OpenAI's own setting for how hard a picture's file is compressed. */
const PICTURE_COMPRESSION = 80;

/** The most bytes of a picture that this server keeps: the bound of the column news_pictures.image. A picture of the default size and quality has a few hundred thousand. */
const PICTURE_MAX_BYTES = 4 * 1024 * 1024;

/** The longest description of a picture, in characters. */
export const DESCRIPTION_MAX_CHARS = 1000;

/** An edition that could not be put together. The message is the log's line: a status and OpenAI's own code for the failure. Never the key and never OpenAI's message, which for a refused key holds a part of the key. */
export class NewsFailure extends Error {
  constructor(words) {
    super(words);
    this.name = 'NewsFailure';
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A word of OpenAI's for the log, or null: a text that is not empty, cut at `most` characters. */
function word(value, most) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, most) : null;
}

/**
 * One request to OpenAI, read to its end. Returns { status, answer }:
 * the status, 0 when no answer came, and the answer as JSON, null when
 * it is none. `words` says how a request without an answer broke, for
 * the log.
 */
async function call(method, url, body, ms) {
  try {
    const response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${env.joy.openaiApiKey}`, 'Content-Type': 'application/json' },
      body: body === null ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(ms),
    });
    const text = await response.text();
    try {
      return { status: response.status, answer: JSON.parse(text), words: null };
    } catch {
      return { status: response.status, answer: null, words: null };
    }
  } catch (err) {
    const code = typeof err?.cause?.code === 'string' ? ` ${err.cause.code}` : '';
    return { status: 0, answer: null, words: err?.name === 'TimeoutError' ? `no answer in ${ms / 1000} seconds` : `out of reach: ${word(err?.name, 40) ?? 'Error'}${code}` };
  }
}

/** A failed request in a few words: the status and OpenAI's code or type for the failure. */
function failureOf({ status, answer, words }) {
  if (status === 0) return words;
  const error = isObject(answer) && isObject(answer.error) ? answer.error : {};
  return [String(status), word(error.code, 60) ?? word(error.type, 60), word(error.param, 100)].filter((one) => one !== null).join(' ');
}

/**
 * Has OpenAI's model put one country's edition together.
 *
 *   country  'US' or 'TH'
 *   items    the items, each { site, list, headline, link, time,
 *            description }; an item's number for the model is its place
 *            in this list, counted from 1
 *   moment   the moment at which the items arrived, a Date
 *
 * Returns { answer, usage, seconds }: the model's answer as the object
 * that answerForm() describes; OpenAI's own count of the request's
 * tokens; and how long the request took.
 *
 * Throws a NewsFailure when OpenAI does not take the request, when the
 * answer does not end as completed within LONGEST_MS, or when its text
 * is no JSON. Such a request is then asked to stop, so that it costs no
 * more.
 */
export async function askEditor(country, items, moment) {
  const began = Date.now();
  const body = {
    model: env.news.model,
    store: false,
    background: true,
    prompt_cache_options: { mode: 'explicit' },
    reasoning: { effort: env.news.effort },
    text: { format: { type: 'json_schema', name: 'edition', strict: true, schema: answerForm(items.length) } },
    input: [
      { role: 'developer', content: [{ type: 'input_text', text: wordsFor(country) }] },
      { role: 'user', content: [{ type: 'input_text', text: itemsFor(country, items, moment) }] },
    ],
  };

  let sent;
  for (let tries = 0; ; tries += 1) {
    sent = await call('POST', RESPONSES_URL, body, REQUEST_MS);
    // Sent again: OpenAI out of reach, too busy for the minute, or failing itself. Not a request that it turns down.
    const again = sent.status === 0 || sent.status === 408 || sent.status === 409 || sent.status === 429 || sent.status >= 500;
    if (!again || tries === RETRY_WAITS_MS.length) break;
    await wait(RETRY_WAITS_MS[tries]);
  }
  if (sent.status !== 200 || !isObject(sent.answer) || typeof sent.answer.id !== 'string') throw new NewsFailure(`OpenAI did not take the request: ${failureOf(sent)}`);

  let response = sent.answer;
  const id = encodeURIComponent(response.id);
  while (response.status === 'queued' || response.status === 'in_progress') {
    if (Date.now() - began > LONGEST_MS) {
      await call('POST', `${RESPONSES_URL}/${id}/cancel`, null, REQUEST_MS);
      throw new NewsFailure(`no answer from OpenAI in ${LONGEST_MS / 60_000} minutes`);
    }
    await wait(ASK_AGAIN_MS);
    const asked = await call('GET', `${RESPONSES_URL}/${id}`, null, REQUEST_MS);
    if (asked.status === 200 && isObject(asked.answer)) response = asked.answer;
    // OpenAI no longer has the request, or no longer takes the key: asking again changes nothing.
    else if (asked.status === 401 || asked.status === 403 || asked.status === 404) throw new NewsFailure(`OpenAI did not hand the answer out: ${failureOf(asked)}`);
  }
  if (response.status !== 'completed') {
    const why = word(response.error?.code, 60) ?? word(response.incomplete_details?.reason, 60);
    throw new NewsFailure(`the answer ended as ${word(response.status, 40) ?? 'nothing known'}${why === null ? '' : `: ${why}`}`);
  }

  // The answer's text: the text parts of its message, put together.
  const parts = (Array.isArray(response.output) ? response.output : []).filter((item) => isObject(item) && item.type === 'message' && Array.isArray(item.content)).flatMap((item) => item.content);
  if (parts.some((part) => isObject(part) && part.type === 'refusal')) throw new NewsFailure('the model refused');
  const text = parts.filter((part) => isObject(part) && part.type === 'output_text' && typeof part.text === 'string').map((part) => part.text).join('');
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    throw new NewsFailure('the answer is no JSON');
  }
  return { answer, usage: isObject(response.usage) ? response.usage : {}, seconds: Math.round((Date.now() - began) / 1000) };
}

/**
 * The one request to OpenAI for one picture. Returns { image }, the
 * picture's bytes, when OpenAI made it, the bytes begin as a JPEG does
 * and are at most PICTURE_MAX_BYTES. Returns 'refused' when OpenAI's
 * safety check does not take the description, and 'failed' for
 * everything else, with one line in the log: the status and OpenAI's own
 * code for it. Never the key and never the description. Never throws.
 *
 * The request holds the description and nothing on how the picture is
 * to look. The picture is a JPEG of the size and the quality of
 * NEWS_PICTURE_SIZE and NEWS_PICTURE_QUALITY.
 */
export async function drawPicture(description) {
  const asked = await call('POST', IMAGES_URL, { model: env.news.pictureModel, prompt: description, size: env.news.pictureSize, quality: env.news.pictureQuality, output_format: 'jpeg', output_compression: PICTURE_COMPRESSION, n: 1 }, PICTURE_MS);
  if (asked.status !== 200) {
    if (asked.status === 400 && isObject(asked.answer) && asked.answer.error?.code === 'moderation_blocked') return 'refused';
    console.log('news: a picture failed:', failureOf(asked));
    return 'failed';
  }
  const encoded = isObject(asked.answer) && Array.isArray(asked.answer.data) && isObject(asked.answer.data[0]) ? asked.answer.data[0].b64_json : null;
  const image = typeof encoded === 'string' ? Buffer.from(encoded, 'base64') : Buffer.alloc(0);
  if (pictureKind(image) !== 'image/jpeg') {
    console.log('news: a picture failed: 200 with no JPEG in the answer');
    return 'failed';
  }
  if (image.length > PICTURE_MAX_BYTES) {
    console.log(`news: a picture failed: ${image.length} bytes, more than this server keeps`);
    return 'failed';
  }
  return { image };
}
