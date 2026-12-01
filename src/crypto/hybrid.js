import { createCipheriv, createPublicKey, diffieHellman, encapsulate, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Encrypting to a hybrid public key: X25519 with ML-KEM-1024 (FIPS 203).
 * The one thing this server ever encrypts for somebody else: a picture of
 * a personal site's post, to the site's key, after the picture check
 * (spec section 43). It is the keyholders' hybrid encryption (keyholder
 * spec 7.1), which a wallet already makes and opens: the wallet's
 * encryptToHybrid and decryptFromHybrid (web_app
 * src/app/services/crypto.service.ts). So a wallet opens what this file
 * makes with the code it has.
 *
 * All of it is built into Node 24, so nothing here needs a dependency:
 * X25519, ML-KEM-1024 (crypto.encapsulate), HKDF-SHA-256 and AES-256-GCM.
 * This server only encrypts. It holds no private half of any such key and
 * cannot open what it made.
 *
 * How one encryption goes, for a recipient R with the public halves
 * R.x25519 (32 bytes) and R.mlkem (1568 bytes):
 *   - a fresh X25519 pair e, made for this one encryption;
 *   - ss1 = X25519(e, R.x25519), 32 bytes;
 *   - (ct, ss2) = ML-KEM-1024 encapsulation to R.mlkem: ct is 1568 bytes,
 *     ss2 32;
 *   - key = HKDF-SHA-256(ss1 || ss2, salt = e.public || ct,
 *     info = 'keyholder/hybrid/v1', 32 bytes);
 *   - AES-256-GCM under that key, with a random 12-byte iv and the
 *     caller's `aad` as authenticated data.
 * The wire form: e.public (32) || ct (1568) || iv (12) || ciphertext ||
 * tag (16), which is HYBRID_OVERHEAD_BYTES more than the plaintext.
 *
 * OpenSSL takes public keys as SubjectPublicKeyInfo (SPKI) DER. For a
 * fixed algorithm and key length that is a constant prefix in front of the
 * raw bytes, as in signatures.js. The two prefixes below were read off
 * keys that Node generated itself when this module was written.
 */

/** The lengths of a hybrid public key's two halves, raw. */
export const X25519_PUBLIC_BYTES = 32;
export const ML_KEM_1024_PUBLIC_BYTES = 1568;

/** What one encryption adds to its plaintext: e.public (32), the ML-KEM ciphertext (1568), the iv (12) and the tag (16). */
export const HYBRID_OVERHEAD_BYTES = 1628;

// SPKI DER = SEQUENCE { AlgorithmIdentifier, BIT STRING { 0x00, raw key } }.
// id-X25519 (1.3.101.110)
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
// id-alg-ml-kem-1024 (2.16.840.1.101.3.4.4.3)
const ML_KEM_1024_SPKI_PREFIX = Buffer.from('30820632300b06096086480165030404030382062100', 'hex');

/** The HKDF info of the keyholders' hybrid encryption; the wallet's is the same string. */
const HYBRID_INFO = 'keyholder/hybrid/v1';

const IV_BYTES = 12;

/** The two halves of a recipient's key as KeyObjects. Throws when a half is not a key of its kind. */
function keyObjectsOf(recipient) {
  if (recipient.x25519.length !== X25519_PUBLIC_BYTES || recipient.mlkem.length !== ML_KEM_1024_PUBLIC_BYTES) {
    throw new TypeError('a hybrid public key is 32 bytes of X25519 and 1568 bytes of ML-KEM-1024');
  }
  return {
    x25519: createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, recipient.x25519]), format: 'der', type: 'spki' }),
    mlkem: createPublicKey({ key: Buffer.concat([ML_KEM_1024_SPKI_PREFIX, recipient.mlkem]), format: 'der', type: 'spki' }),
  };
}

/**
 * `plaintext` encrypted to `recipient`, { x25519, mlkem } as raw Buffers,
 * with `aad` as authenticated data: the wire form of the head of this
 * file, a Buffer of plaintext.length + HYBRID_OVERHEAD_BYTES bytes. Every
 * call makes a fresh pair and a fresh encapsulation, so every plaintext
 * goes under a key of its own, which is gone when the call returns.
 * Throws when a half of the recipient's key is not a key of its kind, or
 * is one that X25519 refuses (a point of small order).
 */
export function encryptToHybrid(recipient, plaintext, aad) {
  const keys = keyObjectsOf(recipient);
  const ephemeral = generateKeyPairSync('x25519');
  const ephemeralPublic = ephemeral.publicKey.export({ type: 'spki', format: 'der' }).subarray(X25519_SPKI_PREFIX.length);
  const ss1 = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: keys.x25519 });
  const { sharedKey: ss2, ciphertext } = encapsulate(keys.mlkem);
  const key = Buffer.from(hkdfSync('sha256', Buffer.concat([ss1, ss2]), Buffer.concat([ephemeralPublic, ciphertext]), HYBRID_INFO, 32));
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([ephemeralPublic, ciphertext, iv, sealed]);
}

/**
 * True when this server can encrypt to `recipient`, { x25519, mlkem } as
 * raw Buffers: both halves have their length, Node takes each as a key of
 * its kind, and one encryption of nothing goes through. A key that passes
 * here does not make encryptToHybrid throw later.
 */
export function isHybridPublicKey(recipient) {
  try {
    encryptToHybrid(recipient, Buffer.alloc(0), Buffer.alloc(0));
    return true;
  } catch {
    return false;
  }
}
