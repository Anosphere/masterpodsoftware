import { decryptWithToolKey, encryptWithToolKey } from '../crypto/tool-key.js';
import { isObject } from '../util/is-object.js';

/**
 * The values of an entry of an anoTool: the five kinds of value that a
 * field can hold, and a sixth in an anoCloudTool, the form in which
 * each travels and is kept, its bounds, and how an entry's values lie
 * in its row.
 *
 * A tool's fields are a part of the tool, each { name, label, kind,
 * choices }, and in an anoCloudTool also `who`, which says whether
 * everybody or the owner alone sees the field: a request gets the tool
 * with the fields that its caller may see (anocloudtools.access.js).
 * They are set when the tool is made, and they change only through the
 * tool maker: a draft's at every hand-over of Joy's that changes it,
 * and a kept tool's when its member keeps a change of the tool
 * (anotools.drafts.js). An entry holds a value for some of them, by the
 * field's name, in these forms:
 *
 *   text    a text of 1 to 2,000 characters, with at most 30 marks in a
 *           row
 *   number  the digits as they were typed, as a text: a minus or none,
 *           1 to 12 digits, and after a point 1 to 6 more. It is never
 *           made a floating number: PostgreSQL adds up a list's as
 *           decimal numbers, and a document's are added as whole
 *           millionths.
 *   day     YYYY-MM-DD, a day that the calendar has
 *   choice  a text, one of the field's choices
 *   tags    a list of 1 to 10 tags, each once. A tag is a text of 1 to 40
 *           characters with no space around it, no line break and no
 *           control character, as a keeper's tag is, and with at most 30
 *           marks in a row.
 *   person  a username, such as the wallet puts into the list of the
 *           people in an anoCloudTool: 3 to 32 small letters, digits or
 *           underscores. A field of an ordinary anoTool is never of this
 *           kind. Whether such a person is in the tool is not asked: an
 *           entry keeps its value when the person leaves.
 *
 * A mark is a character of Unicode's category M: an accent, a tone
 * mark, a vowel sign that is written onto a letter. Ordinary writing
 * puts a few on a letter. Two texts of one letter with hundreds of
 * marks on it take thousands of times as long to compare as two
 * ordinary texts, and PostgreSQL compares texts when it puts a tool's
 * list in order (anotools.find.js). So a text and a tag that hold more
 * than 30 marks in a row are not saved: 30 is the bound that the Unicode
 * standard itself names for a text that can be read as a stream.
 *
 * An entry is read through the tool's fields as they are when it is
 * read (valueOf, handedOut). So after a kept change, the value of a
 * field that the tool no longer has stays inside the entry and is
 * handed out no longer, and it is handed out again when a later change
 * brings the field back. Of a field that a change gave another kind,
 * only the values that also have the form of the new kind are handed
 * out: a number in a field that became a text, a text that is one of
 * the choices of a field that became a choice.
 *
 * All values of one entry together are at most 8,000 bytes as JSON. In
 * an anoCloudTool what everybody sees is held against that number by
 * itself, and what the owner alone sees by itself (valuesTooLong of
 * anocloudtools.access.js). The bounds stand here and are no settings:
 * another number would change what a tool is.
 *
 * In an entry's row the values are one JSON text, { "values": { ... } },
 * encrypted with the tool's key (src/crypto/tool-key.js) in the column
 * content.
 */

/** A text has at most this many characters. */
export const TEXT_MAX_CHARS = 2000;

/** All values of one entry together have at most this many bytes, as JSON. */
const ENTRY_MAX_BYTES = 8000;

/** An entry has at most this many tags in one field, each of at most this many characters. */
const TAGS_MAX = 10;
const TAG_MAX_CHARS = 40;

/** A number on the wire: a minus or none, 1 to 12 digits, and after a point 1 to 6 more. */
const NUMBER = /^-?[0-9]{1,12}(\.[0-9]{1,6})?$/;

/** A day on the wire, before the calendar is asked. */
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** A username on the wire, in the form that the anoSphere gives one (USERNAME_PATTERN of src/anopods/anopods.service.js, which imports too much for this file). */
const USERNAME = /^[a-z0-9_]{3,32}$/;

/** A control character or a line break of any kind: no tag holds one. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** More marks in a row than a saved text or tag may hold: 31 characters of Unicode's category M, one after the other. */
const TOO_MANY_MARKS = /\p{M}{31}/u;

/** The name of the column that holds an entry's values, as it is bound into their encryption. */
const CONTENT = 'content';

/** What a press is answered when an entry of the tool does not open with the key that the press carried. */
export const WRONG_KEY = 'wrong tool key';

/** True for a text of 1 to `maxChars` characters. */
export function isText(value, maxChars) {
  return typeof value === 'string' && value.length >= 1 && value.length <= maxChars * 2 && value.isWellFormed() && Array.from(value).length <= maxChars;
}

/** True for a number in its form on the wire. */
export function isNumber(value) {
  return typeof value === 'string' && NUMBER.test(value);
}

