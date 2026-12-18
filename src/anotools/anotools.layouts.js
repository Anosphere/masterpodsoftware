import { env } from '../config/env.js';
import { isObject } from '../util/is-object.js';
import { refuse } from '../util/result.js';
import { TOOL_GONE } from './anocloudtools.access.js';
import { answerSchema, askModel, describeFailure, failureOf, modelIsOn } from './anotools.models.js';
import { BUSY, UNAVAILABLE } from './anotools.photos.js';
import { countLayouts, countQuestion, findToolTitle, inTransaction, listButtons, lockToWrite, writeLayout } from './anotools.queries.js';
import { whenFree } from './anotools.readable.js';

/**
 * The layouts of a tool's documents: "Make a layout", the anoSkill
 * make_layout, with the guide that the large model writes a layout by,
 * and this server's two calls to the AI server for documents.
 *
 * A layout is the description of what a document looks like: HTML and
 * CSS under a name, written as a tool's page is, with no script, no link
 * and no address of any kind. It is a part of its tool and lies in the
 * clear, in anotool_layouts. A tool holds 20 at the most. A document is
 * made with one of them (anotools.documents.js).
 *
 * "Make a layout" has the large model write a layout from a member's
 * description. The press carries the description and a name, and the
 * names of the boxes and of the lists of the tool's buttons that make
 * documents, which the wallet reads from the tool's page. It carries no
 * tool's key: a layout is readable. This server asks OpenAI once, with
 * the guide below as what the model is told and with the tool's title,
 * its fields, those names, the names of the tool's own pictures and the
 * description as the message. The request is the request of a question
 * to the large model (askModel in anotools.models.js), with the answer
 * held to three texts: html, css and note. No text of a document, no
 * entry and no photo goes to OpenAI.
 *
 * This server reads no HTML and has no package for it. What the model
 * wrote goes to the AI server, whose builder checks it against the
 * rules of a layout and answers yes, or a list of problems, each one
 * sentence in English. When the check names problems, OpenAI is asked
 * one more time, with the first answer and the check's sentences, and
 * the second answer is checked. A layout that passed is written: a new
 * row, or the HTML and the CSS in the place of the ones of that name.
 * When the second answer fails the check too, nothing is kept.
 *
 * In an anoCloudTool a layout belongs to the tool, and everybody in it has
 * it from their next opening of the tool on. The model is told the fields
 * that the person who presses may see, and no other.
 *
 * The press counts as one question to the large model on the pod's row
 * of the day, and is refused at the day's number
 * (ANOTOOLS_LARGE_QUESTIONS_PER_DAY). The second request is not counted
 * as a question; the tokens of both are added to the day's row.
 *
 * Past its checks the press is answered as a stream of lines, as a
 * question is (streamAnswer in anotools.handlers.js): empty lines while
 * the work is under way, and one last line.
 *
 * Nothing of the description is kept, and nothing of it or of a layout
 * goes into the log.
 *
 * The AI server is reached at the address of the image scanner's
 * setting for it, PICTURE_CHECK_URL, over the private network. While
 * that setting is not there, documents are off: "Make a layout" and the
 * download of a document answer `503 documents are off`. The image
 * scanner is off then too, since its two settings are set together, and
 * with it a tool's photos (anotools.photos.js); everything else of the
 * anoTools works. The two calls are in the form of
 * src/keepers/keepers.servers.js: fetch, each call made once, a time
 * limit over the whole call, an answer read only up to the length that
 * a right answer can have and taken only in its exact form, and one
 * line in the log for a call that gave nothing usable.
 */

/** A tool holds at most this many layouts. The bounds of this file stand here and are no settings: another number would change what a tool is. */
export const LAYOUTS_MAX = 20;

/** A layout's name has at most this many characters, a description at most this many, and the note that the model writes about what it left out is cut at this many. */
const NAME_MAX_CHARS = 40;
const DESCRIPTION_MAX_CHARS = 4000;
const NOTE_MAX_CHARS = 500;

/** A press names at most this many boxes, and at most this many lists, of the tool's page. */
const NAMES_MAX = 40;

/** The name of a box and of a list of a tool's page, as a press names one: the form that a question holds a box's name to. */
const NAME = /^[a-z][a-z0-9_]{0,23}$/;

/** The name of a picture of a tool's own, which stands in the row of the button that saves it: 1 to 20 small letters, digits or underscores, the first a letter. */
export const PICTURE_NAME = /^[a-z][a-z0-9_]{0,19}$/;

