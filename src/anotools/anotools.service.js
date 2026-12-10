import { decodeBytes } from '../crypto/bytes.js';
import { TOOL_KEY_BYTES } from '../crypto/tool-key.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { changeEntries } from './anotools.change.js';
import { findEntriesOf } from './anotools.find.js';
import { findButton, findTool, findToolForPress, listButtons, listTools } from './anotools.queries.js';
import { saveEntry } from './anotools.save.js';

/**
 * anoTools: the small apps that a member has in their anoPod. A tool is
 * one page of HTML and CSS with no script, and its buttons. The wallet
 * shows the page and makes the buttons work, each button calls one
 * anoSkill, and this server does the anoSkill's work. Three routes: the
 * list of a pod's tools, one tool whole, and one press of a button.
 *
 * A tool lies in two tables, in the clear: its row of anotools, and one
 * row of anotool_buttons for each of its buttons, which names the
 * button's anoSkill. No route writes a tool.
 *
 * What a tool saved lies in anotool_entries, one row an entry, and what
 * an entry says is encrypted with the tool's key
 * (src/crypto/tool-key.js). The key is 32 bytes that the pod's wallet
 * works out for that one tool. It arrives in the signed body of a press
 * and is held in the memory of that one request: nothing writes it or a
 * value that was opened with it to the database, to a log or to a disk,
 * and when the press is answered its bytes are written over with zeros.
 * The request's own text, in which the key stands as letters, is not
 * this program's to write over; Node.js gives that memory up with the
 * request.
 *
 * Three anoSkills are run, each in a file of its own: save_entry
 * (anotools.save.js), find_entries (anotools.find.js) and change_entries
 * (anotools.change.js). All three read or write what the tool saved, so
 * every press of them carries the key. The kinds of value and how an
 * entry lies in its row are in anotools.values.js.
 *
 * All three routes are for a personal anoPod with a finished setup. Each
 * function runs its route's checks in their order and returns
 * ok(status, body) or refuse(status, reason). The log gets a refusal's
 * reason, which can name a field of the tool or a filter box, and never
 * a value, a title or a key.
 */

/** What a business pod is answered, and what a route answers when the database gave no answer. */
const BUSINESS = 'not for a business pod';
const UNAVAILABLE = 'anotools unavailable';

/** The name that a button carries in a tool's page: 1 to 20 small letters, digits or underscores, the first a letter. */
const BUTTON_NAME = /^[a-z][a-z0-9_]{0,19}$/;

/** The anoSkills that a press runs, by their names in code. A button's row can name others, which this server does not run. */
const SKILLS = new Map([
  ['save_entry', saveEntry],
  ['find_entries', findEntriesOf],
  ['change_entries', changeEntries],
]);

/**
 * Runs one route's function and answers `503 anotools unavailable` when
 * it throws, which is what a database that does not answer makes it do.
 * The log gets one line: PostgreSQL's code for the error, or for any
 * other error its name and where it was thrown. Never the error's own
 * words, which can hold a value.
 */
export async function attempt(route, run) {
  try {
    return await run();
  } catch (err) {
    const where = typeof err?.stack === 'string' ? err.stack.split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 2).map((line) => line.trim()).join(' ') : '';
    console.log(`anotools: ${route} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : `${err?.name ?? 'Error'} ${where}`}`);
    return refuse(503, UNAVAILABLE);
  }
}

/** One field of a tool in the form in which a tool is handed out: { name, label, kind, choices }. */
function fieldOut(field) {
  return { name: field.name, label: field.label, kind: field.kind, choices: field.choices };
}

/** One button's row in the form in which a tool is handed out: its name, its anoSkill, and the ten settings, twelve keys in all. A setting that the row does not hold is null, an empty list or false. */
function buttonOut(row) {
  const { settings } = row;
  return {
    name: row.name,
    skill: row.skill,
    form: settings.form ?? null,
    list: settings.list ?? null,
    instruction: settings.instruction ?? null,
    fills: settings.fills ?? [],
    answer: settings.answer ?? null,
    web_search: settings.web_search ?? false,
    with_photo: settings.with_photo ?? false,
    sort_by: settings.sort_by ?? null,
    newest_first: settings.newest_first ?? false,
    delete: settings.delete ?? false,
  };
}

