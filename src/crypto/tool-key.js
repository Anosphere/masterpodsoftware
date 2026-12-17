import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encrypting with a tool's key: AES-256-GCM under 32 bytes that arrive in
 * a signed request and are gone when the request is answered. A tool is
 * an anoTool, a small app of a member's own (src/anotools/), and its key
 * is 32 bytes that the pod's wallet works out for that one tool, or for a
 * tool that several members use together the wallet of each of them. This
 * server takes the key as it comes, uses it in the memory of that one
 * request and writes it nowhere: not to the database, not to a log, not
 * to a disk. So what this file makes cannot be opened from the database,
 * and this server opens it only while a request that carries the key
 * runs. What it opened of a tool's entries for a list stands readable in
 * the database until the tool was not used for five minutes
 * (src/anotools/anotools.readable.js).
 *
 * Of this server's three encryptions it is the one that this server also
 * opens. The other two, hybrid.js and anopod-key.js, encrypt to a public
 * key whose private half this server never holds.
 *
 * The form is the one in which a wallet writes what it encrypts: a
 * random iv of 12 bytes, the ciphertext, the tag of 16 bytes.
 * Authenticated with them are a label, a slash and the name of the
 * column that the bytes are written to, then the tool's id and the id
 * of the row. So bytes that are moved to another tool, handed out as
 * another row, or put into the row's other encrypted column do not open.
 * There are two labels: one for the columns of an entry, and one for
 * the columns of a document, so that a column of the one never opens as
 * a column of the other.
 *
 * All of it is built into Node, so nothing here needs a dependency.
 */

/** The label of the encryption of an entry's columns. A label stands first in the authenticated data. */
const LABEL = 'masterpod/tool-entry/v1';

/** The label of the encryption of a document's two columns, its title and its content (src/anotools/anotools.documents.js). */
export const DOCUMENT_LABEL = 'masterpod/tool-document/v1';

/** A tool's key has 32 bytes. */
export const TOOL_KEY_BYTES = 32;

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** What one encryption adds to its plaintext: the iv (12) and the tag (16). */
const TOOL_KEY_OVERHEAD_BYTES = IV_BYTES + TAG_BYTES;

/** The authenticated data of one column of one row: the label, a slash and the column's name, the tool's id, the row's id. */
function authenticated(label, column, toolId, entryId) {
  return Buffer.concat([Buffer.from(`${label}/${column}`, 'utf8'), toolId, entryId]);
}

/**
 * `plaintext` encrypted with the tool's key `key`, 32 bytes, for the
 * column `column` of the row `entryId` of the tool `toolId`, both ids as
 * Buffers of 32 bytes: iv || ciphertext || tag, a Buffer of
 * plaintext.length + TOOL_KEY_OVERHEAD_BYTES bytes. Every call takes a
 * fresh iv. `label` is the label of an entry's columns unless the caller
 * names the label of a document's.
 */
export function encryptWithToolKey(key, column, toolId, entryId, plaintext, label = LABEL) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(authenticated(label, column, toolId, entryId));
  return Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

/**
 * The opposite of encryptWithToolKey: the plaintext, or null when the
 * bytes do not open. They do not open under another key, under another
 * label, for another column, tool or row than the one they were
 * encrypted for, when a byte of them was changed, or when they are too
 * short to hold an iv and a tag.
 */
export function decryptWithToolKey(key, column, toolId, entryId, sealed, label = LABEL) {
  if (sealed.length < TOOL_KEY_OVERHEAD_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAAD(authenticated(label, column, toolId, entryId));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}
