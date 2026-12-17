import { setTimeout as sleep } from 'node:timers/promises';
import { sha256 } from '../crypto/hash.js';
// The keepers' own clock of a request, used as it is.
import { startClock } from '../keepers/keepers.service.js';
import { randomId } from '../util/ids.js';
import { refuse } from '../util/result.js';
import { TOOL_CHANGED, TOOL_GONE } from './anocloudtools.access.js';
import { outOfTime, photoIn } from './anotools.photos.js';
import { RowHeld, changeReadable, deleteCopy, inTransaction, insertCopy, lockFields, lockMaking, passOver, useCopy, writeReadable } from './anotools.queries.js';
import { WRONG_KEY, fold, openContent, valueOf, valuesIn } from './anotools.values.js';

/**
 * The readable copy of a tool's entries, from which PostgreSQL makes the
 * tool's lists.
 *
 * What an entry says is ciphertext in its row, so PostgreSQL can
 * neither filter nor sort nor add up there. So the first list of a tool
 * that has no readable copy opens all entries of the tool with the key
 * that its press carried and writes them, readable, into the table
 * anotool_readable_entries (openCopy). PostgreSQL makes that list and
 * every list after it from the copy (anotools.find.js), and it picks
 * from the copy the photos that a search by a sentence looks through
 * (anotools.search.js). So one piece of code makes the lists: this
 * server puts none together itself.
 *
 * The copy changes with the tool. A save, a change and a delete of an
 * entry write to the entry's own row and to the copy in one transaction
 * (copyFor, addToCopy, changeInCopy, and deleteReadable of
 * anotools.queries.js), so no list shows an entry as it was. An entry
 * lies in the copy as the tool's fields read it, so whatever changes the
 * tool deletes its copy: a hand-over of the tool maker that changes a
 * draft, and a kept change (anotools.drafts.js). So does the delete of
 * the tool.
 *
 * An anoCloudTool has one copy, which serves everybody in it. It holds
 * every field, also one that is the owner's alone, and who saved each
 * entry: what one person is handed of it is picked at each list, with the
 * fields that they may see (fieldsFor of anocloudtools.access.js) and,
 * for a button that works on one's own entries, those alone.
 *
 * The copy stands until the tool was not used for five minutes. A list,
 * a save, a change and a delete count as a use, and the timer deletes
 * what was not used (anotools.timer.js). No backup holds the two tables,
 * on the other database servers they are empty, and a crash of
 * PostgreSQL empties them too: the next list then makes the copy anew.
 * What the leading server's disk can hold of them is told in
 * db/schema.sql.
 *
 * One press makes a copy, and the presses that ask for a list of the
 * same tool meanwhile wait for it. The one that makes it holds the
 * tool's row, so a save, a change or a delete comes before it or after
 * it, and is in the copy either way. The ones that wait hold no
 * connection to the database: they look again after a while. In an
 * anoCloudTool the saves, the changes and the deletes wait so too
 * (whenFree).
 *
 * A copy is made with the tool's key, and the key's SHA-256 stands
 * beside it. A list, a save and a change that bring another key are
 * refused, as a list is when an entry does not open: the copy itself
 * would answer without any key. A delete opens nothing and is taken with
 * any key, also where there is no copy.
 */

/** How many entries are read, opened and written into a copy at a time. This server answers others between two such pieces of work. */
const ROWS_AT_A_TIME = 500;

/** How long a press waits before it looks again whether another press has made the tool's copy, or has let the tool's row go, in milliseconds: at first, and at the most. */
const FIRST_WAIT_MS = 10;
const LONGEST_WAIT_MS = 100;

/** How long a write waits for the row of an anoCloudTool at the most, when its request has no clock of its own, in milliseconds. */
const WRITE_WAIT_MS = 25_000;

/** The making of a copy that takes longer than this, in milliseconds, leaves one line in the log, with the number of entries and the time. With it a tool that has grown slow is seen before its member complains. */
const SLOW_MS = 2_000;

/** The character that PostgreSQL's text cannot hold: the one with the number 0. No keyboard types it, and the copy leaves it out. */
const NUL = String.fromCharCode(0);

/**
 * How many characters of a text an order goes by: its first 100. Two
 * long texts that begin alike are compared to the place where they
 * differ, so 10,000 texts of 2,000 letters with one beginning take
 * seconds to put in order whole. It stands here and is no setting:
 * another number would change the order of a tool's lists.
 */
export const ORDER_CHARS = 100;

/** The ten Thai digits, from 0 to 9. */
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const ANY_THAI_DIGIT = new RegExp(`[${THAI_DIGITS}]`, 'g');