/** A control character or a line break of any kind: no layout's name holds one. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/**
 * The time limits of the two calls to the AI server, in milliseconds:
 * the check of a layout, and the build of a Word file. They are the AI
 * server's own limits for the two, its wait for the builder included.
 */
const CHECK_MS = 5_000;
export const BUILD_MS = 15_000;

/**
 * The most bytes of an answer that are read: the check's is yes or at
 * most twenty-one sentences, and the AI server hands back no longer one;
 * a Word file's is the longest document that the AI server takes, as
 * base64, and two megabytes more, which is the longest that it hands
 * back.
 */
const CHECK_ANSWER_MAX_BYTES = 65_536;
const BUILD_ANSWER_MAX_BYTES = 33_554_432 + 2_097_152;

/** The most sentences that a check answers. */
const PROBLEMS_MAX = 21;

/** What is answered while this server has no address for the AI server, and the last line of a press whose layout was not kept. */
export const DOCUMENTS_OFF = 'documents are off';
const NOT_MADE = 'layout not made';

/** The three texts of the model's answer: the layout's HTML, its CSS, and a note on what the model left out. */
const TEXTS = Object.freeze(['html', 'css', 'note']);

/**
 * The guide: what the large model is told about writing a layout. It
 * says how a document is written, names the parts that are filled in,
 * and says what cannot be done: for that, the model leaves the one thing
 * out, writes the rest, and says in the note what it left out, in the
 * language of the description.
 */
const GUIDE = `You write the DOCUMENT of a personal app. The person who owns the app described, in their own words, what the document should look like. You write it as HTML and CSS. The app shows your HTML and CSS on the screen, and a program turns the same HTML and CSS into a Word file. Write what the person described, and nothing that they did not ask for.

How a document is written

- HTML and CSS only. No script, no link, and no address of any kind (no src, no href, no url()).
- The CSS goes into the css text, with class selectors. No style attribute. No @import and no @font-face.
- The page is A4, upright, with 2 cm on every side, so the text on it is 17 cm wide. To turn the page on its side or to give it other margins, write one rule into the css: @page { size: A4 landscape; margin: 1.5cm; }. The size is A4 portrait or A4 landscape, the margin is one length in cm, and the text is as wide as the page without its two margins (A4 is 21 cm by 29.7 cm).
- The program that makes the Word file reads HTML and CSS as a browser does, with one limit: it does not read CSS layout. It does not read flex, grid, position or columns, and it reads float only on a picture. So:
  - Things that stand side by side are the cells of a table. A table that only lays things out has no borders: give the table and its cells border: none in the CSS. Give every such table table-layout: fixed, its width in cm, and each of its columns a width in cm, so that its cells keep their places.
  - A picture can have float: left or float: right, and the text flows around it.
  - Everything else stands one under the other, in the order of the HTML.
- Give the size of text in pt. Give the width of a picture and of a table's columns in cm. Never give a picture a width in percent.
- A table that shows data gets its lines from the CSS (border: 1px solid on its cells, border-collapse: collapse on the table). Rows in a thead are repeated at the top of the table on every page that it reaches.
- A line is the border of a table's cell, or an <hr>. A line to sign on is a cell with a border at its bottom and a non-breaking space in it, and the caption stands in the cell under it. An empty element gives nothing in the Word file, and neither does a border on a table's row or on a picture.
- A frame around a picture is a border on the cell that the picture stands in.
- Say the space above and below a paragraph or a heading with margin, in pt.
- page-break-before: always starts a new page. break-inside: avoid on a table's row (a tr selector) keeps that row from being cut by the end of a page; give it to the rows of every table that holds pictures.
- Write the document in the language of the description.

The parts that the app fills in

- data-box="NAME" on an element: the app puts there what the person typed into the box NAME. For a text of several paragraphs use a div: the app puts one <p> into it for each paragraph.
- data-list="NAME" on an element that has exactly one <template> right inside it: the app repeats what stands in the template once for each entry of the document. Inside the template, data-field="FIELD" on an element shows that field's value of the entry, data-day on an element shows the day on which the entry was saved, and <img data-photo alt=""> shows the entry's photo.
  - Entries as the rows of a table: <tbody data-list="NAME"><template><tr> ... </tr></template></tbody>
  - Entries several in a row: <table data-list="NAME" data-across="3"><template><td> ... </td></template></table>. The app starts a new row after every third entry. data-across is a number from 1 to 4.
- data-sum="FIELD" data-of="NAME" on an element: the sum of a number field over the entries of the list NAME.
- data-count="NAME" on an element: how many entries of the list NAME the document has.
- <img data-picture="NAME" alt="">: a picture of the app's own, such as a logo that the person uploaded.
- data-page-top on one element, which stands first in the html: what stands in it is repeated at the top of every page. data-page-bottom on one element, which stands last in the html: what stands in it is repeated at the bottom of every page. Each holds a line or two of text, or a table that lays a few things out, and can hold a picture of the app's own. Inside either, <span data-page-number></span> is the number of the page, and <span data-page-count></span> is how many pages the document has. Neither holds a part that the app fills in for an entry.

You are told the app's fields, the boxes that the person fills in for a document, the name of the list, and the app's own pictures. Use only those names.

What cannot be done

- A Word file made this way has no text or picture that lies over another, no watermark, no turned text, no picture that is cut round or to another shape, no text that flows in columns, no link, and no picture but the entries' photos and the app's own pictures.
- When the person asks for one of these, or for anything else that these rules cannot write, leave that one thing out and write the rest. Then say in the note what you left out, in one or two short sentences, in the language of the description. When you left nothing out, the note is an empty text.

Answer with three texts: html, which holds what stands inside the document's body; css; and note.
`;

