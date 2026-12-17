import { sha256 } from '../crypto/hash.js';
import { isObject } from '../util/is-object.js';
import { refuse } from '../util/result.js';
import { WRONG_KEY, tooLong } from './anotools.values.js';

/**
 * Who may do what in an anoCloudTool: an anoTool that its owner uses
 * together with the members whom they invite. An ordinary anoTool belongs
 * to one pod, which may do everything in it, so nothing here asks
 * anything of one.
 *
 * A request for a tool goes through three gates, and this server has no
 * other way to a tool's entries, documents and photos for a pod that is
 * not the tool's owner.
 *
 * 1. Who is in the tool. The look-up of a tool (findToolForPress and
 *    findToolToOpen of anotools.queries.js) finds it for its owner and for
 *    a pod that has a row in anocloudtool_people. For any other pod, also
 *    one that was removed a moment ago, there is no such tool. With the
 *    tool it reads, in the one statement, the settings of gate 2.
 * 2. What the tool's settings say, which Joy writes when she makes or
 *    changes the tool (anotools.check.js holds her to their form):
 *
 *      a field's `who`       everybody, or owner: the field is the
 *                            owner's alone. The look-up hands the tool
 *                            out with the fields that this pod may see
 *                            (fieldsFor), so to everything after it such
 *                            a field is no field of the tool: it is in no
 *                            list, sum, count, filter, document, reading
 *                            of a model or layout, and a save or a change
 *                            that names it is refused.
 *      a button's `who`      everybody, or owner: the press of anybody
 *                            else is refused (mayPress)
 *      a button's `entries`  all, or own: the button works on the entries
 *                            that the pod itself saved, or for a button
 *                            that lists documents on the documents that it
 *                            made (reachOf). For the owner every button
 *                            works on all.
 *
 *    A setting that is not there counts as the narrower one.
 * 3. What has changed meanwhile. A press names the number of the tool's
 *    last change that its wallet knows, and a press that writes asks the
 *    first gate and that number once more under the lock of the tool's row
 *    (lockToWrite of anotools.queries.js): a person is taken off the list,
 *    and a change of the tool is kept, under the same lock. A press that
 *    reads a list asks both once more with the readable copy that it reads
 *    (openCopy of anotools.readable.js), because it can have waited for
 *    that copy while the owner kept a change.
 *
 * `cloud` in this file is what a look-up says of an anoCloudTool:
 * { mine, photoKey, photoKeyPq, keySha256, toolChanges, formerFields },
 * `mine` being whether the tool is the caller's own; null for an ordinary
 * anoTool.
 */

/** What a request that names a tool is answered when the tool is not there, or the caller is not in it. */
export const TOOL_GONE = 'tool not found';

/** What a press is answered when the tool was changed since the caller's wallet opened it, and what the press of an owner's button is answered by anybody else. */
export const TOOL_CHANGED = 'tool changed';
export const NOT_YOURS = 'only the owner may press this button';

/** The fields of a tool that the caller may see and write: all of them in an ordinary anoTool and for the owner, and for anybody else the ones that are for everybody. */
export function fieldsFor(fields, cloud) {
  return cloud === null || cloud.mine ? fields : fields.filter((field) => field.who === 'everybody');
}

/**
 * Whether these values of one entry are longer than an entry may hold
 * (tooLong of anotools.values.js), as the caller is told it. `values` are
 * all values that the entry would have, also those that the caller may
 * not see, and `tool` is the tool as the caller's press found it. In an
 * anoCloudTool the values that everybody sees are held against the bound
 * by themselves, and the rest, which is the owner's fields and what stands
 * under names that the tool has no field for any more, by itself and for
 * the owner alone. If all were held against it together, somebody who
 * tries lengths until one is refused would learn how long the values are
 * that the owner keeps to themselves.
 */
export function valuesTooLong(values, tool) {
  if (tool.cloud === null) return tooLong(values);
  const everybodys = new Set(tool.fields.filter((field) => field.who === 'everybody').map((field) => field.name));
  const part = (seen) => Object.fromEntries(Object.entries(values).filter(([name]) => everybodys.has(name) === seen));
  return tooLong(part(true)) || (tool.cloud.mine && tooLong(part(false)));
}

/** Whether the caller may press a button whose row has these settings. */
export function mayPress(settings, cloud) {
  return cloud === null || cloud.mine || settings.who === 'everybody';
}

/**
 * What the buttons of a tool let the caller see, beside what they saved
 * themselves: { entries, documents }, each true when it is everything
 * that the tool holds. For anybody but the owner that is so when a button
 * that everybody may press lists them all. `buttons` are the rows of the
 * tool's buttons.
 */
export function seenThrough(buttons, cloud) {
  if (cloud === null || cloud.mine) return { entries: true, documents: true };
  const listsAll = (skill) => buttons.some((row) => row.skill === skill && row.settings.who === 'everybody' && row.settings.entries === 'all');
  return { entries: listsAll('find_entries'), documents: listsAll('list_documents') };
}

/**
 * On whose entries a press works: null for all of the tool's, or the id
 * of the caller's pod for the ones that it saved itself. For a button that
 * lists documents, on whose documents. `row` is the button's row and
 * `buttons` are all of the tool's. A button never reaches further than
 * the tool's lists do: an id that the caller got to know before the
 * owner narrowed the lists opens nothing.
 */
export function reachOf(row, buttons, cloud, anopodId) {
  if (cloud === null || cloud.mine) return null;
  const seen = seenThrough(buttons, cloud);
  const all = row.skill === 'list_documents' ? seen.documents : seen.entries;
  return all && row.settings.entries === 'all' ? null : anopodId;
}

/** The refusal of a request whose key is not the tool's, or null. Only an anoCloudTool has the SHA-256 of its key to hold a key against; an ordinary anoTool finds a wrong key when an entry does not open. */
export function keyRefusal(key, cloud) {
  return cloud === null || sha256(key).equals(cloud.keySha256) ? null : refuse(409, WRONG_KEY);
}

/** The refusal for the words that lockToWrite() of anotools.queries.js answered, or null when it answered none: 404 tool not found, 409 tool changed. */
export function lockRefusal(words) {
  return words === null ? null : refuse(words === TOOL_GONE ? 404 : 409, words);
}

/** What a person agrees to when they accept an invitation to an anoCloudTool or open one, out of a request's `agreed`: { script, ai }, that its script runs on their devices and that buttons of it send texts or photos to an AI company. Each is true only when the request says exactly true. */
export function readAgreed(sent) {
  return { script: isObject(sent) && sent.script === true, ai: isObject(sent) && sent.ai === true };
}

/** The public key that a tool's photos and pictures are encrypted to, as encryptToAnopodKey of src/crypto/anopod-key.js takes it: an anoCloudTool's own, and for an ordinary anoTool that of the pod that saves. */
export function photoKeyFor(anopod, cloud) {
  return cloud === null ? { p256: anopod.chatPublicKey, mlkem: anopod.chatPublicKeyPq } : { p256: cloud.photoKey, mlkem: cloud.photoKeyPq };
}
