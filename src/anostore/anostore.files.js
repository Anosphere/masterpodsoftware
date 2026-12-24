import { FILE_PIECE_BYTES, isFilePath, isFolderName, piecesOf } from './anostore-rules.js';
import { findStoreFile, readStoreFilePieces } from './anostore.queries.js';

/**
 * The files of the tools of the anoStore, handed out by a GET with
 * nothing signed: a tool's files are the same for everybody, and a page
 * loads them by their addresses alone. A file lies in the database in
 * pieces of FILE_PIECE_BYTES, and is sent piece by piece, so that a file
 * of hundreds of megabytes is never in this server's memory whole.
 */

/** How many pieces are read from the database in one statement while a file is sent. */
const PIECES_A_READ = 4;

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
 * GET /anostore-file/<the folder's name>/<path> (no session). `range` is
 * the request's Range header. Returns { status, headers, pieces }:
 *
 *   200   the whole file; 206 the asked range, with Content-Range
 *   404   no such tool, no such file, or a name that cannot be one
 *   416   a range that the file has not, with the file's length
 *
 * `pieces` is null for an answer with no body, and else a function that
 * gives the answer's bytes part by part: each call resolves with the next
 * Buffer, or with null when all are given.
 */
export async function file(folder, path, range) {
  const none = (status, headers = {}) => ({ status, headers, pieces: null });
  if (!isFolderName(folder) || !isFilePath(path)) return none(404);
  const found = await findStoreFile(folder, path);
  if (found === null) return none(404);
  const asked = rangeOf(range, found.bytes);
  if (asked === null) return none(416, { 'content-range': `bytes */${found.bytes}` });
  const first = asked === undefined ? 0 : asked.first;
  const last = asked === undefined ? found.bytes - 1 : asked.last;
  const headers = { 'content-length': String(last - first + 1), 'accept-ranges': 'bytes' };
  if (asked !== undefined) headers['content-range'] = `bytes ${first}-${last}/${found.bytes}`;
  if (found.bytes === 0) return { status: 200, headers, pieces: null };
  let number = Math.floor(first / FILE_PIECE_BYTES);
  const lastPiece = Math.min(Math.floor(last / FILE_PIECE_BYTES), piecesOf(found.bytes) - 1);
  let waiting = [];
  const pieces = async () => {
    if (waiting.length === 0) {
      if (number > lastPiece) return null;
      const to = Math.min(lastPiece, number + PIECES_A_READ - 1);
      waiting = await readStoreFilePieces(found.fileId, number, to);
      if (waiting.length !== to - number + 1) throw new Error('a piece of a file of the anoStore is not in the database');
    }
    const piece = waiting.shift();
    const start = number * FILE_PIECE_BYTES;
    number += 1;
    return piece.subarray(Math.max(0, first - start), Math.min(piece.length, last - start + 1));
  };
  return { status: asked === undefined ? 200 : 206, headers, pieces };
}
