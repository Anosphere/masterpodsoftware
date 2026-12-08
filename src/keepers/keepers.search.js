import { endianness } from 'node:os';
import { toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { isDay, searchFields, translatesSearches } from './keepers.anthropic.js';
import { findKeepersForReading, keepersWithTags, listKeepersOfDays, listOwnTags, readNumbers } from './keepers.queries.js';
import { NAMED_TAGS_MAX, NUMBERS, ROWS_MAX, WORDS_MAX_CHARS, numberWords, readRows } from './keepers.servers.js';
import { BUSY, UNAVAILABLE, closedTo, isTag, outOfTime, startClock, withThumbnails } from './keepers.service.js';

/**
 * The search of a pod's keepers. This server cannot open a keeper, so a
 * search works with what a keeper's row holds: the member's own tags,
 * the tags and the text that the AI server's model wrote when the photo
 * was saved, the numbers that SigLIP 2 made of the picture then, and the
 * day the photo was taken.
 *
 * What one search does:
 *
 *   1. The pod's own tags are read, the most used first, 200 at the most.
 *   2. Claude Haiku turns the sentence into English words, the days on
 *      which the wanted photos were taken, and the tags that the
 *      sentence means (keepers.anthropic.js). When Haiku gives no answer
 *      that can be used, or this server holds no key for Anthropic, the
 *      sentence is searched as it was typed, with no days and no tags.
 *   3. The AI server has SigLIP 2 make the numbers of the words.
 *   4. The pod's keepers are read, only those of the named days when
 *      days are named, and put in order: first the keepers that carry
 *      one of the named tags, and inside each group the closest by the
 *      numbers. The first 35 are taken.
 *   5. The AI server has its model read what the rows of those hold, and
 *      the model names the ones that fit.
 *   6. The thumbnails of the named keepers are read from Cloudflare, and
 *      the keepers are answered in the order of step 4.
 *
 * A tag that a search names only moves a keeper to the front: it is
 * never a condition. The days are one: a search that names a time is
 * answered with keepers of that time alone.
 *
 * "Show more" does steps 3 to 6 for the next rows of the same order.
 * Haiku is not asked again: the first answer hands the wallet the words,
 * the days and the tags, with how far the reading came, and the wallet
 * sends them back.
 */

/**
 * The time limits, in milliseconds: one search gets 25 seconds, counted
 * from the moment this server has the request, and each call its own
 * limit or what is left of them, whichever is less. The limit of the
 * thumbnails is an estimate.
 */
const SEARCH_MS = 25_000;
const TRANSLATE_MS = 6_000;
const WORDS_MS = 3_000;
const READ_MS = 10_000;
const THUMBNAILS_MS = 5_000;

/** A sentence is at most this many characters: as typed, it must be words that the AI server takes. */
const SENTENCE_MAX_CHARS = WORDS_MAX_CHARS;

/** How many of the pod's own tags go to Haiku with the sentence, the most used first. */
const TAGS_TO_HAIKU = 200;

/** How many keepers' numbers are read from the database at a time. */
const NUMBERS_PAGE = 1000;

/** How far into a pod's order a "Show more" may reach. */
const AFTER_MAX = 10_000_000;

/**
 * What keeps a reading short enough for the AI server's model, which
 * reads 4,096 tokens and refuses a longer request: of a row's text the
 * first 400 characters go into a reading, and a row is added only while
 * this server's estimate of the whole request stays under 3,400 tokens.
 * The estimate counts a letter of the plain keyboard, A to Z in either
 * case, and a space as a quarter of a token, and every other character
 * as a whole one: the model takes a digit or a sign as a token of its
 * own, and a Thai letter is counted the same. A fixed number stands for
 * the AI server's instructions and one for the frame of each row. Rows
 * of ordinary words come out above what the model counts, and so do
 * rows that are full of numbers, as a receipt's or a bill's are; a text
 * that is mostly rare names can come out a little below.
 */
const TEXT_CHARS_IN_A_READING = 400;
const READING_MAX_TOKENS = 3400;
const INSTRUCTIONS_TOKENS = 260;
const ROW_FRAME_TOKENS = 20;

/** The character that no text of a request holds. */
const NUL = String.fromCharCode(0);

/** This server's estimate of how many tokens the AI server's model makes of `text`. */
function estimate(text) {
  let light = 0;
  let whole = 0;
  for (const character of text) {
    const code = character.codePointAt(0);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 32) light += 1;
    else whole += 1;
  }
  return Math.ceil(light / 4) + whole;
}

/** True for a text of at most `max` characters that holds no NUL and is whole. */
function isText(value, max) {
  return typeof value === 'string' && value.length <= max * 2 && value.isWellFormed() && !value.includes(NUL) && Array.from(value).length <= max;
}

/**
 * A reader of SigLIP 2's numbers: a function that hands 4,608 bytes out
 * as their 1,152 numbers. The numbers lie with the low byte first, which
 * is how this server's processor holds a number, so the bytes are copied
 * into place and read as they are. What it returns is good until its
 * next call.
 */
