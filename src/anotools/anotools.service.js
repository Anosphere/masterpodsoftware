import { openAdded } from '../anostore/anostore.service.js';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { TOOL_KEY_BYTES } from '../crypto/tool-key.js';
import { withTransaction } from '../db/transaction.js';
// The keepers' own lock of a pod's row, used as it is.
import { lockAnopod } from '../keepers/keepers.queries.js';
// The keepers' own clock of a request, used as it is.
import { startClock } from '../keepers/keepers.service.js';
import { notifyOfTool } from '../notifications/notifications.queries.js';
import { PHOTO_MAX_PIXELS, checkPhotoFile } from '../pictures/photo-file.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { NOT_YOURS, TOOL_CHANGED, TOOL_GONE, keyRefusal, mayPress, reachOf, readAgreed } from './anocloudtools.access.js';
import { agree, listInvitesTo, listPeople } from './anocloudtools.queries.js';
import { askLargeModel, askSmallModel } from './anotools.ask.js';
import { changeEntries } from './anotools.change.js';
import { listDocumentsOf, makeDocument } from './anotools.documents.js';
import { findEntriesOf } from './anotools.find.js';
import { makeKeeper } from './anotools.keeper.js';
import { makeLayout } from './anotools.layouts.js';
import { BUSINESS, UNAVAILABLE } from './anotools.photos.js';
import { savePicture } from './anotools.pictures.js';
import { deleteDraft, deleteToolRows, findButton, findToolForPress, findToolToOpen, findToolTitle, listButtons, listLayoutNames, listTools, listTyped, lockDraft, lockTool, ownsTool } from './anotools.queries.js';
import { saveEntry } from './anotools.save.js';

