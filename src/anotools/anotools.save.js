import { env } from '../config/env.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { countEntries, findEntryHolder, insertEntry, lockTool } from './anotools.queries.js';
import { checkValues, sealContent, tooLong } from './anotools.values.js';

/**
 * "Save an entry", the anoSkill save_entry: the values of a form's boxes
 * become one row of anotool_entries, encrypted with the tool's key.
 */

/** What a save is answered when another tool holds an entry with the id that the press carried. */
const ID_TAKEN = 'entry id taken';

/**
 * A press of a button of the anoSkill save_entry. `press` is { anopod,
 * tool, key, body }: the caller, the tool, the tool's key, and the
 * press's body, of which this anoSkill takes { entryId, values }:
 *
 *   entryId  32 random bytes that the wallet makes for this entry
 *   values   the values of the form's boxes that the member filled in,
 *            by the field's name, each in the form of its kind
 *            (anotools.values.js)
 *
 * 201 { entryId, savedAt } when the entry is saved; 200 { entryId,
 * savedAt } when this tool has an entry with that id already, which is
 * how a save that was sent a second time is answered: the entry is
 * saved once, and the values of the second press are not looked at
 * again. The refusals, in the order of the checks:
 *
 *   400 invalid entryId
 *   400 invalid values          no object, or a name that is no field
 *   400 invalid value: <field>  a value that is not of its field's kind
 *   400 nothing to save         no value at all
 *   400 entry too long          the values are over 8,000 bytes as JSON
 *   409 entry id taken          another tool has an entry with that id
 *   409 tool is full            the tool has ANOTOOLS_ENTRIES_PER_TOOL
 *                               entries
 *
 * The id and the count are looked at inside the transaction that writes
 * the row, with the tool's row locked: two saves of one tool come one
 * after the other at this lock, so the bound holds for saves that are
 * sent at the same moment too. An entry of a tool that keeps one year
 * gets its end one year after the save; an entry of a tool with no end
 * gets none.
 */
export async function saveEntry({ anopod, tool, key, body }) {
  const entryId = decodeId(body.entryId);
  if (entryId === null) return refuse(400, 'invalid entryId');
  const checked = checkValues(tool.fields, body.values);
  if (checked.reason !== undefined) return refuse(400, checked.reason);
  const { values } = checked;
  if (Object.keys(values).length === 0) return refuse(400, 'nothing to save');
  if (tooLong(values)) return refuse(400, 'entry too long');

  try {
    return await withTransaction(async (client) => {
      await lockTool(client, tool.toolId);
      const holder = await findEntryHolder(entryId, client);
      if (holder !== null) {
        return holder.toolId.equals(tool.toolId) ? ok(200, { entryId: toHex(entryId), savedAt: holder.savedAt.toISOString() }) : refuse(409, ID_TAKEN);
      }
      if ((await countEntries(tool.toolId, client)) >= env.anotools.entriesPerTool) return refuse(409, 'tool is full');
      const savedAt = await insertEntry(client, {
        entryId,
        toolId: tool.toolId,
        anopodId: anopod.anopodId,
        content: sealContent(key, tool.toolId, entryId, { values }),
        endsAfterOneYear: tool.keeps === 'one_year',
      });
      return ok(201, { entryId: toHex(entryId), savedAt: savedAt.toISOString() });
    });
  } catch (err) {
    // Saves of one tool come one after the other, so an id that turns up
    // between the look and the write was written by another tool.
    if (isUniqueViolation(err)) return refuse(409, ID_TAKEN);
    throw err;
  }
}
