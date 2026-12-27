import { FILE_PIECE_BYTES, isFilePath, isFolderName, piecesOf } from './anostore-rules.js';
import { findStoreFile, readStoreFilePieces } from './anostore.queries.js';

/**
 * The files of the tools of the anoStore, handed out by a GET with
 * nothing signed: a tool's files are the same for everybody, and a page
 * loads them by their addresses alone. A file lies in the database in
 * pieces of FILE_PIECE_BYTES, and is sent piece by piece, so that a file
 * of hundreds of megabytes is never in this server's memory whole.
 *
 * A file can change: the update run of scripts/anostore.js writes other
 * bytes under the same path. So every answer that names a file carries
 * the file's ETag, which is the SHA-256 of its bytes, and a browser that
 * has kept the file asks with If-None-Match whether it has changed: for
 * a file that has not, the answer is 304 with no body.
 */

/** How many pieces are read from the database in one statement while a file is sent. */
const PIECES_A_READ = 4;

/** The ETag of a file: the SHA-256 of its bytes as 64 hex characters, in double quotes. It names one version of the file: the same bytes always have the same ETag, on every server. */
function etagOf(sha256) {
  return `"${sha256.toString('hex')}"`;
}

/**
 * True when an If-None-Match header names the file's ETag: the header is
 * `*`, or a list in which one entry is the ETag. An entry in the weak
 * form, W/"...", counts as the same one: nginx on the wallet's servers
 * turns an ETag into that form when it compresses an answer, and a
 * browser asks with the form that it was given.
 */
function namesEtag(header, etag) {
  if (typeof header !== 'string') return false;
  const value = header.trim();
  if (value === '*') return true;
  return value.split(',').some((entry) => entry.trim().replace(/^W\//, '') === etag);
}

/** The bytes that a Range header asks for of a file of `total` bytes: { first, last }; undefined for no header; null for a range that the file has not. */
function rangeOf(header, total) {
  if (header === undefined) return undefined;
  const match = typeof header === 'string' ? /^bytes=([0-9]{0,15})-([0-9]{0,15})$/.exec(header.trim()) : null;
  if (match === null || (match[1] === '' && match[2] === '')) return undefined;
  if (match[1] === '') {
    const count = Number(match[2]);
    return count === 0 || total === 0 ? null : { first: Math.max(0, total - count), last: total - 1 };
  }
  const first = Number(match[1]);
  const last = match[2] === '' ? total - 1 : Math.min(Number(match[2]), total - 1);
  return first >= total || last < first ? null : { first, last };
}

/**
 * GET /anostore-file/<the folder's name>/<path> (no session). `asked` is
 * what the request's headers ask: { range, ifNoneMatch, ifRange }, the
 * headers Range, If-None-Match and If-Range, each undefined when the
 * request has none. Returns { status, headers, pieces }:
 *
 *   200   the whole file; 206 the asked range, with Content-Range
 *   304   the file has the ETag that If-None-Match names: no body
 *   404   no such tool, no such file, or a name that cannot be one
 *   416   a range that the file has not, with the file's length
 *
 * A 200, a 206 and a 304 carry the file's ETag. If-None-Match is looked
 * at first: a request that names the file's ETag is answered 304, with a
 * Range too. A Range that comes with an If-Range counts only when the
 * If-Range is the file's ETag in its strong form: a browser that has a
 * part of a file asks for the rest that way, and when the file has
 * changed since, it gets the whole file and not the rest of other bytes.
 *
 * `pieces` is null for an answer with no body, and else a function that
 * gives the answer's bytes part by part: each call resolves with the next
 * Buffer, or with null when all are given.
 */
export async function file(folder, path, asked = {}) {
  const none = (status, headers = {}) => ({ status, headers, pieces: null });
  if (!isFolderName(folder) || !isFilePath(path)) return none(404);
  const found = await findStoreFile(folder, path);
  if (found === null) return none(404);
  const etag = etagOf(found.sha256);
  if (namesEtag(asked.ifNoneMatch, etag)) return none(304, { etag });
  const ranged = asked.ifRange === undefined || (typeof asked.ifRange === 'string' && asked.ifRange.trim() === etag);
  const range = ranged ? rangeOf(asked.range, found.bytes) : undefined;
  if (range === null) return none(416, { 'content-range': `bytes */${found.bytes}` });
  const first = range === undefined ? 0 : range.first;
  const last = range === undefined ? found.bytes - 1 : range.last;
  const headers = { 'content-length': String(last - first + 1), 'accept-ranges': 'bytes', etag };
  if (range !== undefined) headers['content-range'] = `bytes ${first}-${last}/${found.bytes}`;
  if (found.bytes === 0) return { status: 200, headers, pieces: null };
  let number = Math.floor(first / FILE_PIECE_BYTES);
  const lastPiece = Math.min(Math.floor(last / FILE_PIECE_BYTES), piecesOf(found.bytes) - 1);
  let waiting = [];
  const pieces = async () => {
    if (waiting.length === 0) {
      if (number > lastPiece) return null;
      const to = Math.min(lastPiece, number + PIECES_A_READ - 1);
      waiting = await readStoreFilePieces(found.fileId, number, to);
      // An update that was written while this file was being sent has deleted the rest of it: the answer breaks off.
      if (waiting.length !== to - number + 1) throw new Error('a piece of a file of the anoStore is not in the database');
    }
    const piece = waiting.shift();
    const start = number * FILE_PIECE_BYTES;
    number += 1;
    return piece.subarray(Math.max(0, first - start), Math.min(piece.length, last - start + 1));
  };
  return { status: range === undefined ? 200 : 206, headers, pieces };
}
