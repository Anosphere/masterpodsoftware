import { withTransaction } from '../db/transaction.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { lockRefusal, valuesTooLong } from './anocloudtools.access.js';
import { countChange } from './anocloudtools.queries.js';
import { deleteReadable, endEntries, lockEntries, lockToWrite, updateContents, useCopy } from './anotools.queries.js';
import { changeInCopy, whenFree } from './anotools.readable.js';
import { isFull, toolIsFull } from './anotools.save.js';
import { WRONG_KEY, checkValues, openContent, sealContent, valuesIn } from './anotools.values.js';

/**
 * "Change or delete entries", the anoSkill change_entries: new values
 * for some fields of the ticked entries of a list, or the entries
 * deleted. Which of the two a button does stands in its row: `delete`.
 */

/** How many entries one press changes or deletes at the most. */
const ENTRIES_MAX = 100;

/** The ids of a press's entries as Buffers: 1 to ENTRIES_MAX ids, each once; null for anything else. */
function decodeIds(sent) {
  if (!Array.isArray(sent) || sent.length < 1 || sent.length > ENTRIES_MAX) return null;
  const ids = sent.map(decodeId);
  return ids.includes(null) || new Set(ids.map(toHex)).size !== ids.length ? null : ids;
}

/**
 * What a press in an anoCloudTool says of the entries as its wallet was
 * shown them: a Map from an entry's id, as hex, to the number of its last
 * change; or null when `sent` is no list of one whole number from 0 on
 * for each of `entryIds`, in their order.
 */
function shownNumbers(entryIds, sent) {
  if (!Array.isArray(sent) || sent.length !== entryIds.length || !sent.every((number) => Number.isSafeInteger(number) && number >= 0)) return null;
  return new Map(entryIds.map((entryId, index) => [toHex(entryId), sent[index]]));
}

/**
 * A press of a button of the anoSkill change_entries. `press` is { anopod,
 * tool, settings, savedBy, key, body, left }: the caller, the tool, the
 * settings of the button's row, whose entries the press works on (null
 * for everybody's), the tool's key, the press's body and its clock. Of the
 * body this anoSkill takes { entryIds, values }, and in an anoCloudTool
 * also { shown, changeId }:
 *
 *   entryIds  the ids of the entries: 1 to 100, each once
 *   values    for a change, the values of the form's boxes that the
 *             member filled in, by the field's name. A field that the
 *             press does not name keeps its value, so a press gives a
 *             field another value and never empties one. A row that
 *             deletes takes no values.
 *   shown     in an anoCloudTool: for each entry, in the order of the
 *             ids, the number of its last change as the wallet was shown
 *             it. When an entry has another number now, somebody has
 *             changed it since, and nothing is written
 *   changeId  for a change in an anoCloudTool: 32 random bytes that the
 *             wallet makes for this change. A change whose answer was
 *             lost and that is sent again finds its own id on the
 *             entries, and is answered as done
 *
 * A row whose `delete` is true: 200 { deleted }, how many entries were
 * deleted. A delete gives each entry its end at this moment: from then
 * on the entry has ended, and no read of the tool finds it. Its row and
 * the file of its photo are deleted by the timer (anotools.timer.js),
 * within about a minute. An id that names no entry of this tool, or an
 * entry that has ended already, is passed over, so a delete that is
 * sent a second time answers 0. So is an entry that the press does not
 * work on, because somebody else saved it.
 *
 * Any other row: 200 { changed }, how many entries were changed. Each
 * entry is read and opened, the new values are put in the place of the
 * old ones, and it is encrypted again and written, all in one
 * transaction: when one of the ids names no entry of this tool that has
 * not ended, or one entry does not open or would be too long, or the
 * tool would be full, nothing is changed. The moment of an entry's save
 * and its end stay as they are, and so do its photo and the photo's
 * facts, which lie beside the values in what the entry says: no press
 * puts another photo into an entry. A value of a field that the caller
 * may not see stays too.
 *
 * In an anoCloudTool a change gets a number (countChange), and so does
 * a delete that deleted something, and the answer also has `change`,
 * that number, and `before`, the number of the last change before it
 * that the caller can see. A change writes its number, its id, the
 * caller and the moment into each entry's row, and the wallet names it
 * with its next change of these entries. A change of nothing but fields
 * that are the owner's alone gets none and leaves those four as they
 * are: the others are not told that there was a change of which they
 * can see nothing.
 *
 * Both hold the tool's row while they write, as a save does, so none of
 * them comes into the middle of the making of the tool's readable copy
 * (anotools.readable.js). When the tool has one, the same transaction
 * writes the change into it, or takes the deleted entries out of it.
 *
 * The refusals, in the order of the checks:
 *
 *   400 invalid entryIds
 *   400 invalid shown           in an anoCloudTool
 *   400 invalid changeId        for a change in an anoCloudTool
 *   400 invalid values          no object, or a name that is no field
 *                               that the caller may see
 *   400 invalid value: <field>  a value that is not of its field's kind
 *   400 nothing to change       no value at all
 *   400 entry too long          the new values alone are over 8,000
 *                               bytes as JSON
 *   404 tool not found          the tool was deleted while the press was
 *                               on its way, or the caller was taken out
 *                               of the anoCloudTool
 *   409 tool changed            a change of the anoCloudTool was kept
 *                               while the press was on its way
 *   404 entry not found         for a change: one of the ids names no
 *                               entry of this tool that has not ended, or
 *                               one that the press does not work on
 *   409 entry changed           in an anoCloudTool: somebody has changed
 *                               one of the entries since the wallet was
 *                               shown it
 *   409 wrong tool key          an entry does not open with the key
 *   400 entry too long          an entry's values would be over 8,000
 *                               bytes with the new ones in them, which
 *                               can be told only when the entry is
 *                               opened
 *   409 tool is full            the entries would be longer than they
 *                               were, and the tool's entries then more
 *                               than ANOTOOLS_MEGABYTES_PER_TOOL
 *                               megabytes (isFull, anotools.save.js);
 *                               with `megabytes`, that number
 *   503 anotools unavailable    in an anoCloudTool: other presses held the
 *                               tool's row until this one's time was over
 *                               (whenFree)
 */
