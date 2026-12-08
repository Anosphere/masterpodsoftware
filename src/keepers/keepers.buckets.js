import { createHash, createHmac } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * The two buckets of the keepers. A keeper's file, the three encrypted
 * sizes of one photo, is written to a bucket at Cloudflare and then, the
 * same bytes under the same name, to a bucket at Google. This server
 * reads a size back from Cloudflare alone, by its place in the file, and
 * it never reads at Google: that copy is there for the day Cloudflare
 * has lost a file or closed the account.
 *
 * Both companies take a request that is signed the same way, with an
 * access id and a secret: AWS's signature of the fourth version. So one
 * signing function serves both, written here with node:crypto, and the
 * requests go out with fetch, Node's own. No package. The region is
 * `auto` for both, and the service is `s3`. Cloudflare's address is a
 * setting, because it holds the account's id; Google's is the same for
 * everybody.
 *
 * What this server's two keys may do is set at the two companies, not
 * here: the key for Cloudflare reads and writes objects of that one
 * bucket, and the key for Google can only add an object to that one
 * bucket. It cannot read, list, delete or write over one there. So a
 * file that a failed try left at Google stays.
 *
 * Each call is made once: this code has no second try. Neither company's
 * answer is believed beyond its status and, for a read, its bytes, which
 * are counted. The log gets one line for a call that failed, with the
 * status and the company's own short word for the error, and never a
 * file's name.
 */

/** Google's address for requests that are signed this way. */
const GOOGLE_ENDPOINT = 'https://storage.googleapis.com';

const REGION = 'auto';
const SERVICE = 's3';

/** The SHA-256 of no bytes: what a request without a body names as its body's hash. */
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

/** The most bytes that are read of an answer which is no file: an error's few lines. */
const ERROR_ANSWER_MAX_BYTES = 4096;

/** The two buckets as the calls below take them, or null while the seven settings are not there. */
const cloudflare = env.keepers.r2 === null ? null : Object.freeze({ company: 'Cloudflare', ...env.keepers.r2 });
const google = env.keepers.google === null ? null : Object.freeze({ company: 'Google', endpoint: GOOGLE_ENDPOINT, ...env.keepers.google });

/** True when the seven settings of the two buckets are there. */
export function bucketsAreSet() {
  return cloudflare !== null && google !== null;
}

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hmac = (key, text) => createHmac('sha256', key).update(text, 'utf8').digest();

