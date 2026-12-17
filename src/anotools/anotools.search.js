import { endianness } from 'node:os';
// The keepers' own pieces, used as they are: the request to Anthropic,
// which is called with no tags here, and the calls to the AI server for
// the numbers of a search's words and for the reading of rows. A line
// that they write to the log begins "keepers:", also when it is a tool
// that was searched.
import { isDay, searchFields, translatesSearches } from '../keepers/keepers.anthropic.js';
import { NUMBERS, NUMBERS_BYTES, ROWS_MAX, WORDS_MAX_CHARS, numberWords, readRows } from '../keepers/keepers.servers.js';
import { scannerIsOn } from '../pictures/scanner.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { BUSY, UNAVAILABLE, openNumbers, outOfTime, photoIn } from './anotools.photos.js';
import { findEntries, findNumbers, readPhotosOfCopy } from './anotools.queries.js';
import { openCopy } from './anotools.readable.js';
import { WRONG_KEY, handedOut, openContent, valueOf, valuesIn } from './anotools.values.js';

/**
 * The search of a tool's photos by a sentence. A filter form of a tool's
 * page can hold a box named `sentence`. When the member has typed into
 * it, the press of that form's button of the anoSkill find_entries is a
 * search by a sentence (anotools.find.js hands it over), and it finds a
 * photo by what the photo shows, as the search of a pod's keepers does
 * (src/keepers/keepers.search.js), over the entries of that one tool.
 *
 * What one search does:
 *
 *   1. Claude Haiku turns the sentence into English words, and into the
 *      days on which the wanted photos were taken when the sentence says
 *      when. Anthropic is sent the sentence and the phone's date, and
 *      nothing that the tool saved. When Haiku gives no answer that can
 *      be used, or this server holds no key for Anthropic, the sentence
 *      is searched as it was typed, with no days.
 *   2. The AI server has SigLIP 2 make the numbers of the words.
 *   3. PostgreSQL picks the entries to look through out of the tool's
 *      readable copy (anotools.readable.js): the ones that have a photo,
 *      have not ended and pass the form's other filter boxes, and whose
 *      photo was taken on the named days, when days are named. SigLIP
 *      2's numbers of their photos are not in the copy. They are read
 *      from the entries' own rows, a thousand at a time, and opened with
 *      the tool's key that the press carried, and how close they are to
 *      the words' numbers is kept.
 *   4. They are put in order, the closest first, and the first 35 are
 *      taken.
 *   5. The AI server has its model read, for each of those, the model's
 *      own tags and text about the photo and the entry's own tags and
 *      choices, and the model names the ones that fit. An entry whose
 *      photo has no tags and text of the model is not sent to it.
 *   6. No entry of those is dropped. The entries that the model named
 *      come first, in the sequence in which it named them, and after
 *      them the other entries, in the order of step 4. The first ten
 *      are answered, each as a list's entry is answered.
 *
 * "Show more" brings the next ten. An answer hands the wallet, as
 * `search`, the words and the days, how many entries of the order were
 * looked through (`after`), the ids of the entries that were looked
 * through and not answered yet, in the sequence in which they are
 * answered (`rest`), and whether the order has entries that were not
 * looked through (`unread`). The wallet sends `search` back as it came,
 * and this server reads the entries of `rest` by their ids. While ten
 * or more of them are there, it answers the first ten and asks nobody.
 * When fewer are there and entries are unread, it first does steps 2 to
 * 6 for the next entries of the order, and those go behind the ones
 * that wait. Haiku is not asked again, and nothing of a search stays in
 * this server.
 *
 * All of this is a search by words. A sentence that names only a time
 * has none: the function below says how it is answered.
 *
 * In an anoCloudTool the search is one person's. For a button that works
 * on one's own entries it looks through those alone, also at "Show more",
 * whose ids come from the wallet; and the choices and tags of a field that
 * is the owner's alone go into nobody else's reading and answer.
 *
 * An entry without a photo is never found by a sentence: it has no
 * numbers. The order of the button's row is not used. No photo travels
 * at a search: the AI server, which is our own and keeps nothing, gets
 * the English words and, for the entries that it reads, the model's
 * words and the entry's tags and choices.
 */

