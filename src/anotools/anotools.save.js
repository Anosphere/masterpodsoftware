import { env } from '../config/env.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
// The keepers' own lock of a pod's row, used as it is.
import { lockAnopod } from '../keepers/keepers.queries.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { lockRefusal, valuesTooLong } from './anocloudtools.access.js';
import { countChange } from './anocloudtools.queries.js';
import { OFF, checkPhoto, checkPhotoFacts, dropFile, photosAreOn, sealNumbers, storePhoto } from './anotools.photos.js';
import { ROW_BYTES, deleteTyped, findEntryHolder, inTransaction, insertEntry, insertPhotoSave, lockToWrite, photosOfLastDay, sizeOfEntries } from './anotools.queries.js';
import { addToCopy, copyFor, whenFree } from './anotools.readable.js';
import { checkValues, sealContent } from './anotools.values.js';

/**
 * "Save an entry", the anoSkill save_entry: the values of a form's boxes
 * become one row of anotool_entries, encrypted with the tool's key. An
 * entry can hold one photo, which the press brings as bytes, in a form
 * upload (anotools.photos.js).
 */

/** What a save is answered when another tool, or another person in the same anoCloudTool, holds an entry with the id that the press carried. */
const ID_TAKEN = 'entry id taken';

/** One megabyte, in bytes. */
const MEGABYTE = 1_000_000;

/**
 * Whether the tool cannot take `more` bytes of entries: its entries that
 * have not ended would be more than ANOTOOLS_MEGABYTES_PER_TOOL
 * megabytes with them, each counted as the length of its content and
 * ROW_BYTES for its row. `more` is counted the same way.
 */
export async function isFull(toolId, more, db) {
  return (await sizeOfEntries(toolId, db)) + more > env.anotools.megabytesPerTool * MEGABYTE;
}

/** The refusal of a tool that is full: with `megabytes`, how many megabytes of entries a tool holds at the most. */
export function toolIsFull() {
  return { ...refuse(409, 'tool is full'), megabytes: env.anotools.megabytesPerTool };
}

/** The refusal of a pod that has saved its photos of 24 hours: with `nextAt`, the moment at which it can save one more, and `perDay`, the limit. */
function tooMany(day) {
  return { ...refuse(429, 'too many photos today'), nextAt: day.nextAt.toISOString(), perDay: env.anotools.photosPerDay };
}