/** One part of a path as a signature wants it: every byte but letters, digits, hyphen, dot, underscore and tilde written as %XX. */
function encoded(part) {
  return encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * The headers of one signed request, AWS's signature of the fourth
 * version: `host` is the address's host, with its port when it names
 * one, `path` is the request's path as it goes out, already encoded,
 * `bodyHash` is the SHA-256 of the body in hex, and `now` is the moment
 * of the signature. Signed are the host, the body's hash and the moment;
 * the request has no query. Returns the three headers that the request
 * carries for it: x-amz-content-sha256, x-amz-date and authorization.
 * The Host header itself is written by fetch, from the address.
 */
export function signedHeaders({ accessKeyId, secretAccessKey }, method, host, path, bodyHash, now) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'); // 20240413T233005Z
  const day = stamp.slice(0, 8);
  const scope = `${day}/${REGION}/${SERVICE}/aws4_request`;
  const signed = 'host;x-amz-content-sha256;x-amz-date';
  const request = [method, path, '', `host:${host}`, `x-amz-content-sha256:${bodyHash}`, `x-amz-date:${stamp}`, '', signed, bodyHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(request)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), REGION), SERVICE), 'aws4_request');
  return {
    'x-amz-content-sha256': bodyHash,
    'x-amz-date': stamp,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${hmac(key, toSign).toString('hex')}`,
  };
}

/** What went wrong with a call that got no answer, in a few fixed words: no answer in time, or no connection. */
function noAnswer(err, timeoutMs) {
  return err.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `no answer (${typeof err.cause?.code === 'string' ? err.cause.code : err.name})`;
}

/** `status <n>` and the company's own word for the error when its answer names one in plain letters, for the log line. */
function told(status, bytes) {
  const code = /<Code>([A-Za-z]{1,60})<\/Code>/.exec(bytes.toString('latin1'));
  return `status ${status}${code === null ? '' : ` ${code[1]}`}`;
}

/**
 * One signed request to a bucket. `fileName` is a keeper's file's name;
 * `body` is the bytes of a write, null otherwise; `range` is the first
 * and the last byte of a read, null otherwise; no more than `maxBytes`
 * of the answer are taken. Returns { status, bytes, whole }: the answer's
 * status, what was read of its body, and whether that was all of it; or
 * a string saying what went wrong, for the log line. A redirect is not
 * followed. The time limit covers the whole call, the reading of the
 * answer included.
 */
async function call(bucket, method, fileName, { body = null, range = null, maxBytes, timeoutMs }) {
  const address = new URL(bucket.endpoint);
  const path = `/${encoded(bucket.bucket)}/${fileName.split('/').map(encoded).join('/')}`;
  const headers = signedHeaders(bucket, method, address.host, path, body === null ? EMPTY_SHA256 : sha256Hex(body), new Date());
  if (body !== null) headers['content-type'] = 'application/octet-stream';
  if (range !== null) headers.range = `bytes=${range[0]}-${range[1]}`;
  try {
    const response = await fetch(`${address.origin}${path}`, {
      method,
      headers,
      body: body ?? undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const pieces = [];
    let size = 0;
    let whole = true;
    if (response.body !== null) {
      for await (const piece of response.body) {
        if (size + piece.length > maxBytes) {
          // Leaving the loop ends the reading: the rest of the answer is not taken.
          pieces.push(piece.subarray(0, maxBytes - size));
          whole = false;
          break;
        }
        size += piece.length;
        pieces.push(piece);
      }
    }
    return { status: response.status, bytes: Buffer.concat(pieces), whole };
  } catch (err) {
    return noAnswer(err, timeoutMs);
  }
}

/** One log line for a call that failed. The line holds which company, which call and its status, and no file's name. */
function failed(bucket, which, why) {
  console.log(`keepers: ${bucket.company}: ${which} failed: ${why}`);
}

/**
 * Writes a keeper's file to one bucket: one PUT of `bytes` under
 * `fileName`. `company` is 'cloudflare' or 'google'. True when the
 * company answered that it has the file; false otherwise, after one line
 * in the log.
 */
export async function writeFile(company, fileName, bytes, timeoutMs) {
  const bucket = company === 'google' ? google : cloudflare;
  const answer = await call(bucket, 'PUT', fileName, { body: bytes, maxBytes: ERROR_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer !== 'string' && answer.status === 200) return true;
  failed(bucket, 'the write', typeof answer === 'string' ? answer : told(answer.status, answer.bytes));
  return false;
}

/**
 * Reads `length` bytes of a keeper's file at Cloudflare, from the byte
 * `start` on: one GET with a Range. Returns { bytes }, exactly that many
 * bytes; { missing: true } when Cloudflare has no such file, or one that
 * is shorter than that; or { failed: true } for anything else, after one
 * line in the log. A missing file gets its line too.
 */
export async function readRange(fileName, start, length, timeoutMs) {
  const answer = await call(cloudflare, 'GET', fileName, { range: [start, start + length - 1], maxBytes: length, timeoutMs });
  if (typeof answer === 'string') {
    failed(cloudflare, 'the read', answer);
    return { failed: true };
  }
  if (answer.status === 206 && answer.whole && answer.bytes.length === length) return { bytes: answer.bytes };
  if (answer.status === 404 || answer.status === 416 || (answer.status === 206 && answer.whole)) {
    failed(cloudflare, 'the read', answer.status === 206 ? 'status 206 with fewer bytes than the row names' : told(answer.status, answer.bytes));
    return { missing: true };
  }
  failed(cloudflare, 'the read', answer.status === 206 ? 'status 206 with more bytes than were asked for' : told(answer.status, answer.bytes));
  return { failed: true };
}

/**
 * Deletes a keeper's file at Cloudflare: one DELETE. For the file of a
 * try that did not end in a row. True when Cloudflare answered that the
 * file is gone; false otherwise, after one line in the log. There is no
 * such call for Google: this server's key there cannot delete.
 */
export async function deleteFile(fileName, timeoutMs) {
  const answer = await call(cloudflare, 'DELETE', fileName, { maxBytes: ERROR_ANSWER_MAX_BYTES, timeoutMs });
  if (typeof answer !== 'string' && (answer.status === 204 || answer.status === 200)) return true;
  failed(cloudflare, 'the delete', typeof answer === 'string' ? answer : told(answer.status, answer.bytes));
  return false;
}