/** True when documents are on: this server has an address for the AI server. */
export function documentsAreOn() {
  return env.scanner.checkUrl !== null;
}

/** True for a layout's name: a text of 1 to 40 characters with no space around it, no line break and no control character. */
export function isLayoutName(value) {
  return typeof value === 'string' && value !== '' && value.length <= NAME_MAX_CHARS * 2 && value.isWellFormed() && value === value.trim() && !CONTROL.test(value) && Array.from(value).length <= NAME_MAX_CHARS;
}

/**
 * The two boxes of the form of a "Make a layout" button, out of a
 * press's `values`: { description, name }, each with the spaces around
 * it taken off; or null when what came is no object, the description is
 * no text of 1 to 4,000 characters, or the name is no layout's name.
 * Another box of the form is not read.
 */
function readValues(sent) {
  if (!isObject(sent)) return null;
  const { description, name } = sent;
  if (typeof description !== 'string' || typeof name !== 'string' || !description.isWellFormed()) return null;
  const words = description.trim();
  if (words === '' || words.length > DESCRIPTION_MAX_CHARS * 2 || Array.from(words).length > DESCRIPTION_MAX_CHARS) return null;
  return isLayoutName(name.trim()) ? { description: words, name: name.trim() } : null;
}

/**
 * The names that the wallet read from the tool's page, out of a press's
 * `names`: { boxes, lists }, the names of the boxes and of the lists of
 * the tool's buttons that make documents, each name once; or null when
 * what came is no object with those two lists of names, or a list holds
 * more than NAMES_MAX of them.
 */
function readNames(sent) {
  if (!isObject(sent)) return null;
  const names = (list) => (Array.isArray(list) && list.length <= NAMES_MAX && list.every((name) => typeof name === 'string' && NAME.test(name)) ? [...new Set(list)] : null);
  const boxes = names(sent.boxes);
  const lists = names(sent.lists);
  return boxes === null || lists === null ? null : { boxes, lists };
}

/** The names of a tool's own pictures: the `picture` keys of the rows of its buttons that save a picture, each once. */
function pictureNamesOf(rows) {
  return [...new Set(rows.filter((row) => row.skill === 'save_picture' && typeof row.settings.picture === 'string' && PICTURE_NAME.test(row.settings.picture)).map((row) => row.settings.picture))];
}

/**
 * The message of the request for a new layout: what the tool has, and
 * the member's description. `tool` is { title, fields, boxes, lists,
 * pictures }: the tool's title, its fields, the names of the boxes and
 * of the lists of its documents, and the names of its own pictures.
 */
function toldText(tool, description) {
  const listed = (names) => (names.length === 0 ? 'none' : names.join('; '));
  return [
    `The app: "${tool.title}".`,
    `Its fields, which every entry has: ${listed(tool.fields.map((field) => `${field.name} (${field.kind}, shown as "${field.label}")`))}.`,
    `The boxes that the person fills in for a document: ${listed(tool.boxes)}.`,
    tool.lists.length === 1 ? `The list whose ticked entries go into the document: ${tool.lists[0]}.` : `The lists whose ticked entries go into a document: ${listed(tool.lists)}.`,
    `The app's own pictures: ${listed(tool.pictures)}.`,
    '',
    'The person described the document like this:',
    description,
  ].join('\n');
}

