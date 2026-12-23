import { createCipheriv, createDecipheriv } from 'node:crypto';
import { freshKeyTo } from './anopod-key.js';

/**
 * A video, encrypted in pieces. A converted video is tens of megabytes,
 * and a player asks for it in byte ranges: so it is cut into pieces of
 * one fixed length, and each piece is encrypted by itself, so that minute
 * 3 can be decrypted without the minutes before it.
 *
 * One key for the whole video. It is made as the key of one size of a
 * keeper is (anopod-key.js freshKeyTo): to a key pair whose private half
 * this server never has. For a video keeper that is the anoPod's own
 * pair. For the video of a post on a personal site it is a pair that the
 * owner's wallet made for that one video and that the wallets of the
 * site's followers work out too, and for a chat's video a pair that the
 * wallets of the chat's members work out. A wallet that holds the
 * private half works the key out from the video's head, its first 1,601
 * bytes, as it does for a keeper's picture. This server has the key in
 * its memory while it encrypts, and lets it go then. To play the video,
 * the wallet hands the key of that one video over in a signed request
 * (src/videos/), and this server decrypts each piece on its way out.
 *
 * The stored form of a video: the head (1,601 bytes), then the pieces one
 * after the other, each the ciphertext of its plaintext and a tag of 16
 * bytes. Every piece but the last holds VIDEO_PIECE_BYTES bytes of the
 * video. A piece is encrypted with AES-256-GCM under the video's key.
 * Its nonce is its number: four zero bytes, then the number as eight
 * bytes, the high byte first, counted from 0. The key is fresh for each
 * video, so no nonce is used twice under one key. Authenticated with
 * each piece are the label and the video's id: a piece that is handed out
 * as another video's, or at another place of its own video, does not
 * decrypt. A video keeper's stored form is one file in the keepers' two
 * buckets. A post's video and a chat's lie in the database: the head in
 * the video's row, and each piece in a row of its own.
 *
 * The still picture of a personal site's video and of a chat's is
 * encrypted under the video's key too, as one more ciphertext with its
 * tag (sealStill): its nonce is twelve bytes of 0xfe, which no piece's
 * number gives and the check of a key does not have, and the label and
 * the video's id are authenticated with it. A wallet that has worked
 * the video's key out opens it; this server never does.
 *
 * A wallet's key is checked before a play is written with it, without a
 * read of the video: the video's row keeps 16 bytes that only the right
 * key makes again (keyCheck). They are the tag of an encryption of
 * nothing under the key, with a nonce that no piece has, and say nothing
 * of the key.
 *
 * All of it is built into Node, so nothing here needs a dependency.
 */

/** The label of a video's encryption: it makes the key, and it stands first in the authenticated data of each piece. */
const VIDEO_LABEL = 'masterpod/video/v1';
const VIDEO_LABEL_BYTES = Buffer.from(VIDEO_LABEL, 'utf8');

/** How many bytes of a video one piece holds: every piece but the last. */
export const VIDEO_PIECE_BYTES = 1_048_576;

/** The head of a stored video, from which a wallet works out the video's key: the one-time public key (33 bytes) and the ML-KEM ciphertext (1,568). */
export const VIDEO_HEAD_BYTES = 1601;

/** A video's key has 32 bytes, and the check of a key 16. */
export const VIDEO_KEY_BYTES = 32;
export const VIDEO_KEY_CHECK_BYTES = 16;

const TAG_BYTES = 16;

/** The nonce of the piece `number`: four zero bytes and the number, eight bytes, the high byte first. */
function nonceOf(number) {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(number), 4);
  return nonce;
}

/** The nonce of the check of a key: twelve bytes of 0xff, which no piece's number gives. */
const CHECK_NONCE = Buffer.alloc(12, 0xff);

/** The nonce of a video's still picture: twelve bytes of 0xfe, which no piece's number gives either. */
const STILL_NONCE = Buffer.alloc(12, 0xfe);

/** The authenticated data of every piece of the video `videoId`, a Buffer of 32 bytes. */
function authenticated(videoId) {
  return Buffer.concat([VIDEO_LABEL_BYTES, videoId]);
}

/** How many pieces a video of `bytes` bytes has. */
export function piecesOf(bytes) {
  return Math.ceil(bytes / VIDEO_PIECE_BYTES);
}

/** How many bytes the stored form of a video of `bytes` bytes has: the head, the video's bytes and a tag for each piece. */
export function storedBytesOf(bytes) {
  return VIDEO_HEAD_BYTES + bytes + piecesOf(bytes) * TAG_BYTES;
}

/** Where the piece `number` of a video of `bytes` bytes lies in the stored form: { start, length }, the first byte and how many. */
export function storedPlaceOf(number, bytes) {
  const plain = Math.min(VIDEO_PIECE_BYTES, bytes - number * VIDEO_PIECE_BYTES);
  return { start: VIDEO_HEAD_BYTES + number * (VIDEO_PIECE_BYTES + TAG_BYTES), length: plain + TAG_BYTES };
}

/** The 16 bytes that only the key `key` makes for the video `videoId`: a video's row keeps them, and a key that a wallet hands over is held against them. */
export function keyCheck(key, videoId) {
  const cipher = createCipheriv('aes-256-gcm', key, CHECK_NONCE, { authTagLength: TAG_BYTES });
  cipher.setAAD(authenticated(videoId));
  cipher.final();
  return cipher.getAuthTag();
}

/**
 * Begins the encryption of the video `videoId` to `recipient`,
 * { p256, mlkem } as raw Buffers: a fresh key for this one video.
 * Returns { head, check, seal, sealStill, end }: the head of the stored
 * form; the check of the key, for the video's row; seal(number, plain),
 * which gives the stored form of the piece `number`, the ciphertext and
 * its tag; sealStill(plain), which gives the video's still picture as
 * its ciphertext and its tag; and end(), which writes zeros over the
 * key. Throws when a half of the recipient's key is not a key of its
 * kind.
 */
export function beginVideoEncryption(recipient, videoId) {
  const { head, key } = freshKeyTo(recipient, VIDEO_LABEL);
  const aad = authenticated(videoId);
  return {
    head,
    check: keyCheck(key, videoId),
    seal(number, plain) {
      const cipher = createCipheriv('aes-256-gcm', key, nonceOf(number), { authTagLength: TAG_BYTES });
      cipher.setAAD(aad);
      return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    },
    sealStill(plain) {
      const cipher = createCipheriv('aes-256-gcm', key, STILL_NONCE, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad);
      return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    },
    end() {
      key.fill(0);
    },
  };
}

/**
 * True when `recipient`, { p256, mlkem } as raw Buffers, is a public key
 * that a video can be encrypted to: a point of the curve P-256 and an
 * ML-KEM-1024 key of the right length. One key is made to it and let go.
 */
export function isVideoRecipient(recipient) {
  try {
    freshKeyTo(recipient, VIDEO_LABEL).key.fill(0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The piece `number` of the video `videoId` as it is stored, `sealed`,
 * decrypted with the key `key`, 32 bytes: the piece's bytes of the
 * video, or null when the piece does not decrypt: under another key, as
 * another video's piece, at another number, or with a byte changed.
 */
export function openVideoPiece(sealed, key, videoId, number) {
  if (key.length !== VIDEO_KEY_BYTES || sealed.length < TAG_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', key, nonceOf(number), { authTagLength: TAG_BYTES });
  decipher.setAAD(authenticated(videoId));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}