function numbersReader() {
  const numbers = new Float32Array(NUMBERS);
  const bytesOfNumbers = new Uint8Array(numbers.buffer);
  if (endianness() === 'LE') {
    return (bytes) => {
      bytesOfNumbers.set(bytes);
      return numbers;
    };
  }
  return (bytes) => {
    for (let index = 0; index < NUMBERS; index += 1) numbers[index] = bytes.readFloatLE(index * 4);
    return numbers;
  };
}

/** The date that a search works with: the phone's own when it is within a day of this server's, which is UTC's, and this server's otherwise. */
function dateOf(today) {
  const own = new Date().toISOString().slice(0, 10);
  const daysApart = Math.abs(Date.parse(`${today}T00:00:00Z`) - Date.parse(`${own}T00:00:00Z`)) / 86_400_000;
  return daysApart <= 1 ? today : own;
}

/** What a "Show more" sends back, from its field: the search's fields, or null when the field is not what this server hands out. */
function fieldsOfMore(more) {
  if (!isObject(more) || Object.keys(more).length !== 5) return null;
  const { words, firstDay, lastDay, tags, after } = more;
  if (!isText(words, WORDS_MAX_CHARS) || words !== words.trim()) return null;
  const noDays = firstDay === '' && lastDay === '';
  if (!noDays && (!isDay(firstDay) || !isDay(lastDay) || firstDay > lastDay)) return null;
  if (!Array.isArray(tags) || tags.length > NAMED_TAGS_MAX || !tags.every(isTag) || new Set(tags).size !== tags.length) return null;
  if (!Number.isInteger(after) || after < 0 || after > AFTER_MAX) return null;
  return { words, days: noDays ? null : { first: firstDay, last: lastDay }, tags, after };
}

/** What the wallet sends back at "Show more": the search's fields, and how many rows of the order are behind it. */
function moreOf(fields, after) {
  return { words: fields.words, firstDay: fields.days === null ? '' : fields.days.first, lastDay: fields.days === null ? '' : fields.days.last, tags: fields.tags, after };
}

/**
 * The fields of a new search: what Haiku made of the sentence, or the
 * sentence as it was typed. Of the tags that Haiku names, only the pod's
 * own are kept, each once, 20 at the most: what the AI server's reading
 * takes.
 */
async function fieldsOfSentence(anopod, sentence, today, left) {
  const asTyped = { words: sentence, days: null, tags: [], after: 0 };
  if (!translatesSearches()) return asTyped;
  const own = await listOwnTags(anopod.anopodId, TAGS_TO_HAIKU);
  const translateMs = left(TRANSLATE_MS);
  if (translateMs === 0) return asTyped;
  const found = await searchFields(sentence, own, today, translateMs);
  if (found === null) return asTyped;
  const tags = [];
  for (const tag of found.tags) {
    if (tags.length < NAMED_TAGS_MAX && own.includes(tag) && !tags.includes(tag)) tags.push(tag);
  }
  return { words: found.words, days: found.firstDay === '' ? null : { first: found.firstDay, last: found.lastDay }, tags, after: 0 };
}

/**
 * POST /search-keepers (setup). Body { sentence, today } at "Search":
 * what the member typed, 1 to 1,000 characters, and the phone's own
 * date, YYYY-MM-DD. Or { more } at "Show more": what the answer before
 * handed out as `more`, unchanged.
 *
 * 200 { keepers, more }: the keepers that fit, in the form of
 * /list-keepers, each { keeperId, takenAt, takenKnown, tags, thumbnail };
 * and `more`, what "Show more" sends back, { words, firstDay, lastDay,
 * tags, after }, or null when no row is left to read. `keepers` can be
 * empty while `more` is not: the model named none of the rows it read,
 * and more rows are left.
 *
 * A sentence that names only a time has no words to search by: its
 * answer is the keepers of those days, the newest first, 35 at a time,
 * and neither SigLIP 2 nor the model is asked. A sentence with nothing
 * to search for, no words and no time, is answered with no keeper.
 *
 * The refusals: 503 keepers are off; 403 not for a business pod; 400
 * invalid sentence, invalid today, invalid more; 503 keepers busy when
 * the AI server's line is full; 503 keepers unavailable when the AI
 * server, Cloudflare or the database gave no answer that can be used,
 * in time. Haiku giving none is no refusal.
 */
