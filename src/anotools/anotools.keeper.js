import { createHmac, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { encryptToAnopodKey } from '../crypto/anopod-key.js';
import { decodeBytes } from '../crypto/bytes.js';
import { HANDED_KEY_BYTES, openWithHandedKey } from '../crypto/handed-key.js';
// The keepers' own pieces, used as they are: the write to the keepers'
// two buckets and the delete in the one at Cloudflare, the keepers'
// count of a day, lock and row, the three sizes of a keeper, and whether
// keepers are on. A line that the two calls to the buckets write to the
// log begins "keepers:", also when it is a tool's photo that is made a
// keeper.
import { deleteFile as deleteKeeperFile, writeFile as writeKeeperFile } from '../keepers/keepers.buckets.js';
import { findKeeperOwner, insertKeeper, keepersOfLastDay, lockAnopod } from '../keepers/keepers.queries.js';
import { NUMBERS_BYTES } from '../keepers/keepers.servers.js';
import { SIZES, isTakenAt, keepersAreOn } from '../keepers/keepers.service.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { CLOUDFLARE_MS, GOOGLE_MS, readRange } from './anotools.buckets.js';
import { OFF, ONE_READ_MS, UNAVAILABLE, openNumbers, outOfTime, photoAad, photoIn, photosAreOn } from './anotools.photos.js';
import { findEntry, inTransaction } from './anotools.queries.js';
import { WRONG_KEY, openContent } from './anotools.values.js';

/**
 * "Make it a keeper", the anoSkill make_keeper: the photo of one entry
 * of a tool becomes a keeper, a photo that the pod keeps for a long time
 * (src/keepers/). The keeper is a second copy of the photo, in the
 * keepers' two buckets, with a row of the table keepers as every keeper
 * has one. The entry stays as it is, and from then on the keeper has
 * nothing to do with the tool: the delete of the entry or of the tool
 * and the end of the tool's lifespan do not touch it.
 *
 * This server cannot open a tool's photo: each size is encrypted to the
 * pod's own key, or to the anoCloudTool's. So the press carries, beside
 * the tool's key, the key of each size of that one photo, which the
 * pod's wallet worked out from the heads of the sizes
 * (/get-anotool-photo-heads). With them this server opens the sizes in
 * its memory (src/crypto/handed-key.js), encrypts them again to the
 * pod's own key under the keepers' label and the keeper's id, and
 * writes the keeper as /add-keeper does: the file to the keepers'
 * bucket at Cloudflare, then to the keepers' bucket at Google, and last
 * the row. The redraw server and the AI server are not asked again: the
 * sizes were drawn by the redraw server and described when the entry
 * was saved. The handed keys are written nowhere, and their bytes are
 * written over with zeros when the press is answered.
 *
 * What the keeper's row gets, readable as in every keeper's row: the
 * day and time the photo was taken, the place, the model's tags and
 * text and SigLIP 2's numbers. In the entry they lie encrypted with the
 * tool's key, and they are opened from it here. The keeper gets none of
 * the entry's values and no tags of the member's.
 *
 * In an anoCloudTool a person can make a photo that somebody else saved
 * their own keeper, when the button works on that entry. The keeper is
 * theirs alone and stays when they leave the tool. Two things are
 * different. The keeper's id takes the person's pod in, so that each
 * person who keeps the photo has a keeper of their own. And a photo that
 * somebody else saved gets no place into the keeper's row: the place says
 * where that other person was.
 */

/**
 * The label of a keeper's encryption, as src/keepers/keepers.service.js
 * has it, which does not hand it out: it makes the key, and it goes in
 * front of the authenticated data of each size, which is this label, the
 * keeper's id and the size's number, one byte.
 */
const KEEPER_LABEL = 'masterpod/keeper/v1';
const KEEPER_LABEL_BYTES = Buffer.from(KEEPER_LABEL, 'utf8');

/** What stands in front of the entry's id when the keeper's id is worked out. */
const KEEPER_OF_ENTRY_BYTES = Buffer.from('masterpod/keeper-of-entry/v1', 'utf8');

/** The refusal of a pod that has saved its keepers of 24 hours: with `nextAt`, the moment at which it can save one more, and `perDay`, the limit. */
function tooMany(day) {
  return { ...refuse(429, 'too many keepers today'), nextAt: day.nextAt.toISOString(), perDay: env.keepers.perDay };
}

/** The keys of a photo's sizes out of their field, as Buffers: a list of two or three keys of 32 bytes each; null for anything else. */
function decodeKeys(sent) {
  if (!Array.isArray(sent) || sent.length < 2 || sent.length > SIZES.length) return null;
  const keys = sent.map((one) => decodeBytes(one, [HANDED_KEY_BYTES]));
  if (!keys.includes(null)) return keys;
  for (const one of keys) one?.fill(0);
  return null;
}

/** The facts of its photo that an entry says, in the form in which a keeper's row takes them; null when the entry says none in that form. */
function factsOf(said) {
  const photo = photoIn(said);
  if (photo === null || !isTakenAt(photo.takenAt) || typeof photo.takenKnown !== 'boolean') return null;
  if (photo.place !== null && !(isObject(photo.place) && typeof photo.place.latitude === 'number' && typeof photo.place.longitude === 'number')) return null;
  if (!Array.isArray(photo.gemmaTags) || !photo.gemmaTags.every((tag) => typeof tag === 'string') || typeof photo.gemmaText !== 'string') return null;
  return photo;
}

/** Deletes the file of a try that did not end in a keeper's row, in the keepers' bucket at Cloudflare. The answer does not wait for it. A file in the keepers' bucket at Google stays: this server's key there can only add. */
function dropKeeperFile(fileName) {
  deleteKeeperFile(fileName, CLOUDFLARE_MS).catch(() => {});
}

/**
 * A press of a button of the anoSkill make_keeper. `press` is { anopod,
 * tool, savedBy, key, body, left }: the caller, the tool, whose entries
 * the press works on (null for everybody's), the tool's key, the
 * press's body, and the press's clock. Of the body this anoSkill takes
 * { entryId, keys }:
 *
 *   entryId  the entry whose photo becomes a keeper: an entry of this
 *            tool that has not ended and that the press works on
 *   keys     the key of each size of the entry's photo, in the order in
 *            which the sizes lie in the photo's file, each 32 bytes as
 *            64 hex characters
 *
 * 201 { keeperId } when the keeper is saved; 200 { keeperId } when the
 * pod has a keeper with that id already. The keeper's id is worked out
 * from the tool's key and the entry's id (HMAC-SHA-256 under the tool's
 * key), in an anoCloudTool also from the pod's id, so a second press
 * for the same photo finds the keeper of the first and makes nothing.
 * The refusals, in the order of the checks:
 *
 *   503 photos are off          a tool's photos are off
 *   503 keepers are off         the settings for keepers are not there
 *   400 invalid entryId
 *   400 invalid keys            no list of two or three keys of 32 bytes
 *   404 entry not found         the id names no entry of this tool that
 *                               has not ended, or one that the press
 *                               does not work on
 *   400 entry has no photo
 *   400 invalid keys            not one key for each size of the entry's
 *                               photo
 *   409 wrong tool key          the entry does not open with the tool's
 *                               key
 *   409 keeper id taken         another pod has a keeper with that id
 *   429 too many keepers today  the pod saved KEEPERS_PER_DAY keepers in
 *                               the last 24 hours; with `nextAt` and
 *                               `perDay`
 *   409 wrong photo key         a size does not open with the key that
 *                               the press carried for it
 *   503 anotools unavailable    a bucket or the database gave no answer
 *                               that can be used, in time; also when
 *                               Cloudflare does not have the photo's file
 *
 * The steps: the entry's row is read and opened; the pod's keepers of
 * the last 24 hours are counted, as /add-keeper counts them; the photo's
 * file is read whole from the tools' bucket at Cloudflare and each size
 * is opened with its key; each size is encrypted again, and the three
 * are joined into a keeper's file; that file is written to the keepers'
 * bucket at Cloudflare and then to the one at Google; and the keeper's
 * row is written, in one transaction that locks the pod's row and looks
 * at the id and the day's count once more. A keeper has three sizes:
 * for a photo of a tool that keeps small pictures, the 720-pixel picture
 * is the keeper's third size too.
 */
export async function makeKeeper({ anopod, tool, savedBy, key, body, left }) {
  if (!photosAreOn()) return refuse(503, OFF);
  if (!keepersAreOn()) return refuse(503, 'keepers are off');
  const entryId = decodeId(body.entryId);
  if (entryId === null) return refuse(400, 'invalid entryId');
  const keys = decodeKeys(body.keys);
  if (keys === null) return refuse(400, 'invalid keys');
  try {
    return await withKeys({ anopod, tool, savedBy, key, entryId, keys, left });
  } finally {
    for (const one of keys) one.fill(0);
  }
}

/** What makeKeeper does once the press's own shape is checked. `keys` are the handed keys, which makeKeeper writes over when this has answered or thrown. */
async function withKeys({ anopod, tool, savedBy, key, entryId, keys, left }) {
  // The entry, and what it says of its photo.
  const row = await findEntry(tool.toolId, entryId, savedBy);
  if (row === null) return refuse(404, 'entry not found');
  if (row.fileName === null) return refuse(400, 'entry has no photo');
  if (keys.length !== row.sizeBytes.length) return refuse(400, 'invalid keys');
  const said = openContent(key, tool.toolId, entryId, row.content);
  const numbers = said === null || row.numbers === null ? null : openNumbers(key, tool.toolId, entryId, row.numbers);
  if (numbers === null) return refuse(409, WRONG_KEY);
  const facts = factsOf(said);
  if (facts === null || numbers.length !== NUMBERS_BYTES) {
    console.log("anotools: make keeper failed: the entry does not say its photo's facts in their form");
    return refuse(503, UNAVAILABLE);
  }

  // The place, which is nobody else's: a photo that another person saved gives a keeper none.
  const place = row.anopodId.equals(anopod.anopodId) ? facts.place : null;

  // The keeper's id. A keeper with it: this pod's own is the same photo, made a keeper before.
  const keeperId = createHmac('sha256', key).update(Buffer.concat([KEEPER_OF_ENTRY_BYTES, entryId, ...(tool.cloud === null ? [] : [anopod.anopodId])])).digest();
  const answered = (holder) => (holder.anopodId.equals(anopod.anopodId) ? ok(200, { keeperId: toHex(keeperId) }) : refuse(409, 'keeper id taken'));
  const holder = await findKeeperOwner(keeperId);
  if (holder !== null) return answered(holder);

  // The day's count of keepers, once before the slow work. It is asked again below, with the pod's row locked.
  const day = await keepersOfLastDay(anopod.anopodId, env.keepers.perDay);
  if (day.saved >= env.keepers.perDay) return tooMany(day);

  // The photo's file, whole, from the tools' bucket at Cloudflare, and each size opened with its handed key.
  const readMs = left(ONE_READ_MS);
  if (readMs === 0) return outOfTime("the read of the photo's file");
  const file = await readRange(row.fileName, 0, row.sizeBytes.reduce((sum, length) => sum + length, 0), readMs);
  if (file.bytes === undefined) return refuse(503, UNAVAILABLE);
  const pictures = [];
  let start = 0;
  for (const [index, length] of row.sizeBytes.entries()) {
    const picture = openWithHandedKey(file.bytes.subarray(start, start + length), keys[index], photoAad(entryId, SIZES[index].number));
    if (picture === null) return refuse(409, 'wrong photo key');
    pictures.push(picture);
    start += length;
  }

  // The keeper's three sizes, each encrypted to the pod's own key again, and the one file.
  const three = pictures.length === SIZES.length ? pictures : [pictures[0], pictures[1], pictures[1]];
  let sealed;
  try {
    const recipient = { p256: anopod.chatPublicKey, mlkem: anopod.chatPublicKeyPq };
    sealed = three.map((bytes, index) => encryptToAnopodKey(recipient, bytes, KEEPER_LABEL, Buffer.concat([KEEPER_LABEL_BYTES, keeperId, Buffer.from([SIZES[index].number])])));
  } catch {
    console.log("anotools: the encryption failed: the pod's own key is no key");
    return refuse(503, UNAVAILABLE);
  }
  const keeperFile = Buffer.concat(sealed);
  const fileName = `${toHex(anopod.anopodId)}/${toHex(keeperId)}-${randomBytes(8).toString('hex')}`;

  // The keepers' bucket at Cloudflare, then the one at Google.
  const cloudflareMs = left(CLOUDFLARE_MS);
  if (cloudflareMs === 0) return outOfTime('the write to Cloudflare');
  if (!(await writeKeeperFile('cloudflare', fileName, keeperFile, cloudflareMs))) {
    // Cloudflare can have taken the file although its answer never came.
    dropKeeperFile(fileName);
    return refuse(503, UNAVAILABLE);
  }
  const googleMs = left(GOOGLE_MS);
  if (googleMs === 0 || !(await writeKeeperFile('google', fileName, keeperFile, googleMs))) {
    dropKeeperFile(fileName);
    return googleMs === 0 ? outOfTime('the write to Google') : refuse(503, UNAVAILABLE);
  }

  // The keeper's row, as /add-keeper writes one: the id and the day's
  // count are read once more, with the pod's row locked. The database
  // can have gone away during the slow work, so this transaction's
  // client listens for that (inTransaction).
  let outcome;
  try {
    outcome = await inTransaction(async (client) => {
      await lockAnopod(client, anopod.anopodId);
      const now = await findKeeperOwner(keeperId, client);
      if (now !== null) return answered(now);
      const again = await keepersOfLastDay(anopod.anopodId, env.keepers.perDay, client);
      if (again.saved >= env.keepers.perDay) return tooMany(again);
      await insertKeeper(client, {
        keeperId,
        anopodId: anopod.anopodId,
        fileName,
        thumbnailBytes: sealed[0].length,
        mediumBytes: sealed[1].length,
        originalBytes: sealed[2].length,
        takenAt: facts.takenAt,
        takenKnown: facts.takenKnown,
        latitude: place === null ? null : place.latitude,
        longitude: place === null ? null : place.longitude,
        gemmaTags: facts.gemmaTags,
        gemmaText: facts.gemmaText,
        numbers,
        tags: [],
      });
      return ok(201, { keeperId: toHex(keeperId) });
    });
  } catch (err) {
    // The write threw. When that was at its very end, the row can be
    // there all the same: one look tells. Only a row that does not stand
    // on this try's file lets the file go; while the look itself fails,
    // the file stays, since a keeper may stand on it.
    let now;
    try {
      now = await findKeeperOwner(keeperId);
    } catch {
      throw err;
    }
    if (now !== null && now.fileName === fileName) return ok(201, { keeperId: toHex(keeperId) });
    dropKeeperFile(fileName);
    if (now !== null) return answered(now);
    throw err;
  }
  if (outcome.status !== 201) dropKeeperFile(fileName);
  return outcome;
}
