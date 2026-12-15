import { answer } from '../util/result.js';
import { search } from './keepers.search.js';
import { add, attempt, get, list, listTags } from './keepers.service.js';

/**
 * Route handlers for the keepers. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the services check and
 * answer. A service that throws, as a database that does not answer
 * makes it do, is answered `503 keepers unavailable` (attempt).
 */

/**
 * Sends a service's result. One refusal carries a field beside its
 * reason: a pod that has saved its keepers of 24 hours is told `nextAt`,
 * the moment at which it can save one more.
 */
function send(res, result) {
  if (!result.ok && result.nextAt !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, nextAt: result.nextAt });
    return;
  }
  answer(res, result);
}

/** POST /list-keeper-tags */
export async function listKeeperTags(req, res) {
  send(res, await attempt('/list-keeper-tags', () => listTags(req.anopod)));
}

/** POST /add-keeper. A form upload brings the photo's file as bytes, in req.photo (src/auth/photo-upload.js); a body as JSON brings none. */
export async function addKeeper(req, res) {
  send(res, await attempt('/add-keeper', () => add(req.anopod, req.body, req.formUpload ? req.photo : undefined)));
}

/** POST /list-keepers */
export async function listKeepers(req, res) {
  send(res, await attempt('/list-keepers', () => list(req.anopod, req.body)));
}

/** POST /get-keeper */
export async function getKeeper(req, res) {
  send(res, await attempt('/get-keeper', () => get(req.anopod, req.body)));
}

/** POST /search-keepers */
export async function searchKeepers(req, res) {
  send(res, await attempt('/search-keepers', () => search(req.anopod, req.body)));
}