/** The message of the second request: the first one's, what the model answered to it, and the sentences of the check. */
function toldAgain(told, html, css, problems) {
  return [
    told,
    '',
    'You wrote this document before. Its html:',
    html,
    '',
    'Its css:',
    css,
    '',
    'A check of it found these problems:',
    ...problems.map((sentence) => `- ${sentence}`),
    '',
    'Write the whole document again with every one of these problems mended, and change nothing else. Answer with the three texts again.',
  ].join('\n');
}

/**
 * A press of a button of the anoSkill make_layout. `press` is { anopod,
 * tool, body }: the caller, the tool, and the press's body, of which
 * this anoSkill takes { values, names }:
 *
 *   values  the two boxes of the button's form: `description`, what the
 *           member wants the document to look like, 1 to 4,000
 *           characters, and `name`, the layout's name, 1 to 40
 *           characters with no line break
 *   names   { boxes, lists }: the names of the boxes and of the lists of
 *           the tool's buttons that make documents, as the wallet read
 *           them from the tool's page
 *
 * The press carries no tool's key. The answer is a stream: this function
 * returns { ok: true, status: 200, layout }, and the handler has the
 * layout made through answerLayout() and writes the last line that it
 * returns. The refusals, in the order of the checks, each answered as
 * every press answers one:
 *
 *   503 large model is off       this server holds no key for OpenAI, or
 *                                the large model's number for a day is 0
 *   503 documents are off        this server has no address for the AI
 *                                server
 *   400 invalid values           no description or one of more than
 *                                4,000 characters; no name, one of more
 *                                than 40 characters, or a line break in
 *                                it
 *   400 invalid names            the names from the page are no lists of
 *                                names
 *   409 too many layouts         the tool has its 20 layouts and none of
 *                                the name that came
 *   404 tool not found           the tool was deleted while the press
 *                                was on its way
 *   429 too many questions today the pod has asked the large model its
 *                                number of questions on this day; with
 *                                `nextAt`, the moment at which the day
 *                                ends, and `perDay`, the number
 *
 * The press is counted as the last of its checks, as a question is: a
 * refused press is not counted, and a press whose layout is then not
 * made is.
 */
export async function makeLayout({ anopod, tool, body }) {
  if (!modelIsOn('large')) return refuse(503, 'large model is off');
  if (!documentsAreOn()) return refuse(503, DOCUMENTS_OFF);
  const typed = readValues(body.values);
  if (typed === null) return refuse(400, 'invalid values');
  const page = readNames(body.names);
  if (page === null) return refuse(400, 'invalid names');
  const held = await countLayouts(tool.toolId, typed.name);
  if (held.layouts >= LAYOUTS_MAX && !held.named) return refuse(409, 'too many layouts');

  // What the model is told and what the check is told are made before
  // the press is counted: a tool that they cannot be made from is this
  // press's failure, and not a question.
  const title = await findToolTitle(tool.toolId);
  if (title === null) return refuse(404, TOOL_GONE);
  const pictures = pictureNamesOf(await listButtons(tool.toolId));
  const told = toldText({ title, fields: tool.fields, boxes: page.boxes, lists: page.lists, pictures }, typed.description);
  const names = { boxes: page.boxes, lists: page.lists, fields: tool.fields.map((field) => ({ name: field.name, kind: field.kind })), pictures };

  const perDay = env.anotools.largeQuestionsPerDay;
  const { day, dayEnds } = await countQuestion(anopod.anopodId, 'large', perDay);
  if (day === null) return { ...refuse(429, 'too many questions today'), nextAt: dayEnds.toISOString(), perDay };
  return {
    ok: true,
    status: 200,
    layout: { model: 'large', tool, anopodId: anopod.anopodId, name: typed.name, told, names, day, tokens: { input: 0, cached: 0, output: 0, searches: 0 } },
  };
}

