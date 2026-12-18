import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { encryptToAnopodKey } from '../crypto/anopod-key.js';
import { HEAD_BYTES } from '../crypto/handed-key.js';
import { decryptWithToolKey, encryptWithToolKey } from '../crypto/tool-key.js';
// The keepers' own pieces, used as they are: the day and time of a photo
// as a camera writes them, the bounds of a photo's three sizes, and how
// long the redraw server gets for the kept pictures of one file.
import { REDRAW_PHOTO_MS, SIZES, isTakenAt } from '../keepers/keepers.service.js';
// And the keepers' calls to the redraw server and to the AI server. A
// line that they write to the log begins "keepers:", also when it is a
// tool's photo that they were called for.
import { describeKeeper, redrawPhoto, redrawPicture } from '../keepers/keepers.servers.js';
import { UNREADABLE } from '../pictures/photo-file.js';
import { judgePicture, scannerIsOn } from '../pictures/scanner.js';
import { decodeId, toHex } from '../util/ids.js';
import { decodeBase64, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { TOOL_GONE, photoKeyFor, seenThrough } from './anocloudtools.access.js';
import { CLOUDFLARE_MS, GOOGLE_MS, deleteFile, photoBucketsAreSet, readRange, writeFile } from './anotools.buckets.js';
import { findEntryFiles, findToolForPress } from './anotools.queries.js';

/**
 * The photo of an anoTool's entry: what a save does with a photo before
 * the entry's row is written, and the two routes that hand a pod's
 * wallet what it needs to show a tool's photos and to open them.
 *
 * An entry can hold one photo. The wallet sends it with the press that
 * saves the entry, as bytes, in the clear, in a form upload
 * (src/auth/photo-upload.js): for a tool that keeps the full photo the
 * photo's file as the phone has it, and for every other tool one picture
 * of 720 pixels that the wallet drew, because such a tool keeps nothing
 * larger. This server has the redraw server draw the sizes that the tool
 * keeps from that one picture, each a fresh JPEG: a small picture (the
 * longer side at 320 pixels at the most) and a picture of 720 pixels,
 * and for a tool that keeps the full photo also the full photo, at 4,096
 * pixels at the most. They are a keeper's three sizes, and a tool's
 * photo goes the way of a keeper's (src/keepers/): this server
 * has the AI
 * server's two models write about the redrawn 720-pixel picture,
 * encrypts each redrawn size to the pod's own public key
 * (src/crypto/anopod-key.js) and joins them into one file, the small
 * picture first. It writes that file to the tools' bucket at Cloudflare
 * and then to the tools' bucket at Google (anotools.buckets.js). The
 * rules of the picture check are not asked for an ordinary anoTool: no
 * other pod is handed its photos.
 *
 * In an anoCloudTool three things are different, because everybody in it
 * can be handed a photo. The redrawn 720-pixel picture first goes through
 * the picture check that pictures on sites go through
 * (src/pictures/scanner.js), and a photo that it stops is not saved, and
 * neither is its entry. Each size is encrypted to the tool's own public
 * key and not to the pod that saves it, so the wallet of everybody who may
 * see the entry opens it. And the two routes hand a photo to somebody who
 * is not the owner only when the tool's lists show them its entry, or when
 * they saved it; or when it is in a document that they may open.
 *
 * A company is handed one size of it when a pod presses a button that
 * asks a model about a saved photo: Anthropic or OpenAI then gets the
 * photo's 720-pixel picture (anotools.ask.js). A wallet page that was
 * loaded before the upgrade sends the sizes itself, drawn by the
 * wallet, in a body as JSON: each of those is drawn again by the redraw
 * server, and the rest is the same.
 *
 * What stays of a photo. In the two buckets, the file, which only the
 * pod's wallet can open, or in an anoCloudTool the wallets of the
 * people in it. In the entry's row, readable: the file's name and the
 * lengths of the encrypted sizes. And encrypted with the tool's key,
 * beside the entry's values: the day and time the photo was taken,
 * whether its file named them, the place, the model's tags and text
 * about it, and, in a column of their own, SigLIP 2's numbers. The day
 * and time lie in the tool's readable copy too, while the tool is in
 * use (anotools.readable.js). This server keeps no photo: the sizes are
 * in its memory while the press runs.
 *
 * A photo belongs to its entry. It is saved with the entry and deleted
 * with it, by the timer (anotools.timer.js), and no press puts another
 * photo into an entry.
 *
 * A picture of a tool's own, such as a logo (anotools.pictures.js), goes
 * the same way in its two sizes, without the AI server: what the two
 * share is here. The drawing of the sizes from the one picture of a
 * form upload (redrawFile); for a body as JSON the check of one size
 * (decodePicture) and the redraw of the sizes (redrawSizes); and their
 * encryption and the two writes (writeSizes), which take the picture's
 * id in the place of the entry's id.
 *
 * A tool's photos are on when the seven settings of the tools' two
 * buckets are there and the image scanner is on, whose two settings name
 * the redraw server and the AI server. While they are off, a save that
 * carries a photo, "Make it a keeper" and the two routes here answer
 * `503 photos are off`, and so do "Save a picture", the route that
 * hands a tool's pictures out and the download of a document that has
 * a photo or a picture to read (anotools.pictures.js,
 * anotools.documents.js); everything else of the anoTools works.
 */

/** What a route of the anoTools answers a business pod, and what it answers when a server, a bucket or the database gave no answer that can be used, in time. */
export const BUSINESS = 'not for a business pod';
export const UNAVAILABLE = 'anotools unavailable';

/** What is answered while a tool's photos are off, and when the AI server's line is full. */
export const OFF = 'photos are off';
export const BUSY = 'anotools busy';

/**
 * The label of the encryption of a tool's photo: it makes the key, and
 * it goes in front of the authenticated data of each size, which is this
 * label, the entry's id and the size's number, one byte. A wallet builds
 * the same bytes to open a size, so a size that is handed out as another
 * entry's, as another size or as a keeper's does not open. A picture of
 * a tool's own is encrypted under the same label, with its own id in
 * the place of the entry's id.
 */
const PHOTO_LABEL = 'masterpod/tool-photo/v1';
const PHOTO_LABEL_BYTES = Buffer.from(PHOTO_LABEL, 'utf8');

/** The name of the column that holds SigLIP 2's numbers of an entry's photo, as it is bound into their encryption. */
const NUMBERS = 'numbers';

/** The three facts that the wallet read from the photo's file: what a press that came as a form upload says of its photo. */
const PHOTO_FACTS = ['takenAt', 'takenKnown', 'place'];

/** The parts of a photo in a press with a body as JSON: the sizes by the names of a keeper's three, and the three facts. */
const PHOTO_PARTS = ['thumbnail', 'medium', 'original', ...PHOTO_FACTS];

/** How many entries one request for photos names at the most. */
const ENTRIES_MAX = 30;

/**
 * The time limits, in milliseconds. The doormen in front of this server
 * wait 30 seconds for its answer, so a press gets 25, counted from the
 * moment this server has it, and each call its own limit or what is
 * left of the 25 seconds, whichever is less (the press's clock,
 * `left`). They are the keepers' limits: one size at the redraw server,
 * or a photo's whole file there, which has the keepers' longer limit
 * (REDRAW_PHOTO_MS of keepers.service.js); the picture check of an
 * anoCloudTool's photo; a photo's words and numbers at the AI server,
 * up to 30 small pictures or the heads of some photos read from
 * Cloudflare at the same moment, and one 720-pixel picture or one whole
 * file read from there. A press that asks a model, or that has a layout
 * made, has the press's clock for its checks alone: its answer is a
 * stream, which has no limit on its whole.
 */
const REDRAW_MS = 5_000;
const JUDGE_MS = 10_000;
const DESCRIBE_MS = 10_000;
const SMALL_READS_MS = 5_000;
export const ONE_READ_MS = 8_000;

/** True when a tool's photos are on: the tools' two buckets are set, and the image scanner is on. */
export function photosAreOn() {
  return photoBucketsAreSet() && scannerIsOn();
}

/** One line for the log at the start: whether a tool's photos are on, and why not. It names the two buckets and no key. */
export function whetherPhotosAreOn() {
  if (!photoBucketsAreSet()) return "anotools: photos off (the seven settings of the buckets of the anoTools' photos, ANOTOOLS_R2_... and ANOTOOLS_GOOGLE_..., are not set)";
  if (!scannerIsOn()) return 'anotools: photos off (the buckets are set, but the image scanner is off: PICTURE_REDRAW_URL and PICTURE_CHECK_URL are not set)';
  return `anotools: photos on, ${env.anotools.photosPerDay} a pod in 24 hours; files at ${env.anotools.r2.endpoint} in ${env.anotools.r2.bucket} and at Google in ${env.anotools.google.bucket}`;
}

/** One log line for a call that was not made because its press's time was over, and the press's refusal. */
export function outOfTime(which) {
  console.log(`anotools: ${which} was not started: the press's time was over`);
  return refuse(503, UNAVAILABLE);
}

/** The sizes that a tool keeps of a photo, in the order in which they lie in the photo's file: the small picture and the 720-pixel picture, and the full photo too for a tool whose full_photo is true. */
export function sizesOf(tool) {
  return tool.fullPhoto ? SIZES : SIZES.slice(0, 2);
}

/** The authenticated data of one size of an entry's photo: the label, the entry's id and the size's number, one byte. For a picture of a tool's own, the picture's id stands in the place of the entry's. */
export function photoAad(entryId, number) {
  return Buffer.concat([PHOTO_LABEL_BYTES, entryId, Buffer.from([number])]);
}

/** The facts of its photo in what an entry says, { takenAt, takenKnown, place, gemmaTags, gemmaText }; or null for an entry that says none. */
export function photoIn(said) {
  return isObject(said) && isObject(said.photo) ? said.photo : null;
}

/** SigLIP 2's numbers of an entry's photo, their 4,608 bytes, as the bytes of the row's column numbers: encrypted with the tool's key, as what the entry says is. */
export function sealNumbers(key, toolId, entryId, numbers) {
  return encryptWithToolKey(key, NUMBERS, toolId, entryId, numbers);
}

/** The opposite of sealNumbers: the numbers' bytes, or null when the column does not open with this key for this tool and this entry. */
export function openNumbers(key, toolId, entryId, sealed) {
  return decryptWithToolKey(key, NUMBERS, toolId, entryId, sealed);
}

/** One size of a photo out of its field: the JPEG's bytes, or null when the field is not base64 of a JPEG within that size's bytes and pixels. */
export function decodePicture(value, size) {
  const bytes = decodeBase64(value, size.maxBytes);
  return bytes !== null && pictureProblem({ contentType: 'image/jpeg', bytes }, size.maxSide) === null ? bytes : null;
}

/** The place out of its field: { latitude, longitude }, null when the press names none, undefined when the field is no place on the earth. */
function decodePlace(value) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return undefined;
  const { latitude, longitude } = value;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : undefined;
}

