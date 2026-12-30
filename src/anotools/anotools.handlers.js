import { answer } from '../util/result.js';
import { answerInvite, invite, leave, people, remove, withdraw } from './anocloudtools.service.js';
import { answerQuestion, recordQuestion } from './anotools.ask.js';
import { downloadDocument, getDocument, photosOfDocument, removeDocument } from './anotools.documents.js';
import { getDraft, keepTool } from './anotools.drafts.js';
import { answerLayout } from './anotools.layouts.js';
import { carryMessage, getMessage, prepareMessage, recordMessage, stopMessage } from './anotools.maker.js';
import { photoHeads, photos } from './anotools.photos.js';
import { pictures } from './anotools.pictures.js';
import { attempt, deleteTool, get, list, press } from './anotools.service.js';
import { saveTyped } from './anotools.typed.js';

/**
 * Route handlers for the anoTools. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the services check and
 * answer. A service that throws, as a database that does not answer
 * makes it do, is answered `503 anotools unavailable` (attempt).
 */

/**
 * How often an empty line goes out while a model's answer, a new layout
 * or Joy's answer in the tool maker is awaited, in milliseconds. The
 * doormen in front of this server end a request that carries no byte
 * for 30 seconds.
 */
const BEAT_MS = 10_000;

/**
 * Sends a service's result. Some refusals carry a field or two beside
 * their reason. A pod that has saved its photos of 24 hours, a picture
 * of a tool's own among them, or its keepers of 24 hours, is told
 * `nextAt`, the moment at which it can save one more, and `perDay`, the
 * limit. A pod that has nothing left of a limit by cost (src/cost-limits/),
 * at a question to a model, at a new layout or at a message in the tool
 * maker, is told `nextAt`, the moment at
 * which the day of UTC ends, and no `perDay`. A pod that has kept its
 * tools of 24 hours is told `nextAt`, the moment at which it can keep
 * the next one, and `perDay`, the number. A pod that has its kept
 * tools in all is told `perPod`, that number. A pod whose tool is
 * full is told `megabytes`, how many megabytes of entries a tool holds
 * at the most. And the owner of an anoCloudTool that has no place left is
 * told `people`, how many places it has.
 */
function send(res, result) {
  if (!result.ok && result.nextAt !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, nextAt: result.nextAt, perDay: result.perDay });
    return;
  }
  if (!result.ok && result.perPod !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, perPod: result.perPod });
    return;
  }
  if (!result.ok && result.megabytes !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, megabytes: result.megabytes });
    return;
  }
  if (!result.ok && result.people !== undefined) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, people: result.people });
    return;
  }
  answer(res, result);
}

/**
 * Answers a request that passed its checks and whose work takes a
 * model's time, a question to a model or a new layout, as a stream
 * with status 200: lines of JSON with a line
 * break after each (application/x-ndjson), as the answer to a message
 * for Joy is. `answerOf` does the work: it is called with the calls
 * below, hands on what comes meanwhile through them, and returns the
 * last line, or null when nobody is left to tell. `record` is called
 * when the stream has ended, writes what the company counted and takes
 * its cost off what the pod has left of its total limit. The
 * lines of a question:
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
 * The stream of a new layout holds one line, its last: { "done": true,
 * "name": "...", "note": "..." } when the layout is kept, { "error":
 * "layout not made" } when it is not, or one of the three errors above
 * (answerLayout in anotools.layouts.js).
 *
 * An empty line may come between them and means nothing.
 *
 * When the wallet goes away before the end, the request to the company
 * is stopped. The tokens that the company counted are written either
 * way, when the answer has ended. A wallet that went away while its
 * press was still being checked is answered nothing, and the company is
 * not asked.
 */
