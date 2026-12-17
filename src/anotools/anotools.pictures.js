import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { HEAD_BYTES } from '../crypto/handed-key.js';
// The keepers' own pieces, used as they are: the bounds of a photo's
// sizes, of which a picture of a tool's own has the first two, and the
// lock of a pod's row.
import { lockAnopod } from '../keepers/keepers.queries.js';
import { SIZES } from '../keepers/keepers.service.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { TOOL_GONE, lockRefusal } from './anocloudtools.access.js';
import { readRange } from './anotools.buckets.js';
import { PICTURE_NAME } from './anotools.layouts.js';
import { BUSINESS, OFF, ONE_READ_MS, UNAVAILABLE, checkedForOthers, decodePicture, dropFile, photosAreOn, redrawFile, redrawSizes, writeSizes } from './anotools.photos.js';
import { countPictures, findPictureHolder, findToolForPress, inTransaction, insertPhotoSave, insertPicture, listPictures, lockToWrite, photosOfLastDay } from './anotools.queries.js';
import { whenFree } from './anotools.readable.js';

/**
 * A picture of a tool's own: a picture that a member puts into a tool,
 * such as a logo, and that the tool's page and the layouts of its
 * documents show by its name. "Save a picture", the anoSkill
 * save_picture, takes one, and the route /get-anotool-pictures hands a
 * pod's wallet what it needs to show a tool's pictures and to open them.
 *
 * A picture goes the way of a tool's photo (anotools.photos.js) but for
 * one step. The wallet sends it as one picture of 720 pixels that it
 * drew, as bytes, in the clear, in a form upload
 * (src/auth/photo-upload.js). This server has the redraw server draw
 * the picture's two sizes from it, each a fresh JPEG: a small picture
 * (the longer side at 320 pixels at the most) and a picture of 720
 * pixels. A wallet page that was loaded before the upgrade sends the
 * two sizes itself, in a body as JSON, and each of those is drawn
 * again. This server encrypts each redrawn size to the pod's own public
 * key and writes them as one file, the small picture first, to the
 * tools' bucket at Cloudflare and then to the one at Google. The AI
 * server is not asked for words: no model writes about a picture of the
 * tool's own. In an anoCloudTool, whose pictures everybody in it is
 * shown, the picture goes through the picture check and is encrypted to
 * the tool's own public key, as a photo of it is. The encryption is a
 * photo's, with the picture's id, 32 random bytes that this server
 * makes, in the place of the entry's id, so a wallet opens a picture as
 * it opens a photo.
 *
 * What stays of a picture. In the two buckets, the file, which only the
 * pod's wallet can open, or the wallets of the people in the
 * anoCloudTool. In its row of anotool_pictures, readable: its id, the
 * tool, the pod, its name, the file's name, the two lengths, the moment
 * of the save and the moment of its end. The name comes from the row of
 * the button that saved it. A shared tool does not carry a picture.
 *
 * A tool holds 5 pictures at the most. A picture counts as one of the
 * photos that a pod saves into its tools in 24 hours
 * (ANOTOOLS_PHOTOS_PER_DAY). It has no end date of its own, also in a
 * tool that keeps its entries for one year: it ends when a new upload
 * under the same name takes its place and when its tool is deleted, and
 * the timer then deletes its file and its row (anotools.timer.js). No
 * anoSkill takes a picture away without putting another in its place.
 *
 * While a tool's photos are off, "Save a picture" and
 * /get-anotool-pictures answer `503 photos are off`.
 */

/** A tool holds at most this many pictures of its own. It stands here and is no setting: another number would change what a tool is. */
const PICTURES_MAX = 5;

/** The two sizes of a picture of a tool's own, in the order in which they lie in its file: the small picture and the 720-pixel picture. */
const PICTURE_SIZES = SIZES.slice(0, 2);

/** The refusal of a pod that has saved its photos of 24 hours: with `nextAt`, the moment at which it can save one more, and `perDay`, the limit. */
function tooMany(day) {
  return { ...refuse(429, 'too many photos today'), nextAt: day.nextAt.toISOString(), perDay: env.anotools.photosPerDay };
}