/**
 * What a press that came as a form upload says of its photo: { facts },
 * or { reason }, the words of the refusal. The photo itself came as
 * bytes, in the upload's part `photo`. `sent` is the press's `photo`:
 *
 *   takenAt     the day and time the photo was taken, as the camera
 *               wrote them, YYYY-MM-DDTHH:MM:SS with no time zone; the
 *               phone's own day and time when the file named none
 *   takenKnown  whether the photo's file named that day and time
 *   place       { latitude, longitude } when the file named a place;
 *               absent or null otherwise
 *
 * `facts` is { takenAt, takenKnown, place }. The reasons, in the order
 * of the checks: `invalid photo` when what came is no object or holds
 * another part; `invalid takenAt`, `invalid takenKnown`, `invalid
 * place`.
 */
export function checkPhotoFacts(sent) {
  if (!isObject(sent) || !Object.keys(sent).every((name) => PHOTO_FACTS.includes(name))) return { reason: 'invalid photo' };
  if (!isTakenAt(sent.takenAt)) return { reason: 'invalid takenAt' };
  if (typeof sent.takenKnown !== 'boolean') return { reason: 'invalid takenKnown' };
  const place = decodePlace(sent.place);
  if (place === undefined) return { reason: 'invalid place' };
  return { facts: { takenAt: sent.takenAt, takenKnown: sent.takenKnown, place } };
}