/**
 * Makes the layout of a press that passed its checks. `layout` is what
 * makeLayout() returned, and `calls` is { leaving, onText, onSearch,
 * onStream }, which askModel() of anotools.models.js describes. Returns
 * the last line of the press's stream:
 *
 *   { done: true, name, note }  the layout is kept under `name`. `note`
 *                               is what the model wrote about a thing
 *                               that it left out, at most 500
 *                               characters, and empty when it left
 *                               nothing out
 *   { error: 'layout not made' }
 *                               nothing is kept: the second answer
 *                               failed the check too; the model reached
 *                               its longest answer or declined; or,
 *                               while the model wrote, the tool was
 *                               deleted or got its 20 layouts, or the
 *                               anoCloudTool was changed or the caller
 *                               taken out of it
 *   { error: <reason> }         a request failed: anotools busy (OpenAI
 *                               limits the rate or is overloaded, or the
 *                               builder's line is full), anotools
 *                               unavailable (OpenAI or the AI server
 *                               gave no answer that can be used, or the
 *                               database did not take the row) or answer
 *                               cut off
 *
 * or null when the wallet went away and the request to OpenAI was
 * stopped: nobody is left to tell. A request to OpenAI that failed, a
 * check that gave no answer that can be used and a row that the
 * database did not take each leave one line in the log; a full line at
 * the builder and a layout that was not made leave none. Never throws.
 *
 * The tokens that OpenAI counted for the one or two requests are added
 * to `layout.tokens`, and the handler writes them to the pod's row of
 * the day when the stream has ended (recordQuestion in anotools.ask.js).
 */