/**
 * A press of a button of the anoSkill save_picture. `press` is { anopod,
 * tool, settings, body, left, file }: the caller, the tool, the settings
 * of the button's row, the press's body, the press's clock, and for a
 * press that came as a form upload its picture, { bytes, kind }. The
 * row's `picture` is the picture's name: 1 to 20 small letters, digits
 * or underscores, the first a letter. The picture is the upload's part
 * `photo`, and of the body this anoSkill then takes nothing. From a
 * wallet page that was loaded before the upgrade the body, as JSON,
 * holds { thumbnail, medium }: the small picture and the 720-pixel
 * picture, each a JPEG as base64, the longer side at most 320 and 720
 * pixels; an anoCloudTool takes no picture in that form. The press carries
 * no tool's key.
 *
 * 201 { name, pictureId, savedAt } when the picture is saved. The
 * tool's picture of that name, when there was one, has ended with it.
 * The refusals, in the order of the checks:
 *
 *   503 photos are off          a tool's photos are off
 *   503 anotools unavailable    the button's row names no picture; with
 *                               one line in the log
 *   400 invalid photo           a body as JSON for an anoCloudTool
 *   400 invalid thumbnail | medium
 *                               in a body as JSON: a size is no JPEG
 *                               within its bounds; also a size that the
 *                               redraw server could not open
 *   409 too many pictures       the tool has its 5 pictures and none of
 *                               the row's name
 *   429 too many photos today   the pod saved ANOTOOLS_PHOTOS_PER_DAY
 *                               photos into its tools in the last 24
 *                               hours; with `nextAt` and `perDay`
 *   400 photo unreadable        the redraw server could not read the
 *                               picture of a form upload
 *   422 picture stopped: <rule>
 *                               in an anoCloudTool: the picture check
 *                               stopped it
 *   503 anotools unavailable    the redraw server, the AI server or a
 *                               bucket gave no
 *                               answer that can be used, in time
 *   404 tool not found          the tool was deleted while the press was
 *                               on its way, or the caller was taken out
 *                               of the anoCloudTool
 *   409 tool changed            a change of the anoCloudTool was kept
 *                               while the press was on its way
 *
 * It follows a save with a photo step by step (anotools.save.js). The
 * tool's pictures and the day's photos are looked at once before the
 * slow work; then the picture is brought into the two buckets; and the
 * row is written last, in one transaction that locks the pod's row and
 * then the tool's row and looks at both counts once more. That
 * transaction gives the tool's picture of that name its end at this
 * moment, writes the new picture's row, and writes the row of
 * anotool_photo_saves that counts the picture for the pod's 24 hours.
 * When the row is not written, the picture's file is deleted again in
 * both buckets.
 */