/**
 * The photo that a press with a body as JSON carries, held against the
 * tool: { photo }, or { reason }, the words of the refusal. A wallet
 * page that was loaded before the upgrade sends a photo so. `sent` is
 * the press's `photo`:
 *
 *   thumbnail, medium  the small picture and the 720-pixel picture, each
 *                      a JPEG as base64, the longer side at most 320 and
 *                      720 pixels
 *   original           the full photo, at 4,096 pixels at the most: there
 *                      for a tool that keeps the full photo, and not
 *                      there for any other tool
 *   takenAt            the day and time the photo was taken, as the
 *                      camera wrote them, YYYY-MM-DDTHH:MM:SS with no
 *                      time zone; the phone's own day and time when the
 *                      file named none
 *   takenKnown         whether the photo's file named that day and time
 *   place              { latitude, longitude } when the file named a
 *                      place; absent or null otherwise
 *
 * `photo` is { pictures, takenAt, takenKnown, place }, the pictures as
 * Buffers in the order of the tool's sizes. The reasons, in the order of
 * the checks: `invalid photo` when what came is no object, holds another
 * part, or has not exactly the sizes that the tool keeps; `invalid
 * thumbnail`, `invalid medium` or `invalid original` for a size that is
 * no JPEG within its bounds; `invalid takenAt`, `invalid takenKnown`,
 * `invalid place`.
 */