/** Thrown inside the transaction that makes a copy when an entry of the tool does not open with the press's key, so that nothing of the copy stays. */
class WrongKey extends Error {}

/** A text as the copy holds it: without the character that PostgreSQL's text cannot hold. */
function held(text) {
  return text.replaceAll(NUL, '');
}

/** A text as the copy's column `folded` holds it: in the form in which two texts are compared when capital and small letters count as the same. The text of a filter box is brought into this form too. */
export function foldHeld(text) {
  return fold(held(text));
}

/**
 * The text that a list is put in order by, from a text or from tags with
 * commas between them, as a list shows them: its first ORDER_CHARS
 * characters, counted as characters and not as the places of a
 * JavaScript text, with Thai digits as the digits 0 to 9. The language
 * rules by which PostgreSQL compares two texts read a number inside a
 * text by its value, but two numbers in Thai digits that begin alike
 * they compare digit by digit, and would put 100 before 12.
 */
function ordered(text) {
  let start = text;
  if (text.length > ORDER_CHARS) {
    let at = 0;
    for (let n = 0; n < ORDER_CHARS && at < text.length; n += 1) at += text.codePointAt(at) > 0xffff ? 2 : 1;
    start = text.slice(0, at);
  }
  return start.replace(ANY_THAI_DIGIT, (digit) => String(THAI_DIGITS.indexOf(digit)));
}

/**
 * What the readable copy holds of one entry: { takenAt, says, folded,
 * sorted }. `fields` are the tool's fields, and `said` is what the entry
 * says, opened with the tool's key. `says` holds the entry's values by
 * the names of the fields, the ones that a list hands out (valueOf of
 * anotools.values.js). `folded` holds its texts and tags in the form of
 * foldHeld, where that is another one. `sorted` holds what a list is put
 * in order by (ordered): of tags, and of a text where it is more than
 * the beginning of the text itself. `takenAt` is the day and time of its
 * photo, null for an entry without one.
 */
function readableOf(fields, said) {
  const values = valuesIn(said);
  const says = {};
  const folded = {};
  const sorted = {};
  for (const field of fields) {
    const value = valueOf(field, values);
    if (value === undefined) continue;
    if (field.kind === 'text') {
      const small = foldHeld(value);
      says[field.name] = held(value);
      if (small !== says[field.name]) folded[field.name] = small;
      const start = ordered(says[field.name]);
      if (!says[field.name].startsWith(start)) sorted[field.name] = start;
    } else if (field.kind === 'tags') {
      const small = value.map(foldHeld);
      says[field.name] = value.map(held);
      if (small.some((tag, index) => tag !== says[field.name][index])) folded[field.name] = small;
      sorted[field.name] = ordered(says[field.name].join(', '));
    } else says[field.name] = value;
  }
  const photo = photoIn(said);
  return { takenAt: photo !== null && typeof photo.takenAt === 'string' ? photo.takenAt : null, says, folded, sorted };
}

/**
 * Makes the readable copy of a tool that has none, in one transaction
 * that holds the tool's row: {} when the copy stands, also when another
 * press made it a moment before; { busy: true } when another press is
 * making it; or { refusal }: 404 tool not found when the tool is not
 * there, 409 wrong tool key when one of its entries does not open with
 * the key. At the tool's row it waits for the saves that came before it.
 * It has no limit of its own on its time: when the press that began it
 * has been given up meanwhile, the copy stands for the next one. One that
 * took more than SLOW_MS, the wait for the tool's row not counted, leaves
 * one line in the log.
 */
async function makeCopy(toolId, key, keySha256) {
  try {
    return await inTransaction(async (client) => {
      if (!(await lockMaking(client, toolId))) return { busy: true };
      const fields = await lockFields(client, toolId);
      if (fields === null) return { refusal: refuse(404, TOOL_GONE) };
      if ((await useCopy(toolId, { db: client })) !== null) return {};
      // Readable entries that stand without their copy's row, which only a delete by hand leaves, would stop the copy's own.
      await deleteCopy(client, toolId);
      const begun = performance.now();
      let made = 0;
      const next = await passOver(client, toolId, ROWS_AT_A_TIME);
      for (;;) {
        const rows = await next();
        const entries = rows.map((row) => {
          const said = openContent(key, toolId, row.entryId, row.content);
          if (said === null) throw new WrongKey();
          return { entryId: row.entryId, ...readableOf(fields, said) };
        });
        if (entries.length > 0) await writeReadable(client, toolId, entries);
        made += entries.length;
        if (rows.length < ROWS_AT_A_TIME) break;
      }
      await insertCopy(client, { toolId, copyId: randomId(), keySha256 });
      const took = Math.round(performance.now() - begun);
      if (took > SLOW_MS) console.log(`anotools: a readable copy took ${took} ms to make, with ${made} entries`);
      return {};
    });
  } catch (err) {
    if (err instanceof WrongKey) return { refusal: refuse(409, WRONG_KEY) };
    throw err;
  }
}

