import { answer } from '../util/result.js';
import { addPart, attempt, endPlay, get, play, remove, startPlay, startUpload } from './videos.service.js';

/**
 * Thin HTTP adapters for the videos: a video keeper's, a post's and a chat's alike.
 * The body is parsed and the session checked upstream: the signed routes need a finished setup
 * (requireSetup), and the one address of a play needs no session.
 */

/** Answers with the service's result. A refusal that carries more than its words gets it beside `error`: `nextAt`, `received` or `state`. */
function send(res, result) {
  const more = ['nextAt', 'received', 'state'].filter((name) => result[name] !== undefined);
  if (!result.ok && more.length > 0) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, ...Object.fromEntries(more.map((name) => [name, result[name]])) });
    return;
  }
  answer(res, result);
}

export async function startVideoUpload(req, res) {
  send(res, await attempt('/start-video-upload', () => startUpload(req.anopod, req.body)));
}

export async function addVideoPart(req, res) {
  send(res, await attempt('/add-video-part', () => addPart(req.anopod, req.body, req.formUpload ? req.videoPart : null)));
}

export async function getVideo(req, res) {
  send(res, await attempt('/get-video', () => get(req.anopod, req.body)));
}

export async function startVideoPlay(req, res) {
  send(res, await attempt('/start-video-play', () => startPlay(req.anopod, req.body)));
}

export async function endVideoPlay(req, res) {
  send(res, await attempt('/end-video-play', () => endPlay(req.anopod, req.body)));
}

export async function deleteVideo(req, res) {
  send(res, await attempt('/delete-video', () => remove(req.anopod, req.body)));
}

/** GET /video-play, the play named by the header X-Video-Play. The bytes of a range, or a status with no body. A database that does not answer is a 503, as a bucket that does not. */
export async function playVideo(req, res) {
  let result;
  try {
    result = await play(req.headers['x-video-play'], req.headers.range);
  } catch (err) {
    console.log(`videos: a play failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    result = { status: 503, headers: { 'cache-control': 'no-store' }, bytes: null };
  }
  res.status(result.status).set(result.headers);
  if (result.bytes === null) res.end();
  else res.end(result.bytes);
}
