import multer from 'multer';
import { env } from '../config/env.js';
import { answer, refuse } from '../util/result.js';
import { checkSession } from './require-session.js';
import { BAD_SHAPE } from './signed-request.js';

/**
 * A form upload: a signed request that brings a photo with it as bytes.
 * Its body has the format in which a browser sends a file together with
 * other fields, multipart/form-data, in two parts and in this order:
 *
 *   request  the signed request, { payload, signatures }, as JSON: what
 *            is the whole body of a request that brings no photo
 *   photo    the photo's file, as bytes
 *
 * The photo is not inside the signed request. The route's object names
 * the photo's number of bytes and the SHA-256 of those bytes, and the
 * route holds what came in the part `photo` against both
 * (src/pictures/photo-file.js checkPhotoFile), so the two signatures
 * cover the photo too.
 *
 * Two routes take a form upload, each beside its body as JSON:
 * /add-keeper and /press-anotool-button. takePhotoUpload stands in front
 * of the session middleware there. A request whose body is not a form
 * upload passes through it untouched.
 *
 * The body is read by the package multer, which is Express's own for
 * form uploads. When the part `photo` begins, the eight checks of a
 * signed request run on what the part `request` held
 * (src/auth/require-session.js checkSession), through multer's own hook
 * for accepting or skipping a file. A photo of a request that passed is
 * read into memory, MAX_PHOTO_BYTES bytes at the most. A photo of a
 * request that failed is skipped: its bytes are thrown away as they
 * come. Either way the request is read to its end, and it is answered
 * then, by the session middleware: so a refusal reaches the caller after
 * the photo has travelled, and the checks ran before a byte of it was
 * kept.
 */

/** The names of the two parts. */
const REQUEST_PART = 'request';
const PHOTO_PART = 'photo';

/** The most bytes of the part `request`: a megabyte, as the limit of a body as JSON allows for everything that is no picture (src/app.js). */
const REQUEST_MAX_BYTES = 1024 * 1024;

/** What is answered for a photo of more bytes than MAX_PHOTO_BYTES, and by a route for a photo whose own header names more pixels than a photo may have. */
export const PHOTO_TOO_LARGE = 'photo too large';

/** The signed request out of the part `request`, as it was parsed; undefined when no such part came before, or when it holds no JSON. */
function signedOf(parts) {
  const text = parts?.[REQUEST_PART];
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * multer, set for the two parts: one field, one file under the name
 * `photo`, the file held in memory. Its hook runs when the file's part
 * begins, with the fields that came before it in req.body: the eight
 * checks run there, what they gave is put on the request as
 * `req.sessionChecked`, and the file is read only when they passed. A
 * check that threw, which is what a database that does not answer makes
 * it do, is put on the request as `req.sessionThrew`, and the file is
 * skipped.
 */
const readParts = multer({
  storage: multer.memoryStorage(),
  limits: { fields: 1, files: 1, parts: 2, fieldSize: REQUEST_MAX_BYTES, fileSize: env.maxPhotoBytes },
  fileFilter(req, file, keep) {
    checkSession(signedOf(req.body), req.baseUrl + req.path).then(
      (checked) => {
        req.sessionChecked = checked;
        keep(null, checked.refusal === undefined);
      },
      (err) => {
        req.sessionThrew = err;
        keep(null, false);
      },
    );
  },
}).single(PHOTO_PART);

/**
 * The middleware in front of requireSession on a route that takes a form
 * upload. For a form upload it reads the two parts, and when the request
 * is read to its end:
 *
 *   req.formUpload  true
 *   req.photo       the bytes of the part `photo`, as a Buffer; null when
 *                   no such part came, and when the request failed its
 *                   checks
 *   req.body        the signed request, as it was parsed from the part
 *                   `request`, for requireSession, which runs the checks
 *                   on it when no photo's part set them off
 *
 * A form upload that is not in its form is answered here: 413 photo too
 * large for a photo of more than MAX_PHOTO_BYTES bytes, and 400 bad
 * request shape for anything else: a part too many, a part of another
 * name, a part `request` of more than a megabyte, a body that is no form
 * upload although its type says so. multer reads the rest of the request
 * before it hands such an error on, so the answer does not meet a caller
 * that is still sending; the one exception is a body whose type names no
 * boundary between the parts, which no browser sends and which is
 * answered at once. A caller that went away is answered nothing and
 * leaves no line in the log: multer reports its broken-off request as an
 * error too, at a moment at which Node.js has not yet marked the answer
 * as closed, so the request's own connection is what is looked at. No
 * request is answered a second time.
 */
export function takePhotoUpload(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  readParts(req, res, (err) => {
    if (req.sessionThrew !== undefined) return next(req.sessionThrew);
    if (err) {
      if (res.headersSent || req.socket?.destroyed) return undefined;
      return answer(res, err.code === 'LIMIT_FILE_SIZE' ? refuse(413, PHOTO_TOO_LARGE) : refuse(400, BAD_SHAPE));
    }
    req.formUpload = true;
    req.photo = req.file === undefined ? null : req.file.buffer;
    req.body = signedOf(req.body);
    return next();
  });
  return undefined;
}