/**
 * The time limits, in milliseconds, each the keepers' own: Haiku, the
 * numbers of a search's words, and the reading of rows. Each call gets
 * its limit or what is left of the press's 25 seconds, whichever is
 * less (the press's clock, `left`).
 */
const TRANSLATE_MS = 6_000;
const WORDS_MS = 3_000;
const READ_MS = 10_000;

/** Of how many entries SigLIP 2's numbers are read from the database at a time. */
const ROWS_AT_A_TIME = 1000;

/** How many entries one answer of a search by words holds. */
const ANSWER = 10;

/**
 * How many ids `rest` holds at the most. The order is looked through
 * only while fewer entries wait than an answer holds, that brings
 * ROWS_MAX entries at the most, and the answer then takes ANSWER of
 * them.
 */
const REST_MAX = ROWS_MAX - 1;

/** How many of an entry's own tags and choices go into a reading, each of at most this many characters: what the AI server takes of a row. */
const OWN_TAGS_MAX = 10;
const OWN_TAG_MAX_CHARS = 40;

/**
 * What keeps a reading short enough for the AI server's model, as the
 * keepers' search has it: of a row's text the first 400 characters go
 * into a reading, and a row is added only while this server's estimate
 * of the whole request stays under 3,400 tokens. The estimate counts a
 * letter of the plain keyboard, A to Z in either case, and a space as a
 * quarter of a token, and every other character as a whole one. A fixed
 * number stands for the AI server's instructions and one for the frame
 * of each row. So a reading can hold fewer than 35 rows, and the next
 * one goes on where it stopped.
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

/** True for a sentence that can be searched by: at most 1,000 characters, which is what the AI server takes as a search's words. The caller has cut the spaces off its ends. */
export function isSentence(value) {
  return isText(value, WORDS_MAX_CHARS);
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

/**
 * What a "Show more" sends back, from its field: the search's fields, or
 * null when the field is not what this server hands out, which is six
 * keys. `rest` comes back as ids, REST_MAX at the most, each once, and
 * `unread` as true or false.
 */
function fieldsOfSearch(search) {
  if (!isObject(search) || Object.keys(search).length !== 6) return null;
  const { words, firstDay, lastDay, after } = search;
  if (!isText(words, WORDS_MAX_CHARS) || words !== words.trim()) return null;
  const noDays = firstDay === '' && lastDay === '';
  if (!noDays && (!isDay(firstDay) || !isDay(lastDay) || firstDay > lastDay)) return null;
  if (!Number.isSafeInteger(after) || after < 0) return null;
  if (!Array.isArray(search.rest) || search.rest.length > REST_MAX || typeof search.unread !== 'boolean') return null;
  const ids = search.rest.map(decodeId);
  if (ids.includes(null)) return null;
  const rest = ids.map(toHex);
  if (new Set(rest).size !== rest.length) return null;
  return { words, days: noDays ? null : { first: firstDay, last: lastDay }, after, rest, unread: search.unread };
}

/**
 * What the wallet sends back at "Show more": the search's fields, how
 * many entries of the order are behind it, the ids of the entries that
 * wait (`rest`), and whether entries of the order are unread. A search
 * that names only a time has no entry that waits: its `rest` is empty,
 * and its `unread` is true.
 */
function searchOf(fields, after, rest, unread) {
  return { words: fields.words, firstDay: fields.days === null ? '' : fields.days.first, lastDay: fields.days === null ? '' : fields.days.last, after, rest, unread };
}

/** The fields of a new search: what Haiku made of the sentence, or the sentence as it was typed. Haiku is sent no tag and no value of the tool, and a tag that it names all the same is not looked at. */
async function fieldsOfSentence(sentence, today, left) {
  const asTyped = { words: sentence, days: null, after: 0, rest: [], unread: true };
  if (!translatesSearches()) return asTyped;
  const translateMs = left(TRANSLATE_MS);
  if (translateMs === 0) return asTyped;
  const found = await searchFields(sentence, [], today, translateMs);
  if (found === null) return asTyped;
  return { words: found.words, days: found.firstDay === '' ? null : { first: found.firstDay, last: found.lastDay }, after: 0, rest: [], unread: true };
}

/** An entry's own tags and choices for a reading: the values of its fields of the kinds tags and choice, in the order of the tool's fields, each once, OWN_TAGS_MAX at the most. One that the AI server would not take in a row is left out. */
function ownTags(fields, values) {
  const tags = [];
  for (const field of fields) {
    if (field.kind !== 'tags' && field.kind !== 'choice') continue;
    const value = valueOf(field, values);
    if (value === undefined) continue;
    for (const tag of field.kind === 'tags' ? value : [value]) {
      const chars = Array.from(tag).length;
      if (tags.length < OWN_TAGS_MAX && chars >= 1 && chars <= OWN_TAG_MAX_CHARS && !tags.includes(tag)) tags.push(tag);
    }
  }
  return tags;
}

/** The answer of a search by a sentence, in the form of a find's answer: no count, no sums and no kinds, and `search`, which is null when no entry is left to answer. */
function answerOf(entries, search) {
  return ok(200, { entries, found: null, sums: {}, kinds: {}, more: search !== null, search });
}

/**
 * A press of a button of the anoSkill find_entries whose filter holds a
 * sentence. `press` is { anopod, tool, savedBy, key, body, sentence,
 * conditionsFor, left }: the caller, the tool with the fields that they
 * may see, the pod whose entries alone the press works on, or null, the
 * tool's key, the press's body, the sentence with the spaces cut off
 * its ends, the function that makes the conditions of the form's other
 * filter boxes for a readable copy (anotools.find.js), and the press's
 * clock. Of the body it takes `today`, the phone's own date,
 * YYYY-MM-DD, at "Search"; or `search`, what the answer before handed
 * out, unchanged, at "Show more". The body's `offset` and `kinds` are
 * not read.
 *
 * 200 { entries, found, sums, kinds, more, search }. For a sentence
 * with words to search by, `entries` is ten entries at the most, each
 * { entryId, savedAt, values, photo }, as a list's entry is answered,
 * in an anoCloudTool with who saved and changed it:
 * the entries that the model named first, then the other entries that
 * were looked through; `found` is null, and `sums` and `kinds` are
 * empty: a search by a sentence counts nothing; `more` says whether
 * entries are left to answer; and `search` is what "Show more" sends
 * back, { words, firstDay, lastDay, after, rest, unread }, or null when
 * none is left. An answer holds fewer than ten entries while `more` is
 * true when fewer than ten were looked through for it, or when one of
 * them ended in that moment. An id of `rest` that names no entry of
 * the tool, or one that has ended, is passed over.
 *
 * A sentence that names only a time has no words to search by: its
 * answer is the entries with a photo that was taken in those days, the
 * newest first by the day taken, 35 at a time, and neither SigLIP 2 nor
 * the model is asked; its `search` has the same six keys, with nothing
 * in `rest`, or is null when no entry of those days is left. A sentence
 * with nothing to search for, no words and no time, is answered with no
 * entry.
 *
 * The refusals: 400 invalid search, for a `search` that is not what
 * this server hands out; 400 invalid today; 404 tool not found when the
 * tool was deleted while the press was on its way, or the caller was
 * taken out of the anoCloudTool; 409 tool changed when a change of the
 * anoCloudTool was kept meanwhile; 409 wrong tool key when an entry of
 * the tool does not open with the key; 503 anotools busy when the AI
 * server's line is full; 503 anotools unavailable when the AI server
 * gave no answer that can be used, in time, when the image scanner is
 * off, whose settings name it, or when the press's time was over while
 * another press was making the tool's readable copy. Haiku giving no
 * answer is no refusal.
 */
export async function searchBySentence({ anopod, tool, savedBy, key, body, sentence, conditionsFor, left }) {
  let fields;
  if (body.search !== undefined && body.search !== null) {
    fields = fieldsOfSearch(body.search);
    if (fields === null) return refuse(400, 'invalid search');
  } else {
    if (!isDay(body.today)) return refuse(400, 'invalid today');
    fields = await fieldsOfSentence(sentence, dateOf(body.today), left);
  }

  // Nothing to search for.
  if (fields.words === '' && fields.days === null) return answerOf([], null);

  /** One entry as a list's entry is answered, from its row and what it says. */
  const handed = (one) => ({ entryId: toHex(one.row.entryId), savedAt: one.row.savedAt.toISOString(), values: handedOut(tool.fields, valuesIn(one.said)), photo: one.row.hasPhoto, ...(tool.cloud === null ? {} : one.row.hands) });

  // The entries that were looked through and not answered yet, in the
  // sequence in which they are answered: their rows are read by their
  // ids, inside this tool. An id that names no entry of the tool, or one
  // that has ended, finds no row and is passed over. A time alone has
  // none.
  const waitingRow = new Map();
  let waiting = [];
  if (fields.words !== '' && fields.rest.length > 0) {
    for (const row of await findEntries(tool.toolId, fields.rest.map((id) => Buffer.from(id, 'hex')), savedBy)) waitingRow.set(toHex(row.entryId), row);
    waiting = fields.rest.filter((id) => waitingRow.has(id));
  }

  /**
   * The answer of a search by words: the first ten of the entries that
   * wait, each opened with the tool's key. The others go back to the
   * wallet as `rest`, with how many entries of the order were looked
   * through and whether entries are unread.
   */
  const answerWith = (after, unread) => {
    const entries = [];
    for (const id of waiting.slice(0, ANSWER)) {
      const row = waitingRow.get(id);
      const said = openContent(key, tool.toolId, row.entryId, row.content);
      if (said === null) return refuse(409, WRONG_KEY);
      entries.push(handed({ row, said }));
    }
    const rest = waiting.slice(ANSWER);
    return answerOf(entries, rest.length > 0 || unread ? searchOf(fields, after, rest, unread) : null);
  };

  // As many entries wait as an answer holds, or the order has no entry
  // that was not looked through: nobody is asked.
  if (fields.words !== '' && (waiting.length >= ANSWER || !fields.unread)) return answerWith(fields.after, fields.unread);

  // The words' numbers. A time alone has no words, and asks nobody.
  const read = numbersReader();
  let words = null;
  if (fields.words !== '') {
    if (!scannerIsOn()) {
      console.log('anotools: number words was not started: the image scanner is off');
      return refuse(503, UNAVAILABLE);
    }
    const wordsMs = left(WORDS_MS);
    if (wordsMs === 0) return outOfTime('number words');
    const numbered = await numberWords(fields.words, wordsMs);
    if (numbered.busy) return refuse(503, BUSY);
    if (numbered.failed) return refuse(503, UNAVAILABLE);
    words = Float32Array.from(read(numbered.numbers));
  }

  // The entries to look through, out of the tool's readable copy. When
  // the copy was deleted before they were read from it, because the tool
  // was changed in that moment, it is made once more.
  let photos = null;
  while (photos === null) {
    const opened = await openCopy({ tool, anopod, key, left });
    if (opened.refusal) return opened.refusal;
    const conditions = conditionsFor(opened.copy);
    if (conditions.refusal) return conditions.refusal;
    const { given } = conditions;
    const days = fields.days === null ? '' : ` AND left(r.taken_at, 10) COLLATE "C" BETWEEN ${given.add(fields.days.first, 'text')} AND ${given.add(fields.days.last, 'text')}`;
    photos = await readPhotosOfCopy({ values: given.values, where: `${conditions.where}${days}` });
  }

  // A time alone needs no more than that. With words, how close each one
  // is: the sum of the 1,152 products of its numbers and the words'
  // numbers. An entry that ended since the copy was read brings no
  // numbers and is passed over.
  const order = [];
  if (words === null) for (const one of photos) order.push({ id: toHex(one.entryId), takenAt: one.takenAt });
  else {
    for (let from = 0; from < photos.length; from += ROWS_AT_A_TIME) {
      for (const row of await findNumbers(photos.slice(from, from + ROWS_AT_A_TIME).map((one) => one.entryId))) {
        const bytes = openNumbers(key, tool.toolId, row.entryId, row.numbers);
        if (bytes === null || bytes.length !== NUMBERS_BYTES) return refuse(409, WRONG_KEY);
        const numbers = read(bytes);
        let closeness = 0;
        for (let index = 0; index < NUMBERS; index += 1) closeness += words[index] * numbers[index];
        order.push({ id: toHex(row.entryId), closeness });
      }
    }
  }
  // With words: the closest first. A time alone: the newest first, by
  // the day and time taken. Two entries that stand alike come in the
  // order of their ids, so that the order is the same at every "Show
  // more".
  if (words !== null) order.sort((a, b) => b.closeness - a.closeness || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  else order.sort((a, b) => (a.takenAt < b.takenAt ? 1 : a.takenAt > b.takenAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const candidates = order.slice(fields.after, fields.after + ROWS_MAX);
  if (candidates.length === 0) return words === null ? answerOf([], null) : answerWith(fields.after, false);

  // The candidates, read again by their ids and opened. One that was
  // deleted between the two reads is passed over.
  const rowById = new Map((await findEntries(tool.toolId, candidates.map((one) => Buffer.from(one.id, 'hex')), savedBy)).map((row) => [toHex(row.entryId), row]));
  const opened = [];
  for (const candidate of candidates) {
    const row = rowById.get(candidate.id);
    if (row === undefined) {
      opened.push(null);
      continue;
    }
    const said = openContent(key, tool.toolId, row.entryId, row.content);
    if (said === null) return refuse(409, WRONG_KEY);
    opened.push({ row, said, photo: photoIn(said) });
  }

  // A time alone: the entries of those days as they stand.
  if (words === null) {
    const after = fields.after + candidates.length;
    return answerOf(opened.filter((one) => one !== null).map(handed), after < order.length ? searchOf(fields, after, [], true) : null);
  }

  // The reading: the rows of the candidates, in their order, as many as
  // stay under the estimate. The first row always goes.
  const reading = { words: fields.words, tags: [], rows: [] };
  const sent = [];
  let behind = 0;
  let tokens = INSTRUCTIONS_TOKENS + estimate(fields.words);
  for (const one of opened) {
    if (one !== null && one.photo !== null && Array.isArray(one.photo.gemmaTags) && typeof one.photo.gemmaText === 'string') {
      const line = { memberTags: ownTags(tool.fields, valuesIn(one.said)), tags: one.photo.gemmaTags, text: Array.from(one.photo.gemmaText).slice(0, TEXT_CHARS_IN_A_READING).join('') };
      const cost = ROW_FRAME_TOKENS + estimate(line.memberTags.join(', ')) + estimate(line.tags.join(', ')) + estimate(line.text);
      if (sent.length > 0 && tokens + cost >= READING_MAX_TOKENS) break;
      tokens += cost;
      reading.rows.push(line);
      sent.push(one);
    }
    behind += 1;
  }
  const after = fields.after + behind;
  let fit = [];
  if (sent.length > 0) {
    const readMs = left(READ_MS);
    if (readMs === 0) return outOfTime('read');
    const answer = await readRows(reading, readMs);
    if (answer.busy) return refuse(503, BUSY);
    if (answer.failed) return refuse(503, UNAVAILABLE);
    fit = answer.fit;
  }

  // The entries that the model named, in the sequence in which it named
  // them, then the other entries that were looked through, in their
  // order: the ones that it did not name, and the ones that were not
  // sent to it. They go behind the entries that wait. One that waits
  // already, because the order has moved since it was looked through,
  // is not taken a second time.
  const named = fit.map((place) => sent[place - 1]);
  const others = opened.slice(0, behind).filter((one) => one !== null && !named.includes(one));
  for (const one of [...named, ...others]) {
    const id = toHex(one.row.entryId);
    if (waitingRow.has(id)) continue;
    waitingRow.set(id, one.row);
    waiting.push(id);
  }
  return answerWith(after, after < order.length);
}
