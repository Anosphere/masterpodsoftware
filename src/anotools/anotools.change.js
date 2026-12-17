import { withTransaction } from '../db/transaction.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { deleteReadable, endEntries, lockEntries, lockTool, updateContents, useCopy } from './anotools.queries.js';
import { changeInCopy } from './anotools.readable.js';
import { isFull, toolIsFull } from './anotools.save.js';
import { WRONG_KEY, checkValues, openContent, sealContent, tooLong, valuesIn } from './anotools.values.js';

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
 * A press of a button of the anoSkill change_entries. `press` is { tool,
 * settings, key, body }: the tool, the settings of the button's row,
 * the tool's key, and the press's body, of which this anoSkill takes
 * { entryIds, values }:
 *
 *   entryIds  the ids of the entries: 1 to 100, each once
 *   values    for a change, the values of the form's boxes that the
 *             member filled in, by the field's name. A field that the
 *             press does not name keeps its value, so a press gives a
 *             field another value and never empties one. A row that
 *             deletes takes no values.
 *
 * A row whose `delete` is true: 200 { deleted }, how many entries were
 * deleted. A delete gives each entry its end at this moment: from then
 * on the entry has ended, and no read of the tool finds it. Its row and
 * the file of its photo are deleted by the timer (anotools.timer.js),
 * within about a minute. An id that names no entry of this tool, or an
 * entry that has ended already, is passed over, so a delete that is
 * sent a second time answers 0.
 *
 * Any other row: 200 { changed }, how many entries were changed. Each
 * entry is read and opened, the new values are put in the place of the
 * old ones, and it is encrypted again and written, all in one
 * transaction: when one of the ids names no entry of this tool that has
 * not ended, or one entry does not open or would be too long, or the
 * tool would be full, nothing is changed. The moment of an entry's save
 * and its end stay as they are, and so do its photo and the photo's
 * facts, which lie beside the values in what the entry says: no press
 * puts another photo into an entry.
 *
 * Both hold the tool's row while they write, as a save does, so none of
 * them comes into the middle of the making of the tool's readable copy
 * (anotools.readable.js). When the tool has one, the same transaction
 * writes the change into it, or takes the deleted entries out of it.
 *
 * The refusals, in the order of the checks:
 *
 *   400 invalid entryIds
 *   400 invalid values          no object, or a name that is no field
 *   400 invalid value: <field>  a value that is not of its field's kind
 *   400 nothing to change       no value at all
 *   400 entry too long          the new values alone are over 8,000
 *                               bytes as JSON
 *   404 entry not found         one of the ids names no entry of this
 *                               tool that has not ended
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
 */
export async function changeEntries({ tool, settings, key, body }) {
  const entryIds = decodeIds(body.entryIds);
  if (entryIds === null) return refuse(400, 'invalid entryIds');
  if (settings.delete === true) {
    return withTransaction(async (client) => {
      await lockTool(client, tool.toolId);
      const deleted = await endEntries(client, tool.toolId, entryIds);
      if ((await useCopy(tool.toolId, client)) !== null) await deleteReadable(client, tool.toolId, entryIds);
      return ok(200, { deleted });
    });
  }

  const checked = checkValues(tool.fields, body.values);
  if (checked.reason !== undefined) return refuse(400, checked.reason);
  const { values } = checked;
  if (Object.keys(values).length === 0) return refuse(400, 'nothing to change');
  if (tooLong(values)) return refuse(400, 'entry too long');

  return withTransaction(async (client) => {
    await lockTool(client, tool.toolId);
    const rows = await lockEntries(client, tool.toolId, entryIds);
    if (rows.length !== entryIds.length) return refuse(404, 'entry not found');
    // Every entry is opened and held against the bounds before the first is written.
    const contents = [];
    const entries = [];
    let longer = 0;
    for (const row of rows) {
      const said = openContent(key, tool.toolId, row.entryId, row.content);
      if (said === null) return refuse(409, WRONG_KEY);
      const changed = { ...said, values: { ...valuesIn(said), ...values } };
      if (tooLong(changed.values)) return refuse(400, 'entry too long');
      const content = sealContent(key, tool.toolId, row.entryId, changed);
      contents.push(content);
      entries.push({ entryId: row.entryId, said: changed });
      longer += content.length - row.content.length;
    }
    if (longer > 0 && (await isFull(tool.toolId, longer, client))) return toolIsFull();
    await updateContents(client, rows.map((row) => row.entryId), contents);
    await changeInCopy(client, tool.toolId, entries);
    return ok(200, { changed: rows.length });
  });
}
