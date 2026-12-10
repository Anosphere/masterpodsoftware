import { answer } from '../util/result.js';
import { photoHeads, photos } from './anotools.photos.js';
import { attempt, deleteTool, get, list, press } from './anotools.service.js';

/**
 * Route handlers for the anoTools. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the services check and
 * answer. A service that throws, as a database that does not answer
 * makes it do, is answered `503 anotools unavailable` (attempt).
 */

/**
 * Sends a service's result. Two refusals of a press carry two fields
 * beside their reason: a pod that has saved its photos of 24 hours, or
 * its keepers of 24 hours, is told `nextAt`, the moment at which it can
 * save one more, and `perDay`, the limit.
 */
function send(res, result) {
  if (!result.ok && result.nextAt !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, nextAt: result.nextAt, perDay: result.perDay });
    return;
  }
  answer(res, result);
}

/** POST /list-anotools */
export async function listAnotools(req, res) {
  answer(res, await attempt('/list-anotools', () => list(req.anopod)));
}

/** POST /get-anotool */
export async function getAnotool(req, res) {
  answer(res, await attempt('/get-anotool', () => get(req.anopod, req.body)));
}

/** POST /press-anotool-button */
export async function pressAnotoolButton(req, res) {
  send(res, await attempt('/press-anotool-button', () => press(req.anopod, req.body)));
}

/** POST /get-anotool-photos */
export async function getAnotoolPhotos(req, res) {
  answer(res, await attempt('/get-anotool-photos', () => photos(req.anopod, req.body)));
}

/** POST /get-anotool-photo-heads */
export async function getAnotoolPhotoHeads(req, res) {
  answer(res, await attempt('/get-anotool-photo-heads', () => photoHeads(req.anopod, req.body)));
}

/** POST /delete-anotool */
export async function deleteAnotool(req, res) {
  answer(res, await attempt('/delete-anotool', () => deleteTool(req.anopod, req.body)));
}
