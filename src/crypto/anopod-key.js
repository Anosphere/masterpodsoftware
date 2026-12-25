import { createCipheriv, createECDH, createPublicKey, encapsulate, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Encrypting to an anoPod's own public key: P-256 with ML-KEM-1024
 * (FIPS 203). The key is the pair in the columns chat_public_key and
 * chat_public_key_pq of the pod's row, which the pod's wallet made at its
 * setup and whose private half only that wallet holds. This server
 * encrypts two things to it: the three sizes of a keeper, a photo that a
 * member keeps on their anoPod (src/keepers/), and the two or three
 * sizes of the photo of an entry of an anoTool (src/anotools/). An
 * anoCloudTool, which several members use together, has such a pair of its
 * own (anocloudtools.photo_key and photo_key_pq): its photos are encrypted
 * to that one in the same way, and the private half is had by the wallets
 * of the people in the tool. What is said here of a pod's key holds for it
 * too. A photo that a member sends into a chat is encrypted in the same
 * way to a pair of that one photo's own, whose public half the sender's
 * wallet sends with the photo: the wallets of the chat's members each
 * work the pair out from the room's key and the photo's id
 * (src/chat/chat-photos.service.js).
 *
 * It is the form in which a wallet wraps a chat room's key for a member
 * (wrapRoomKey in web_app src/app/services/crypto.service.ts), with two
 * differences: the caller names the label, and the caller's `aad` is
 * authenticated with the ciphertext. So a wallet opens what this file
 * makes with the pod's chat keys.
 *
 * All of it is built into Node 24, so nothing here needs a dependency:
 * ECDH on P-256, ML-KEM-1024 (crypto.encapsulate), HKDF-SHA-256 and
 * AES-256-GCM. This server only encrypts. It holds no private half of
 * any such key and cannot open what it made. One piece of it can be
 * opened here all the same, with a key that the pod's wallet works out
 * for that piece and hands to this server (handed-key.js). And a chat
 * photo's pair is worked out from the room's key: this server has no
 * room's key but an event room's, so a photo of an event room is the one
 * thing here whose private half it could work out.
 *
 * How one encryption goes, for a recipient R with the public halves
 * R.p256 (33 bytes compressed, or 65 uncompressed) and R.mlkem (1568
 * bytes):
 *   - a fresh P-256 pair e, made for this one encryption;
 *   - ss1 = the x-coordinate of ECDH(e, R.p256), 32 bytes;
 *   - (ct, ss2) = ML-KEM-1024 encapsulation to R.mlkem: ct is 1568 bytes,
 *     ss2 32;
 *   - key = HKDF-SHA-256(ss1 || ss2, an empty salt, info = the caller's
 *     label, 32 bytes);
 *   - AES-256-GCM under that key, with a random 12-byte iv and the
 *     caller's `aad` as authenticated data.
 * The wire form: e.public compressed (33) || ct (1568) || iv (12) ||
 * ciphertext || tag (16), which is ANOPOD_KEY_OVERHEAD_BYTES more than the
 * plaintext.
 */

/** The length of the ML-KEM-1024 half of an anoPod's key, raw. The P-256 half is 33 bytes compressed or 65 uncompressed. */
const ML_KEM_1024_PUBLIC_BYTES = 1568;

/** What one encryption adds to its plaintext: e.public (33), the ML-KEM ciphertext (1568), the iv (12) and the tag (16). */
export const ANOPOD_KEY_OVERHEAD_BYTES = 1629;

// OpenSSL takes a public key as SubjectPublicKeyInfo (SPKI) DER, which for
// a fixed algorithm and key length is a constant prefix in front of the
// raw bytes, as in hybrid.js. id-alg-ml-kem-1024 (2.16.840.1.101.3.4.4.3).
const ML_KEM_1024_SPKI_PREFIX = Buffer.from('30820632300b06096086480165030404030382062100', 'hex');

const IV_BYTES = 12;

/**
 * `plaintext` encrypted to `recipient`, { p256, mlkem } as raw Buffers,
 * under a key that is made with `label` (a string: what kind of thing is
 * encrypted) and with `aad` as authenticated data: the wire form of the
 * head of this file, a Buffer of plaintext.length +
 * ANOPOD_KEY_OVERHEAD_BYTES bytes. Every call makes a fresh pair and a
 * fresh encapsulation, so every plaintext goes under a key of its own,
 * which is gone when the call returns. Throws when a half of the
 * recipient's key is not a key of its kind: a P-256 half that is no point
 * of the curve, an ML-KEM half of another length.
 */
export function encryptToAnopodKey(recipient, plaintext, label, aad) {
  const { head, key } = freshKeyTo(recipient, label);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([head, iv, sealed]);
}

/**
 * A fresh key for one encryption to `recipient`, { p256, mlkem } as raw
 * Buffers, made with `label`: { head, key }. `key` is the 32 bytes that
 * the encryption goes under. `head` is what a wallet that holds the
 * private half works the same key out from: the public half of a pair
 * that is made for this one key, compressed (33 bytes), and the ML-KEM
 * ciphertext (1568), 1,601 bytes together, which stand first in the wire
 * form. Every call makes a fresh pair and a fresh encapsulation. The
 * caller lets the key go when its encryption is done. encryptToAnopodKey
 * makes one key for each plaintext with it; a video, whose pieces are
 * each encrypted by themselves, has one key for all of its pieces
 * (video-pieces.js). Throws when a half of the recipient's key is not a
 * key of its kind.
 */
export function freshKeyTo(recipient, label) {
  if (recipient.mlkem.length !== ML_KEM_1024_PUBLIC_BYTES) {
    throw new TypeError("the ML-KEM-1024 half of an anoPod's key is 1568 bytes");
  }
  const mlkem = createPublicKey({ key: Buffer.concat([ML_KEM_1024_SPKI_PREFIX, recipient.mlkem]), format: 'der', type: 'spki' });
  const ephemeral = createECDH('prime256v1');
  ephemeral.generateKeys();
  const ephemeralPublic = ephemeral.getPublicKey(null, 'compressed');
  // The x-coordinate of the shared point, 32 bytes with its leading zeros. Throws for bytes that are no point of the curve.
  const ss1 = ephemeral.computeSecret(recipient.p256);
  const { sharedKey: ss2, ciphertext } = encapsulate(mlkem);
  const key = Buffer.from(hkdfSync('sha256', Buffer.concat([ss1, ss2]), Buffer.alloc(0), label, 32));
  return { head: Buffer.concat([ephemeralPublic, ciphertext]), key };
}
