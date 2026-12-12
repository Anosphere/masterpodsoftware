import { toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { findEntries, readEntries } from './anotools.queries.js';
import { isSentence, searchBySentence } from './anotools.search.js';
import { TEXT_MAX_CHARS, WRONG_KEY, decimalsOf, fold, handedOut, isDay, isNumber, isTag, isText, millionths, numberText, openContent, valueOf, valuesIn } from './anotools.values.js';

/**
 * "Find entries", the anoSkill find_entries: a filter over one tool's
 * entries, an order, a count, sums, and one page of 30. And, when the
 * filter holds a sentence, the search of the tool's photos by that
 * sentence, which is in anotools.search.js.
 *
 * What an entry says is ciphertext in its row, so the database can
 * neither filter nor sort. This server reads all rows of the tool that
 * have not ended, a thousand at a time, opens each with the tool's key
 * that the press carried, and does the work in its own memory. Of an
 * entry that passes the filter it keeps only its id, the moment of its
 * save, the value that the list is put in order by, and what the sums
 * and the counts need. Then it puts the found entries in order, reads
 * the 30 of the page again by their ids, and answers with those. It
 * does so at every press, also for the next 30 of the same list: nothing
 * of a press stays in this server.
 */

/** How many entries one answer holds. */
const PAGE = 30;

/** How many rows of a tool are read from the database at a time. */
const ROWS_AT_A_TIME = 1000;

/** The name of a filter box: a field's name, which has 20 characters at the most, with _min or _max after it or without. */
const BOX = /^[a-z][a-z0-9_]{0,23}$/;

/** The filter box that holds a sentence to search the tool's photos by. No field of a tool has this name. */
const SENTENCE = 'sentence';

/** A moment on the wire, as JavaScript writes one: YYYY-MM-DDTHH:MM:SS.sssZ. */
const MOMENT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;

/** The order of text: that of a Thai dictionary, in which Latin letters stand as in English, and a number inside a text counts by its value, so "Box 2" stands before "Box 10". */
const TEXT_ORDER = new Intl.Collator('th', { numeric: true });

/**
 * How many characters of a text an order goes by: its first 100. Two
 * long texts that begin alike are compared to the place where they
 * differ, so 10,000 texts of 2,000 letters with one beginning take
 * seconds to put in order whole, in which this server answers nobody.
 * It stands here and is no setting: another number would change the
 * order of a tool's lists.
 */
const ORDER_CHARS = 100;

/** The first ORDER_CHARS characters of a text, counted as characters and not as the places of a JavaScript text; undefined stays undefined. */
function startOf(text) {
  if (text === undefined || text.length <= ORDER_CHARS) return text;
  let at = 0;
  for (let n = 0; n < ORDER_CHARS && at < text.length; n += 1) at += text.codePointAt(at) > 0xffff ? 2 : 1;
  return text.slice(0, at);
}

/** A moment on the wire as whole microseconds since 1970, a BigInt; null when the text is no moment. */
function microseconds(text) {
  if (!MOMENT.test(text)) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) || date.toISOString() !== text ? null : BigInt(date.getTime()) * 1000n;
}

/**
 * The test of one filter box: a function that says whether an entry,
 * { savedUs, values }, passes the box; or null when the tool's fields
 * allow no box of that name, or the box's text does not fit it.
 *
 *   day_from, day_to    the entry was saved at that moment or later, or
 *                       before that moment. The wallet sends the moment
 *                       at which the first day begins on the phone, and
 *                       the moment at which the day after the last
 *                       begins, so the days are the phone's.
 *   <a field's name>    text: the value holds these letters, capital or
 *                       small; choice, number, day: the value is this
 *                       one; tags: the entry has this tag, in capital or
 *                       small letters
 *   <name>_min, _max    number, day: the value is this one or greater,
 *                       or this one or smaller
 *
 * An entry that has no value for the field passes no box on that field.
 */
function testOf(fieldByName, name, text) {
  if (name === 'day_from' || name === 'day_to') {
    const moment = microseconds(text);
    if (moment === null) return null;
    return name === 'day_from' ? (entry) => entry.savedUs >= moment : (entry) => entry.savedUs < moment;
  }
  const field = fieldByName.get(name);
  if (field !== undefined) {
    switch (field.kind) {
      case 'text': {
        if (!isText(text, TEXT_MAX_CHARS)) return null;
        const wanted = fold(text);
        return (entry) => {
          const value = valueOf(field, entry.values);
          return value !== undefined && fold(value).includes(wanted);
        };
      }
      case 'choice':
        return field.choices.includes(text) ? (entry) => valueOf(field, entry.values) === text : null;
      case 'number': {
        if (!isNumber(text)) return null;
        const wanted = millionths(text);
        return (entry) => {
          const value = valueOf(field, entry.values);
          return value !== undefined && millionths(value) === wanted;
        };
      }
      case 'day':
        return isDay(text) ? (entry) => valueOf(field, entry.values) === text : null;
      case 'tags': {
        if (!isTag(text)) return null;
        const wanted = fold(text);
        return (entry) => {
          const value = valueOf(field, entry.values);
          return value !== undefined && value.some((tag) => fold(tag) === wanted);
        };
      }
      default:
        return null;
    }
  }
  const edge = /^(.+)_(min|max)$/.exec(name);
  const edged = edge === null ? undefined : fieldByName.get(edge[1]);
  if (edged === undefined) return null;
  const least = edge[2] === 'min';
  if (edged.kind === 'number') {
    if (!isNumber(text)) return null;
    const bound = millionths(text);
    return (entry) => {
      const value = valueOf(edged, entry.values);
      return value !== undefined && (least ? millionths(value) >= bound : millionths(value) <= bound);
    };
  }
  if (edged.kind === 'day') {
    if (!isDay(text)) return null;
    return (entry) => {
      const value = valueOf(edged, entry.values);
      return value !== undefined && (least ? value >= text : value <= text);
    };
  }
  return null;
}

