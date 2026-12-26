import { ACTIVE_DAILY_USERS_PATH, countActive } from '../analytics/active-daily-users.js';
import { findById } from '../anopods/anopods.queries.js';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { decodeId } from '../util/ids.js';
import { answer, refuse } from '../util/result.js';
import { insertNonce } from './nonces.queries.js';
import { parseSignedRequest, verifySignatures } from './signed-request.js';

/** A nonce is 16 to 32 bytes. */
const nonceLength = (n) => n >= 16 && n <= 32;

/**
 * The eight checks of a signed request, spec section 3, run in order,
 * stopping at the first that fails. `signed` is the signed request,
 * { payload, signatures }, as it was parsed from the request, and `path`
 * is the path of the route that it came to. Returns { anopod, body }: the
 * caller's anopods row (anopods.queries.js anopodRow) and `payload.body`,
 * the route's own object. Or { refusal }, the refusal of the first check
 * that failed.
 *
 * The checks run at the moment this function is called, and the seventh
 * writes the request's nonce: so it is called once for a request. A
 * request whose body is JSON is checked by requireSession below. A form
 * upload is checked when its file's part begins, before a byte of the
 * file is kept (src/auth/photo-upload.js).
 *
 * A request that has passed all eight makes its pod an active daily user
 * of the current UTC day (src/analytics/active-daily-users.js), but for
 * the analytics page's own request for the numbers. The request does not
 * wait for that, and a failure of it does not fail the request.
 */
export async function checkSession(signed, path) {
  // 1. Shape.
  const parsed = parseSignedRequest(signed);
  if (parsed.reason) return { refusal: refuse(400, parsed.reason) };
  const { payload, signatures } = parsed;

  // 2. The pod.
  const anopodId = decodeId(payload.anopodId);
  const anopod = anopodId === null ? null : await findById(anopodId);
  if (anopod === null) return { refusal: refuse(401, 'unknown anopod') };

  // 3. The session is alive.
  if (anopod.ephemeralExpiresAt.getTime() <= Date.now()) {
    return { refusal: refuse(401, 'session expired') };
  }

  // 4. The signed path is this route.
  if (payload.path !== path) return { refusal: refuse(401, 'path mismatch') };

  // 5. The timestamp is within the window, either way.
  const timestamp = Date.parse(payload.timestamp);
  if (Number.isNaN(timestamp) || Math.abs(timestamp - Date.now()) > env.timestampWindowSeconds * 1000) {
    return { refusal: refuse(401, 'timestamp outside window') };
  }

  // 6. Both signatures, by the session keys on the row.
  if (!verifySignatures(payload, signatures, anopod.ephemeralAuthKey, anopod.ephemeralAuthKeyPq)) {
    return { refusal: refuse(401, 'bad signature') };
  }

  // 7. The nonce is new. It is kept twice the window, past which the
  //    timestamp check refuses the request anyway.
  const nonce = decodeBytes(payload.nonce, nonceLength);
  if (nonce === null) return { refusal: refuse(400, 'invalid nonce') };
  const expiresAt = new Date(Date.now() + 2 * env.timestampWindowSeconds * 1000);
  if (!(await insertNonce(anopodId, nonce, expiresAt))) return { refusal: refuse(401, 'replay') };

  // The pod is an active daily user of this UTC day. Looking at the
  // numbers makes nobody one.
  if (path !== ACTIVE_DAILY_USERS_PATH) countActive(anopodId);

  // 8. The caller, and the route's object.
  return { anopod, body: payload.body };
}

/**
 * The session middleware of spec section 3. Runs the eight checks in order
 * and stops at the first failure; on success `req.anopod` is the caller's
 * anopods row (anopods.queries.js anopodRow) and `req.body` is
 * `payload.body`, the route's own object, so a handler reads the caller
 * from req.anopod and nothing else.
 *
 * A form upload came through takePhotoUpload or takeVideoPart first
 * (src/auth/photo-upload.js). When it carried its file, its checks ran at
 * the moment the file's part began, and what they gave stands on the
 * request as `req.sessionChecked`: it is answered here, at the request's
 * end, and the checks do not run a second time.
 */
export async function requireSession(req, res, next) {
  const checked = req.sessionChecked ?? (await checkSession(req.body, req.baseUrl + req.path));
  if (checked.refusal) return answer(res, checked.refusal);
  req.anopod = checked.anopod;
  req.body = checked.body;
  next();
}