/** True for YYYY-MM-DD that the calendar has, of the years 0001 to 9999. */
export function isDay(value) {
  if (typeof value !== 'string' || !DAY.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** True for a tag: 1 to TAG_MAX_CHARS characters, with no space around it, no line break and no control character. */
export function isTag(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= TAG_MAX_CHARS * 2 && value.isWellFormed() && !CONTROL.test(value) && value === value.trim() && Array.from(value).length <= TAG_MAX_CHARS;
}

/** True for a username in its form on the wire. */
export function isUsername(value) {
  return typeof value === 'string' && USERNAME.test(value);
}

/**
 * True when `value` is a value of the field's kind, within the kind's
 * bounds. A press that saves or changes an entry is held against this.
 * The bound on marks in a row is held here and not in isText and isTag,
 * which a filter box's text is held to as well: a filter reads a text
 * as it was typed.
 */
function fits(field, value) {
  switch (field.kind) {
    case 'text':
      return isText(value, TEXT_MAX_CHARS) && !TOO_MANY_MARKS.test(value);
    case 'number':
      return isNumber(value);
    case 'day':
      return isDay(value);
    case 'choice':
      return typeof value === 'string' && field.choices.includes(value);
    case 'tags':
      return Array.isArray(value) && value.length >= 1 && value.length <= TAGS_MAX && value.every((tag) => isTag(tag) && !TOO_MANY_MARKS.test(tag)) && new Set(value).size === value.length;
    case 'person':
      return isUsername(value);
    default:
      return false;
  }
}

/**
 * The values that a press carries, held against the tool's fields:
 * { values }, the values by the field's name in the order of the tool's
 * fields, or { reason }, the words of the refusal. `invalid values` when
 * what came is no object or names something that is no field of the
 * tool; `invalid value: <field>` for the first field whose value is not
 * of its kind, so the reason names a field of the tool and nothing that
 * was typed.
 */
export function checkValues(fields, sent) {
  if (!isObject(sent)) return { reason: 'invalid values' };
  const names = new Set(fields.map((field) => field.name));
  if (!Object.keys(sent).every((name) => names.has(name))) return { reason: 'invalid values' };
  const values = {};
  for (const field of fields) {
    if (!Object.hasOwn(sent, field.name)) continue;
    if (!fits(field, sent[field.name])) return { reason: `invalid value: ${field.name}` };
    values[field.name] = sent[field.name];
  }
  return { values };
}

/** True when these values are more than an entry may hold: over ENTRY_MAX_BYTES bytes as JSON. */
export function tooLong(values) {
  return Buffer.byteLength(JSON.stringify(values), 'utf8') > ENTRY_MAX_BYTES;
}

/**
 * The value that an entry's `values` hold for `field`, when it has the
 * form of the field's kind; undefined when the entry has none, or holds
 * something of another form under that name. The tool's readable copy,
 * from which PostgreSQL filters, puts in order, adds up and counts, is
 * written through here (readableOf of anotools.readable.js), so that an
 * entry's value is never taken for what it is not.
 */
export function valueOf(field, values) {
  if (!Object.hasOwn(values, field.name)) return undefined;
  const value = values[field.name];
  switch (field.kind) {
    case 'text':
      return typeof value === 'string' && value !== '' ? value : undefined;
    case 'number':
      return isNumber(value) ? value : undefined;
    case 'day':
      return typeof value === 'string' && DAY.test(value) ? value : undefined;
    case 'choice':
      return typeof value === 'string' && field.choices.includes(value) ? value : undefined;
    case 'tags':
      return Array.isArray(value) && value.length > 0 && value.every((tag) => typeof tag === 'string') ? value : undefined;
    case 'person':
      return isUsername(value) ? value : undefined;
    default:
      return undefined;
  }
}

/** An entry's values as they are handed out: for each field of the tool, in the fields' order, the value that the entry holds for it. */
export function handedOut(fields, values) {
  const out = {};
  for (const field of fields) {
    const value = valueOf(field, values);
    if (value !== undefined) out[field.name] = value;
  }
  return out;
}

/** A number's value in whole millionths, as a BigInt. `text` is a number in its form on the wire. */
export function millionths(text) {
  const negative = text.startsWith('-');
  const [whole, decimals = ''] = (negative ? text.slice(1) : text).split('.');
  const amount = BigInt(whole) * 1_000_000n + BigInt(decimals.padEnd(6, '0'));
  return negative ? -amount : amount;
}

/** How many digits a number has after its point. */
export function decimalsOf(text) {
  const point = text.indexOf('.');
  return point === -1 ? 0 : text.length - point - 1;
}

/** Whole millionths as a number in its form on the wire, with `decimals` digits after the point, which must hold every digit that is not zero. */
export function numberText(amount, decimals) {
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(7, '0');
  const whole = digits.slice(0, -6);
  return `${negative ? '-' : ''}${whole}${decimals === 0 ? '' : `.${digits.slice(-6, digits.length - 6 + decimals)}`}`;
}

/** A text as two texts are compared when capital and small letters count as the same: in small letters, in the form NFC. */
export function fold(text) {
  return text.toLowerCase().normalize('NFC');
}

/** What an entry says, `said`, an object with the key `values`, as the bytes of its row's content: its JSON text, encrypted with the tool's key. */
export function sealContent(key, toolId, entryId, said) {
  return encryptWithToolKey(key, CONTENT, toolId, entryId, Buffer.from(JSON.stringify(said), 'utf8'));
}

/**
 * The opposite of sealContent: what the entry says, an object, or null
 * when the content does not open with this key for this tool and this
 * entry.
 */
export function openContent(key, toolId, entryId, content) {
  const plain = decryptWithToolKey(key, CONTENT, toolId, entryId, content);
  return plain === null ? null : JSON.parse(plain.toString('utf8'));
}

/** The values in what an entry says: an object, empty when it says none. */
export function valuesIn(said) {
  return isObject(said) && isObject(said.values) ? said.values : {};
}