export function checkPhoto(tool, sent) {
  if (!isObject(sent) || !Object.keys(sent).every((name) => PHOTO_PARTS.includes(name))) return { reason: 'invalid photo' };
  const sizes = sizesOf(tool);
  if (!SIZES.every((size) => Object.hasOwn(sent, size.name) === sizes.includes(size))) return { reason: 'invalid photo' };
  const pictures = [];
  for (const size of sizes) {
    const bytes = decodePicture(sent[size.name], size);
    if (bytes === null) return { reason: `invalid ${size.name}` };
    pictures.push(bytes);
  }
  if (!isTakenAt(sent.takenAt)) return { reason: 'invalid takenAt' };
  if (typeof sent.takenKnown !== 'boolean') return { reason: 'invalid takenKnown' };
  const place = decodePlace(sent.place);
  if (place === undefined) return { reason: 'invalid place' };
  return { photo: { pictures, takenAt: sent.takenAt, takenKnown: sent.takenKnown, place } };
}

/**
 * Deletes the file of a save that did not end in a row: at Cloudflare,
 * and with `atGoogle` also at Google, where it is deleted only when the
 * write there was started. The answer does not wait for it; a delete
 * that fails leaves its line in the log and the file where it is. Such
 * a file belongs to no entry then.
 */
export function dropFile(fileName, atGoogle) {
  deleteFile('cloudflare', fileName, CLOUDFLARE_MS)
    .then(() => (atGoogle ? deleteFile('google', fileName, GOOGLE_MS) : true))
    .catch(() => {});
}