/**
 * A press of a button of the anoSkill save_entry. `press` is { anopod,
 * tool, settings, key, body, left, file }: the caller, the tool, the
 * settings of the button's row, the tool's key, the press's body, the
 * press's clock, and for a press that came as a form upload its
 * picture, { bytes, kind }. Of the row's settings a save takes `form`, the name of
 * the button's form, and `keeps_form`, whether that form stays as it is
 * after the press. Of the body this anoSkill takes
 * { entryId, values, photo }:
 *
 *   entryId  32 random bytes that the wallet makes for this entry
 *   values   the values of the form's boxes that the member filled in,
 *            by the field's name, each in the form of its kind
 *            (anotools.values.js); an empty object for a save of a photo
 *            alone
 *   photo    for a press that came as a form upload, whose part
 *            `photo` is the photo of the form's photo box: what the
 *            wallet read from the photo's file, in the form that
 *            checkPhotoFacts (anotools.photos.js) says. For a press with
 *            a body as JSON: absent or null for an entry without a
 *            photo; and from a wallet page that was loaded before the
 *            upgrade, the photo in the sizes that the tool keeps, in the
 *            form that checkPhoto says. An anoCloudTool takes a photo as
 *            a form upload alone: in the older form each size comes as a
 *            picture of its own, and the picture check sees one of them
 *
 * 201 { entryId, savedAt } when the entry is saved; 200 { entryId,
 * savedAt } when the caller has saved an entry with that id into this tool
 * already, which is how a save that was sent a second time is answered:
 * the entry is saved once, and neither the values nor the photo of the
 * second press are looked at again. In an anoCloudTool both also have
 * `change`, the number that the save got, which a change and a delete of
 * the entry have to name, and the 201 `before`, the number of the last
 * change before it that the caller can see (countChange). The 200 leaves
 * `change` out when somebody has changed the entry since: the caller has
 * not seen that change. The refusals, in the order of the checks:
 *
 *   400 invalid entryId
 *   400 invalid values          no object, or a name that is no field
 *                               that the caller may see
 *   400 invalid value: <field>  a value that is not of its field's kind
 *   503 photos are off          the press carries a photo, and a tool's
 *                               photos are off
 *   400 invalid photo           the photo is no object with its parts;
 *                               in a body as JSON also a photo that has
 *                               not exactly the sizes that the tool
 *                               keeps, and any photo for an anoCloudTool
 *   400 invalid thumbnail | medium | original
 *                               in a body as JSON: a size is no JPEG
 *                               within its bounds; also a size that the
 *                               redraw server could not open
 *   400 invalid takenAt | takenKnown | place
 *   400 nothing to save         no value at all, and no photo
 *   400 entry too long          the values are over 8,000 bytes as JSON
 *   409 entry id taken          another tool, or another person in the
 *                               same anoCloudTool, has an entry with that
 *                               id
 *   429 too many photos today   the press carries a photo, and the pod
 *                               saved ANOTOOLS_PHOTOS_PER_DAY photos
 *                               into its tools in the last 24 hours;
 *                               with `nextAt` and `perDay`
 *   409 tool is full            the entries of the tool that have not
 *                               ended would be more than
 *                               ANOTOOLS_MEGABYTES_PER_TOOL megabytes
 *                               with this one (isFull); with
 *                               `megabytes`, that number
 *   400 photo unreadable        the redraw server could not read the
 *                               picture of a form upload
 *   422 picture stopped: <rule>
 *                               in an anoCloudTool: the picture check
 *                               stopped the photo
 *   503 anotools busy           the AI server's line is full
 *   503 anotools unavailable    the redraw server, the AI server or a
 *                               bucket gave no answer that can be used,
 *                               in time
 *   404 tool not found          the tool was deleted while the press was
 *                               on its way, or the caller was taken out
 *                               of the anoCloudTool
 *   409 tool changed            a change of the anoCloudTool was kept
 *                               while the press was on its way
 *   409 wrong tool key          the tool has a readable copy, which was
 *                               made with another key than the press's;
 *                               told when the row is written
 *
 * An entry without a photo is written in one transaction, with the
 * tool's row locked: whether the tool is still there, the id and the
 * size of the tool's entries are looked at under that lock. Two saves of
 * one tool come one after the other there, so the bound holds for saves
 * that are sent at the same moment too, and a save and the delete of its
 * tool come one after the other, so no entry is written into a tool that
 * is gone. When the tool has a readable copy (anotools.readable.js), the
 * same transaction writes the entry into it. A save makes no copy.
 *
 * An entry with a photo follows the saving of a keeper step by step
 * (src/keepers/keepers.service.js add). The id, the day's photos and the
 * size of the tool's entries are looked at once before the slow work;
 * then the photo is brought into the two buckets (storePhoto); and the
 * row is written last, in one transaction that locks the pod's row and
 * then the tool's row and looks at all three once more. That transaction
 * writes into the tool's readable copy as above, and it also writes one
 * row of anotool_photo_saves, from which the day's photos are counted,
 * so that a photo still counts after its entry is deleted. The entry's
 * content then holds the photo's facts beside the values, and SigLIP 2's
 * numbers are encrypted with the tool's key into a column of their own.
 * When the row is not written, the photo's file is deleted again in both
 * buckets.
 *
 * In an anoCloudTool the photo also passes the picture check, as a
 * picture on a site does, because other members are handed it; and the
 * transaction that writes the row asks whether the caller is still in the
 * tool and whether the tool is still the one that the press was made for
 * (lockToWrite).
 *
 * An entry of a tool that keeps one year gets its end one year after
 * the save; an entry of a tool with no end gets none.
 *
 * What the member typed into the form before the press is saved while
 * they type, as a row of typed words (anotools.typed.js). For a row
 * that does not keep its form, the transaction that writes the entry's
 * row deletes the typed words of the row's form too, so that they
 * cannot come back after the entry is saved.
 */
