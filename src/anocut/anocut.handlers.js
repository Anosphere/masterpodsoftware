import { answer } from '../util/result.js';
import { addPart, attempt, endPlay, get, getEdit, listFaceEffects, play, remove, removeVideo, startEdit, startPlay, startVideo } from './anocut.service.js';

/**
 * Thin HTTP adapters for anoCut. The body is parsed and the session
 * checked upstream: the signed routes need a finished setup
 * (requireSetup), and the one address of a play needs no session.
 */

/** Answers with the service's result. A refusal that carries more than its words gets it beside `error`: `nextAt` or `received`. */
function send(res, result) {
  const more = ['nextAt', 'received'].filter((name) => result[name] !== undefined);
  if (!result.ok && more.length > 0) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, ...Object.fromEntries(more.map((name) => [name, result[name]])) });
    return;
  }
  answer(res, result);
}

export async function getAnocut(req, res) {
  send(res, await attempt('/get-anocut', () => get(req.anopod)));
}

export async function getAnocutEdit(req, res) {
  send(res, await attempt('/get-anocut-edit', () => getEdit(req.anopod)));
}

export async function startAnocutVideo(req, res) {
  send(res, await attempt('/start-anocut-video', () => startVideo(req.anopod, req.body)));
}

export async function addAnocutPart(req, res) {
  send(res, await attempt('/add-anocut-part', () => addPart(req.anopod, req.body, req.formUpload ? req.videoPart : null)));
}

export async function removeAnocutVideo(req, res) {
  send(res, await attempt('/remove-anocut-video', () => removeVideo(req.anopod, req.body)));
}

export async function startAnocutEdit(req, res) {
  send(res, await attempt('/start-anocut-edit', () => startEdit(req.anopod, req.body)));
}

export async function listAnocutFaceEffects(req, res) {
  send(res, await attempt('/list-anocut-face-effects', () => listFaceEffects(req.anopod, req.body)));
}

export async function startAnocutPlay(req, res) {
  send(res, await attempt('/start-anocut-play', () => startPlay(req.anopod, req.body)));
}

export async function endAnocutPlay(req, res) {
  send(res, await attempt('/end-anocut-play', () => endPlay(req.anopod, req.body)));
}

export async function deleteAnocutEdit(req, res) {
  send(res, await attempt('/delete-anocut-edit', () => remove(req.anopod, req.body)));
}

/** GET /anocut-play, the play named by the header X-Anocut-Play. The bytes of a range, or a status with no body. A database that does not answer is a 503, as an editing server that does not. */
export async function playAnocut(req, res) {
  let result;
  try {
    result = await play(req.headers['x-anocut-play'], req.headers.range);
  } catch (err) {
    console.log(`anocut: a play failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    result = { status: 503, headers: { 'cache-control': 'no-store' }, bytes: null };
  }
  res.status(result.status).set(result.headers);
  if (result.bytes === null) res.end();
  else res.end(result.bytes);
}