/**
 * Brings the photo of a save into the two buckets. `photo` is the photo
 * of the press and `left` is the press's clock. For a form upload,
 * `photo` is { file, takenAt, takenKnown, place }, the file as
 * { bytes, kind }; for a body as JSON it is what checkPhoto made of the
 * press's photo, with the sizes as `pictures`.
 * The steps: the redraw server draws the sizes that the tool keeps from
 * the file, in one call (the sizes of a body as JSON go there at the
 * same moment, one call each); for an anoCloudTool the redrawn 720-pixel
 * picture passes the picture check (checkedForOthers); the same picture goes to the AI server, whose
 * model writes its tags and text and whose second model, SigLIP 2, makes
 * its numbers; each redrawn size is encrypted to the pod's own public
 * key, or to the anoCloudTool's, and they are joined into one file, the small picture first; the
 * file is written to the bucket at Cloudflare and then to the bucket at
 * Google.
 *
 * Returns { fileName, sizeBytes, numbers, gemmaTags, gemmaText }: the
 * name of the file, the lengths of the encrypted sizes in their order,
 * SigLIP 2's numbers as their 4,608 bytes, and the model's words. Or
 * { refusal }, with nothing left in a bucket that this server can take
 * away again:
 *
 *   400 photo unreadable       the redraw server could not read the
 *                              file as a picture
 *   400 invalid thumbnail | medium | original
 *                              for a body as JSON: the redraw server
 *                              could not open that size
 *   422 picture stopped: <rule>
 *                              for an anoCloudTool: the picture check
 *                              stopped it
 *   503 anotools busy          the AI server's line is full
 *   503 anotools unavailable   the redraw server, the AI server or a
 *                              bucket gave no answer that can be used,
 *                              in time
 *
 * The file's name is the pod's id, the tool's id, the entry's id and 8
 * random bytes of this try, so that a second try never writes over or
 * deletes the file of the first. When a write fails, the file is
 * deleted again where it may have arrived. The caller does the same
 * (dropFile) when the entry's row is not written.
 */
export async function storePhoto({ anopod, tool, entryId, photo, left }) {
  const sizes = sizesOf(tool);

  // The redraw server.
  const drawn = photo.file === undefined ? await redrawSizes(photo.pictures, sizes, left) : await redrawFile(photo.file, sizes, left);
  if (drawn.refusal) return { refusal: drawn.refusal };
  const { redrawn } = drawn;
  const stopped = await checkedForOthers(tool, redrawn[1], left);
  if (stopped !== null) return { refusal: stopped };

  // The AI server: the model's tags and text and SigLIP 2's numbers, of the redrawn 720-pixel picture.
  const describeMs = left(DESCRIBE_MS);
  if (describeMs === 0) return { refusal: outOfTime('describe') };
  const described = await describeKeeper(redrawn[1], describeMs);
  if (described.busy) return { refusal: refuse(503, BUSY) };
  if (described.failed) return { refusal: refuse(503, UNAVAILABLE) };

  // The lock of each size and the one file, to Cloudflare and then to Google.
  const fileName = `${toHex(anopod.anopodId)}/${toHex(tool.toolId)}/${toHex(entryId)}-${randomBytes(8).toString('hex')}`;
  const written = await writeSizes({ anopod, tool, fileName, id: entryId, redrawn, sizes, left });
  if (written.refusal) return { refusal: written.refusal };
  return { fileName, sizeBytes: written.sizeBytes, numbers: described.numbers, gemmaTags: described.tags, gemmaText: described.text };
}

/**
 * The picture check of a photo or of a picture of the tool's own that goes
 * into an anoCloudTool: null when it passed, and for an ordinary anoTool,
 * whose pictures only its own pod is handed, with no look at it.
 * `picture` is the 720-pixel picture as the redraw server drew it, from
 * the one file that the press brought: the other sizes are drawn from the
 * same file. Otherwise the refusal: 422 picture stopped: <rule>, whose
 * rule the wallet has a sentence for, as for a picture on a site; or 503
 * anotools unavailable when the AI server gave no answer that can be used,
 * in time.
 */
export async function checkedForOthers(tool, picture, left) {
  if (tool.cloud === null) return null;
  const judgeMs = left(JUDGE_MS);
  if (judgeMs === 0) return outOfTime('the picture check');
  const refusal = await judgePicture(picture, judgeMs);
  return refusal === null || refusal.status === 422 ? refusal : refuse(503, UNAVAILABLE);
}

