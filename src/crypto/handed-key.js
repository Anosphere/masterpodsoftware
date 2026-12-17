import { createDecipheriv } from 'node:crypto';
import { ANOPOD_KEY_OVERHEAD_BYTES } from './anopod-key.js';

/**
 * Opening with a handed key: one piece that anopod-key.js encrypted to a
 * pod's own public key, or to an anoCloudTool's, opened by this server with
 * the 32 bytes that a wallet which holds the private half handed it in a
 * signed request. What follows speaks of a pod's key and holds for both.
 *
 * This server holds no private half of a pod's key, so it cannot open
 * what anopod-key.js made. The pod's wallet can: from the head of a
 * piece, its first 1,601 bytes, and the private half of the pod's key it
 * works out the key that the piece was encrypted under, as it does when
 * it opens the piece itself. When a member has this server work on a
 * photo that a tool saved (src/anotools/), the wallet works that key out
 * and sends it, and not the private half of the pod's key. A handed key
 * opens the one piece that it was made for: one size of one photo.
 *
 * The key is used in the memory of that one request and is written
 * nowhere: not to the database, not to a log, not to a disk. The caller
 * writes zeros over its bytes when the request is answered.
 *
 * The wire form of a piece is anopod-key.js's: the one-time P-256 public
 * key (33 bytes) and the ML-KEM-1024 ciphertext (1,568), which are the
 * head, then the iv (12), the ciphertext and the tag (16). This file
 * reads the iv, the ciphertext and the tag, and nothing of the head.
 *
 * All of it is built into Node, so nothing here needs a dependency.
 */

/** A handed key has 32 bytes. */
export const HANDED_KEY_BYTES = 32;

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The head of a piece: the one-time public key and the ML-KEM ciphertext, 1,601 bytes. A wallet works the piece's key out from them. */
export const HEAD_BYTES = ANOPOD_KEY_OVERHEAD_BYTES - IV_BYTES - TAG_BYTES;

/**
 * `sealed`, a piece in the wire form of anopod-key.js, opened with the
 * handed key `key`, 32 bytes, and with `aad`, the authenticated data
 * that the piece was encrypted with: the plaintext, or null when the
 * piece does not open. It does not open under another key, with other
 * authenticated data, when a byte of it was changed, or when it is too
 * short to hold a head, an iv and a tag.
 */
export function openWithHandedKey(sealed, key, aad) {
  if (key.length !== HANDED_KEY_BYTES || sealed.length < ANOPOD_KEY_OVERHEAD_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(HEAD_BYTES, HEAD_BYTES + IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(HEAD_BYTES + IV_BYTES, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}