/**
 * The order of a list, from its button's row: { keyOf, compare }.
 * `keyOf(values)` is what is kept of an entry to put it in order, null
 * when the order goes by the moment of the save alone, and undefined
 * when the entry has no value for the field. `compare` puts two found
 * entries, each { entryId, savedUs, key }, in order.
 *
 * `sort_by` names a field, or `day` or nothing for the moment of the
 * save. Numbers and days go by their value, a choice by the place of the
 * value in the field's choices, text and tags (as the one text with
 * commas between them that a list shows) by TEXT_ORDER, over the first
 * ORDER_CHARS characters of the text. `newest_first` turns the order
 * round. An entry that has no value for the field stands last in either
 * direction. Entries of the same value, and texts that agree in those
 * first characters, stand in the order of their save, turned round with
 * the rest.
 */
function orderOf(fields, settings) {
  const field = typeof settings.sort_by === 'string' ? fields.find((one) => one.name === settings.sort_by) : undefined;
  const turn = settings.newest_first === true ? -1 : 1;
  let keyOf = () => null;
  let byKey = () => 0;
  if (field !== undefined) {
    if (field.kind === 'number') {
      keyOf = (values) => {
        const value = valueOf(field, values);
        return value === undefined ? undefined : millionths(value);
      };
      byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    } else if (field.kind === 'day') {
      keyOf = (values) => valueOf(field, values);
      byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    } else if (field.kind === 'choice') {
      keyOf = (values) => {
        const value = valueOf(field, values);
        return value === undefined ? undefined : field.choices.indexOf(value);
      };
      byKey = (a, b) => a - b;
    } else if (field.kind === 'tags') {
      keyOf = (values) => startOf(valueOf(field, values)?.join(', '));
      byKey = (a, b) => TEXT_ORDER.compare(a, b);
    } else if (field.kind === 'text') {
      keyOf = (values) => startOf(valueOf(field, values));
      byKey = (a, b) => TEXT_ORDER.compare(a, b);
    }
  }
  const compare = (a, b) => {
    if (a.key !== null && b.key !== null) {
      if ((a.key === undefined) !== (b.key === undefined)) return a.key === undefined ? 1 : -1;
      if (a.key !== undefined) {
        const order = byKey(a.key, b.key);
        if (order !== 0) return turn * order;
      }
    }
    if (a.savedUs !== b.savedUs) return turn * (a.savedUs < b.savedUs ? -1 : 1);
    return turn * Buffer.compare(a.entryId, b.entryId);
  };
  return { keyOf, compare };
}

/** What a count of kinds counts an entry's value of `field` as: one text for each different value, so that two values which differ only in capital letters count once, and a tags field counts its different tags. */
function kindsOf(field, value) {
  switch (field.kind) {
    case 'text':
      return [fold(value)];
    case 'number':
      return [millionths(value).toString()];
    case 'tags':
      return value.map(fold);
    default:
      return [value];
  }
}