/**
 * Has the redraw server draw the sizes that a tool keeps from the one
 * picture that a form upload brought: a photo's file, or a picture of
 * 720 pixels that the wallet drew. `file` is { bytes, kind }, `sizes`
 * the sizes, the smallest first, and `left` the press's clock. One
 * call. Returns { redrawn }, the fresh JPEGs in the order of the sizes,
 * or { refusal }: 400 photo unreadable when the redraw server could not
 * read the picture; 503 anotools unavailable when it gave no answer
 * that can be used, in time.
 */
export async function redrawFile(file, sizes, left) {
  const drawn = await redrawPhoto(file.bytes, file.kind, sizes, left(REDRAW_PHOTO_MS));
  if (drawn.notAPicture) return { refusal: refuse(400, UNREADABLE) };
  if (drawn.failed) return { refusal: refuse(503, UNAVAILABLE) };
  return { redrawn: drawn.pictures };
}

/**
 * Has the redraw server draw the sizes of one photo, or of one picture
 * of a tool's own, again, as a body as JSON brought them: the sizes at
 * the same moment, one call each.
 * `pictures` are the JPEGs as they came, in the order of `sizes`, and
 * `left` is the press's clock. Returns { redrawn }, the fresh JPEGs in
 * that order, or { refusal }: 400 invalid thumbnail | medium | original
 * for a size that the redraw server could not open, whatever became of
 * the other calls; 503 anotools unavailable when the redraw server gave
 * no answer that can be used, in time.
 */
export async function redrawSizes(pictures, sizes, left) {
  const drawn = await Promise.all(sizes.map((size, index) => redrawPicture(pictures[index], size.maxSide, size.maxBytes, left(REDRAW_MS))));
  const unread = drawn.findIndex((one) => one.notAPicture);
  if (unread !== -1) return { refusal: refuse(400, `invalid ${sizes[unread].name}`) };
  if (drawn.some((one) => one.failed)) return { refusal: refuse(503, UNAVAILABLE) };
  return { redrawn: drawn.map((one) => one.bytes) };
}

/**
 * Encrypts the redrawn sizes of one photo, or of one picture of a
 * tool's own, each to the pod's own public key, or in an anoCloudTool
 * to the tool's (photoKeyFor), joins them into one file, the small
 * picture first, and writes that file under `fileName` to the tools'
 * bucket at Cloudflare and then to the one at Google. `id` is what the
 * encryption of each size is bound to: the entry's id for a photo, the
 * picture's id for a picture of the tool's own. Returns { sizeBytes },
 * the lengths of the encrypted sizes in their order, or { refusal },
 * 503 anotools unavailable, with nothing left in a bucket that this
 * server can take away again: when a write fails, the file is deleted
 * again where it may have arrived.
 */
export async function writeSizes({ anopod, tool, fileName, id, redrawn, sizes, left }) {
  let sealed;
  try {
    const recipient = photoKeyFor(anopod, tool.cloud);
    sealed = redrawn.map((bytes, index) => encryptToAnopodKey(recipient, bytes, PHOTO_LABEL, photoAad(id, sizes[index].number)));
  } catch {
    console.log(`anotools: the encryption failed: the ${tool.cloud === null ? "pod's" : "anoCloudTool's"} own key is no key`);
    return { refusal: refuse(503, UNAVAILABLE) };
  }
  const file = Buffer.concat(sealed);

  // Cloudflare, then Google.
  const cloudflareMs = left(CLOUDFLARE_MS);
  if (cloudflareMs === 0) return { refusal: outOfTime('the write to Cloudflare') };
  if (!(await writeFile('cloudflare', fileName, file, cloudflareMs))) {
    // Cloudflare can have taken the file although its answer never came.
    dropFile(fileName, false);
    return { refusal: refuse(503, UNAVAILABLE) };
  }
  const googleMs = left(GOOGLE_MS);
  if (googleMs === 0) {
    dropFile(fileName, false);
    return { refusal: outOfTime('the write to Google') };
  }
  if (!(await writeFile('google', fileName, file, googleMs))) {
    dropFile(fileName, true);
    return { refusal: refuse(503, UNAVAILABLE) };
  }
  return { sizeBytes: sealed.map((one) => one.length) };
}