async function streamAnswer(res, answerOf, record) {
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
    const last = await answerOf({
      leaving: leaving.signal,
      onText: (text) => write(`${JSON.stringify({ text })}\n`),
      onSearch: () => write(`${JSON.stringify({ searching: true })}\n`),
      onLine: (line) => write(`${JSON.stringify(line)}\n`),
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

  await record();
}

/**
 * Answers a message in the tool maker that passed its checks, as a
 * stream of the same form as streamAnswer writes. One thing differs:
 * when the wallet goes away before the end, nothing is stopped. The
 * wallet is told nothing more, Joy's work goes on to its end, and the
 * pod's row of tool_maker_messages says where the message stands
 * (carryMessage in anotools.maker.js). So a message whose wallet went
 * away while it was still being checked is carried out too. The lines:
 *
 *   { "text": "..." }      a piece of Joy's answer, as she writes it
 *   { "making": true }     Joy has begun to hand a tool over
 *   { "tool": "<id>" }     a hand-over was taken, and the pod's draft is
 *                          written under this id
 *   { "done": true, "stop": "end" | "length" | "refused" }
 *                          the last line of an answer that ended
 *   { "error": "joy busy" | "joy unavailable" | "joy was cut off" }
 *                          the last line of an answer that failed, in
 *                          the words of /ask-joy
 *   { "stopped": true }    the last line of an answer that the member
 *                          stopped (/stop-tool-maker)
 *
 * An empty line may come between them and means nothing. The first
 * empty line goes out at once, before OpenAI is asked: a proxy in front
 * of this server hands an answer's beginning on only with its first
 * piece, and a wallet that has the beginning knows that its message was
 * taken, also when it reads no line after it. The tokens that OpenAI
 * counted are written when Joy's work has ended.
 */
async function streamMessage(res, message) {
  let gone = res.destroyed; // the wallet's connection closed before the answer ended
  let ended = false;
  res.on('close', () => {
    if (!ended) gone = true;
  });

  if (!gone) {
    res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    res.flushHeaders();
  }
  const write = (text) => {
    if (!gone) res.write(text);
  };
  write('\n');
  const beat = setInterval(() => write('\n'), BEAT_MS);

  try {
    const last = await carryMessage(message, {
      onText: (text) => write(`${JSON.stringify({ text })}\n`),
      onLine: (line) => write(`${JSON.stringify(line)}\n`),
      walletGone: () => gone,
    });
    write(`${JSON.stringify(last)}\n`);
  } finally {
    clearInterval(beat);
    ended = true;
    if (!gone) res.end();
  }

  await recordMessage(message);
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
 * POST /press-anotool-button. A press that asks a model, or that has a
 * layout made, and passed its checks is answered as a stream
 * (streamAnswer). Every other press, and every refusal, is answered as
 * JSON with its status. A press that came as a form upload brings a
 * picture as bytes, in req.photo (src/auth/photo-upload.js); a press
 * with a body as JSON brings none.
 */
export async function pressAnotoolButton(req, res) {
  const result = await attempt('/press-anotool-button', () => press(req.anopod, req.body, req.formUpload ? req.photo : undefined));
  if (result.ok && result.question !== undefined) {
    const { question } = result;
    await streamAnswer(res, (calls) => answerQuestion(question, calls), () => recordQuestion(question));
    return;
  }
  if (result.ok && result.layout !== undefined) {
    // A new layout is counted as a question to the large model, and its tokens are written as a question's are.
    const { layout } = result;
    await streamAnswer(res, (calls) => answerLayout(layout, calls), () => recordQuestion(layout));
    return;
  }
  send(res, result);
}

/** POST /get-anotool-photos. The file of the documents needs the file of the photos, so its look-up of a document's photos is handed in here. */
export async function getAnotoolPhotos(req, res) {
  answer(res, await attempt('/get-anotool-photos', () => photos(req.anopod, req.body, photosOfDocument)));
}

/** POST /get-anotool-photo-heads. With the same look-up. */
export async function getAnotoolPhotoHeads(req, res) {
  answer(res, await attempt('/get-anotool-photo-heads', () => photoHeads(req.anopod, req.body, photosOfDocument)));
}

/** POST /delete-anotool */
export async function deleteAnotool(req, res) {
  answer(res, await attempt('/delete-anotool', () => deleteTool(req.anopod, req.body)));
}

/** POST /get-anotool-document */
export async function getAnotoolDocument(req, res) {
  answer(res, await attempt('/get-anotool-document', () => getDocument(req.anopod, req.body)));
}

/** POST /download-anotool-document */
export async function downloadAnotoolDocument(req, res) {
  answer(res, await attempt('/download-anotool-document', () => downloadDocument(req.anopod, req.body)));
}

/** POST /delete-anotool-document */
export async function deleteAnotoolDocument(req, res) {
  answer(res, await attempt('/delete-anotool-document', () => removeDocument(req.anopod, req.body)));
}

/** POST /get-anotool-pictures */
export async function getAnotoolPictures(req, res) {
  answer(res, await attempt('/get-anotool-pictures', () => pictures(req.anopod, req.body)));
}

/** POST /save-anotool-typed */
export async function saveAnotoolTyped(req, res) {
  answer(res, await attempt('/save-anotool-typed', () => saveTyped(req.anopod, req.body)));
}

/**
 * POST /ask-tool-maker. A message that passed its checks is answered as
 * a stream (streamMessage), and Joy's work on it goes on to its end
 * also when the wallet goes away meanwhile; the tokens that OpenAI
 * counted for it are written when that work has ended. A refusal is
 * answered as JSON with its status.
 */
export async function askToolMaker(req, res) {
  const result = await attempt('/ask-tool-maker', () => prepareMessage(req.anopod, req.body));
  if (result.ok) {
    await streamMessage(res, result.message);
    return;
  }
  send(res, result);
}

/** POST /get-tool-maker-message */
export async function getToolMakerMessage(req, res) {
  answer(res, await attempt('/get-tool-maker-message', () => getMessage(req.anopod)));
}

/** POST /stop-tool-maker */
export async function stopToolMaker(req, res) {
  answer(res, await attempt('/stop-tool-maker', () => stopMessage(req.anopod, req.body)));
}

/** POST /get-anotool-draft */
export async function getAnotoolDraft(req, res) {
  answer(res, await attempt('/get-anotool-draft', () => getDraft(req.anopod)));
}

/** POST /keep-anotool */
export async function keepAnotool(req, res) {
  send(res, await attempt('/keep-anotool', () => keepTool(req.anopod, req.body)));
}

/** POST /invite-to-anocloudtool */
export async function inviteToAnocloudtool(req, res) {
  send(res, await attempt('/invite-to-anocloudtool', () => invite(req.anopod, req.body)));
}

/** POST /withdraw-anocloudtool-invite */
export async function withdrawAnocloudtoolInvite(req, res) {
  answer(res, await attempt('/withdraw-anocloudtool-invite', () => withdraw(req.anopod, req.body)));
}

/** POST /answer-anocloudtool-invite */
export async function answerAnocloudtoolInvite(req, res) {
  answer(res, await attempt('/answer-anocloudtool-invite', () => answerInvite(req.anopod, req.body)));
}

/** POST /list-anocloudtool-people */
export async function listAnocloudtoolPeople(req, res) {
  answer(res, await attempt('/list-anocloudtool-people', () => people(req.anopod, req.body)));
}

/** POST /leave-anocloudtool */
export async function leaveAnocloudtool(req, res) {
  answer(res, await attempt('/leave-anocloudtool', () => leave(req.anopod, req.body)));
}

/** POST /remove-from-anocloudtool */
export async function removeFromAnocloudtool(req, res) {
  answer(res, await attempt('/remove-from-anocloudtool', () => remove(req.anopod, req.body)));
}
