import { answer } from '../util/result.js';
import { announce, end, start, watch } from './live.service.js';

/**
 * Route handlers for the live streams of the sites. HTTP in and out
 * only: the caller is req.anopod (requireSetup), the route's object is
 * req.body; the service checks and answers.
 */

/** POST /start-live-stream */
export async function startLiveStreamHandler(req, res) {
  answer(res, await start(req.anopod, req.body));
}

/** POST /announce-live-stream */
export async function announceLiveStreamHandler(req, res) {
  answer(res, await announce(req.anopod, req.body));
}

/** POST /watch-live-stream */
export async function watchLiveStreamHandler(req, res) {
  answer(res, await watch(req.anopod, req.body));
}

/** POST /end-live-stream */
export async function endLiveStreamHandler(req, res) {
  answer(res, await end(req.anopod, req.body));
}