/**
 * A press of a button of the anoSkill find_entries. `press` is { tool,
 * settings, key, body, left }: the tool, the settings of the
 * button's row, the tool's key, the press's body, and the press's
 * clock. Of the body this anoSkill takes { filter, offset, kinds }:
 *
 *   filter  the boxes of the list's filter form that the member filled
 *           in, each a text by the box's name; an empty object for no
 *           filter
 *   offset  where the page begins among the found entries: 0 for the
 *           first 30, 30 for the next, and so on
 *   kinds   the names of the fields whose different values the page
 *           counts, each once; an empty list for none
 *
 * 200 { entries, found, sums, kinds, more }: `entries` is the page, at
 * most 30, each { entryId, savedAt, values, photo }, `photo` saying
 * whether the entry has a photo; `found` is how many entries passed the
 * filter in all; `sums` holds for every field of the kind number the sum
 * over all found entries, a number as text with as many digits after
 * the point as the found entry with the most; `kinds` holds for each
 * named field how many different values the found entries have; `more`
 * says whether entries are left after this page. The refusals, in the
 * order of the checks:
 *
 *   400 invalid filter         no object, or a box whose name has not the
 *                              form of one or whose value is no text
 *   400 invalid offset         no whole number from 0 on
 *   400 invalid kinds          no list of fields of the tool, each once
 *   400 invalid filter: <box>  the tool's fields allow no box of that
 *                              name, or its text does not fit it
 *   409 wrong tool key         an entry of the tool does not open with
 *                              the key
 *
 * A filter whose box `sentence` holds more than spaces makes the press
 * a search by a sentence: the tool's photos are searched by what they
 * show. Such a press carries `today` or `search` beside the filter, and
 * its `offset` and `kinds` are not read. The filter's other boxes are
 * held against the tool's fields as above and narrow the search; a
 * sentence of more than 1,000 characters is 400 invalid filter:
 * sentence. Then searchBySentence (anotools.search.js) does the search
 * and says what is answered. The order of the button's row is not used
 * by it.
 *
 * A sum is exact: amounts are added as whole millionths, never as
 * floating numbers. An entry that another press deleted between the two
 * reads is left out of the page.
 */
export async function findEntriesOf({ tool, settings, key, body, left }) {
  const { filter, offset, kinds } = body;
  if (!isObject(filter) || !Object.entries(filter).every(([name, text]) => BOX.test(name) && typeof text === 'string')) return refuse(400, 'invalid filter');
  const bySentence = Object.hasOwn(filter, SENTENCE) && filter[SENTENCE].trim() !== '';
  const fieldByName = new Map(tool.fields.map((field) => [field.name, field]));
  if (!bySentence) {
    if (!Number.isSafeInteger(offset) || offset < 0) return refuse(400, 'invalid offset');
    if (!Array.isArray(kinds) || !kinds.every((name) => typeof name === 'string' && fieldByName.has(name)) || new Set(kinds).size !== kinds.length) return refuse(400, 'invalid kinds');
  }
  const tests = [];
  for (const [name, text] of Object.entries(filter)) {
    if (bySentence && name === SENTENCE) {
      if (!isSentence(text.trim())) return refuse(400, `invalid filter: ${name}`);
      continue;
    }
    const test = testOf(fieldByName, name, text);
    if (test === null) return refuse(400, `invalid filter: ${name}`);
    tests.push(test);
  }
  if (bySentence) return searchBySentence({ tool, key, body, sentence: filter[SENTENCE].trim(), tests, left });
  const order = orderOf(tool.fields, settings);
  const sums = tool.fields.filter((field) => field.kind === 'number').map((field) => ({ field, total: 0n, decimals: 0 }));
  const counts = kinds.map((name) => ({ field: fieldByName.get(name), seen: new Set() }));

  // Every row of the tool, a thousand at a time, in the order of the save.
  const found = [];
  let after = null;
  for (;;) {
    const rows = await readEntries(tool.toolId, after, ROWS_AT_A_TIME);
    for (const row of rows) {
      const said = openContent(key, tool.toolId, row.entryId, row.content);
      if (said === null) return refuse(409, WRONG_KEY);
      const entry = { savedUs: row.savedUs, values: valuesIn(said) };
      if (!tests.every((test) => test(entry))) continue;
      found.push({ entryId: row.entryId, savedUs: row.savedUs, key: order.keyOf(entry.values) });
      for (const sum of sums) {
        const value = valueOf(sum.field, entry.values);
        if (value === undefined) continue;
        sum.total += millionths(value);
        sum.decimals = Math.max(sum.decimals, decimalsOf(value));
      }
      for (const count of counts) {
        const value = valueOf(count.field, entry.values);
        if (value !== undefined) for (const kind of kindsOf(count.field, value)) count.seen.add(kind);
      }
    }
    if (rows.length < ROWS_AT_A_TIME) break;
    after = { savedUs: rows.at(-1).savedUs, entryId: rows.at(-1).entryId };
  }
  found.sort(order.compare);

  // The page, read again by its ids.
  const page = found.slice(offset, offset + PAGE);
  const rowById = new Map((await findEntries(tool.toolId, page.map((one) => one.entryId))).map((row) => [toHex(row.entryId), row]));
  const entries = [];
  for (const one of page) {
    const row = rowById.get(toHex(one.entryId));
    if (row === undefined) continue;
    const said = openContent(key, tool.toolId, row.entryId, row.content);
    if (said === null) return refuse(409, WRONG_KEY);
    entries.push({ entryId: toHex(row.entryId), savedAt: row.savedAt.toISOString(), values: handedOut(tool.fields, valuesIn(said)), photo: row.hasPhoto });
  }
  return ok(200, {
    entries,
    found: found.length,
    sums: Object.fromEntries(sums.map((sum) => [sum.field.name, numberText(sum.total, sum.decimals)])),
    kinds: Object.fromEntries(counts.map((count) => [count.field.name, count.seen.size])),
    more: offset + PAGE < found.length,
  });
}