export async function savePicture({ anopod, tool, settings, body, left, file }) {
  if (!photosAreOn()) return refuse(503, OFF);
  const name = typeof settings.picture === 'string' && PICTURE_NAME.test(settings.picture) ? settings.picture : null;
  if (name === null) {
    console.log("anotools: save picture failed: the button's row names no picture");
    return refuse(503, UNAVAILABLE);
  }
  // A body as JSON brings the two sizes; a form upload brought the one picture as bytes.
  const pictures = [];
  if (file === undefined && tool.cloud !== null) return refuse(400, 'invalid photo');
  if (file === undefined) {
    for (const size of PICTURE_SIZES) {
      const bytes = decodePicture(body[size.name], size);
      if (bytes === null) return refuse(400, `invalid ${size.name}`);
      pictures.push(bytes);
    }
  }

  // The tool's pictures and the day's photos, once before the slow work. They are asked again below, under the locks.
  const held = await countPictures(tool.toolId, name);
  if (held.pictures >= PICTURES_MAX && !held.named) return refuse(409, 'too many pictures');
  const day = await photosOfLastDay(anopod.anopodId, env.anotools.photosPerDay);
  if (day.saved >= env.anotools.photosPerDay) return tooMany(day);

  // The picture: drawn again, encrypted, and written to Cloudflare and then to Google.
  const drawn = file === undefined ? await redrawSizes(pictures, PICTURE_SIZES, left) : await redrawFile(file, PICTURE_SIZES, left);
  if (drawn.refusal) return drawn.refusal;
  const refused = await checkedForOthers(tool, drawn.redrawn[1], left);
  if (refused !== null) return refused;
  const pictureId = randomId();
  const fileName = `${toHex(anopod.anopodId)}/${toHex(tool.toolId)}/${toHex(pictureId)}-${randomBytes(8).toString('hex')}`;
  const written = await writeSizes({ anopod, tool, fileName, id: pictureId, redrawn: drawn.redrawn, sizes: PICTURE_SIZES, left });
  if (written.refusal) return written.refusal;

  // The row. The slow work can take its seconds, so the tool and the
  // two counts are read once more here, with the pod's row and then the
  // tool's row locked, and this transaction's client listens for a
  // database that went away meanwhile (inTransaction).
  let outcome;
  try {
    const write = async (client) => {
      await lockAnopod(client, anopod.anopodId);
      const stopped = lockRefusal(await lockToWrite(client, tool, anopod.anopodId));
      if (stopped !== null) return stopped;
      const now = await countPictures(tool.toolId, name, client);
      if (now.pictures >= PICTURES_MAX && !now.named) return refuse(409, 'too many pictures');
      const again = await photosOfLastDay(anopod.anopodId, env.anotools.photosPerDay, client);
      if (again.saved >= env.anotools.photosPerDay) return tooMany(again);
      const savedAt = await insertPicture(client, { pictureId, toolId: tool.toolId, anopodId: anopod.anopodId, name, fileName, sizeBytes: written.sizeBytes });
      await insertPhotoSave(client, anopod.anopodId, pictureId);
      return ok(201, { name, pictureId: toHex(pictureId), savedAt: savedAt.toISOString() });
    };
    outcome = await whenFree(() => inTransaction(write), left);
  } catch (err) {
    // The write threw. When that was at its very end, the row can be
    // there all the same: one look tells. While the look itself fails,
    // the file stays, since a picture may stand on it.
    let now;
    try {
      now = await findPictureHolder(pictureId);
    } catch {
      throw err;
    }
    if (now !== null) return ok(201, { name, pictureId: toHex(pictureId), savedAt: now.savedAt.toISOString() });
    dropFile(fileName, true);
    throw err;
  }
  if (outcome.status !== 201) dropFile(fileName, true);
  return outcome;
}

/**
 * POST /get-anotool-pictures (setup). Body { toolId }: a tool that the
 * caller uses. Everybody in an anoCloudTool is handed its pictures.
 *
 * 200 { pictures }: one for each picture of the tool's own that has not
 * ended, in the order of their names, each { name, pictureId,
 * thumbnail, head }: the picture's name and id; its small size as it
 * lies in the picture's file, encrypted to the pod's own key, or to the
 * anoCloudTool's, as base64; and the head of its 720-pixel size, the
 * first 1,601 bytes of that encrypted size, as base64, from which the
 * wallet works out the key that it hands to this server with the
 * download of a document (src/crypto/handed-key.js). `thumbnail` and
 * `head` are null for a picture whose file Cloudflare does not have.
 * Each picture is one read from Cloudflare, all at the same moment.
 * This request carries no tool's key: what it hands out only the pod's
 * wallet can open, or the wallets of the people in the anoCloudTool,
 * and what it reads of a row is readable.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 503 photos are off; 400 invalid toolId; 404 tool not found; 503
 * anotools unavailable when a read from Cloudflare failed.
 */
export async function pictures(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  if (!photosAreOn()) return refuse(503, OFF);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  if ((await findToolForPress(anopod.anopodId, toolId)) === null) return refuse(404, TOOL_GONE);

  const rows = await listPictures(toolId);
  // The small size and the head of the size after it lie side by side in the file: one read.
  const read = await Promise.all(rows.map((row) => readRange(row.fileName, 0, row.sizeBytes[0] + HEAD_BYTES, ONE_READ_MS)));
  if (read.some((one) => one.failed)) return refuse(503, UNAVAILABLE);
  return ok(200, {
    pictures: rows.map((row, index) => ({
      name: row.name,
      pictureId: toHex(row.pictureId),
      thumbnail: read[index].missing ? null : read[index].bytes.subarray(0, row.sizeBytes[0]).toString('base64'),
      head: read[index].missing ? null : read[index].bytes.subarray(row.sizeBytes[0]).toString('base64'),
    })),
  });
}