/** The ids of a request's entries as Buffers: 1 to ENTRIES_MAX ids, each once; null for anything else. */
function decodeIds(sent) {
  if (!Array.isArray(sent) || sent.length < 1 || sent.length > ENTRIES_MAX) return null;
  const ids = sent.map(decodeId);
  return ids.includes(null) || new Set(ids.map(toHex)).size !== ids.length ? null : ids;
}

/** What the two routes below check first, in this order: { toolId, entryIds }, or { refusal }. */
function asked(anopod, body) {
  if (anopod.business) return { refusal: refuse(403, BUSINESS) };
  if (!photosAreOn()) return { refusal: refuse(503, OFF) };
  const toolId = decodeId(body.toolId);
  if (toolId === null) return { refusal: refuse(400, 'invalid toolId') };
  const entryIds = decodeIds(body.entryIds);
  if (entryIds === null) return { refusal: refuse(400, 'invalid entryIds') };
  return { toolId, entryIds };
}

/**
 * Where the photos of the entries `entryIds` lie that the caller may be
 * handed: { files }, as findEntryFiles of anotools.queries.js returns
 * them, or { refusal }. `request` is the request's body, and
 * `ofDocument` is photosOfDocument() of anotools.documents.js: that file
 * needs this one, so the routes' handlers hand its function in.
 *
 * Of an ordinary anoTool and of one's own anoCloudTool that is every
 * one of them. Anybody else in an anoCloudTool is handed the photo of
 * an entry that they saved themselves, and of every entry when a list
 * that everybody may fill shows all (seenThrough of
 * anocloudtools.access.js). A request that names a document of the tool
 * is about the photos in that document: then it carries the tool's key,
 * with which the document is opened, and is handed the photos of the
 * document's entries, when the caller may open the document. An entry
 * that the caller may not see is answered as one that has no photo.
 */
async function filesFor(anopod, tool, entryIds, request, ofDocument) {
  if (tool.cloud === null || tool.cloud.mine) return { files: await findEntryFiles(tool.toolId, entryIds, null) };
  if (request.documentId !== undefined && request.documentId !== null) return ofDocument(anopod, tool, entryIds, request);
  const seen = seenThrough(tool.buttons, tool.cloud);
  return { files: await findEntryFiles(tool.toolId, entryIds, seen.entries ? null : anopod.anopodId) };
}

/**
 * POST /get-anotool-photos (setup). Body { toolId, entryIds, size }, and in
 * an anoCloudTool for the photos of a document also { documentId, toolKey }:
 *
 *   toolId    a tool that the caller uses
 *   entryIds  the ids of 1 to 30 entries of that tool, each once
 *   size      `thumbnail`, the small picture, or `medium`, the 720-pixel
 *             picture, which is handed out for one entry at a time
 *   documentId, toolKey
 *             a document of the anoCloudTool that the caller may open, and
 *             the tool's key: the entries are those of the document, which
 *             the caller's own lists may not show
 *
 * 200 { photos }: one for each id, in the order of the ids, each
 * { entryId, picture }: that size of the entry's photo as it lies in the
 * photo's file, encrypted to the pod's own key, or to the anoCloudTool's,
 * as base64. `picture` is
 * null for an entry that has no photo, that is not there or has ended,
 * that the caller may not see,
 * or whose file Cloudflare does not have. The sizes are read from
 * Cloudflare at the same moment, each by its place in its file. The full
 * photo is handed out by no route. But for the photos of a document this
 * request carries no tool's key:
 * what it hands out only the pod's wallet can open, or the wallets of the
 * people in the anoCloudTool, and what it reads of
 * a row is readable.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 503 photos are off; 400 invalid toolId; 400 invalid entryIds; 400
 * invalid size, also for more than one entry with `medium`; 404 tool not
 * found; for the photos of a document those of photosOfDocument; 503
 * anotools unavailable when a read from Cloudflare failed.
 */
