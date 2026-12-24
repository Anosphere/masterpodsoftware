import { createCipheriv, createDecipheriv } from 'node:crypto';
import { freshKeyTo } from './anopod-key.js';

/**
 * A blob of the anoStore: everything that one added tool has saved at one
 * moment, encrypted in pieces. It is the form of an encrypted video
 * (video-pieces.js), with a label of its own: one key for the whole blob,
 * made to a public key whose private half this server never has; each
 * piece encrypted by itself with AES-256-GCM under that key, its nonce
 * its number; the label and the blob's id authenticated with each piece;
 * and 16 bytes that only the right key makes again, against which a key
 * that a wallet hands over is held.
 */

const BLOB_LABEL = 'masterpod/anostore-blob/v1';
const BLOB_LABEL_BYTES = Buffer.from(BLOB_LABEL, 'utf8');

/** How many bytes of a blob one piece holds: every piece but the last. */
export const BLOB_PIECE_BYTES = 1_048_576;
export const BLOB_HEAD_BYTES = 1601;
export const BLOB_KEY_BYTES = 32;
const TAG_BYTES = 16;

function nonceOf(number) {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(number), 4);
  return nonce;
}

const CHECK_NONCE = Buffer.alloc(12, 0xff);

function authenticated(blobId) {
  return Buffer.concat([BLOB_LABEL_BYTES, blobId]);
}

/** The 16 bytes that only the key `key` makes for the blob `blobId`. */
export function blobKeyCheck(key, blobId) {
  const cipher = createCipheriv('aes-256-gcm', key, CHECK_NONCE, { authTagLength: TAG_BYTES });
  cipher.setAAD(authenticated(blobId));
  cipher.final();
  return cipher.getAuthTag();
}

/** Begins the encryption of the blob `blobId` to `recipient`, { p256, mlkem }: { head, check, seal(number, plain), end() }. */
export function beginBlobEncryption(recipient, blobId) {
  const { head, key } = freshKeyTo(recipient, BLOB_LABEL);
  const aad = authenticated(blobId);
  return {
    head,
    check: blobKeyCheck(key, blobId),
    seal(number, plain) {
      const cipher = createCipheriv('aes-256-gcm', key, nonceOf(number), { authTagLength: TAG_BYTES });
      cipher.setAAD(aad);
      return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    },
    end() {
      key.fill(0);
    },
  };
}

/** The piece `number` of the blob `blobId`, decrypted with `key`, or null when it does not decrypt. */
export function openBlobPiece(sealed, key, blobId, number) {
  if (key.length !== BLOB_KEY_BYTES || sealed.length < TAG_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', key, nonceOf(number), { authTagLength: TAG_BYTES });
  decipher.setAAD(authenticated(blobId));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}