/**
 * anoTools: the small apps that a member has in their anoPod. A tool is
 * one page of HTML and CSS, its buttons, and one script or none. The
 * wallet shows the page and makes the buttons work, each button calls
 * one anoSkill, and this server does the anoSkill's work. A tool's
 * script is the wallet's to run: this server keeps it and hands it out
 * with the page, and never runs it. Twenty-two routes. Four are here: the
 * list of a pod's tools, one tool whole, one press of a button, and the
 * delete of a tool. The two that hand a pod's wallet the photos of a
 * tool are in anotools.photos.js, the three of one document in
 * anotools.documents.js, the one that hands out a tool's own pictures
 * in anotools.pictures.js, and the one that saves typed words in
 * anotools.typed.js. The five of the tool maker are a message to Joy,
 * the read of where the pod's last message stands and the stop of a
 * message, in anotools.maker.js, and the read and the keeping of a
 * draft, in anotools.drafts.js. The six of the people in an anoCloudTool are in
 * anocloudtools.service.js.
 *
 * A tool is one of two types, and it keeps its type. An ordinary anoTool
 * is its member's alone. An anoCloudTool is used by its owner, who had Joy
 * make it or added it from the anoStore, and by the members whom the
 * owner invites, up to
 * ANOTOOLS_PEOPLE_PER_TOOL of them: they save into the same place. Ten of
 * the routes work for everybody in it: the list, one tool whole, the
 * press, the two for photos, the three of one document, the tool's own
 * pictures and the typed words. Six are the owner's alone: the delete and
 * the five of the tool maker. Who may press which button, and who is
 * handed which entries and which fields, is in anocloudtools.access.js.
 *
 * A tool lies in three tables, in the clear: its row of anotools; one
 * row of anotool_buttons for each of its buttons, which names the
 * button's anoSkill; and one row of anotool_layouts for each layout of
 * its documents. A member makes a tool, and changes one, by writing to
 * Joy in the tool maker: she hands the whole tool over, the check reads
 * it (anotools.check.js), and it is written as the pod's draft, which
 * the member tries and then keeps or throws away. No route carries a
 * tool, so nothing but such a hand-over writes the row of a tool that
 * Joy made or a button's, and a kept tool changes only when its member
 * keeps a change. A tool that a member adds from the anoStore gets its
 * row of anotools from /add-anostore-tool
 * (src/anostore/anostore.service.js): the row names the tool of the
 * anoStore and holds no page, no button and no script, so no press finds
 * a button of it and the tool maker changes no such tool. It is listed
 * and deleted as every tool is, and /get-anotool answers it in a form of
 * its own. A layout is written by a hand-over as well, and by one
 * anoSkill, make_layout. One route deletes a tool for its member,
 * /delete-anotool; a draft is also deleted when its change is kept,
 * when a hand-over for another thing takes its place, and by the timer
 * when it is 24 hours old.
 *
 * What a tool saved lies in anotool_entries, one row an entry, and what
 * an entry says is encrypted with the tool's key
 * (src/crypto/tool-key.js). The key is 32 bytes that the pod's wallet
 * works out for that one tool, and for an anoCloudTool out of a secret
 * that everybody in it has a copy of (anocloudtools.queries.js). It
 * arrives in the signed body of a press that reads or writes what the
 * tool saved, and of no other press, and is held in the memory of that
 * one request: nothing writes it to the database, to a log or to a
 * disk, and when the press is answered its bytes are written over with
 * zeros. The request's own text, in which the key stands as letters, is
 * not this program's to write over; Node.js gives that memory up with
 * the request.
 *
 * While a tool is in use, its entries also lie in the database as text
 * that PostgreSQL can read, so that PostgreSQL can make the tool's
 * lists: that is its readable copy (anotools.readable.js), in a table
 * that is in no backup. The first list of a tool makes it, and the timer
 * deletes it five minutes after the tool was last used. One other thing
 * that was opened with a tool's key is written readable: "Make it a
 * keeper" writes a photo's facts into the keeper's row
 * (anotools.keeper.js).
 *
 * An entry can hold one photo. Its file lies in two buckets of the
 * tools' own, encrypted to the pod's own public key, or to the
 * anoCloudTool's, so this server cannot open it (anotools.photos.js,
 * anotools.buckets.js). An entry that was deleted, whose tool was
 * deleted or whose year is over has ended: no route finds it from that
 * moment, and the timer deletes its row and its photo's file
 * (anotools.timer.js).
 *
 * Ten anoSkills are run. Six read or write what the tool saved, so
 * every press of them carries the tool's key, each in a file of its
 * own: save_entry (anotools.save.js), find_entries (anotools.find.js,
 * and for a search by a sentence anotools.search.js), change_entries
 * (anotools.change.js), make_keeper (anotools.keeper.js), and
 * make_document and list_documents (anotools.documents.js): a document
 * is encrypted with the tool's key too. The kinds of value and how an
 * entry lies in its row are in anotools.values.js. Two ask a model,
 * ask_small_model and ask_large_model (anotools.ask.js, and for the two
 * companies' requests anotools.models.js), one has the large model
 * write a layout, make_layout (anotools.layouts.js), and one saves a
 * picture of the tool's own, save_picture (anotools.pictures.js). These
 * four read nothing that the tool's key opens, so a press of them
 * carries no tool's key and is not asked for one. A press that asks a
 * model or has a layout made, and passed its checks, is answered as a
 * stream of lines, which the handler writes.
 *
 * What a member types into a tool's page before a press is saved while
 * they type, as bytes that this server cannot open, and comes back with
 * the tool (anotools.typed.js).
 *
 * All twenty-two routes are for a personal anoPod with a finished setup. Each
 * function runs its route's checks in their order and returns
 * ok(status, body) or refuse(status, reason). The log gets a refusal's
 * reason, which can name a field of the tool or a filter box, and never
 * a value, a title, a key, a file's name or a text of a question.
 */

/** The name that a button carries in a tool's page: 1 to 20 small letters, digits or underscores, the first a letter. */
const BUTTON_NAME = /^[a-z][a-z0-9_]{0,19}$/;

