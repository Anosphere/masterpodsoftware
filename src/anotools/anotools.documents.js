import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { HANDED_KEY_BYTES, openWithHandedKey } from '../crypto/handed-key.js';
import { DOCUMENT_LABEL, TOOL_KEY_BYTES, decryptWithToolKey, encryptWithToolKey } from '../crypto/tool-key.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
// The keepers' own pieces, used as they are: the list of a photo's three
// sizes, of which the 720-pixel picture is the second, and the clock of
// a request.
import { SIZES, startClock } from '../keepers/keepers.service.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { readRange } from './anotools.buckets.js';
import { BUILD_MS, DOCUMENTS_OFF, PICTURE_NAME, buildDocument, documentsAreOn, isLayoutName } from './anotools.layouts.js';
import { BUSINESS, BUSY, OFF, ONE_READ_MS, UNAVAILABLE, outOfTime, photoAad, photosAreOn } from './anotools.photos.js';
import {
  countDocuments,
  countLiveEntries,
  deleteDocument,
  deleteTyped,
  findDocument,
  findDocumentHolder,
  findEntries,
  findEntryFiles,
  findLayout,
  findToolForPress,
  insertDocument,
  listDocuments,
  listPictures,
  lockTool,
} from './anotools.queries.js';
import { WRONG_KEY, decimalsOf, handedOut, millionths, numberText, openContent, valueOf, valuesIn } from './anotools.values.js';

/**
 * The documents of the anoTools: the two anoSkills make_document and
 * list_documents, and the three routes of one document, which read it,
 * hand out its Word file and delete it.
 *
 * A document is what a button of the anoSkill make_document saves at
 * one press: a title of 1 to 200 characters, the texts of at most 20
 * boxes of the button's form, of at most 20,000 characters together,
 * the ids of at most 100 entries of the tool, in the order in which they
 * stood in the list, and its own copy of its layout (anotools.layouts.js).
 * No file is saved. A tool holds ANOTOOLS_DOCUMENTS_PER_TOOL documents
 * at the most.
 *
 * A document's row, in anotool_documents, has two encrypted columns,
 * both under the tool's key (src/crypto/tool-key.js, with the label of a
 * document): the title, and the content, which is one JSON text. So
 * every press and every request that reads or writes a document carries
 * the tool's key, and this server opens a document only while such a
 * request runs. Readable beside the two columns are the document's id,
 * its tool and its pod, the moment of the save and the moment at which
 * it ends: one year after the save in a tool that keeps one year, and
 * never in a tool with no end; a change of how long the tool keeps
 * things moves it (moveEnds in anotools.queries.js).
 *
 * The row of the button that made a document says what the finished
 * document does, in its key `stays`:
 *
 *   it stays as it was made   it is always shown with its own copy of
 *                             the layout and with the values that its
 *                             entries had when it was made, which the
 *                             content holds. An entry that was deleted
 *                             or has ended since keeps its values in the
 *                             document, and the place of its photo is
 *                             empty.
 *   it follows later changes  it is shown with the tool's layout of
 *                             that name as it is now, and with its own
 *                             copy when the tool has none of that name
 *                             any more; and with its entries as they are
 *                             now. An entry that was deleted or has
 *                             ended is left out.
 *
 * A photo is never copied into a document: the file of a photo belongs
 * to its entry and is deleted with it.
 *
 * The pod's wallet shows a document by filling its layout itself. For
 * the Word file, this server does what the wallet cannot hand to another
 * machine: it opens the document, reads the 720-pixel size of each of
 * its photos, and of the tool's own pictures that the wallet names,
 * from the tools' bucket at Cloudflare, opens each in its memory with a
 * key that the wallet hands over (src/crypto/handed-key.js), writes
 * every value, day and sum as the wallet shows them, and sends the
 * layout, the texts and the pictures to the AI server, whose builder
 * makes the file. Nothing of that is kept here or there: a Word file is
 * built anew at every download, and the keys' bytes are written over
 * with zeros when the request is answered.
 *
 * Nothing of a document goes into the log: no title, no text, no value
 * and no name of a file.
 */

/** A document's bounds. They stand here and are no settings: another number would change what a tool is. */
const BOXES_MAX = 20;
const TEXT_MAX_CHARS = 20_000;
const TITLE_MAX_CHARS = 200;
const ENTRIES_MAX = 100;

/** How many documents one answer of a list holds. */
const PAGE = 30;