export async function answerLayout(layout, calls) {
  // One request to OpenAI: the request of a question to the large model
  // whose answer fills three boxes, which are the layout's three texts.
  const ask = (message) =>
    askModel({ model: 'large', system: GUIDE, message, picture: null, fills: TEXTS, schema: answerSchema(TEXTS, []), search: false, anopodId: layout.anopodId, tokens: layout.tokens }, calls);
  let text;
  try {
    let answer = await ask(layout.told);
    for (let request = 1; ; request += 1) {
      if (answer.stop !== 'end') return { error: NOT_MADE };
      text = answer.values;
      const checked = await checkLayout({ html: text.html, css: text.css, ...layout.names }, CHECK_MS);
      if (checked.busy) return { error: BUSY };
      if (checked.failed) return { error: UNAVAILABLE };
      if (checked.ok) break;
      if (request === 2) return { error: NOT_MADE };
      answer = await ask(toldAgain(layout.told, text.html, text.css, checked.problems));
    }
  } catch (err) {
    const reason = failureOf('large', err);
    if (reason === null) return null;
    console.log(`anotools: a request for a new layout failed: ${describeFailure('large', err)}`);
    return { error: reason };
  }

  // The row. The model's work took its seconds, so the tool and the
  // count of its layouts are looked at once more, with the tool's row
  // locked, and this transaction's client listens for a database that
  // went away meanwhile (inTransaction).
  try {
    const write = async (client) => {
      const { toolId } = layout.tool;
      if ((await lockToWrite(client, layout.tool, layout.anopodId)) !== null) return false;
      const held = await countLayouts(toolId, layout.name, client);
      if (held.layouts >= LAYOUTS_MAX && !held.named) return false;
      await writeLayout(client, toolId, layout.name, text.html, text.css);
      return true;
    };
    const kept = await whenFree(() => inTransaction(write));
    if (kept !== true) return { error: kept === false ? NOT_MADE : UNAVAILABLE };
  } catch (err) {
    console.log(`anotools: a new layout was not written: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return { error: UNAVAILABLE };
  }
  return { done: true, name: layout.name, note: Array.from(text.note).slice(0, NOTE_MAX_CHARS).join('') };
}

/**
 * One POST of JSON. Returns { status, body }, body undefined when the
 * answer is no JSON; or a string saying what went wrong, for the log
 * line. A redirect is not followed. The time limit covers the whole call,
 * the reading of the answer included, and no more than `maxBytes` of the
 * answer are taken.
 */
async function post(url, body, timeoutMs, maxBytes) {
  let status;
  let text;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    const pieces = [];
    let size = 0;
    if (response.body !== null) {
      for await (const piece of response.body) {
        size += piece.length;
        // Leaving the loop ends the reading: the rest of the answer is not taken.
        if (size > maxBytes) return 'an answer that is too long';
        pieces.push(piece);
      }
    }
    text = Buffer.concat(pieces).toString('utf8');
  } catch (err) {
    // fetch says "fetch failed" for a server that is not there; the cause's code says why.
    return err.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `no answer (${typeof err.cause?.code === 'string' ? err.cause.code : err.name})`;
  }
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = undefined;
  }
  return { status, body: answer };
}

/** The error words of the AI server's two programs: plain lowercase words. Anything else a server says is kept out of the log. */
const ERROR_WORDS = /^[a-z ]{1,40}$/;

/** `status <n>` and the answer's own error words when they are plain words, for the log line. */
function statusOf({ status, body }) {
  return `status ${status}${isObject(body) && typeof body.error === 'string' && ERROR_WORDS.test(body.error) ? ` ${body.error}` : ''}`;
}

/** One log line for a call that gave nothing usable, and what the caller gets for it. */
function unavailable(which, why) {
  console.log(`anotools: ${which} failed: ${why}`);
  return { failed: true };
}

/** True when the AI server said that the builder's line is full: five requests are at the builder, one in work and four that wait. */
function isBusy({ status, body }) {
  return status === 503 && isObject(body) && body.error === 'busy';
}

/**
 * Has the AI server's builder check a layout. `layout` is { html, css,
 * boxes, lists, fields, pictures }: the two texts, and the tool's names,
 * which are the names of the boxes and of the lists of its documents,
 * its fields as { name, kind }, and the names of its own pictures.
 * Returns { ok: true } when the layout is taken; { ok: false, problems }
 * with the check's sentences, 1 to 21 of them, each in English; { busy:
 * true } when the builder's line is full; or { failed: true } for
 * anything else, after one line in the log. The answer is taken only in
 * its exact form: `ok` and `problems` and no third field, and a yes with
 * no sentence or a no with at least one.
 */
export async function checkLayout(layout, timeoutMs) {
  const answer = await post(`${env.scanner.checkUrl}/check-layout`, layout, timeoutMs, CHECK_ANSWER_MAX_BYTES);
  if (typeof answer === 'string') return unavailable('check layout', answer);
  if (isBusy(answer)) return { busy: true };
  if (answer.status !== 200) return unavailable('check layout', statusOf(answer));
  const { body } = answer;
  if (!isObject(body) || Object.keys(body).length !== 2 || typeof body.ok !== 'boolean' || !Array.isArray(body.problems)) return unavailable('check layout', 'bad shape');
  if (body.problems.length > PROBLEMS_MAX || !body.problems.every((sentence) => typeof sentence === 'string' && sentence.trim() !== '') || body.ok !== (body.problems.length === 0)) return unavailable('check layout', 'bad shape');
  return body.ok ? { ok: true } : { ok: false, problems: body.problems };
}

/** True for a Word file as base64: whole groups of four characters of the standard alphabet, whose first bytes are those of a zip file. */
function isWordFile(value) {
  return typeof value === 'string' && value.length >= 8 && value.length % 4 === 0 && value.startsWith('UEsDB') && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

/**
 * Has the AI server's builder build the Word file of a document.
 * `document` is what the builder takes, with every one of its eight
 * parts there:
 *
 *   html, css  the layout
 *   boxes      { <a box's name>: <its text> }
 *   list       the name of the document's list, or null
 *   entries    the document's entries, 100 at the most, each { values,
 *              day, photo }: its values and its day as the texts that
 *              the document shows, and its 720-pixel picture, a JPEG as
 *              base64, or null
 *   sums       { <a number field's name>: <its sum, as text> }
 *   count      how many entries the document has, as text
 *   pictures   { <the name of a picture of the tool's own>: <a JPEG as
 *              base64> }
 *
 * Returns { docx }, the Word file as base64, as it came; { busy: true }
 * when the builder's line is full; or { failed: true } for anything
 * else, after one line in the log: the builder refused the layout or
 * the request, ended the build after its ten seconds, or gave no answer
 * in time. The answer is taken only in its exact form: the one field,
 * which holds a zip file as base64.
 */
export async function buildDocument(document, timeoutMs) {
  const answer = await post(`${env.scanner.checkUrl}/build-document`, document, timeoutMs, BUILD_ANSWER_MAX_BYTES);
  if (typeof answer === 'string') return unavailable('build document', answer);
  if (isBusy(answer)) return { busy: true };
  if (answer.status !== 200) return unavailable('build document', statusOf(answer));
  const { body } = answer;
  if (!isObject(body) || Object.keys(body).length !== 1 || !isWordFile(body.docx)) return unavailable('build document', 'bad shape');
  return { docx: body.docx };
}
