import { once } from 'node:events';
import { file } from './anostore.files.js';
import { addTool, attempt, data, getStoreTool, listSaves, listStore, openData, restoreSave } from './anostore.service.js';

/**
 * Route handlers for the anoStore. HTTP in and out only; the services
 * answer.
 */

/**
 * GET /anostore-file/<the folder's name>/<path>. The file's bytes, or a
 * status with no body. Three of the request's headers are read: Range,
 * If-None-Match, by which a browser asks whether a file that it has kept
 * has changed, and If-Range. The bytes are written piece by piece, and
 * the next piece is read from the database only when the one before has
 * gone out.
 */
export async function getStoreFile(req, res) {
  let result;
  try {
    const [folder, ...parts] = Array.isArray(req.params.path) ? req.params.path : String(req.params.path ?? '').split('/');
    result = await file(folder, parts.join('/'), { range: req.headers.range, ifNoneMatch: req.headers['if-none-match'], ifRange: req.headers['if-range'] });
  } catch (err) {
    console.log(`anostore: a file failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    result = { status: 503, headers: {}, pieces: null };
  }
  res.status(result.status).set(result.headers);
  if (result.pieces === null || req.method === 'HEAD') {
    res.end();
    return;
  }
  try {
    for (let piece = await result.pieces(); piece !== null; piece = await result.pieces()) {
      if (res.destroyed) return;
      if (!res.write(piece)) await once(res, 'drain');
    }
    res.end();
  } catch (err) {
    // The headers are out: the answer can only be cut short, and the browser sees a file that did not arrive whole.
    console.log(`anostore: a file broke off: ${err?.message ?? 'Error'}`);
    res.destroy();
  }
}

/**
 * Sends a service's result. A read of records comes with its body as
 * text (`json`). A refusal of a data store carries `code` and, for a
 * write that was refused as changed, `names`; a closed data store
 * carries `blobId` and `head`; a pod that has its tools in all is told
 * `perPod`.
 */
function send(res, result) {
  if (result.ok && result.json !== undefined) {
    res.status(result.status).type('application/json').send(result.json);
    return;
  }
  if (!result.ok) {
    console.log('failed:', result.reason);
    const more = {};
    for (const name of ['code', 'names', 'blobId', 'head', 'perPod']) {
      if (result[name] !== undefined) more[name] = result[name];
    }
    res.status(result.status).json({ error: result.reason, ...more });
    return;
  }
  res.status(result.status).json(result.body);
}

/** POST /list-anostore */
export async function listAnostore(req, res) {
  send(res, await attempt('/list-anostore', () => listStore(req.anopod)));
}

/** POST /get-anostore-tool */
export async function getAnostoreTool(req, res) {
  send(res, await attempt('/get-anostore-tool', () => getStoreTool(req.anopod, req.body)));
}

/** POST /add-anostore-tool */
export async function addAnostoreTool(req, res) {
  send(res, await attempt('/add-anostore-tool', () => addTool(req.anopod, req.body)));
}

/** POST /anostore-data */
export async function anostoreData(req, res) {
  send(res, await attempt('/anostore-data', () => data(req.anopod, req.body)));
}

/** POST /open-anostore-data */
export async function openAnostoreData(req, res) {
  send(res, await attempt('/open-anostore-data', () => openData(req.anopod, req.body)));
}

/** POST /list-anostore-saves */
export async function listAnostoreSaves(req, res) {
  send(res, await attempt('/list-anostore-saves', () => listSaves(req.anopod, req.body)));
}

/** POST /restore-anostore-save */
export async function restoreAnostoreSave(req, res) {
  send(res, await attempt('/restore-anostore-save', () => restoreSave(req.anopod, req.body)));
}