/**
 * POST /list-anotools (setup). No body. 200 { tools }: the caller's
 * tools in the order in which they were made, the oldest first, each
 * { toolId, title, icon, colour }. 403 not for a business pod.
 */
export async function list(anopod) {
  if (anopod.business) return refuse(403, BUSINESS);
  const tools = await listTools(anopod.anopodId);
  return ok(200, { tools: tools.map((tool) => ({ toolId: toHex(tool.toolId), title: tool.title, icon: tool.icon, colour: tool.colour })) });
}

/**
 * POST /get-anotool (setup). Body { toolId }: a tool of the caller's
 * own. 200 { toolId, tool }: the tool whole, in the one form in which a
 * tool lies everywhere, an object with nine keys:
 *
 *   title, icon, colour  the tool's name, the name of one of the
 *                        wallet's icons, and the colour of its square
 *   keeps                how long the tool keeps what it saved:
 *                        one_year or no_end
 *   full_photo           whether it keeps each photo at full size too
 *   fields               what one entry holds, each { name, label,
 *                        kind, choices }
 *   buttons              one row for each button of the page, each
 *                        with twelve keys: name, skill, form, list,
 *                        instruction, fills, answer, web_search,
 *                        with_photo, sort_by, newest_first, delete
 *   html, css            the page and its look
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 404 tool not found for an id that names no tool
 * of this pod.
 */
export async function get(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const tool = await findTool(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, 'tool not found');
  const buttons = await listButtons(toolId);
  return ok(200, {
    toolId: toHex(toolId),
    tool: {
      title: tool.title,
      icon: tool.icon,
      colour: tool.colour,
      keeps: tool.keeps,
      full_photo: tool.fullPhoto,
      fields: tool.fields.map(fieldOut),
      buttons: buttons.map(buttonOut),
      html: tool.html,
      css: tool.css,
    },
  });
}

/**
 * POST /press-anotool-button (setup). One press of a button of a tool's
 * page. Body { toolId, button, toolKey } and what the button's anoSkill
 * takes:
 *
 *   toolId   a tool of the caller's own
 *   button   the name that the button carries in the tool's page
 *   toolKey  the tool's key, 32 bytes, as 64 hex characters
 *
 * The button's row names the anoSkill, and the anoSkill's own function
 * says what else the body holds and what is answered: saveEntry
 * (anotools.save.js), findEntriesOf (anotools.find.js), changeEntries
 * (anotools.change.js). The refusals before the anoSkill runs, in the
 * order of the checks:
 *
 *   403 not for a business pod
 *   400 invalid toolId
 *   400 invalid button        no name of the form of a button's name
 *   404 tool not found        the id names no tool of this pod
 *   404 button not found      the tool has no button of that name
 *   400 anoskill not built    the button's row names an anoSkill that
 *                             this server does not run
 *   400 invalid toolKey       the key is not 32 bytes
 *
 * The key's bytes are written over with zeros when the anoSkill has
 * answered or thrown.
 */
export async function press(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  if (typeof body.button !== 'string' || !BUTTON_NAME.test(body.button)) return refuse(400, 'invalid button');
  const tool = await findToolForPress(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, 'tool not found');
  const button = await findButton(toolId, body.button);
  if (button === null) return refuse(404, 'button not found');
  const run = SKILLS.get(button.skill);
  if (run === undefined) return refuse(400, 'anoskill not built');
  const key = decodeBytes(body.toolKey, [TOOL_KEY_BYTES]);
  if (key === null) return refuse(400, 'invalid toolKey');
  try {
    return await run({ anopod, tool, settings: button.settings, key, body });
  } finally {
    key.fill(0);
  }
}