/**
 * How long a press may take, in milliseconds. The doormen in front of
 * this server wait 30 seconds for its answer, so a press gets 25,
 * counted from the moment this server has it. An anoSkill that calls
 * another server or a bucket gives each call its own limit or what is
 * left of these, whichever is less. A press that asks a model, or that
 * has a layout made, gets them for its checks: its answer is then a
 * stream, which has no limit on its whole (streamAnswer in
 * anotools.handlers.js).
 */
const PRESS_MS = 25_000;

/**
 * The anoSkills that a press runs, by their names in code, each with
 * its function, with whether it takes the tool's key and with whether
 * its press can bring a picture. An anoSkill that reads or writes what
 * the tool saved takes the key, an entry or a document, and the two
 * that ask a model, the one that has a layout made and the one that
 * saves a picture of the tool's own do not. A press brings a picture
 * for four: a save, whose entry can hold a photo, the two that ask a
 * model, and the save of a picture of the tool's own. A button's row
 * can name others, which this server does not run.
 */
const SKILLS = new Map([
  ['save_entry', { run: saveEntry, takesKey: true, takesPicture: true }],
  ['find_entries', { run: findEntriesOf, takesKey: true, takesPicture: false }],
  ['change_entries', { run: changeEntries, takesKey: true, takesPicture: false }],
  ['make_keeper', { run: makeKeeper, takesKey: true, takesPicture: false }],
  ['ask_small_model', { run: askSmallModel, takesKey: false, takesPicture: true }],
  ['ask_large_model', { run: askLargeModel, takesKey: false, takesPicture: true }],
  ['make_document', { run: makeDocument, takesKey: true, takesPicture: false }],
  ['list_documents', { run: listDocumentsOf, takesKey: true, takesPicture: false }],
  ['make_layout', { run: makeLayout, takesKey: false, takesPicture: false }],
  ['save_picture', { run: savePicture, takesKey: false, takesPicture: true }],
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

/** One field of a tool in the form in which a tool is handed out: { name, label, kind, choices }, and in an anoCloudTool also `who`. */
function fieldOut(field, cloud) {
  return { name: field.name, label: field.label, kind: field.kind, choices: field.choices, ...(cloud === null ? {} : { who: field.who }) };
}

/** One button's row in the form in which a tool is handed out: its name, its anoSkill, and the fourteen settings, sixteen keys in all, and in an anoCloudTool also `who` and `entries`. A setting that the row does not hold is null, an empty list or false. */
function buttonOut(row, cloud) {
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
    layout: settings.layout ?? null,
    stays: settings.stays ?? false,
    picture: settings.picture ?? null,
    keeps_form: settings.keeps_form ?? false,
    ...(cloud === null ? {} : { who: settings.who, entries: settings.entries }),
  };
}

/**
 * A tool whole, in the form in which it is handed out: an object with
 * the eleven keys title, icon, colour, keeps, full_photo, fields, buttons,
 * html, css, script and libraries. `tool` is the tool's row as findTool()
 * reads it, and `buttons` are the rows of its buttons in their order.
 * They are the keys with which Joy hands a tool over, too, so her
 * read_tool answers a tool through here (anotools.maker.js), in the parts
 * of a hand-over. In an anoCloudTool a field has
 * the key `who` beside its four, and a button's row `who` and `entries`
 * beside its sixteen.
 */
export function toolOut(tool, buttons) {
  return {
    title: tool.title,
    icon: tool.icon,
    colour: tool.colour,
    keeps: tool.keeps,
    full_photo: tool.fullPhoto,
    fields: tool.fields.map((field) => fieldOut(field, tool.cloud)),
    buttons: buttons.map((row) => buttonOut(row, tool.cloud)),
    html: tool.html,
    css: tool.css,
    script: tool.script,
    libraries: tool.libraries,
  };
}

/**
 * POST /list-anotools (setup). No body. 200 { tools, invites }.
 *
 * `tools` are the kept tools that the caller uses, in the order in which
 * they came to the caller, the oldest first: their own, and the
 * anoCloudTools of others that they are in. Each { toolId, title, icon,
 * colour, cloud, store }; `cloud` is null for an ordinary anoTool, and for
 * an anoCloudTool { mine, owner, people }: whether the caller is its owner,
 * the owner's username, and how many people are in it. `store` is null
 * for a tool that Joy made, and { folder } for one that was added from
 * the anoStore: the name of its folder there, whose file icon.png is the
 * tool's picture. The pod's draft,
 * the tool that Joy made in the tool maker and that the member has not
 * kept yet, is left out (anotools.drafts.js).
 *
 * `invites` are the invitations to an anoCloudTool that wait for the
 * caller's answer, the oldest first, each { toolId, title, icon, colour,
 * owner, invitedAt, script, ai, store }: the tool, the profile of its
 * owner, the moment of the invitation, whether the tool has a script,
 * whether a button of it sends texts or photos to an AI company, and
 * `store` as for a tool. The wallet says before the caller accepts what
 * script and ai tell, and for an added tool that it is from the anoStore.
 *
 * 403 not for a business pod.
 */
export async function list(anopod) {
  if (anopod.business) return refuse(403, BUSINESS);
  const tools = await listTools(anopod.anopodId);
  const invites = await listInvitesTo(anopod.anopodId);
  return ok(200, {
    tools: tools.map((tool) => ({ ...tool, toolId: toHex(tool.toolId) })),
    invites: invites.map((invite) => ({ ...invite, toolId: toHex(invite.toolId) })),
  });
}

/**
 * POST /get-anotool (setup). Body { toolId, agreed }: a tool that the
 * caller uses, and what the caller agrees to, which counts only in
 * somebody else's anoCloudTool (below). 200 { toolId, tool, layouts,
 * typed, maxPhotoBytes, maxPhotoPixels, cloud }. `tool` is the tool
 * whole, in the form in which it is handed out, an object with eleven
 * keys:
 *
 *   title, icon, colour  the tool's name, the name of one of the
 *                        wallet's icons, and the colour of its square
 *   keeps                how long the tool keeps what it saved:
 *                        one_year or no_end
 *   full_photo           whether it keeps each photo at full size too
 *   fields               what one entry holds, each { name, label,
 *                        kind, choices }
 *   buttons              one row for each button of the page, each
 *                        with sixteen keys: name, skill, form, list,
 *                        instruction, fills, answer, web_search,
 *                        with_photo, sort_by, newest_first, delete,
 *                        layout, stays, picture, keeps_form
 *   html, css            the page and its look
 *   script               the tool's one script, as JavaScript; an empty
 *                        text for a tool that has none
 *   libraries            the names of the ready-made libraries that the
 *                        script uses, in the order in which the wallet
 *                        runs them before the script; an empty list for
 *                        a tool that uses none. The wallet has each
 *                        library's file: this server holds none
 *
 * Beside the tool stand four things that the wallet needs when a tool
 * opens:
 *
 *   layouts  the names of the tool's layouts, in the order of the
 *            names. A layout's HTML and CSS are not handed out here: a
 *            document carries them (/get-anotool-document)
 *   typed    what the caller has typed into the tool and not saved, each
 *            row { kind, name, bytes }:
 *            `kind` is form or list, `name` is that form's or list's
 *            name, and `bytes` is what the wallet encrypted, as base64
 *            (anotools.typed.js)
 *   maxPhotoBytes, maxPhotoPixels
 *            the most bytes and the most pixels that a photo's file may
 *            have (MAX_PHOTO_BYTES, and PHOTO_MAX_PIXELS of
 *            src/pictures/photo-file.js): the wallet refuses a file of
 *            more bytes before it sends it
 *
 * `cloud` is null for an ordinary anoTool. For an anoCloudTool it is
 * { mine, owner, people, secret, toolChanges }: whether the caller is the
 * owner, the owner's username, the usernames of everybody in the tool, the
 * owner's first; the caller's own copy of the tool's secret, 1,725 bytes
 * as hex, which only the caller's wallet can open; and how often the tool
 * itself was changed, which the wallet names with each press. `fields`
 * has for anybody but the owner only the fields that are for everybody,
 * and no answer holds for them what an entry says in another one. The
 * page and the buttons' rows go whole to everybody in the tool, so what
 * the page itself says in a part for the owner, such as the caption of
 * such a field, reaches every wallet, which leaves that part out.
 *
 * A person in somebody else's anoCloudTool is asked before its script
 * runs on their device for the first time, and before they use a tool
 * that sends texts or photos to an AI company. While the caller has not
 * agreed, the answer is 200 { toolId, asks, title, owner } and nothing
 * else: `asks` is { script, ai }, true for what the caller has to agree
 * to. The wallet asks, and sends the request again with `agreed`,
 * { script, ai }, as the caller said; what they agree to is written down,
 * and is not asked again. They agree to the same two when they accept an
 * invitation, so the question comes only after a change of the tool.
 *
 * The pod's draft is handed out as any tool of the pod is: the wallet
 * reads it here to show its try-out.
 *
 * A tool that was added from the anoStore is answered in a form of its
 * own, 200 { toolId, store, data, cloud }: it has no page, no button and
 * no script here, so the caller is asked nothing. The answer is that of
 * openAdded() in src/anostore/anostore.service.js, which tells where the
 * tool's files are and where its data store stands.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 404 tool not found for an id that names no tool
 * that this pod uses.
 */
export async function get(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const tool = await findToolToOpen(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, 'tool not found');
  if (tool.cloud !== null) {
    const { asks } = tool.cloud;
    const agreed = readAgreed(body.agreed);
    if ((asks.script && !agreed.script) || (asks.ai && !agreed.ai)) return ok(200, { toolId: toHex(toolId), asks, title: tool.title, owner: tool.cloud.owner });
    if (asks.script || asks.ai) await agree(toolId, anopod.anopodId, agreed);
  }
  // A tool that was added from the anoStore has no page of its own here: the wallet is told where its files are and where its data store stands.
  if (tool.shopToolId !== null) return openAdded(anopod, tool);
  const buttons = await listButtons(toolId);
  const layouts = await listLayoutNames(toolId);
  const typed = await listTyped(toolId, anopod.anopodId);
  const people = tool.cloud === null ? [] : await listPeople(toolId);
  return ok(200, {
    toolId: toHex(toolId),
    tool: toolOut(tool, buttons),
    layouts,
    typed: typed.map((row) => ({ kind: row.kind, name: row.name, bytes: row.bytes.toString('base64') })),
    maxPhotoBytes: env.maxPhotoBytes,
    maxPhotoPixels: PHOTO_MAX_PIXELS,
    cloud:
      tool.cloud === null
        ? null
        : { mine: tool.cloud.mine, owner: tool.cloud.owner, people: people.map((one) => one.username), secret: toHex(tool.cloud.secret), toolChanges: tool.cloud.toolChanges },
  });
}

/**
 * POST /press-anotool-button (setup). One press of a button of a tool's
 * page. Body { toolId, button }, for an anoSkill that takes the tool's
 * key also toolKey, for an anoCloudTool also toolChanges, and what the
 * button's anoSkill takes:
 *
 *   toolId   a tool that the caller uses
 *   button   the name that the button carries in the tool's page
 *   toolKey  the tool's key, 32 bytes, as 64 hex characters. A press
 *            whose anoSkill asks a model, has a layout made or saves a
 *            picture of the tool's own carries none, and what stands
 *            under this name in such a press is not read
 *   toolChanges
 *            for an anoCloudTool: how often the tool itself had been
 *            changed when the caller's wallet opened it, as /get-anotool
 *            said it. Not read for an ordinary anoTool
 *
 * A press that brings a picture is a form upload
 * (src/auth/photo-upload.js): the signed request in its part `request`,
 * and the picture, as bytes, in its part `photo`. Its body then also
 * names the picture, as an /add-keeper names its photo:
 *
 *   photoBytes, photoSha256
 *            the picture's number of bytes and the SHA-256 of its bytes,
 *            which the part `photo` is held against
 *            (src/pictures/photo-file.js checkPhotoFile)
 *
 * `photo` is the bytes of the part `photo`, null for a form upload that
 * brought none, and undefined for a press with a body as JSON. The
 * picture is handed to the anoSkill as `file`, { bytes, kind }, the
 * kind by the bytes themselves: an anoSkill that takes one says what it
 * does with it. A wallet page that was loaded before the upgrade sends
 * a picture inside a body as JSON, in the form that each of those
 * anoSkills still takes.
 *
 * The button's row names the anoSkill, and the anoSkill's own function
 * says what else the body holds and what is answered: saveEntry
 * (anotools.save.js), findEntriesOf (anotools.find.js), changeEntries
 * (anotools.change.js), makeKeeper (anotools.keeper.js), askSmallModel
 * and askLargeModel (anotools.ask.js), makeDocument and listDocumentsOf
 * (anotools.documents.js), makeLayout (anotools.layouts.js) and
 * savePicture (anotools.pictures.js). The two that ask a model answer a
 * press that passed its checks with { ok: true, status: 200, question },
 * and makeLayout with { ok: true, status: 200, layout }: the handler
 * answers both as a stream. The refusals before the anoSkill runs, in
 * the order of the checks:
 *
 *   403 not for a business pod
 *   400 invalid toolId
 *   400 invalid button        no name of the form of a button's name
 *   404 tool not found        the id names no tool that this pod uses
 *   409 tool changed          an anoCloudTool was changed since the
 *                             caller's wallet opened it: a button can
 *                             have another meaning now
 *   404 button not found      the tool has no button of that name
 *   403 only the owner may press this button
 *                             the button of an anoCloudTool is for its
 *                             owner, and the caller is somebody else
 *   400 anoskill not built    the button's row names an anoSkill that
 *                             this server does not run
 *   400 invalid photo         a form upload for an anoSkill whose press
 *                             brings no picture; and the refusals of a
 *                             form upload's picture, as checkPhotoFile
 *                             lists them: invalid photoBytes, invalid
 *                             photoSha256, invalid photo, wrong photo
 *                             kind, photo unreadable, and 413 photo too
 *                             large
 *   400 invalid toolKey       for an anoSkill that takes the tool's
 *                             key: the key is not 32 bytes
 *   409 wrong tool key        the key is not the anoCloudTool's
 *
 * Each anoSkill gets the tool with the fields that the caller may see, and
 * `savedBy`: null when the press works on every entry of the tool, as it
 * always does in an ordinary anoTool, or the id of the caller's pod when
 * it works on the caller's own entries alone (reachOf of
 * anocloudtools.access.js).
 *
 * The key's bytes are written over with zeros when the anoSkill has
 * answered or thrown.
 */
export async function press(anopod, body, photo) {
  const left = startClock(PRESS_MS);
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  if (typeof body.button !== 'string' || !BUTTON_NAME.test(body.button)) return refuse(400, 'invalid button');
  const tool = await findToolForPress(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, TOOL_GONE);
  if (tool.cloud !== null && body.toolChanges !== tool.cloud.toolChanges) return refuse(409, TOOL_CHANGED);
  const button = tool.cloud === null ? await findButton(toolId, body.button) : (tool.buttons.find((row) => row.name === body.button) ?? null);
  // A tool that was deleted since the line above found it has no button's
  // row any more: then it is the tool that is not there, not the button.
  if (button === null) return refuse(404, (await findToolForPress(anopod.anopodId, toolId)) === null ? TOOL_GONE : 'button not found');
  if (!mayPress(button.settings, tool.cloud)) return refuse(403, NOT_YOURS);
  // What a press reaches in an anoCloudTool goes by the tool's other buttons too.
  const savedBy = reachOf(button, tool.buttons, tool.cloud, anopod.anopodId);
  const skill = SKILLS.get(button.skill);
  if (skill === undefined) return refuse(400, 'anoskill not built');
  // The picture of a form upload, held against what the signed request names.
  let file;
  if (photo !== undefined) {
    if (!skill.takesPicture) return refuse(400, 'invalid photo');
    const checked = checkPhotoFile(photo, body);
    if (checked.refusal) return checked.refusal;
    file = { bytes: photo, kind: checked.kind };
  }
  if (!skill.takesKey) return skill.run({ anopod, tool, settings: button.settings, savedBy, body, left, file });
  const key = decodeBytes(body.toolKey, [TOOL_KEY_BYTES]);
  if (key === null) return refuse(400, 'invalid toolKey');
  try {
    return keyRefusal(key, tool.cloud) ?? (await skill.run({ anopod, tool, settings: button.settings, savedBy, key, body, left, file }));
  } finally {
    key.fill(0);
  }
}

/**
 * POST /delete-anotool (setup). Body { toolId }: a tool of the caller's
 * own. 200 { toolId } when the tool is deleted. In one transaction, with
 * the pod's row and then the tool's row locked: every entry of the tool
 * that has not ended gets its end at this moment, and so does every
 * picture of the tool's own; the tool's layouts, its documents, its
 * typed words and its readable copy are deleted; and the rows of the
 * tool's buttons and the tool's own row are deleted. From then on the id
 * names no tool, so every later request for it is answered 404 tool not
 * found, and no read finds an entry of it. The entries' rows and the
 * files of their photos, and the pictures' files and rows, are deleted
 * by the timer (anotools.timer.js). A keeper that was made from a photo
 * of the tool stays. What a tool that was added from the anoStore has
 * saved, the records of its data store and its blobs, is deleted in the
 * same transaction; the tool of the anoStore itself stays.
 *
 * An anoCloudTool is deleted for everybody in it, and by its owner alone.
 * In the same transaction each other person in it gets a notification with
 * the owner's username and the tool's title, and the list of people and
 * the open invitations are deleted. Somebody who was invited and has not
 * answered gets none: the invitation is gone.
 *
 * The pod's draft is deleted here too. A member throws a draft away
 * with this request and the draft's id: the draft is deleted as any
 * tool is, with what was saved while it was tried, and its row of
 * anotool_drafts goes with it. And when a kept tool is deleted while
 * the pod's draft is a change of that tool, the draft is deleted with
 * it, in the same transaction: a change of a tool that is gone can
 * never be kept.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 404 tool not found for an id that names no tool
 * of this pod, also for a person in somebody else's anoCloudTool.
 */
export async function deleteTool(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  if (!(await ownsTool(anopod.anopodId, toolId))) return refuse(404, TOOL_GONE);
  return withTransaction(async (client) => {
    // The locks in the order in which the tool maker takes them (anotools.drafts.js): the pod's row, its draft's row, and then a tool's row.
    await lockAnopod(client, anopod.anopodId);
    const draft = await lockDraft(client, anopod.anopodId);
    if (!(await lockTool(client, toolId))) return refuse(404, TOOL_GONE);
    // The others in an anoCloudTool. An ordinary anoTool and a draft have none.
    const title = await findToolTitle(toolId, client);
    for (const person of await listPeople(toolId, client)) {
      if (!person.owner) await notifyOfTool(client, decodeId(person.anopodId), 'anocloudtoolDeleted', { toolId, username: anopod.username, title });
    }
    if (draft !== null && draft.changes !== null && draft.changes.equals(toolId)) {
      // The draft is a change of this tool.
      if (await lockTool(client, draft.toolId)) await deleteToolRows(client, draft.toolId);
      await deleteDraft(client, draft.toolId);
    } else if (draft !== null && draft.toolId.equals(toolId)) await deleteDraft(client, toolId);
    await deleteToolRows(client, toolId);
    return ok(200, { toolId: toHex(toolId) });
  });
}