/** A tool has at most this many pictures of its own, so a download names at most this many. */
const PICTURES_MAX = 5;

/** The 720-pixel pictures of one download are at most this many bytes together, by the lengths in their rows: 24 megabytes. With them as base64, a document is inside what the AI server takes. */
const PICTURES_MAX_BYTES = 24_000_000;

/** How long a download may take, in milliseconds: the doormen in front of this server wait 30 seconds for its answer, so a download gets 25, as a press does. */
const DOWNLOAD_MS = 25_000;

/** The name of a box of a form: the form that a question holds a box's name to. */
const BOX = /^[a-z][a-z0-9_]{0,23}$/;

/** The names of a document's two encrypted columns, as they are bound into their encryption. */
const TITLE = 'title';
const CONTENT = 'content';

/** The 720-pixel picture among the sizes of a photo: the one size that goes into a Word file. */
const MEDIUM = SIZES[1];

/** What is answered when another tool holds a document with the id that the press carried. */
const ID_TAKEN = 'document id taken';

/** The wallet's two languages, each with the tag by which the wallet writes a date in it. */
const LANGUAGE_TAGS = Object.freeze({ en: 'en-US', th: 'th-TH-u-ca-gregory' });

/** A character that the name of a file cannot hold: a slash of either kind, a colon, a star, a question mark, a double quote, an angle bracket, a bar, or a control character. */
const NOT_IN_A_FILE_NAME = /[\\/:*?"<>|\p{Cc}]/gu;

/** A text of a document as the bytes of one of its row's two columns: encrypted with the tool's key, under the label of a document. */
function seal(key, column, toolId, documentId, text) {
  return encryptWithToolKey(key, column, toolId, documentId, Buffer.from(text, 'utf8'), DOCUMENT_LABEL);
}

/** The opposite of seal: the text, or null when the column does not open with this key for this tool and this document. */
function unseal(key, column, toolId, documentId, sealed) {
  const plain = decryptWithToolKey(key, column, toolId, documentId, sealed, DOCUMENT_LABEL);
  return plain === null ? null : plain.toString('utf8');
}

/** The boxes that a press carries, `sent`: the object as it came, each box's text under its box's name; or null when what came is no object of texts under boxes' names, or holds more than BOXES_MAX of them. */
function readBoxes(sent) {
  if (!isObject(sent)) return null;
  const names = Object.keys(sent);
  if (names.length > BOXES_MAX || !names.every((name) => BOX.test(name) && typeof sent[name] === 'string' && sent[name].isWellFormed())) return null;
  return Object.fromEntries(names.map((name) => [name, sent[name]]));
}

/** How many characters the boxes' texts have together, counted as characters and not as JavaScript's places. */
function charsOf(boxes) {
  let chars = 0;
  // A text of n characters has n to 2n places: only a text that could pass the bound is counted exactly.
  for (const text of Object.values(boxes)) chars += text.length <= TEXT_MAX_CHARS * 2 ? Array.from(text).length : text.length;
  return chars;
}

/** A document's title out of its boxes: the text of the box `title` with the spaces around it taken off; or null when the boxes have no such box, it holds nothing but spaces, or its text has more than TITLE_MAX_CHARS characters. */
function titleOf(boxes) {
  if (!Object.hasOwn(boxes, TITLE)) return null;
  const title = boxes[TITLE].trim();
  return title === '' || title.length > TITLE_MAX_CHARS * 2 || Array.from(title).length > TITLE_MAX_CHARS ? null : title;
}

/** The ids of a document's entries as Buffers: 0 to ENTRIES_MAX ids, each once; null for anything else. */
function decodeEntryIds(sent) {
  if (!Array.isArray(sent) || sent.length > ENTRIES_MAX) return null;
  const ids = sent.map(decodeId);
  return ids.includes(null) || new Set(ids.map(toHex)).size !== ids.length ? null : ids;
}

/**
 * A press of a button of the anoSkill make_document. `press` is
 * { anopod, tool, settings, key, body }: the caller, the tool, the
 * settings of the button's row, the tool's key, and the press's body.
 * Of the row's settings a document takes:
 *
 *   layout      the name of the layout that the button's documents are
 *               made with, or null when the member picks one
 *   stays       true: a finished document stays as it was made. False:
 *               it follows later changes of its layout and its entries
 *   list        the list whose ticked entries go into the document
 *   form, keeps_form
 *               the button's form, and whether it stays as it is after
 *               the press
 *
 * Of the body it takes { documentId, boxes, entryIds, layout }:
 *
 *   documentId  32 random bytes that the wallet makes for this document
 *   boxes       the text of the boxes of the row's form, each under its
 *               box's name: at most 20 boxes, among them `title`, and at
 *               most 20,000 characters together
 *   entryIds    the ids of the ticked entries of the row's list, in the
 *               list's order: at most 100, each once; an empty list for
 *               a document without entries
 *   layout      the name that the member picked in the form's list of
 *               layouts; absent or null when the form holds none
 *
 * 201 { documentId, savedAt } when the document is saved; 200
 * { documentId, savedAt } when this tool has a document with that id
 * already, which is how a press that was sent a second time is
 * answered: the document is made once. The refusals, in the order of the
 * checks:
 *
 *   400 invalid documentId
 *   400 invalid boxes         no object of texts under boxes' names, or
 *                             more than 20 boxes
 *   400 invalid title         no box `title`, one that holds nothing, or
 *                             a title of more than 200 characters
 *   400 document too long     the boxes' texts have more than 20,000
 *                             characters together
 *   400 invalid entryIds      no list of ids, more than 100, or an entry
 *                             twice
 *   400 invalid layout        the picked name is no layout's name
 *   404 tool not found        the tool was deleted while the press was
 *                             on its way
 *   409 document id taken     another tool has a document with that id
 *   409 too many documents    the tool has ANOTOOLS_DOCUMENTS_PER_TOOL
 *                             documents that have not ended
 *   404 layout not found      the tool has no layout of the name that
 *                             came, or of the row's name
 *   404 entry not found       one of the ids names no entry of this tool
 *                             that has not ended
 *   409 wrong tool key        for a row whose documents stay as they
 *                             were made: an entry does not open with the
 *                             key
 *
 * The document is written in one transaction, with the tool's row
 * locked: whether the tool is still there, the id and the count are
 * looked at under that lock, so the bound holds for presses that are
 * sent at the same moment, and no document is written into a tool that
 * is gone. The layout is the one that the member picked, or else the
 * one that the row names, and the document gets its own copy of it. For
 * a row whose documents stay as they were made, each entry is opened
 * with the tool's key, and its values and the moment of its save go
 * into the document. In the same transaction, for a row that does not
 * keep its form, the typed words of the row's form and of the row's
 * list are deleted (anotools.typed.js), so that they cannot come back
 * after the document is made.
 *
 * A document of a tool that keeps one year gets its end one year after
 * the save; a document of a tool with no end gets none.
 */
export async function makeDocument({ anopod, tool, settings, key, body }) {
  const documentId = decodeId(body.documentId);
  if (documentId === null) return refuse(400, 'invalid documentId');
  const boxes = readBoxes(body.boxes);
  if (boxes === null) return refuse(400, 'invalid boxes');
  const title = titleOf(boxes);
  if (title === null) return refuse(400, 'invalid title');
  if (charsOf(boxes) > TEXT_MAX_CHARS) return refuse(400, 'document too long');
  const entryIds = decodeEntryIds(body.entryIds);
  if (entryIds === null) return refuse(400, 'invalid entryIds');
  const picked = body.layout === undefined || body.layout === null ? null : body.layout;
  if (picked !== null && !isLayoutName(picked)) return refuse(400, 'invalid layout');
  const layoutName = picked ?? (isLayoutName(settings.layout) ? settings.layout : null);
  const stays = settings.stays === true;

  try {
    return await withTransaction(async (client) => {
      if (!(await lockTool(client, tool.toolId))) return refuse(404, 'tool not found');
      // A document with this id: this tool's own is the same press sent again, another tool's is a refusal.
      const holder = await findDocumentHolder(documentId, client);
      if (holder !== null) return holder.toolId.equals(tool.toolId) ? ok(200, { documentId: toHex(documentId), savedAt: holder.savedAt.toISOString() }) : refuse(409, ID_TAKEN);
      if ((await countDocuments(tool.toolId, client)) >= env.anotools.documentsPerTool) return refuse(409, 'too many documents');
      const layout = layoutName === null ? null : await findLayout(tool.toolId, layoutName, client);
      if (layout === null) return refuse(404, 'layout not found');

      // The entries. A document that stays as it was made takes their values and the moments of their saves along.
      const said = { boxes, list: typeof settings.list === 'string' ? settings.list : null, entryIds: entryIds.map(toHex), layout, stays };
      if (stays) {
        const rowById = new Map((await findEntries(tool.toolId, entryIds, client)).map((row) => [toHex(row.entryId), row]));
        if (rowById.size !== entryIds.length) return refuse(404, 'entry not found');
        said.entries = [];
        for (const entryId of entryIds) {
          const row = rowById.get(toHex(entryId));
          const entry = openContent(key, tool.toolId, entryId, row.content);
          if (entry === null) return refuse(409, WRONG_KEY);
          said.entries.push({ values: valuesIn(entry), savedAt: row.savedAt.toISOString() });
        }
      } else if ((await countLiveEntries(tool.toolId, entryIds, client)) !== entryIds.length) return refuse(404, 'entry not found');

      const savedAt = await insertDocument(client, {
        documentId,
        toolId: tool.toolId,
        anopodId: anopod.anopodId,
        title: seal(key, TITLE, tool.toolId, documentId, title),
        content: seal(key, CONTENT, tool.toolId, documentId, JSON.stringify(said)),
        endsAfterOneYear: tool.keeps === 'one_year',
      });
      if (settings.keeps_form !== true) {
        if (typeof settings.form === 'string') await deleteTyped(tool.toolId, 'form', settings.form, client);
        if (typeof settings.list === 'string') await deleteTyped(tool.toolId, 'list', settings.list, client);
      }
      return ok(201, { documentId: toHex(documentId), savedAt: savedAt.toISOString() });
    });
  } catch (err) {
    // Documents of one tool are written one after the other, so an id
    // that turns up between the look and the write was written by
    // another tool.
    if (isUniqueViolation(err)) return refuse(409, ID_TAKEN);
    throw err;
  }
}

/**
 * A press of a button of the anoSkill list_documents. `press` is { tool,
 * key, body }: the tool, the tool's key, and the press's body, of which
 * this anoSkill takes { offset }: where the page begins among the tool's
 * documents, 0 for the newest 30, 30 for the next, and so on.
 *
 * 200 { documents, more }: the tool's documents that have not ended, the
 * newest first, 30 at the most, each { documentId, title, savedAt }, the
 * title opened with the tool's key; and whether documents are left after
 * this page. The refusals, in the order of the checks: 400 invalid
 * offset for no whole number from 0 on; 409 wrong tool key when a title
 * does not open with the key.
 */
export async function listDocumentsOf({ tool, key, body }) {
  const { offset } = body;
  if (!Number.isSafeInteger(offset) || offset < 0) return refuse(400, 'invalid offset');
  const rows = await listDocuments(tool.toolId, offset, PAGE + 1);
  const documents = [];
  for (const row of rows.slice(0, PAGE)) {
    const title = unseal(key, TITLE, tool.toolId, row.documentId, row.title);
    if (title === null) return refuse(409, WRONG_KEY);
    documents.push({ documentId: toHex(row.documentId), title, savedAt: row.savedAt.toISOString() });
  }
  return ok(200, { documents, more: rows.length > PAGE });
}

/** What a document says, out of the JSON text of its content: the object, or null when the text is not in the form in which makeDocument writes one. */
function saidOf(text) {
  let said;
  try {
    said = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(said) || !isObject(said.boxes) || !Object.values(said.boxes).every((one) => typeof one === 'string')) return null;
  if ((said.list !== null && typeof said.list !== 'string') || typeof said.stays !== 'boolean') return null;
  if (!Array.isArray(said.entryIds) || said.entryIds.length > ENTRIES_MAX || said.entryIds.map(decodeId).includes(null)) return null;
  if (!isObject(said.layout) || !['name', 'html', 'css'].every((part) => typeof said.layout[part] === 'string')) return null;
  if (said.stays && !(Array.isArray(said.entries) && said.entries.length === said.entryIds.length && said.entries.every((one) => isObject(one) && isObject(one.values) && typeof one.savedAt === 'string'))) return null;
  return said;
}

/** The sum of each field of the kind number over these entries, each { values }: { <the field's name>: <the sum> }, a number as text with as many digits after the point as the entry with the most. Amounts are added as whole millionths, never as floating numbers, so the sum is the one that PostgreSQL makes for a list of the same entries. */
function sumsOf(fields, entries) {
  const sums = {};
  for (const field of fields) {
    if (field.kind !== 'number') continue;
    let total = 0n;
    let decimals = 0;
    for (const entry of entries) {
      const value = valueOf(field, entry.values);
      if (value === undefined) continue;
      total += millionths(value);
      decimals = Math.max(decimals, decimalsOf(value));
    }
    sums[field.name] = numberText(total, decimals);
  }
  return sums;
}

/**
 * Reads one document of the tool and opens it with the tool's key:
 * { document }, or { refusal }.
 *
 * `document` is { title, savedAt, endsAt, stays, boxes, list, layout,
 * entries, sums }: the title; the moments of the save and of the end, as
 * Dates, the end null for a document that has none; whether it stays as
 * it was made; the boxes' texts; the name of its list, or null; the
 * layout that it is shown with, { name, html, css }; its entries in the
 * document's order, each { entryId, savedAt, values, file }, with the
 * id as a Buffer, the moment of the entry's save as text, the entry's
 * values by the names of the tool's fields, and where its photo lies,
 * { fileName, sizeBytes }, or null for an entry that has no photo or is
 * no longer there; and the sum of each number field of the tool over
 * those entries.
 *
 * Which layout, which values and which entries those are follows the
 * document's own setting, as the head of this file says.
 *
 * The refusals: 404 document not found when the id names no document of
 * this tool that has not ended; 409 wrong tool key when the document or
 * one of its entries does not open with the key; 503 anotools
 * unavailable, after one line in the log, when what the document says
 * is not in its form.
 */
async function readDocument(tool, documentId, key) {
  const row = await findDocument(tool.toolId, documentId);
  if (row === null) return { refusal: refuse(404, 'document not found') };
  const title = unseal(key, TITLE, tool.toolId, documentId, row.title);
  const text = title === null ? null : unseal(key, CONTENT, tool.toolId, documentId, row.content);
  if (text === null) return { refusal: refuse(409, WRONG_KEY) };
  const said = saidOf(text);
  if (said === null) {
    console.log('anotools: a document does not say its content in its form');
    return { refusal: refuse(503, UNAVAILABLE) };
  }

  const entryIds = said.entryIds.map(decodeId);
  // Where the photos lie: of the document's entries that have not ended and have one.
  const fileById = new Map((await findEntryFiles(tool.toolId, entryIds)).map((file) => [toHex(file.entryId), { fileName: file.fileName, sizeBytes: file.sizeBytes }]));
  const entries = [];
  let { layout } = said;
  if (said.stays) {
    for (const [index, entryId] of entryIds.entries()) {
      entries.push({ entryId, savedAt: said.entries[index].savedAt, values: handedOut(tool.fields, said.entries[index].values), file: fileById.get(toHex(entryId)) ?? null });
    }
  } else {
    layout = (await findLayout(tool.toolId, said.layout.name)) ?? said.layout;
    const rowById = new Map((await findEntries(tool.toolId, entryIds)).map((one) => [toHex(one.entryId), one]));
    for (const entryId of entryIds) {
      const entry = rowById.get(toHex(entryId));
      if (entry === undefined) continue;
      const opened = openContent(key, tool.toolId, entryId, entry.content);
      if (opened === null) return { refusal: refuse(409, WRONG_KEY) };
      entries.push({ entryId, savedAt: entry.savedAt.toISOString(), values: handedOut(tool.fields, valuesIn(opened)), file: fileById.get(toHex(entryId)) ?? null });
    }
  }
  return {
    document: {
      title,
      savedAt: row.savedAt,
      endsAt: row.endsAt,
      stays: said.stays,
      boxes: said.boxes,
      list: said.list,
      layout: { name: layout.name, html: layout.html, css: layout.css },
      entries,
      sums: sumsOf(tool.fields, entries),
    },
  };
}

/**
 * POST /get-anotool-document (setup). Body { toolId, documentId,
 * toolKey }: a tool of the caller's own, a document of that tool, and
 * the tool's key, 32 bytes as 64 hex characters.
 *
 * 200 { documentId, title, savedAt, endsAt, stays, boxes, list, layout,
 * entries, sums, count }: everything that the wallet fills the
 * document's layout with.
 *
 *   title            the document's title
 *   savedAt, endsAt  the moments of the save and of the end; `endsAt`
 *                    is null for a document that has no end
 *   stays            whether the document stays as it was made
 *   boxes            the boxes' texts, each under its box's name
 *   list             the name of the list whose entries the document
 *                    holds, or null
 *   layout           { name, html, css }
 *   entries          the entries in the document's order, each
 *                    { entryId, savedAt, values, photo }, `photo`
 *                    saying whether the entry has a photo
 *   sums             for every field of the kind number, its sum over
 *                    those entries, a number as text
 *   count            how many entries those are
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 400 invalid documentId; 400 invalid toolKey; 404
 * tool not found; and those of readDocument: 404 document not found,
 * 409 wrong tool key. The key's bytes are written over with zeros when
 * the request is answered.
 */
export async function getDocument(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const documentId = decodeId(body.documentId);
  if (documentId === null) return refuse(400, 'invalid documentId');
  const key = decodeBytes(body.toolKey, [TOOL_KEY_BYTES]);
  if (key === null) return refuse(400, 'invalid toolKey');
  try {
    const tool = await findToolForPress(anopod.anopodId, toolId);
    if (tool === null) return refuse(404, 'tool not found');
    const read = await readDocument(tool, documentId, key);
    if (read.refusal) return read.refusal;
    const { document } = read;
    return ok(200, {
      documentId: toHex(documentId),
      title: document.title,
      savedAt: document.savedAt.toISOString(),
      endsAt: document.endsAt === null ? null : document.endsAt.toISOString(),
      stays: document.stays,
      boxes: document.boxes,
      list: document.list,
      layout: document.layout,
      entries: document.entries.map((entry) => ({ entryId: toHex(entry.entryId), savedAt: entry.savedAt, values: entry.values, photo: entry.file !== null })),
      sums: document.sums,
      count: document.entries.length,
    });
  } finally {
    key.fill(0);
  }
}

/**
 * A whole number, or a number as a text with a point for its decimals,
 * with a comma between the thousands of its digits before the point:
 * "2,340", "4,200.50". Any other text stays as it is. It is the wallet's
 * own rule for a number in a list, as the three functions below are its
 * rules for a day, for the day of a save and for a value.
 */
function grouped(number) {
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(String(number));
  return match === null ? String(number) : `${match[1]}${match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${match[3] ?? ''}`;
}

/** A day, YYYY-MM-DD, as the wallet writes every date, in the language whose tag is given: "Apr 13, 2026". A day has no time zone. A text that is no day stays as it is. */
function dayShown(day, tag) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

/** The day on which an entry was saved, by the phone's time zone, as the wallet writes every date. */
function savedDayShown(savedAt, tag, timeZone) {
  const date = new Date(savedAt);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone }).format(date);
}

