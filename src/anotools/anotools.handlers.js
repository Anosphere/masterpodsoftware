import { answer } from '../util/result.js';
import { answerQuestion, recordQuestion } from './anotools.ask.js';
import { photoHeads, photos } from './anotools.photos.js';
import { attempt, deleteTool, get, list, press } from './anotools.service.js';

/**
 * Route handlers for the anoTools. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the services check and
 * answer. A service that throws, as a database that does not answer
 * makes it do, is answered `503 anotools unavailable` (attempt).
 */

/**
 * How often an empty line goes out while a model's answer is awaited, in
 * milliseconds. The doormen in front of this server end a request that
 * carries no byte for 30 seconds.
 */
const BEAT_MS = 10_000;

/**
 * Sends a service's result. Three refusals of a press carry two fields
 * beside their reason. A pod that has saved its photos of 24 hours, or
 * its keepers of 24 hours, is told `nextAt`, the moment at which it can
 * save one more, and `perDay`, the limit. A pod whose tools have asked
 * a model its number of questions of the day is told `nextAt`, the
 * moment at which the day ends, and `perDay`, the number.
 */
function send(res, result) {
  if (!result.ok && result.nextAt !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, nextAt: result.nextAt, perDay: result.perDay });
    return;
  }
  answer(res, result);
}

/**
 * Answers a question to a model that passed the checks of its press, as
 * a stream with status 200: lines of JSON with a line break after each
 * (application/x-ndjson), as the answer to a message for Joy is.
 *
 *   { "text": "..." }      a piece of the answer, for a row whose answer
 *                          is plain text, as the model writes it
 *   { "searching": true }  the large model starts a step of a web search
 *   { "done": true, "stop": "end" | "length" | "refused", "values": { ... } | null }
 *                          the last line of an answer that ended: it
 *                          ended, it reached the model's longest answer,
 *                          or the model or its company's filter
 *                          declined. `values` holds one text for each
 *                          box that the row fills when the answer ended,
 *                          and is null otherwise
 *   { "error": "anotools busy" | "anotools unavailable" | "answer cut off" }
 *                          the last line of an answer that failed
 *
 * An empty line may come between them and means nothing.
 *
 * When the wallet goes away before the end, the request to the company
 * is stopped. The tokens that the company counted are written either
 * way, when the answer has ended. A wallet that went away while its
 * press was still being checked is answered nothing, and the company is
 * not asked.
 */
async function streamAnswer(res, question) {
  if (res.destroyed) return;
  let stream = null; // the request to the company, while it is under way
  const leaving = new AbortController(); // tells the request that the wallet has gone
  let gone = false; // the wallet's connection closed before the answer ended
  let ended = false;
  res.on('close', () => {
    if (ended) return;
    gone = true;
    leaving.abort();
    if (stream !== null) stream.abort();
  });

  res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  res.flushHeaders();
  const write = (text) => {
    if (!gone) res.write(text);
  };
  const beat = setInterval(() => write('\n'), BEAT_MS);

  try {
    const last = await answerQuestion(question, {
      leaving: leaving.signal,
      onText: (text) => write(`${JSON.stringify({ text })}\n`),
      onSearch: () => write(`${JSON.stringify({ searching: true })}\n`),
      onStream: (started) => {
        stream = started;
        if (gone) started.abort();
      },
    });
    if (last !== null) write(`${JSON.stringify(last)}\n`);
  } finally {
    clearInterval(beat);
    ended = true;
    res.end();
  }

  await recordQuestion(question);
}

/** POST /list-anotools */
export async function listAnotools(req, res) {
  answer(res, await attempt('/list-anotools', () => list(req.anopod)));
}

/** POST /get-anotool */
export async function getAnotool(req, res) {
  answer(res, await attempt('/get-anotool', () => get(req.anopod, req.body)));
}

/**
 * POST /press-anotool-button. A press that asks a model and passed its
 * checks is answered as a stream (streamAnswer). Every other press, and
 * every refusal, is answered as JSON with its status.
 */
export async function pressAnotoolButton(req, res) {
  const result = await attempt('/press-anotool-button', () => press(req.anopod, req.body));
  if (result.ok && result.question !== undefined) {
    await streamAnswer(res, result.question);
    return;
  }
  send(res, result);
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
