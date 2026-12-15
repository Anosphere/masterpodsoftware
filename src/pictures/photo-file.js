import { env } from '../config/env.js';
import { decodeDigest, sha256 } from '../crypto/hash.js';
import { imageSize, pictureKind } from '../util/images.js';
import { refuse } from '../util/result.js';
import { PHOTO_TOO_LARGE } from '../auth/photo-upload.js';

/**
 * A photo's file as a form upload brought it (src/auth/photo-upload.js):
 * a keeper's photo, and the photo of a press of an anoTool's button. The
 * file is as the phone has it, a camera's own file among them, so this
 * server looks at it before it hands it to the redraw server, which draws
 * the kept pictures from it (src/keepers/keepers.servers.js redrawPhoto).
 */

/**
 * The most pixels that a photo's file may have on a side, and in all:
 * 16,383 is the most that the redraw server takes on a side, and
 * 67,108,864 is 8,192 times 8,192. They stand here and are no settings:
 * the redraw server holds the same two numbers (its MAX_PHOTO_SIDE and
 * MAX_PHOTO_PIXELS), and a file that passes here has to pass there.
 */
export const PHOTO_MAX_SIDE = 16_383;
export const PHOTO_MAX_PIXELS = 67_108_864;

/** What is answered for a file whose first bytes are none of a JPEG's, a PNG's or a WebP's, and for one that cannot be read as a picture. */
export const WRONG_KIND = 'wrong photo kind';
export const UNREADABLE = 'photo unreadable';

/**
 * Holds the photo of a form upload against the route's object. `photo`
 * is the bytes of the part `photo`, or null when no such part came.
 * `body` is the route's object, which names the photo:
 *
 *   photoBytes   the file's number of bytes, 1 to MAX_PHOTO_BYTES
 *   photoSha256  the SHA-256 of the file's bytes, as 64 hex characters
 *                (base64 is taken too, as for every byte string of a
 *                request)
 *
 * Both stand inside the signed request, so a photo that passes here is
 * the one that the two signatures were made over. Returns { kind }, the
 * file's kind by its own first bytes, image/jpeg, image/png or
 * image/webp; or { refusal }, in the order of the checks:
 *
 *   400 invalid photoBytes   no whole number of 1 to MAX_PHOTO_BYTES
 *   400 invalid photoSha256  no SHA-256
 *   400 invalid photo        no photo came, or what came has another
 *                            number of bytes or another SHA-256
 *   400 wrong photo kind     the first bytes are none of a JPEG's, a
 *                            PNG's or a WebP's
 *   400 photo unreadable     the file's own header names no width and
 *                            height
 *   413 photo too large      the header names more than PHOTO_MAX_SIDE
 *                            pixels on a side, or more than
 *                            PHOTO_MAX_PIXELS pixels in all
 *
 * Only the header is read. Whether the file can be drawn is the redraw
 * server's to say.
 */
export function checkPhotoFile(photo, body) {
  if (!Number.isInteger(body.photoBytes) || body.photoBytes < 1 || body.photoBytes > env.maxPhotoBytes) return { refusal: refuse(400, 'invalid photoBytes') };
  const digest = decodeDigest(body.photoSha256);
  if (digest === null) return { refusal: refuse(400, 'invalid photoSha256') };
  if (photo === null || photo.length !== body.photoBytes || !sha256(photo).equals(digest)) return { refusal: refuse(400, 'invalid photo') };
  const kind = pictureKind(photo);
  if (kind === null) return { refusal: refuse(400, WRONG_KIND) };
  const size = imageSize(kind, photo);
  if (size === null) return { refusal: refuse(400, UNREADABLE) };
  if (size.width > PHOTO_MAX_SIDE || size.height > PHOTO_MAX_SIDE || size.width * size.height > PHOTO_MAX_PIXELS) return { refusal: refuse(413, PHOTO_TOO_LARGE) };
  return { kind };
}
