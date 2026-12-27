/**
 * The rules of a tool of the anoStore that this server and the script
 * that adds a tool both hold: what a folder's name and a file's path can
 * be, how a file is cut into pieces, and the form of the first three
 * lines of a tool's about.md.
 */

/** How many bytes of a file one piece holds: every piece but the last. */
export const FILE_PIECE_BYTES = 1_048_576;

/** The longest path of a file inside a tool's folder, in characters. */
export const FILE_PATH_MAX_CHARS = 200;

/** The longest title of a tool, and the longest of its one sentence, in characters. */
export const TITLE_MAX_CHARS = 40;
export const SENTENCE_MAX_CHARS = 120;

/** The largest about.md, in bytes. */
export const ABOUT_MAX_BYTES = 20_000;

const FOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PATH_PART = /^[a-z0-9][a-z0-9._-]*$/;

/** True for a text that can be the name of a tool's folder: 1 to 40 small letters, digits and hyphens, a letter or a digit first. */
export function isFolderName(text) {
  return typeof text === 'string' && FOLDER_NAME.test(text);
}

/**
 * What keeps a folder's name from being the name of a tool that is put
 * up new, as sentences for the script; none for a name that can be one.
 * The folder's name is the first part of the host name under which the
 * wallet's servers serve the tool's files, so two kinds of name that
 * isFolderName takes are refused for a new tool. A name that ends with a
 * hyphen: by the rules of DNS a part of a host name ends with a letter
 * or a digit. And a name that begins with xn--: a host name with letters
 * outside the English alphabet is written in that form, and some
 * versions of Safari on an iPhone open no page under a host name whose
 * first part begins so. A tool that has such a name keeps it: it is
 * served and updated under the name that it has.
 */
export function newFolderNameFaults(text) {
  const faults = [];
  if (!isFolderName(text)) return faults;
  if (text.endsWith('-')) faults.push(`The folder's own name ends with a hyphen, which the first part of a host name cannot: ${text}`);
  if (text.startsWith('xn--')) faults.push(`The folder's own name begins with xn--, and Safari on an iPhone may not open a tool under such a name: ${text}`);
  return faults;
}

/** True for a text that can be the path of a file inside a tool's folder: parts of small letters, digits, hyphens, underscores and dots, each with a letter or a digit first, with slashes between them. */
export function isFilePath(text) {
  return typeof text === 'string' && text.length <= FILE_PATH_MAX_CHARS && text.split('/').every((part) => PATH_PART.test(part));
}

/** How many pieces a file of `bytes` bytes has. */
export function piecesOf(bytes) {
  return Math.ceil(bytes / FILE_PIECE_BYTES);
}

/**
 * The first three lines of a tool's about.md: { title, sentence,
 * cloudEnabled }. `faults` gets a sentence for each line that is not in
 * its form, and the property of such a line is null.
 */
export function topOfAbout(text, faults) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 3);
  const title = /^Title: (.+)$/.exec(lines[0] ?? '')?.[1].trim() ?? null;
  const sentence = /^One sentence: (.+)$/.exec(lines[1] ?? '')?.[1].trim() ?? null;
  const cloud = /^Cloud enabled: (yes|no)$/.exec(lines[2] ?? '')?.[1] ?? null;
  const top = { title, sentence, cloudEnabled: cloud === null ? null : cloud === 'yes' };
  if (title === null || [...title].length < 1 || [...title].length > TITLE_MAX_CHARS) {
    faults.push(`about.md, line 1, has to be "Title: " and the title, 1 to ${TITLE_MAX_CHARS} characters`);
    top.title = null;
  }
  if (sentence === null || [...sentence].length < 1 || [...sentence].length > SENTENCE_MAX_CHARS) {
    faults.push(`about.md, line 2, has to be "One sentence: " and one sentence of at most ${SENTENCE_MAX_CHARS} characters`);
    top.sentence = null;
  }
  if (cloud === null) faults.push('about.md, line 3, has to be "Cloud enabled: yes" or "Cloud enabled: no"');
  return top;
}
