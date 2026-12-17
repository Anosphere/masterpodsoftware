import { toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { fieldsFor } from './anocloudtools.access.js';
import { OF_COPY, readList } from './anotools.queries.js';
import { ORDER_CHARS, foldHeld, openCopy } from './anotools.readable.js';
import { isSentence, searchBySentence } from './anotools.search.js';
import { TEXT_MAX_CHARS, handedOut, isDay, isNumber, isTag, isText, isUsername } from './anotools.values.js';

/**
 * "Find entries", the anoSkill find_entries: a filter over one tool's
 * entries, an order, a count, sums, and one page of 30. And, when the
 * filter holds a sentence, the search of the tool's photos by that
 * sentence, which is in anotools.search.js.
 *
 * What an entry says is ciphertext in its row, so PostgreSQL makes the
 * list from the tool's readable copy, which the first list of a tool
 * that has none makes (anotools.readable.js). This file holds a filter
 * against the tool's fields, and puts the conditions, the order, the
 * sums and the counts together as SQL. PostgreSQL does the work in one
 * statement (readList of anotools.queries.js), at every press, also for
 * the next 30 of the same list: nothing of a press stays in this server.
 *
 * Nothing that a member typed and no name of a field stands in the text
 * of a statement: each is a parameter of it.
 *
 * In an anoCloudTool a list is made for one person. It knows the fields
 * that this person may see and no other, so a filter, an order, a sum and
 * a count cannot name one that is the owner's alone; and for a button that
 * works on one's own entries every part of the statement, the page, the
 * count and the sums, is held to the entries that this person saved.
 */

/** How many entries one answer holds. */
const PAGE = 30;

/** The name of a filter box: a field's name, which has 20 characters at the most, with _min or _max after it or without. */
const BOX = /^[a-z][a-z0-9_]{0,23}$/;

/** The filter box that holds a sentence to search the tool's photos by. No field of a tool has this name. */
const SENTENCE = 'sentence';

/** The filter box of an anoCloudTool that holds a username: the list shows what that person saved. No field of such a tool has this name. */
const SAVED_BY = 'saved_by';

/** A moment on the wire, as JavaScript writes one: YYYY-MM-DDTHH:MM:SS.sssZ. The year can be 0000 here: it holds the first moments of the year 1 in Thailand. */
const MOMENT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;

/** True for a moment on the wire that the calendar has. */
function isMoment(text) {
  if (!MOMENT.test(text)) return false;
  const date = new Date(text);
  return !Number.isNaN(date.getTime()) && date.toISOString() === text;
}

/**
 * The parameters of one statement on a tool's readable copy. The first
 * two are the copy's tool and the copy's own id. `add` takes one more,
 * with its type, and returns its place in the statement, such as
 * $3::text. `name` does so for the name of a field, once for each field.
 */
function parametersFor(copy) {
  const values = [copy.toolId, copy.copyId];
  const places = new Map();
  const add = (value, type) => `$${values.push(value)}::${type}`;
  const name = (field) => {
    if (!places.has(field.name)) places.set(field.name, add(field.name, 'text'));
    return places.get(field.name);
  };
  return { values, add, name };
}

/** An entry's value of a field as SQL: a text, a choice, a number or a day, as the text that it is saved as, letter for letter; null for an entry that has none. `r` is the entry's row of the copy. */
const valueSql = (given, field) => `(r.says->>${given.name(field)}) COLLATE "C"`;

/** An entry's value of a number field as SQL, as a decimal number that PostgreSQL compares and adds exactly. PostgreSQL promises no order between the conditions of a statement, and what another tool holds under the same name can be no number: so this looks at the rows of its own tool alone. */
const numberSql = (given, field) => `(CASE WHEN r.tool_id = $1 THEN (r.says->>${given.name(field)})::numeric END)`;

/** An entry's text as SQL, in the form in which two texts are compared when capital and small letters count as the same. */
const foldedSql = (given, field) => `COALESCE(r.folded->>${given.name(field)}, r.says->>${given.name(field)}) COLLATE "C"`;

/** An entry's tags as SQL, each in that same form: a JSON list. */
const foldedTagsSql = (given, field) => `COALESCE(r.folded->${given.name(field)}, r.says->${given.name(field)})`;

/**
 * The condition of one filter box as SQL; or null when the tool's fields
 * allow no box of that name, or the box's text does not fit it.
 *
 *   day_from, day_to    the entry was saved at that moment or later, or
 *                       before that moment. The wallet sends the moment
 *                       at which the first day begins on the phone, and
 *                       the moment at which the day after the last
 *                       begins, so the days are the phone's.
 *   <a field's name>    text: the value holds these letters, capital or
 *                       small; choice, number, day, person: the value is
 *                       this one; tags: the entry has this tag, in capital or
 *                       small letters
 *   <name>_min, _max    number, day: the value is this one or greater,
 *                       or this one or smaller
 *   saved_by            in an anoCloudTool (`shared`): the entry was saved
 *                       by the person with this username
 *
 * An entry that has no value for the field passes no box on that field.
 */
function conditionOf(given, fieldByName, name, text, shared) {
  if (name === 'day_from' || name === 'day_to') {
    if (!isMoment(text)) return null;
    // As microseconds since 1970: PostgreSQL reads no text with the year 0000.
    return `r.saved_at ${name === 'day_from' ? '>=' : '<'} 'epoch'::timestamptz + ${given.add(String(BigInt(Date.parse(text)) * 1000n), 'bigint')} * interval '1 microsecond'`;
  }
  if (shared && name === SAVED_BY) return isUsername(text) ? `r.saved_by = (SELECT a.anopod_id FROM anopods a WHERE a.username = ${given.add(text, 'text')})` : null;
  const field = fieldByName.get(name);
  if (field !== undefined) {
    switch (field.kind) {
      case 'text':
        return isText(text, TEXT_MAX_CHARS) ? `strpos(${foldedSql(given, field)}, ${given.add(foldHeld(text), 'text')}) > 0` : null;
      case 'choice':
        return field.choices.includes(text) ? `${valueSql(given, field)} = ${given.add(text, 'text')}` : null;
      case 'number':
        return isNumber(text) ? `${numberSql(given, field)} = ${given.add(text, 'numeric')}` : null;
      case 'day':
        return isDay(text) ? `${valueSql(given, field)} = ${given.add(text, 'text')}` : null;
      case 'tags':
        return isTag(text) ? `${foldedTagsSql(given, field)} ? ${given.add(foldHeld(text), 'text')}` : null;
      case 'person':
        return isUsername(text) ? `${valueSql(given, field)} = ${given.add(text, 'text')}` : null;
      default:
        return null;
    }
  }
  const edge = /^(.+)_(min|max)$/.exec(name);
  const edged = edge === null ? undefined : fieldByName.get(edge[1]);
  if (edged === undefined) return null;
  const than = edge[2] === 'min' ? '>=' : '<=';
  if (edged.kind === 'number') return isNumber(text) ? `${numberSql(given, edged)} ${than} ${given.add(text, 'numeric')}` : null;
  if (edged.kind === 'day') return isDay(text) ? `${valueSql(given, edged)} ${than} ${given.add(text, 'text')}` : null;
  return null;
}

/**
 * A filter as the conditions of a statement on `copy`, read through the
 * copy's fields: { given, where }, the statement's parameters, and the
 * conditions as SQL, each with AND in front of it, an empty text for
 * none. Or { refusal }, 400 invalid filter: <box>, for the first box
 * that the fields do not allow or whose text does not fit it. With
 * `bySentence` the box `sentence` is no condition: it is held to its
 * own bound alone. `person` is { cloud, savedBy }: what the tool is to the
 * caller, null for an ordinary anoTool, and the pod whose entries alone
 * the press works on, or null. The copy's fields are the ones that the
 * caller may see.
 */
function conditionsFor(copy, filter, bySentence, { cloud, savedBy }) {
  const given = parametersFor(copy);
  const fieldByName = new Map(copy.fields.map((field) => [field.name, field]));
  let where = savedBy === null ? '' : ` AND r.saved_by = ${given.add(savedBy, 'bytea')}`;
  for (const [name, text] of Object.entries(filter)) {
    if (bySentence && name === SENTENCE) {
      if (!isSentence(text.trim())) return { refusal: refuse(400, `invalid filter: ${name}`) };
      continue;
    }
    const condition = conditionOf(given, fieldByName, name, text, cloud !== null);
    if (condition === null) return { refusal: refuse(400, `invalid filter: ${name}`) };
    where += ` AND ${condition}`;
  }
  return { given, where };
}

/**
 * The value that a list is put in order by, as SQL, from its button's
 * row; or null when the order goes by the moment of the save alone.
 *
 * `sort_by` names a field, or `day` or nothing for the moment of the
 * save. Numbers and days go by their value, a person by the letters of
 * the username, a choice by the place of the value in the field's
 * choices, text and tags (as the one text with commas between them that
 * a list shows) by the collation anotool_text, over the first
 * ORDER_CHARS characters of the text: the order of a Thai dictionary,
 * in which Latin letters stand as in English, and a number inside a
 * text counts by its value, so "Box 2" stands before "Box 10".
 */
function keyOf(given, fields, settings) {
  const field = typeof settings.sort_by === 'string' ? fields.find((one) => one.name === settings.sort_by) : undefined;
  switch (field?.kind) {
    case 'number':
      return numberSql(given, field);
    case 'day':
    case 'person':
      return valueSql(given, field);
    case 'choice':
      return `array_position(${given.add(field.choices, 'text[]')}, r.says->>${given.name(field)})`;
    case 'text':
      return `COALESCE(r.sorted->>${given.name(field)}, left(r.says->>${given.name(field)}, ${ORDER_CHARS})) COLLATE anotool_text`;
    case 'tags':
      return `(r.sorted->>${given.name(field)}) COLLATE anotool_text`;
    default:
      return null;
  }
}

/** How many different values of `field` the found entries have, as SQL: two values that differ only in capital letters count once, a number counts by its value, and a tags field counts its different tags. `where` are the conditions of the filter. */
function kindsOf(given, field, where) {
  switch (field.kind) {
    case 'text':
      return `count(DISTINCT ${foldedSql(given, field)})`;
    case 'number':
      return `count(DISTINCT ${numberSql(given, field)})`;
    case 'tags':
      return `(SELECT count(DISTINCT of_found.tag COLLATE "C") FROM (SELECT jsonb_array_elements_text(${foldedTagsSql(given, field)}) AS tag ${OF_COPY}${where}) of_found)`;
    default:
      return `count(DISTINCT ${valueSql(given, field)})`;
  }
}

/**
 * One list out of the tool's readable copy: the answer's body, as the
 * press below says it; { refusal } when the fields that the copy was
 * read through do not allow the filter or the kinds; or null when the
 * copy is no longer there.
 *
 * An entry that has no value for the field that the list is put in order
 * by stands last in either direction. Entries of the same value, and
 * texts that agree in their first ORDER_CHARS characters, stand in the
 * order of their save, turned round with the rest.
 */
async function listFrom(copy, settings, { filter, offset, kinds }, { anopod, cloud, savedBy }) {
  const conditions = conditionsFor(copy, filter, false, { cloud, savedBy });
  if (conditions.refusal) return conditions;
  const { given, where } = conditions;
  const counted = kinds.map((name) => copy.fields.find((field) => field.name === name));
  if (counted.includes(undefined)) return { refusal: refuse(400, 'invalid kinds') };
  const summed = copy.fields.filter((field) => field.kind === 'number');
  const read = await readList({
    values: given.values,
    where,
    key: keyOf(given, copy.fields, settings),
    turn: settings.newest_first === true ? 'DESC' : 'ASC',
    totals: [
      'count(*)::int AS found',
      ...summed.map((field, index) => `COALESCE(sum(${numberSql(given, field)}), 0)::text AS sum_${index}`),
      ...counted.map((field, index) => `${kindsOf(given, field, where)}::int AS kinds_${index}`),
    ],
    limit: PAGE,
    offset: given.add(offset, 'bigint'),
    pod: cloud === null ? null : given.add(anopod.anopodId, 'bytea'),
  });
  if (read === null) return null;
  const { totals, entries } = read;
  return {
    entries: entries.map((entry) => ({ entryId: toHex(entry.entryId), savedAt: entry.savedAt.toISOString(), values: handedOut(copy.fields, entry.says), photo: entry.photo, ...entry.hands })),
    found: totals.found,
    sums: Object.fromEntries(summed.map((field, index) => [field.name, totals[`sum_${index}`]])),
    kinds: Object.fromEntries(counted.map((field, index) => [field.name, totals[`kinds_${index}`]])),
    more: offset + PAGE < totals.found,
    ...(cloud === null ? {} : { lastChange: read.lastChange }),
  };
}

/**
 * A press of a button of the anoSkill find_entries. `press` is { anopod,
 * tool, settings, savedBy, key, body, left }: the caller, the tool, the
 * settings of the button's row, whose entries the press works on (null
 * for everybody's), the tool's key, the press's body, and the press's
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
 * says whether entries are left after this page.
 *
 * In an anoCloudTool each entry of the page also has { savedBy,
 * changedBy, changedAt, change }: the usernames of who saved it and of
 * who changed it last, the moment of that change, both null for an entry
 * that nobody has changed, and the number of its last change, which a
 * change and a delete of it have to name. And the answer has
 * `lastChange`, the number of the last change of an entry that the caller
 * can see: a wallet that is told a higher one later knows that this list
 * is out of date. All of it is of the one moment at which the list was
 * made.
 *
 * The refusals, in the order of the checks:
 *
 *   400 invalid filter         no object, or a box whose name has not the
 *                              form of one or whose value is no text
 *   400 invalid offset         no whole number from 0 on
 *   400 invalid kinds          no list of fields of the tool that the
 *                              caller may see, each once
 *   400 invalid filter: <box>  the tool's fields allow no box of that
 *                              name, or its text does not fit it
 *   404 tool not found         the tool was deleted while the press was
 *                              on its way, or the caller was taken out of
 *                              the anoCloudTool
 *   409 tool changed           a change of the anoCloudTool was kept while
 *                              the press was on its way
 *   409 wrong tool key         an entry of the tool does not open with
 *                              the key
 *   503 anotools unavailable   the press's time was over while another
 *                              press was making the tool's readable copy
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
 * A sum is exact: PostgreSQL adds the amounts as decimal numbers, never
 * as floating ones. The page, the count and the sums are of one moment.
 *
 * The filter is held against the tool's fields before a readable copy is
 * made for the press. Then the list is read through the fields that the
 * copy was made through, which are others when a change of an ordinary
 * anoTool was kept in that moment. In an anoCloudTool the press is refused
 * then (openCopy). When the copy was deleted before the list was read from
 * it, which such a change does too, it is made once more.
 */
export async function findEntriesOf({ anopod, tool, settings, savedBy, key, body, left }) {
  const { filter, offset, kinds } = body;
  const person = { anopod, cloud: tool.cloud, savedBy };
  // The copy holds every field of the tool: what follows knows the ones that the caller may see.
  const seen = (copy) => ({ ...copy, fields: fieldsFor(copy.fields, tool.cloud) });
  if (!isObject(filter) || !Object.entries(filter).every(([name, text]) => BOX.test(name) && typeof text === 'string')) return refuse(400, 'invalid filter');
  const bySentence = Object.hasOwn(filter, SENTENCE) && filter[SENTENCE].trim() !== '';
  if (!bySentence) {
    const names = new Set(tool.fields.map((field) => field.name));
    if (!Number.isSafeInteger(offset) || offset < 0) return refuse(400, 'invalid offset');
    if (!Array.isArray(kinds) || !kinds.every((name) => typeof name === 'string' && names.has(name)) || new Set(kinds).size !== kinds.length) return refuse(400, 'invalid kinds');
  }
  const { refusal } = conditionsFor(tool, filter, bySentence, person);
  if (refusal) return refusal;
  if (bySentence) return searchBySentence({ anopod, tool, savedBy, key, body, sentence: filter[SENTENCE].trim(), conditionsFor: (copy) => conditionsFor(seen(copy), filter, true, person), left });

  for (;;) {
    const opened = await openCopy({ tool, anopod, key, left });
    if (opened.refusal) return opened.refusal;
    const list = await listFrom(seen(opened.copy), settings, { filter, offset, kinds }, person);
    if (list !== null) return list.refusal ?? ok(200, list);
  }
}