export async function changeEntries({ anopod, tool, settings, savedBy, key, body, left }) {
  const entryIds = decodeIds(body.entryIds);
  if (entryIds === null) return refuse(400, 'invalid entryIds');
  const { cloud } = tool;
  const shown = cloud === null ? null : shownNumbers(entryIds, body.shown);
  if (cloud !== null && shown === null) return refuse(400, 'invalid shown');
  const changedSince = (rows) => rows.some((row) => row.changeNumber !== shown.get(toHex(row.entryId)));

  if (settings.delete === true) {
    const write = async (client) => {
      const stopped = lockRefusal(await lockToWrite(client, tool, anopod.anopodId));
      if (stopped !== null) return stopped;
      let ids = entryIds;
      let numbers = {};
      if (cloud !== null) {
        const rows = await lockEntries(client, tool.toolId, entryIds, savedBy);
        if (changedSince(rows)) return refuse(409, 'entry changed');
        if (rows.length === 0) return ok(200, { deleted: 0 });
        ids = rows.map((row) => row.entryId);
        numbers = await countChange(client, tool.toolId, 'entries', rows.map((row) => row.anopodId), anopod.anopodId);
      }
      const deleted = await endEntries(client, tool.toolId, ids);
      if ((await useCopy(tool.toolId, { db: client })) !== null) await deleteReadable(client, tool.toolId, ids);
      return ok(200, { deleted, ...numbers });
    };
    return whenFree(() => withTransaction(write), left);
  }

  const changeId = cloud === null ? null : decodeId(body.changeId);
  if (cloud !== null && changeId === null) return refuse(400, 'invalid changeId');
  const checked = checkValues(tool.fields, body.values);
  if (checked.reason !== undefined) return refuse(400, checked.reason);
  const { values } = checked;
  if (Object.keys(values).length === 0) return refuse(400, 'nothing to change');
  if (valuesTooLong(values, tool)) return refuse(400, 'entry too long');
  // Of such a change of the owner's nobody else can see anything.
  const unseen = cloud !== null && tool.fields.every((field) => field.who === 'owner' || !Object.hasOwn(values, field.name));

  const write = async (client) => {
    const stopped = lockRefusal(await lockToWrite(client, tool, anopod.anopodId));
    if (stopped !== null) return stopped;
    const rows = await lockEntries(client, tool.toolId, entryIds, savedBy);
    if (rows.length !== entryIds.length) return refuse(404, 'entry not found');
    if (cloud !== null) {
      // All entries of one change get its id together, so one that has it says that this change is done.
      const done = rows.find((row) => row.changeId !== null && row.changeId.equals(changeId));
      if (done !== undefined) return ok(200, { changed: rows.length, change: done.changeNumber });
      if (changedSince(rows)) return refuse(409, 'entry changed');
    }
    // Every entry is opened and held against the bounds before the first is written.
    const contents = [];
    const entries = [];
    let longer = 0;
    for (const row of rows) {
      const said = openContent(key, tool.toolId, row.entryId, row.content);
      if (said === null) return refuse(409, WRONG_KEY);
      const changed = { ...said, values: { ...valuesIn(said), ...values } };
      if (valuesTooLong(changed.values, tool)) return refuse(400, 'entry too long');
      const content = sealContent(key, tool.toolId, row.entryId, changed);
      contents.push(content);
      entries.push({ entryId: row.entryId, said: changed });
      longer += content.length - row.content.length;
    }
    if (longer > 0 && (await isFull(tool.toolId, longer, client))) return toolIsFull();
    const numbers = cloud === null || unseen ? null : await countChange(client, tool.toolId, 'entries', rows.map((row) => row.anopodId), anopod.anopodId);
    await updateContents(client, rows.map((row) => row.entryId), contents, numbers === null ? null : { number: numbers.change, changeId, anopodId: anopod.anopodId });
    await changeInCopy(client, tool.toolId, entries);
    return ok(200, { changed: rows.length, ...numbers });
  };
  return whenFree(() => withTransaction(write), left);
}