/**
 * The tool's readable copy for a press that asks for a list, made now
 * when the tool has none. `press` is { tool, anopod, key, left }: the
 * tool as the press found it, the caller, the tool's key and the press's
 * clock. Returns { copy }, the copy as useCopy() of anotools.queries.js
 * returns it, with the fields that its entries were read through; or
 * { refusal }:
 *
 *   404 tool not found         the tool was deleted while the press was
 *                              on its way, or the caller was taken out of
 *                              the anoCloudTool
 *   409 tool changed           a change of the anoCloudTool was kept while
 *                              the press was on its way. The press knows
 *                              the settings of before, such as whose
 *                              entries its button shows, and the copy
 *                              holds the fields of after: together they
 *                              could show what neither form of the tool
 *                              does
 *   409 wrong tool key         an entry of the tool does not open with
 *                              the key, or the copy that stands was made
 *                              with another key
 *   503 anotools unavailable   the press's time was over while it waited
 *                              for a copy that another press makes
 */
export async function openCopy({ tool, anopod, key, left }) {
  const keySha256 = sha256(key);
  for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, LONGEST_WAIT_MS)) {
    const copy = await useCopy(tool.toolId, { anopodId: anopod.anopodId });
    if (copy !== null) {
      if (tool.cloud !== null && !copy.inTool) return { refusal: refuse(404, TOOL_GONE) };
      if (tool.cloud !== null && copy.toolChanges !== tool.cloud.toolChanges) return { refusal: refuse(409, TOOL_CHANGED) };
      return copy.keySha256.equals(keySha256) ? { copy } : { refusal: refuse(409, WRONG_KEY) };
    }
    const made = await makeCopy(tool.toolId, key, keySha256);
    if (made.refusal) return { refusal: made.refusal };
    if (!made.busy) continue;
    const waitMs = left(wait);
    if (waitMs === 0) return { refusal: outOfTime('a list') };
    await sleep(waitMs);
  }
}

/**
 * Runs a press's write, `run`, which locks the tool's row with
 * lockToWrite(), and returns what it returns. In an ordinary anoTool that
 * is all: one member writes there, and waits at the row.
 *
 * In an anoCloudTool many people can write at the same moment, and the
 * making of the tool's copy can hold the row for seconds. If each of them
 * waited at the row, each would hold one of this server's few connections
 * to the database meanwhile, and every other member's request would wait
 * for one too. So lockToWrite() does not wait there. When the row is held,
 * the write's transaction ends and gives its connection back, and `run` is
 * run anew after a while. `left` is the request's clock: when the time is
 * over, the answer is 503 anotools unavailable, after which a wallet sends
 * a save again by itself. Each waits a length of its own, so that people
 * who came at the same moment do not come back at the same moment.
 */
export async function whenFree(run, left = startClock(WRITE_WAIT_MS)) {
  for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, LONGEST_WAIT_MS)) {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof RowHeld)) throw err;
    }
    const waitMs = left(wait * (0.5 + Math.random()));
    if (waitMs === 0) return outOfTime('a write');
    await sleep(waitMs);
  }
}

/**
 * The tool's readable copy for a press that saves an entry, on the
 * client of its transaction, which holds the tool's row: { copy }, null
 * when the tool has none, because a save makes none; or { refusal }, 409
 * wrong tool key, when the copy was made with another key than the
 * press's: an entry that is encrypted with it would open with no key
 * that the tool's other entries open with.
 */
export async function copyFor(client, toolId, key) {
  const copy = await useCopy(toolId, { db: client });
  return copy !== null && !copy.keySha256.equals(sha256(key)) ? { refusal: refuse(409, WRONG_KEY) } : { copy };
}

/** Writes a new entry of the tool into `copy`, its readable copy, on `client`, after the entry's own row was written: the entry's id, and what it says. */
export async function addToCopy(client, copy, entryId, said) {
  await writeReadable(client, copy.toolId, [{ entryId, ...readableOf(copy.fields, said) }]);
}

/** Writes new values of entries of the tool into its readable copy on `client`, when it has one, after the entries' own rows were written: `entries` are { entryId, said }, what each entry says now. */
export async function changeInCopy(client, toolId, entries) {
  const copy = await useCopy(toolId, { db: client });
  if (copy !== null) await changeReadable(client, toolId, entries.map(({ entryId, said }) => ({ entryId, ...readableOf(copy.fields, said) })));
}