/** An entry's values as a document shows them, each as one text under its field's name: a text and a choice as they were saved, a number with its digits grouped, a day as the wallet writes every date, tags with a comma and a space between them. A field that the entry has no value for is not there. */
function valuesShown(fields, values, tag) {
  const shown = {};
  for (const field of fields) {
    const value = valueOf(field, values);
    if (value === undefined) continue;
    shown[field.name] = field.kind === 'tags' ? value.join(', ') : field.kind === 'number' ? grouped(value) : field.kind === 'day' ? dayShown(value, tag) : value;
  }
  return shown;
}

/** True for the name of a time zone that this server's own calendar knows, such as Asia/Bangkok. */
function isTimeZone(value) {
  if (typeof value !== 'string' || value === '' || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * The keys that a download carries for the photos of the document's
 * entries, out of `sent`: a Map from an entry's id, as hex, to the key
 * of the 720-pixel size of its photo, 32 bytes; or null when what came
 * is no list of at most ENTRIES_MAX { entryId, key }, each entry once.
 * Every key that was decoded is put into `handed`, so that the caller
 * can write zeros over it.
 */
function readPhotoKeys(sent, handed) {
  if (!Array.isArray(sent) || sent.length > ENTRIES_MAX) return null;
  const keys = new Map();
  for (const one of sent) {
    if (!isObject(one)) return null;
    const entryId = decodeId(one.entryId);
    const key = decodeBytes(one.key, [HANDED_KEY_BYTES]);
    if (key !== null) handed.push(key);
    if (entryId === null || key === null || keys.has(toHex(entryId))) return null;
    keys.set(toHex(entryId), key);
  }
  return keys;
}

/** As readPhotoKeys, for the tool's own pictures that the document's layout names: a Map from a picture's name to the key of its 720-pixel size; or null when what came is no list of at most PICTURES_MAX { name, key }, each name once. */
function readPictureKeys(sent, handed) {
  if (!Array.isArray(sent) || sent.length > PICTURES_MAX) return null;
  const keys = new Map();
  for (const one of sent) {
    if (!isObject(one)) return null;
    const key = decodeBytes(one.key, [HANDED_KEY_BYTES]);
    if (key !== null) handed.push(key);
    if (typeof one.name !== 'string' || !PICTURE_NAME.test(one.name) || key === null || keys.has(one.name)) return null;
    keys.set(one.name, key);
  }
  return keys;
}

/**
 * POST /download-anotool-document (setup). Body { toolId, documentId,
 * toolKey, photoKeys, pictureKeys, timeZone, language }:
 *
 *   toolId, documentId  a tool of the caller's own, and a document of it
 *   toolKey             the tool's key, 32 bytes as 64 hex characters
 *   photoKeys           for each entry of the document that has a
 *                       photo: { entryId, key }, the entry's id and the
 *                       key of the 720-pixel size of its photo, 32 bytes
 *                       as 64 hex characters, which the wallet works out
 *                       from the head of that size
 *                       (/get-anotool-photo-heads)
 *   pictureKeys         for each picture of the tool's own that the
 *                       document's layout names: { name, key }, the
 *                       picture's name and the key of its 720-pixel size
 *                       (/get-anotool-pictures)
 *   timeZone            the phone's time zone, by its name, such as
 *                       Asia/Bangkok: the day of an entry's save is the
 *                       phone's day
 *   language            the wallet's language, en or th: a day and a
 *                       number are written as the wallet writes them
 *
 * 200 { fileName, docx }: the Word file's name, which is the document's
 * title and `.docx`, with a hyphen in the place of every character that
 * a file's name cannot hold; and the file as base64.
 *
 * The steps: the document, its layout and its entries are read and
 * opened (readDocument); the lengths of the 720-pixel sizes that are
 * about to be read, which stand in the entries' and the pictures' rows,
 * are added up; those sizes are read from the tools' bucket at
 * Cloudflare, each by its place in its file, all at the same moment, and
 * each is opened in memory with its key; every value, day and sum is
 * written as the wallet shows it; and the layout, the texts and the
 * opened pictures go to the AI server, whose builder makes the file
 * (buildDocument in anotools.layouts.js). A key that names an entry
 * which is not in the document or has no photo, or a picture that the
 * tool does not have, is not used. This server keeps no file.
 *
 * The refusals, in the order of the checks:
 *
 *   403 not for a business pod
 *   503 documents are off     this server has no address for the AI
 *                             server
 *   400 invalid toolId | documentId | toolKey
 *   400 invalid photoKeys     no list of at most 100 { entryId, key },
 *                             each entry once
 *   400 invalid pictureKeys   no list of at most 5 { name, key }, each
 *                             name once
 *   400 invalid timeZone      no name of a time zone that this server
 *                             knows
 *   400 invalid language      neither en nor th
 *   404 tool not found
 *   404 document not found | 409 wrong tool key
 *                             as readDocument has them
 *   503 photos are off        the document has a photo or a picture to
 *                             read, and a tool's photos are off
 *   400 invalid photoKeys     a photo of the document came without its
 *                             key
 *   409 photos too large      the 720-pixel sizes are more than 24
 *                             megabytes together
 *   503 anotools unavailable  a read from Cloudflare failed, or
 *                             Cloudflare does not have a file; the AI
 *                             server gave no answer that can be used, in
 *                             time; the builder ended the build; or the
 *                             request's 25 seconds were over
 *   409 wrong photo key       a photo or a picture does not open with
 *                             the key that came for it
 *   503 anotools busy         the builder's line is full
 *
 * The bytes of the tool's key and of every handed key are written over
 * with zeros when the request is answered.
 */
export async function downloadDocument(anopod, body) {
  const left = startClock(DOWNLOAD_MS);
  if (anopod.business) return refuse(403, BUSINESS);
  if (!documentsAreOn()) return refuse(503, DOCUMENTS_OFF);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const documentId = decodeId(body.documentId);
  if (documentId === null) return refuse(400, 'invalid documentId');
  const key = decodeBytes(body.toolKey, [TOOL_KEY_BYTES]);
  if (key === null) return refuse(400, 'invalid toolKey');
  const handed = [];
  try {
    const photoKeys = readPhotoKeys(body.photoKeys, handed);
    if (photoKeys === null) return refuse(400, 'invalid photoKeys');
    const pictureKeys = readPictureKeys(body.pictureKeys, handed);
    if (pictureKeys === null) return refuse(400, 'invalid pictureKeys');
    if (!isTimeZone(body.timeZone)) return refuse(400, 'invalid timeZone');
    const tag = Object.hasOwn(LANGUAGE_TAGS, body.language) ? LANGUAGE_TAGS[body.language] : null;
    if (tag === null) return refuse(400, 'invalid language');
    const tool = await findToolForPress(anopod.anopodId, toolId);
    if (tool === null) return refuse(404, 'tool not found');
    const read = await readDocument(tool, documentId, key);
    if (read.refusal) return read.refusal;
    const { document } = read;

    // What is read from Cloudflare: the 720-pixel size of each photo of
    // the document, and of each picture of the tool's own that the
    // wallet named.
    const photos = document.entries.filter((entry) => entry.file !== null);
    const pictures = pictureKeys.size === 0 ? [] : (await listPictures(tool.toolId)).filter((picture) => pictureKeys.has(picture.name));
    const wanted = [
      ...photos.map((entry) => ({ id: entry.entryId, fileName: entry.file.fileName, sizeBytes: entry.file.sizeBytes, key: photoKeys.get(toHex(entry.entryId)) })),
      ...pictures.map((picture) => ({ id: picture.pictureId, fileName: picture.fileName, sizeBytes: picture.sizeBytes, key: pictureKeys.get(picture.name) })),
    ];
    if (wanted.length > 0 && !photosAreOn()) return refuse(503, OFF);
    if (wanted.some((one) => one.key === undefined)) return refuse(400, 'invalid photoKeys');
    if (wanted.reduce((sum, one) => sum + one.sizeBytes[MEDIUM.number - 1], 0) > PICTURES_MAX_BYTES) return refuse(409, 'photos too large');

    // The reads, all at the same moment, each by the size's place in its file: after the small picture.
    const opened = [];
    if (wanted.length > 0) {
      const readMs = left(ONE_READ_MS);
      if (readMs === 0) return outOfTime("the read of the document's pictures");
      const sizes = await Promise.all(wanted.map((one) => readRange(one.fileName, one.sizeBytes[0], one.sizeBytes[MEDIUM.number - 1], readMs)));
      if (sizes.some((size) => size.bytes === undefined)) return refuse(503, UNAVAILABLE);
      for (const [index, one] of wanted.entries()) {
        const picture = openWithHandedKey(sizes[index].bytes, one.key, photoAad(one.id, MEDIUM.number));
        if (picture === null) return refuse(409, 'wrong photo key');
        opened.push(picture.toString('base64'));
      }
    }

    // The document as the builder takes it: every value, day and sum as the text that the document shows.
    const photoOf = new Map(photos.map((entry, index) => [entry, opened[index]]));
    const request = {
      html: document.layout.html,
      css: document.layout.css,
      boxes: document.boxes,
      list: document.list,
      entries: document.entries.map((entry) => ({ values: valuesShown(tool.fields, entry.values, tag), day: savedDayShown(entry.savedAt, tag, body.timeZone), photo: photoOf.get(entry) ?? null })),
      sums: Object.fromEntries(Object.entries(document.sums).map(([name, sum]) => [name, grouped(sum)])),
      count: grouped(document.entries.length),
      pictures: Object.fromEntries(pictures.map((picture, index) => [picture.name, opened[photos.length + index]])),
    };
    const buildMs = left(BUILD_MS);
    if (buildMs === 0) return outOfTime('the build of the Word file');
    const built = await buildDocument(request, buildMs);
    if (built.busy) return refuse(503, BUSY);
    if (built.failed) return refuse(503, UNAVAILABLE);
    return ok(200, { fileName: `${document.title.replace(NOT_IN_A_FILE_NAME, '-')}.docx`, docx: built.docx });
  } finally {
    key.fill(0);
    for (const one of handed) one.fill(0);
  }
}

/**
 * POST /delete-anotool-document (setup). Body { toolId, documentId }: a
 * tool of the caller's own, and a document of that tool. 200
 * { documentId } when the document's row is deleted. The document's
 * entries and their photos stay. The request carries no tool's key:
 * nothing of the document is opened.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 400 invalid documentId; 404 tool not found; 404
 * document not found for an id that names no document of this tool that
 * has not ended.
 */
export async function removeDocument(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const documentId = decodeId(body.documentId);
  if (documentId === null) return refuse(400, 'invalid documentId');
  if ((await findToolForPress(anopod.anopodId, toolId)) === null) return refuse(404, 'tool not found');
  if (!(await deleteDocument(toolId, documentId))) return refuse(404, 'document not found');
  return ok(200, { documentId: toHex(documentId) });
}