export async function photos(anopod, body, ofDocument) {
  const request = asked(anopod, body);
  if (request.refusal) return request.refusal;
  const { toolId, entryIds } = request;
  const size = SIZES.slice(0, 2).find((one) => one.name === body.size);
  if (size === undefined || (size.number === 2 && entryIds.length > 1)) return refuse(400, 'invalid size');
  const tool = await findToolForPress(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, TOOL_GONE);
  const found = await filesFor(anopod, tool, entryIds, body, ofDocument);
  if (found.refusal) return found.refusal;

  const rowById = new Map(found.files.map((row) => [toHex(row.entryId), row]));
  const read = await Promise.all(
    entryIds.map((entryId) => {
      const row = rowById.get(toHex(entryId));
      if (row === undefined) return { missing: true };
      const start = row.sizeBytes.slice(0, size.number - 1).reduce((sum, length) => sum + length, 0);
      return readRange(row.fileName, start, row.sizeBytes[size.number - 1], size.number === 1 ? SMALL_READS_MS : ONE_READ_MS);
    }),
  );
  if (read.some((one) => one.failed)) return refuse(503, UNAVAILABLE);
  return ok(200, { photos: entryIds.map((entryId, index) => ({ entryId: toHex(entryId), picture: read[index].missing ? null : read[index].bytes.toString('base64') })) });
}

/**
 * POST /get-anotool-photo-heads (setup). Body { toolId, entryIds }: a
 * tool that the caller uses, and the ids of 1 to 30 of its entries, each
 * once; and in an anoCloudTool for the photos of a document also
 * { documentId, toolKey }, as /get-anotool-photos takes them.
 *
 * 200 { photos }: one for each id, in the order of the ids, each
 * { entryId, heads }: the head of each size of the entry's photo, in the
 * order in which the sizes lie in the photo's file, each as base64. A
 * head is the first 1,601 bytes of an encrypted size: the one-time
 * public key and the ML-KEM ciphertext. From it and the private half of
 * the pod's key, or of the anoCloudTool's, the wallet works out the key that the size was
 * encrypted under, which it hands to this server with a press that has
 * this server work on that photo (src/crypto/handed-key.js). `heads` is
 * null for an entry that has no photo, that is not there or has ended,
 * that the caller may not see, or whose file Cloudflare does not have.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 503 photos are off; 400 invalid toolId; 400 invalid entryIds; 404
 * tool not found; for the photos of a document those of
 * photosOfDocument; 503 anotools unavailable when a read from
 * Cloudflare failed.
 */
export async function photoHeads(anopod, body, ofDocument) {
  const request = asked(anopod, body);
  if (request.refusal) return request.refusal;
  const { toolId, entryIds } = request;
  const tool = await findToolForPress(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, TOOL_GONE);
  const found = await filesFor(anopod, tool, entryIds, body, ofDocument);
  if (found.refusal) return found.refusal;

  const rowById = new Map(found.files.map((row) => [toHex(row.entryId), row]));
  const read = await Promise.all(
    entryIds.map((entryId) => {
      const row = rowById.get(toHex(entryId));
      if (row === undefined) return [{ missing: true }];
      return Promise.all(row.sizeBytes.map((_, index) => readRange(row.fileName, row.sizeBytes.slice(0, index).reduce((sum, one) => sum + one, 0), HEAD_BYTES, SMALL_READS_MS)));
    }),
  );
  if (read.some((heads) => heads.some((one) => one.failed))) return refuse(503, UNAVAILABLE);
  return ok(200, {
    photos: entryIds.map((entryId, index) => ({
      entryId: toHex(entryId),
      heads: read[index].some((one) => one.missing) ? null : read[index].map((one) => one.bytes.toString('base64')),
    })),
  });
}
