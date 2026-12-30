import { env } from '../config/env.js';
import { costOfQuestion, costLimitRefusal, takeCostOff } from '../cost-limits/cost-limits.service.js';
import { decodeBytes } from '../crypto/bytes.js';
import { HANDED_KEY_BYTES, openWithHandedKey } from '../crypto/handed-key.js';
// The keepers' own list of a photo's three sizes, used as it is: the
// 720-pixel picture is its second.
import { SIZES } from '../keepers/keepers.service.js';
import { decodeId } from '../util/ids.js';
import { decodeBase64, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { refuse } from '../util/result.js';
import { photoBucketsAreSet, readRange } from './anotools.buckets.js';
import { answerSchema, askModel, boxesText, describeFailure, failureOf, modelIsOn, systemText } from './anotools.models.js';
import { OFF, ONE_READ_MS, UNAVAILABLE, outOfTime, photoAad } from './anotools.photos.js';
import { addQuestionTokens, countQuestion, findEntryPhoto } from './anotools.queries.js';

/**
 * A question to a model: the two anoSkills ask_small_model and
 * ask_large_model. A button of a tool's page whose row names one of them
 * has a model do one small job: the row holds the instruction, which
 * the tool's maker wrote, and the press carries the text of the boxes of
 * the row's form and, for a row that works on a photo, one photo. Which
 * company is asked, what it is told and how its answer is read is in
 * anotools.models.js.
 *
 * The photo is one of two. A photo that the member just picked travels
 * with the press as the picture itself, a JPEG of 1,568 pixels at the
 * most that the wallet drew: as bytes, in a form upload
 * (src/auth/photo-upload.js), and from a wallet page that was loaded
 * before the upgrade as base64 inside a body as JSON. A photo that is
 * saved already is named by its entry's id: the file of a tool's photo
 * is encrypted to the pod's own key, or to the anoCloudTool's, so the
 * press carries the key of that one photo's 720-pixel picture, which
 * the pod's wallet worked out from the head of that size
 * (/get-anotool-photo-heads). This server reads that one size from the
 * tools' bucket at Cloudflare, by its place in the photo's file, and
 * opens it in its memory with the handed key
 * (src/crypto/handed-key.js). The full photo is never read for a
 * question. The key's bytes are written over with zeros as soon as the
 * photo is opened or the press is refused.
 *
 * A press of these two anoSkills carries no tool's key: a question reads
 * nothing that the tool's key opens.
 *
 * What a question costs counts toward the total limit of the pod that
 * pressed the button, one of the two limits by cost (src/cost-limits/),
 * over all the tools that the pod uses. The limit is looked at as the
 * last of a question's checks, right before the question goes to the
 * company, and a question that passed it is counted on the pod's row of
 * the day in anotool_usage: a refused question is not
 * counted, and a question whose answer then fails is. So is a question
 * whose wallet went away while it was checked, which then goes to no
 * company. A message to Joy is not counted here, and a tool's question
 * and its web searches are not counted among Joy's.
 *
 * Past its checks, a question is answered as a stream of lines
 * (pressAnotoolButton in anotools.handlers.js writes them). When the
 * answer has ended, the tokens that the company counted are added to
 * the pod's row of the day, and what they cost is taken off what the
 * pod has left of its total limit.
 *
 * Nothing of a question is kept: the boxes' text, the photo and the
 * answer pass through this server's memory and are written nowhere, not
 * into a table and not into the log. The log gets one line for a
 * question that failed, with the company's status and its own word for
 * the failure.
 */

/** A question holds at most this many boxes, and their texts have at most this many characters together. They stand here and are no settings: another number would change what a tool is. */
const BOXES_MAX = 20;
const QUESTION_MAX_CHARS = 20_000;

/** The name of a box of a form: the form that a find holds the name of a filter box to. */
const BOX = /^[a-z][a-z0-9_]{0,23}$/;

/** The most pixels that a picked photo may be wide and may be high: the size at which a wallet draws a picture for Joy. */
const PICTURE_MAX_SIDE = 1568;

/** The 720-pixel picture among the sizes of a photo: the one size of a saved photo that goes to a model. */
const MEDIUM = SIZES[1];

/** What each model answers while it is off. */
const OFF_WORDS = Object.freeze({ small: 'small model is off', large: 'large model is off' });

/**
 * The boxes that a press carries, `sent`, held against their form:
 * { boxes, chars }, or null when what came is no object of texts under
 * boxes' names, or holds more than BOXES_MAX of them. `boxes` holds the
 * boxes whose text is more than spaces, each as it came, and `chars` is
 * how many characters all texts have together, counted as characters and
 * not as JavaScript's places.
 */
function readBoxes(sent) {
  if (!isObject(sent)) return null;
  const names = Object.keys(sent);
  if (names.length > BOXES_MAX || !names.every((name) => BOX.test(name) && typeof sent[name] === 'string' && sent[name].isWellFormed())) return null;
  const boxes = {};
  let chars = 0;
  for (const name of names) {
    // A text of n characters has n to 2n places: only a text that could pass the bound is counted exactly.
    chars += sent[name].length <= QUESTION_MAX_CHARS * 2 ? Array.from(sent[name]).length : sent[name].length;
    if (sent[name].trim() !== '') boxes[name] = sent[name];
  }
  return { boxes, chars };
}

/**
 * A press of a button of the anoSkill ask_small_model or
 * ask_large_model. `model` is 'small' or 'large', and `press` is
 * { anopod, tool, settings, savedBy, body, left, file }: the caller, the
 * tool, the settings of the button's row, whose saved photos can go along
 * (null for everybody's), the press's body, the press's
 * clock, and for a press that came as a form upload its picture,
 * { bytes, kind }.
 * Of the row's settings a question takes:
 *
 *   instruction  what the model is told to do, as the tool's maker
 *                wrote it
 *   fills        the boxes of the row's form that the answer fills, by
 *                their names. With none, the answer is plain text
 *   with_photo   whether a photo goes along
 *   web_search   for the large model: whether it may search the web
 *
 * Of the body it takes { values, picture } or { values, entryId,
 * photoKey }:
 *
 *   values    the text of the boxes of the row's form, each under its
 *             box's name: at most 20 boxes, and at most 20,000
 *             characters together. A box that holds nothing but spaces
 *             counts as empty
 *   picture   for a row with a photo, from a wallet page that was
 *             loaded before the upgrade: a photo that the member just
 *             picked, a JPEG as base64, 1,568 pixels wide and high at
 *             the most. A press that came as a form upload names no
 *             `picture`: its part `photo` is that JPEG, as bytes
 *   entryId   for a row with a photo: an entry of this tool that has
 *             not ended and that the press works on, whose saved photo
 *             goes along in its 720-pixel
 *             size. A press that names an entry is a question about a
 *             saved photo, and its `picture` is not looked at
 *   photoKey  the key of that size, 32 bytes, as 64 hex characters
 *
 * For a row without a photo, nothing of a photo is looked at. For a row
 * with one, a press that carries none is a question without a photo.
 *
 * The answer is a stream: this function returns { ok: true, status:
 * 200, question }, and the handler asks the model through
 * answerQuestion() and writes what recordQuestion() takes. The
 * refusals, in the order of the checks, each answered as every press
 * answers one:
 *
 *   503 small model is off | large model is off
 *                                this server holds no key for the
 *                                model's company
 *   400 invalid values           no object of texts under boxes' names,
 *                                or more than 20 boxes
 *   400 question too long        the boxes' texts have more than 20,000
 *                                characters together
 *   400 invalid picture          no JPEG of 1,568 pixels at the most
 *                                and of MAX_IMAGE_BYTES bytes at the
 *                                most
 *   400 invalid entryId
 *   400 invalid photoKey         not 32 bytes
 *   503 photos are off           the settings of the tools' two buckets
 *                                are not there
 *   404 entry not found          the id names no entry of this tool that
 *                                has not ended, or one that the press
 *                                does not work on
 *   400 entry has no photo
 *   400 nothing to ask           no box holds a text and no photo goes
 *                                along
 *   503 anotools unavailable     the read of the saved photo from
 *                                Cloudflare failed, Cloudflare does not
 *                                have the photo's file, or the press's
 *                                25 seconds were over before the read
 *                                could start
 *   409 wrong photo key          the photo does not open with the key
 *                                that the press carried
 *   429 total limit reached      the pod has nothing left of its total
 *                                limit; with `nextAt`, the moment at
 *                                which the day of UTC ends
 */
async function ask(model, { anopod, tool, settings, savedBy, body, left, file }) {
  if (!modelIsOn(model)) return refuse(503, OFF_WORDS[model]);
  const read = readBoxes(body.values);
  if (read === null) return refuse(400, 'invalid values');
  if (read.chars > QUESTION_MAX_CHARS) return refuse(400, 'question too long');

  const withPhoto = settings.with_photo === true;
  const saved = withPhoto && body.entryId !== undefined && body.entryId !== null;
  if (!saved) {
    let picture = null;
    if (withPhoto && file !== undefined) {
      // A form upload brought the picture as bytes.
      if (file.kind !== 'image/jpeg' || file.bytes.length > env.maxImageBytes || pictureProblem({ contentType: 'image/jpeg', bytes: file.bytes }, PICTURE_MAX_SIDE) !== null) return refuse(400, 'invalid picture');
      picture = file.bytes;
    } else if (withPhoto && body.picture !== undefined && body.picture !== null) {
      picture = decodeBase64(body.picture, env.maxImageBytes);
      if (picture === null || pictureProblem({ contentType: 'image/jpeg', bytes: picture }, PICTURE_MAX_SIDE) !== null) return refuse(400, 'invalid picture');
    }
    if (picture === null && Object.keys(read.boxes).length === 0) return refuse(400, 'nothing to ask');
    return counted(model, { anopod, tool, settings, boxes: read.boxes, picture });
  }

  // A question about a saved photo.
  const entryId = decodeId(body.entryId);
  if (entryId === null) return refuse(400, 'invalid entryId');
  const key = decodeBytes(body.photoKey, [HANDED_KEY_BYTES]);
  if (key === null) return refuse(400, 'invalid photoKey');
  let picture;
  try {
    if (!photoBucketsAreSet()) return refuse(503, OFF);
    const row = await findEntryPhoto(tool.toolId, entryId, savedBy);
    if (row === null) return refuse(404, 'entry not found');
    if (row.fileName === null) return refuse(400, 'entry has no photo');
    // The 720-pixel size, by its place in the photo's file: after the
    // small picture. The full photo, which follows it in a tool that
    // keeps one, is not read.
    const readMs = left(ONE_READ_MS);
    if (readMs === 0) return outOfTime('the read of the saved photo');
    const start = row.sizeBytes.slice(0, MEDIUM.number - 1).reduce((sum, length) => sum + length, 0);
    const size = await readRange(row.fileName, start, row.sizeBytes[MEDIUM.number - 1], readMs);
    if (size.bytes === undefined) return refuse(503, UNAVAILABLE);
    picture = openWithHandedKey(size.bytes, key, photoAad(entryId, MEDIUM.number));
    if (picture === null) return refuse(409, 'wrong photo key');
  } finally {
    key.fill(0);
  }
  return counted(model, { anopod, tool, settings, boxes: read.boxes, picture });
}

/**
 * The last step of a question's checks: the pod's total limit is looked
 * at (costLimitRefusal in src/cost-limits/cost-limits.service.js), and a
 * question that passed it is counted on the pod's row of the day.
 * Returns the refusal of a pod that has nothing left of its total
 * limit, or the question, for the handler.
 */
async function counted(model, { anopod, tool, settings, boxes, picture }) {
  // What the model is told and the form of its answer are made before
  // the question is counted: a row that they cannot be made from is
  // this press's failure, and not a question.
  const fills = Array.isArray(settings.fills) ? settings.fills : [];
  const system = systemText(typeof settings.instruction === 'string' ? settings.instruction : '', fills, tool.fields);
  const schema = answerSchema(fills, tool.fields);
  const message = boxesText(boxes);

  const refusal = await costLimitRefusal(anopod.anopodId);
  if (refusal !== null) return refusal;
  const day = await countQuestion(anopod.anopodId, model);
  return {
    ok: true,
    status: 200,
    question: {
      model,
      system,
      message,
      picture,
      fills,
      schema,
      search: model === 'large' && settings.web_search === true,
      anopodId: anopod.anopodId,
      day,
      tokens: { input: 0, cached: 0, written: 0, output: 0, searches: 0 },
    },
  };
}

/** A press of a button of the anoSkill ask_small_model: one question to Claude Haiku 5.5, at Anthropic. */
export function askSmallModel(press) {
  return ask('small', press);
}

/** A press of a button of the anoSkill ask_large_model: one question to the model of OpenAI that ANOTOOLS_LARGE_MODEL names. */
export function askLargeModel(press) {
  return ask('large', press);
}

/**
 * Asks the model of a question that passed its checks. `question` is
 * what ask() returned, and `calls` is { leaving, onText, onSearch,
 * onStream }, which askModel() of anotools.models.js describes. Returns
 * the last line of the answer's stream:
 *
 *   { done: true, stop: 'end', values }      an answer that ended;
 *                                            `values` holds one text
 *                                            for each box that the row
 *                                            fills, and is null for a
 *                                            row whose answer is plain
 *                                            text
 *   { done: true, stop: 'length', values: null }
 *                                            the model reached its
 *                                            longest answer
 *   { done: true, stop: 'refused', values: null }
 *                                            the model, or its
 *                                            company's filter, declined
 *   { error: <reason> }                      the question failed:
 *                                            anotools busy, anotools
 *                                            unavailable or answer cut
 *                                            off (failureOf in
 *                                            anotools.models.js)
 *
 * or null when the wallet went away and the request to the company was
 * stopped: nobody is left to tell. A question that failed leaves one
 * line in the log. Never throws.
 */
export async function answerQuestion(question, calls) {
  try {
    return await askModel(question, calls);
  } catch (err) {
    const reason = failureOf(question.model, err);
    if (reason === null) return null;
    console.log(`anotools: a question to the ${question.model} model failed: ${describeFailure(question.model, err)}`);
    return { error: reason };
  }
}

/**
 * Adds the tokens that the company counted for a question, and for the
 * large model the steps of its web search that were a search, to the
 * pod's row of the day on which the question was counted, and takes
 * what they cost off what the pod has left of its total limit
 * (src/cost-limits/). Called when
 * the answer's stream has ended, however it ended. Nothing is written
 * when the company named no count. A write that fails leaves one line in
 * the log, and the answer stands. Never throws.
 */
export async function recordQuestion(question) {
  const { input, cached, output, searches } = question.tokens;
  if (input + cached + output + searches === 0) return;
  try {
    await addQuestionTokens(question.anopodId, question.day, question.model, question.tokens);
  } catch (err) {
    console.log(`anotools: the tokens of a question were not written: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
  }
  await takeCostOff(question.anopodId, costOfQuestion(question.model, question.tokens));
}