export async function search(anopod, body) {
  const left = startClock(SEARCH_MS);
  const closed = closedTo(anopod);
  if (closed) return closed;

  let fields;
  if (body.more !== undefined && body.more !== null) {
    fields = fieldsOfMore(body.more);
    if (fields === null) return refuse(400, 'invalid more');
  } else {
    const sentence = typeof body.sentence === 'string' ? body.sentence.trim() : '';
    if (sentence === '' || !isText(sentence, SENTENCE_MAX_CHARS)) return refuse(400, 'invalid sentence');
    if (!isDay(body.today)) return refuse(400, 'invalid today');
    fields = await fieldsOfSentence(anopod, sentence, dateOf(body.today), left);
  }

  // Nothing to search for.
  if (fields.words === '' && fields.days === null) return ok(200, { keepers: [], more: null });

  // A time alone: the keepers of those days, the newest first. One more than an answer holds is read, which tells whether a keeper is left.
  if (fields.words === '') {
    const rows = await listKeepersOfDays(anopod.anopodId, fields.days, fields.after, ROWS_MAX + 1);
    const page = rows.slice(0, ROWS_MAX);
    const thumbnailsMs = left(THUMBNAILS_MS);
    if (page.length > 0 && thumbnailsMs === 0) return outOfTime('the thumbnails');
    const keepers = await withThumbnails(page, thumbnailsMs);
    if (keepers === null) return refuse(503, UNAVAILABLE);
    return ok(200, { keepers, more: rows.length > ROWS_MAX ? moreOf(fields, fields.after + page.length) : null });
  }

  // The words' numbers.
  const wordsMs = left(WORDS_MS);
  if (wordsMs === 0) return outOfTime('number words');
  const numbered = await numberWords(fields.words, wordsMs);
  if (numbered.busy) return refuse(503, BUSY);
  if (numbered.failed) return refuse(503, UNAVAILABLE);

  // The order. The numbers are read a page at a time, and of each keeper
  // only its id, how close it is and whether it carries a named tag are
  // kept. The id is kept as its hex text and not as the bytes that the
  // database's library made of the row: those bytes share their piece of
  // memory with the row's numbers, and keeping them would keep every
  // page's numbers until the search has answered. How close: the sum of
  // the 1,152 products of its numbers and the words' numbers. Two
  // keepers that are equally close come in the order of their ids, so
  // that the order is the same at every "Show more".
  const read = numbersReader();
  const words = Float32Array.from(read(numbered.numbers));
  const tagged = await keepersWithTags(anopod.anopodId, fields.tags);
  const order = [];
  let last = null;
  for (;;) {
    const page = await readNumbers(anopod.anopodId, fields.days, last, NUMBERS_PAGE);
    for (const row of page) {
      const numbers = read(row.numbers);
      let closeness = 0;
      for (let index = 0; index < NUMBERS; index += 1) closeness += words[index] * numbers[index];
      const id = toHex(row.keeperId);
      order.push({ id, closeness, tagged: tagged.has(id) });
    }
    if (page.length < NUMBERS_PAGE) break;
    last = { takenAt: page.at(-1).takenAt, keeperId: page.at(-1).keeperId };
  }
  order.sort((a, b) => Number(b.tagged) - Number(a.tagged) || b.closeness - a.closeness || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const candidates = order.slice(fields.after, fields.after + ROWS_MAX);
  if (candidates.length === 0) return ok(200, { keepers: [], more: null });

  // The reading: the rows of the candidates, in their order, as many as
  // stay under the estimate. The first row always goes.
  const found = new Map((await findKeepersForReading(anopod.anopodId, candidates.map((one) => Buffer.from(one.id, 'hex')))).map((row) => [toHex(row.keeperId), row]));
  const reading = { words: fields.words, tags: fields.tags, rows: [] };
  const sent = [];
  let tokens = INSTRUCTIONS_TOKENS + estimate(fields.words) + estimate(fields.tags.join(', '));
  for (const candidate of candidates) {
    const row = found.get(candidate.id);
    const line = { memberTags: row.tags, tags: row.gemmaTags, text: Array.from(row.gemmaText).slice(0, TEXT_CHARS_IN_A_READING).join('') };
    const cost = ROW_FRAME_TOKENS + estimate(line.memberTags.join(', ')) + estimate(line.tags.join(', ')) + estimate(line.text);
    if (sent.length > 0 && tokens + cost >= READING_MAX_TOKENS) break;
    tokens += cost;
    reading.rows.push(line);
    sent.push(row);
  }
  const readMs = left(READ_MS);
  if (readMs === 0) return outOfTime('read');
  const answer = await readRows(reading, readMs);
  if (answer.busy) return refuse(503, BUSY);
  if (answer.failed) return refuse(503, UNAVAILABLE);

  // The named keepers, in the order of the rows, each with its thumbnail.
  const named = sent.filter((row, index) => answer.fit.includes(index + 1));
  const thumbnailsMs = left(THUMBNAILS_MS);
  if (named.length > 0 && thumbnailsMs === 0) return outOfTime('the thumbnails');
  const keepers = await withThumbnails(named, thumbnailsMs);
  if (keepers === null) return refuse(503, UNAVAILABLE);
  const after = fields.after + sent.length;
  return ok(200, { keepers, more: after < order.length ? moreOf(fields, after) : null });
}
