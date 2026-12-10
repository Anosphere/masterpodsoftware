import { answer } from '../util/result.js';
import { attempt, get, list, press } from './anotools.service.js';

/**
 * Route handlers for the anoTools. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the service checks and
 * answers. A service that throws, as a database that does not answer
 * makes it do, is answered `503 anotools unavailable` (attempt).
 */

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
  answer(res, await attempt('/press-anotool-button', () => press(req.anopod, req.body)));
}