export async function saveEntry({ anopod, tool, settings, key, body, left, file }) {
  const entryId = decodeId(body.entryId);
  if (entryId === null) return refuse(400, 'invalid entryId');
  const checked = checkValues(tool.fields, body.values);
  if (checked.reason !== undefined) return refuse(400, checked.reason);
  const { values } = checked;
  let photo = null;
  if (file !== undefined) {
    // A form upload: the photo came as bytes, and the press's `photo` says what the wallet read from its file.
    if (!photosAreOn()) return refuse(503, OFF);
    const held = checkPhotoFacts(body.photo);
    if (held.reason !== undefined) return refuse(400, held.reason);
    photo = { file, ...held.facts };
  } else if (body.photo !== undefined && body.photo !== null) {
    // A body as JSON: the photo in the sizes that the tool keeps.
    if (!photosAreOn()) return refuse(503, OFF);
    if (tool.cloud !== null) return refuse(400, 'invalid photo');
    const held = checkPhoto(tool, body.photo);
    if (held.reason !== undefined) return refuse(400, held.reason);
    photo = held.photo;
  }
  if (Object.keys(values).length === 0 && photo === null) return refuse(400, 'nothing to save');
  if (valuesTooLong(values, tool)) return refuse(400, 'entry too long');

  // An entry with this id: the caller's own in this tool is the same save sent again, any other is a refusal.
  const standing = (savedAt, numbers) => ({ entryId: toHex(entryId), savedAt: savedAt.toISOString(), ...numbers });
  const numbersOf = (holder) => (tool.cloud === null || holder.changedBy !== null ? {} : { change: holder.changeNumber });
  const answered = (holder) => (holder.toolId.equals(tool.toolId) && holder.anopodId.equals(anopod.anopodId) ? ok(200, standing(holder.savedAt, numbersOf(holder))) : refuse(409, ID_TAKEN));
  // In an anoCloudTool the save gets the next number of the tool's changes, which its answer names.
  const counted = (client) => (tool.cloud === null ? {} : countChange(client, tool.toolId, 'entries', [anopod.anopodId], anopod.anopodId));
  const saved = (savedAt, numbers) => ok(201, standing(savedAt, numbers));
  const endsAfterOneYear = tool.keeps === 'one_year';
  // The form whose typed words go with the entry's row: the row's form, unless the row keeps its form.
  const emptied = settings.keeps_form !== true && typeof settings.form === 'string' ? settings.form : null;

  if (photo === null) {
    try {
      const write = async (client) => {
        const stopped = lockRefusal(await lockToWrite(client, tool, anopod.anopodId));
        if (stopped !== null) return stopped;
        const holder = await findEntryHolder(entryId, client);
        if (holder !== null) return answered(holder);
        const content = sealContent(key, tool.toolId, entryId, { values });
        if (await isFull(tool.toolId, content.length + ROW_BYTES, client)) return toolIsFull();
        const { copy, refusal } = await copyFor(client, tool.toolId, key);
        if (refusal) return refusal;
        const numbers = await counted(client);
        const savedAt = await insertEntry(client, { entryId, toolId: tool.toolId, anopodId: anopod.anopodId, content, endsAfterOneYear, changeNumber: numbers.change });
        if (copy !== null) await addToCopy(client, copy, entryId, { values });
        if (emptied !== null) await deleteTyped(tool.toolId, anopod.anopodId, 'form', emptied, client);
        return saved(savedAt, numbers);
      };
      return await whenFree(() => withTransaction(write), left);
    } catch (err) {
      // Saves of one tool come one after the other, so an id that turns up
      // between the look and the write was written by another tool.
      if (isUniqueViolation(err)) return refuse(409, ID_TAKEN);
      throw err;
    }
  }

  // With a photo. The id, the day's photos and the size of the tool's
  // entries are looked at once before the slow work, with the new entry
  // counted without the words that the model will write about its photo.
  // They are asked again below, under the locks.
  const holder = await findEntryHolder(entryId);
  if (holder !== null) return answered(holder);
  const day = await photosOfLastDay(anopod.anopodId, env.anotools.photosPerDay);
  if (day.saved >= env.anotools.photosPerDay) return tooMany(day);
  if (await isFull(tool.toolId, sealContent(key, tool.toolId, entryId, { values }).length + ROW_BYTES)) return toolIsFull();

  // The photo: drawn again, described, encrypted, and written to Cloudflare and then to Google.
  const stored = await storePhoto({ anopod, tool, entryId, photo, left });
  if (stored.refusal) return stored.refusal;

  // The row. The slow work can take its seconds, so the tool, the id, the
  // day's photos and the size are read once more here, with the pod's row
  // and then the tool's row locked: two photos of one pod come one after
  // the other at the first lock, and two entries of one tool at the
  // second. The database can have gone away during the slow work, so this
  // transaction's client listens for that (inTransaction).
  const said = { values, photo: { takenAt: photo.takenAt, takenKnown: photo.takenKnown, place: photo.place, gemmaTags: stored.gemmaTags, gemmaText: stored.gemmaText } };
  let outcome;
  try {
    const write = async (client) => {
      await lockAnopod(client, anopod.anopodId);
      const stopped = lockRefusal(await lockToWrite(client, tool, anopod.anopodId));
      if (stopped !== null) return stopped;
      const now = await findEntryHolder(entryId, client);
      if (now !== null) return answered(now);
      const again = await photosOfLastDay(anopod.anopodId, env.anotools.photosPerDay, client);
      if (again.saved >= env.anotools.photosPerDay) return tooMany(again);
      const content = sealContent(key, tool.toolId, entryId, said);
      if (await isFull(tool.toolId, content.length + ROW_BYTES, client)) return toolIsFull();
      const { copy, refusal } = await copyFor(client, tool.toolId, key);
      if (refusal) return refusal;
      const numbers = await counted(client);
      const savedAt = await insertEntry(client, {
        entryId,
        toolId: tool.toolId,
        anopodId: anopod.anopodId,
        content,
        endsAfterOneYear,
        numbers: sealNumbers(key, tool.toolId, entryId, stored.numbers),
        fileName: stored.fileName,
        sizeBytes: stored.sizeBytes,
        changeNumber: numbers.change,
      });
      if (copy !== null) await addToCopy(client, copy, entryId, said);
      await insertPhotoSave(client, anopod.anopodId, entryId);
      if (emptied !== null) await deleteTyped(tool.toolId, anopod.anopodId, 'form', emptied, client);
      return saved(savedAt, numbers);
    };
    outcome = await whenFree(() => inTransaction(write), left);
  } catch (err) {
    if (isUniqueViolation(err)) {
      dropFile(stored.fileName, true);
      return refuse(409, ID_TAKEN);
    }
    // The write threw. When that was at its very end, the row can be
    // there all the same: one look tells. Only a row that does not stand
    // on this try's file lets the file go; while the look itself fails,
    // the file stays, since an entry may stand on it.
    let now;
    try {
      now = await findEntryHolder(entryId);
    } catch {
      throw err;
    }
    if (now !== null && now.fileName === stored.fileName) return saved(now.savedAt, numbersOf(now));
    dropFile(stored.fileName, true);
    throw err;
  }
  if (outcome.status !== 201) dropFile(stored.fileName, true);
  return outcome;
}
