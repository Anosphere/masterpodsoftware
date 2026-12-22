import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
// The keepers' own lock of a pod's row, used as it is.
import { lockAnopod } from '../keepers/keepers.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { seenThrough } from './anocloudtools.access.js';
import { copyCloudTool, countToolChange, insertCloudTool, insertPerson } from './anocloudtools.queries.js';
import { LAYOUTS_MAX } from './anotools.layouts.js';
import { BUSINESS } from './anotools.photos.js';
import {
  countEntries,
  countKeptTools,
  deleteCopy,
  deleteDraft,
  deleteToolRows,
  deleteTypedOf,
  deleteTypedOutside,
  findDraft,
  findTool,
  inTransaction,
  insertDraft,
  insertKeep,
  insertTool,
  keptOfLastDay,
  listButtons,
  listLayouts,
  lockDraft,
  lockTool,
  moveButtonsAndLayouts,
  moveEnds,
  touchDraft,
  updateTool,
  writeButtons,
  writeLayouts,
} from './anotools.queries.js';

/**
 * The draft of the tool maker: a tool that Joy made and that its member
 * has not kept yet. The member tries it out in the wallet, and then
 * keeps it or throws it away.
 *
 * A draft is a tool like any other, under an id of its own: its row of
 * anotools, the rows of its buttons and the rows of its layouts. One
 * row of anotool_drafts marks it. So every route of the anoTools works
 * on a draft unchanged, and what a member saves while trying it is
 * saved for real: an entry, a photo, a document, a picture, typed
 * words. Three things set a draft apart. /list-anotools leaves it out.
 * It counts toward neither of the two limits on tools. And a pod has
 * one at the most: a new tool, or a change of one kept tool, which its
 * row names.
 *
 * A draft has a type, as every tool has: an ordinary anoTool or an
 * anoCloudTool. A new tool gets the one that its member chose before Joy
 * made it, with the draft's first row, and a change has that of the kept
 * tool. A new anoCloudTool has its keys from that moment on, because its
 * member can save into it right away, and nobody but its owner is in it:
 * an owner invites people when the tool is kept. A draft of the other type
 * is another thing, as a draft of another tool is.
 *
 * Only a hand-over of Joy's writes a draft (writeDraft, called from
 * anotools.maker.js), after the check has taken the tool. No route
 * carries a tool, so no tool gets around the check.
 *
 * A draft of a new tool becomes a kept tool when its member keeps it:
 * the draft's row is deleted, and the tool stands, with what was saved
 * while it was tried. A pod keeps ANOTOOLS_TOOLS_PER_DAY tools in any
 * 24 hours and has ANOTOOLS_TOOLS_PER_POD kept tools at the most. The
 * first is counted from anotool_keeps, one row for each kept tool of
 * the last 24 hours, and not from the tools' own rows: a deleted tool's
 * row is gone at once, and a pod would get its tools of the day back by
 * deleting.
 *
 * A draft that is a change of a kept tool is a copy of that tool with
 * the change, under another id. It has the kept tool's layouts and none
 * of what the kept tool saved, which is encrypted with a key that
 * belongs to the kept tool's id: the try-out of a change starts empty.
 * When its member keeps the change, the kept tool takes the draft's
 * title, icon, colour, page, script, libraries, fields, two settings,
 * buttons and layouts, and the draft is deleted with what its try-out saved. The
 * kept tool keeps its id, and so everything that it saved. A change
 * counts toward neither limit.
 *
 * What a kept change does to what the tool saved. An entry is read
 * through the tool's fields as they are (anotools.values.js), so the
 * values of a field that the changed tool no longer has stay inside the
 * entries and are no longer handed out, also not in a document that
 * stays as it was made; a later change that brings the field back shows
 * them again. Of a field that the change gave another kind, only the
 * values that also have the form of the new kind are handed out. When
 * `keeps` changes, the ends of the tool's entries and documents are
 * moved (moveEnds in anotools.queries.js), so the change itself deletes
 * nothing. The tool's typed words are deleted, because its forms may
 * have changed; not those of an anoCloudTool, where they are what others
 * are typing at that moment (anotools.typed.js). And an anoCloudTool
 * counts the change, so that a press of a wallet that still shows the tool
 * of before is refused. The people in it get the changed tool at their
 * next opening. Its readable copy is deleted too (anotools.readable.js),
 * because its entries lie there as the fields of before read them: the
 * next list makes it anew.
 *
 * A draft is thrown away with /delete-anotool, which deletes it as it
 * deletes any tool (anotools.service.js), and the timer deletes a draft
 * 24 hours after Joy's last change of it (anotools.timer.js).
 *
 * The locks. A draft is written, kept and deleted in one transaction
 * that takes its locks in one order: the pod's row, the pod's row of
 * anotool_drafts, the kept tool's row, the draft's own row of anotools.
 * The row of a tool's readable copy comes last. The timer takes the row
 * of anotool_drafts with a lock that waits for nobody.
 */

/** What a pod is told that has its kept tools in all, and what a pod is told that has kept its tools of 24 hours. */
const TOO_MANY = 'too many tools';
const TOO_MANY_TODAY = 'too many tools today';

/** True when two ids are the same bytes, or both are null. */
function sameId(one, other) {
  return one === null || other === null ? one === other : one.equals(other);
}

/** True when the draft is of the thing that a message of the tool maker is about: a change of the kept tool with the id `changes`; or, when that is null, a new tool of the type that `cloud` says, true for an anoCloudTool. */
function isOf(draft, changes, cloud) {
  return sameId(draft.changes, changes) && (changes !== null || draft.cloud === cloud);
}

/**
 * Whether the pod can keep a new tool now: { can: true }, or why not.
 * { can: false, reason: 'too many tools', perPod } when it has
 * ANOTOOLS_TOOLS_PER_POD kept tools, with that number. { can: false,
 * reason: 'too many tools today', nextAt, perDay } when it has kept
 * ANOTOOLS_TOOLS_PER_DAY tools in the last 24 hours, with the moment at
 * which it can keep the next one, as text, and that number. The tools
 * in all are looked at first. A draft counts toward neither.
 */
export async function whetherPodCanKeep(anopodId, db) {
  const perPod = env.anotools.toolsPerPod;
  if ((await countKeptTools(anopodId, db)) >= perPod) return { can: false, reason: TOO_MANY, perPod };
  const perDay = env.anotools.toolsPerDay;
  const day = await keptOfLastDay(anopodId, perDay, db);
  if (day.kept >= perDay) return { can: false, reason: TOO_MANY_TODAY, nextAt: day.nextAt.toISOString(), perDay };
  return { can: true };
}

/** The refusal of a pod that cannot keep a new tool now, from what whetherPodCanKeep() answered: 409 too many tools with `perPod`, or 429 too many tools today with `nextAt` and `perDay`. */
export function limitRefusal(keep) {
  return keep.reason === TOO_MANY ? { ...refuse(409, TOO_MANY), perPod: keep.perPod } : { ...refuse(429, TOO_MANY_TODAY), nextAt: keep.nextAt, perDay: keep.perDay };
}

/** The names of an anoCloudTool's fields that were once the owner's alone and that the changed tool does not have any more, when `kept` becomes `changed`. What the entries hold in them stays there, so a later change that brings such a name back for everybody shows it to everybody (effectsOf). */
function formerOwnersFields(kept, changed) {
  const were = [...kept.cloud.formerFields, ...kept.fields.filter((field) => field.who === 'owner').map((field) => field.name)];
  return [...new Set(were)].filter((name) => !changed.fields.some((field) => field.name === name));
}

/** What the buttons of an anoCloudTool show everybody from a change on, where each person saw only their own before: a list of 'entries' and 'documents', or of one of them, or an empty one (seenThrough of anocloudtools.access.js). */
function openedBy(was, now) {
  const others = { mine: false };
  const before = seenThrough(was, others);
  const after = seenThrough(now, others);
  return Object.keys(after).filter((what) => after[what] && !before[what]);
}

/**
 * What keeping a change will do to what the kept tool saved: { fields,
 * entries, keeps, shown, opens }. `kept` and `changed` are the two tools,
 * each with its `buttons`, and `entries` is how many entries the kept tool
 * holds. `fields` are the labels of the kept tool's fields whose values go
 * out of sight: the fields that the changed tool no longer has, or has
 * with another kind. A field with another kind is named although a value
 * that also has the form of the new kind stays in sight: this server
 * cannot open an entry to look. `keeps` is the changed tool's `keeps` when
 * it differs from the kept tool's, and null when it does not.
 *
 * The last two are for an anoCloudTool, and empty lists otherwise. `shown`
 * are the labels of the fields that were the owner's alone and that
 * everybody in the tool sees from then on, with what the entries hold in
 * them: a field of the kept tool, also when it gets another kind, since a
 * number is a text too and stays in sight as one; and a field under a name
 * that an earlier change took out of the tool (formerOwnersFields). Such a
 * field is not among `fields`. `opens` says whether everybody sees
 * everybody's entries or documents from then on, where each person saw
 * only their own (openedBy).
 */
export function effectsOf(kept, changed, entries) {
  const { cloud } = kept;
  const ownersUntilNow = (name) => cloud !== null && (cloud.formerFields.includes(name) || kept.fields.some((was) => was.name === name && was.who === 'owner'));
  const shown = changed.fields.filter((now) => now.who === 'everybody' && ownersUntilNow(now.name));
  return {
    fields: kept.fields.filter((was) => !changed.fields.some((now) => now.name === was.name && (now.kind === was.kind || shown.includes(now)))).map((field) => field.label),
    entries,
    keeps: changed.keeps === kept.keeps ? null : changed.keeps,
    shown: shown.map((field) => field.label),
    opens: cloud === null ? [] : openedBy(kept.buttons, changed.buttons),
  };
}

/**
 * POST /get-anotool-draft (setup). No body. 200 { draft, effects, keep }:
 *
 *   draft    the pod's draft, or null when it has none: { toolId, title,
 *            changes, changedAt, endsAt, cloud }. `changes` is null for a new
 *            tool, and for a change { toolId, title } of the kept tool
 *            that it changes. `changedAt` is the moment of Joy's last
 *            change of the draft, and `endsAt` the moment at which it
 *            is deleted, 24 hours later. `cloud` is true for an
 *            anoCloudTool.
 *   effects  for a draft that changes a kept tool, what keeping the
 *            change will do to what that tool saved (effectsOf); null
 *            otherwise
 *   keep     whether the pod can keep a new tool now, and why not
 *            (whetherPodCanKeep)
 *
 * The wallet asks when the tool maker opens, and again right before it
 * asks its member whether to keep a change. The one refusal: 403 not
 * for a business pod.
 */
export async function getDraft(anopod) {
  if (anopod.business) return refuse(403, BUSINESS);
  const keep = await whetherPodCanKeep(anopod.anopodId);
  const nothing = ok(200, { draft: null, effects: null, keep });
  const draft = await findDraft(anopod.anopodId);
  if (draft === null) return nothing;
  // A draft that is deleted between these reads is no draft any more.
  const tool = await findTool(anopod.anopodId, draft.toolId);
  if (tool === null) return nothing;
  let changes = null;
  let effects = null;
  if (draft.changes !== null) {
    const kept = await findTool(anopod.anopodId, draft.changes);
    if (kept === null) return nothing;
    changes = { toolId: toHex(kept.toolId), title: kept.title };
    const withButtons = async (one) => ({ ...one, buttons: await listButtons(one.toolId) });
    effects = effectsOf(await withButtons(kept), await withButtons(tool), await countEntries(kept.toolId));
  }
  return ok(200, {
    draft: { toolId: toHex(draft.toolId), title: tool.title, changes, changedAt: draft.changedAt.toISOString(), endsAt: draft.endsAt.toISOString(), cloud: draft.cloud },
    effects,
    keep,
  });
}

/**
 * POST /keep-anotool (setup). Body { toolId }: the id of the pod's
 * draft. 200 { toolId }, the id of the kept tool: the draft's own for a
 * new tool, and for a change the id of the tool that was changed.
 *
 * A draft of a new tool: the pod's kept tools are counted, and its kept
 * tools of the last 24 hours; then one row of anotool_keeps is written
 * and the draft's row is deleted. From then on the tool is a kept tool,
 * with what its member saved while trying it.
 *
 * A draft that is a change of a kept tool: the kept tool's row takes
 * the draft's title, icon, colour, page, script, libraries, fields and two settings; the
 * draft's rows of buttons and of layouts take the place of the kept
 * tool's; the ends of the kept tool's entries and documents are moved
 * when `keeps` changed; the kept tool's typed words and its readable copy
 * are deleted; and the draft is deleted as a tool is deleted, with what
 * its try-out saved. The kept tool keeps its id. No row of what it
 * saved is written but for those ends, and a change counts toward
 * neither limit.
 *
 * In an anoCloudTool others go on using the kept tool while the draft
 * waits. So of their typed words only those go whose form or list the
 * changed tool does not have (deleteTypedOutside), a layout that somebody
 * made meanwhile stays (moveButtonsAndLayouts), and the change is counted,
 * so that a press of a page of before is refused (countToolChange).
 *
 * Both happen in one transaction, with the pod's row locked first, so
 * two requests of one pod come one after the other and both numbers
 * hold for requests that are sent at the same moment. The refusals, in
 * the order of the checks:
 *
 *   403 not for a business pod
 *   400 invalid toolId
 *   404 tool not found         the id names no draft of this pod: the
 *                              pod has none, or its draft is another
 *                              tool
 *   409 too many tools         a new tool: the pod has
 *                              ANOTOOLS_TOOLS_PER_POD kept tools; with
 *                              `perPod`, that number
 *   429 too many tools today   a new tool: the pod kept
 *                              ANOTOOLS_TOOLS_PER_DAY tools in the last
 *                              24 hours; with `nextAt`, the moment at
 *                              which it can keep the next one, and
 *                              `perDay`, that number
 *   409 tool is gone           a change: the kept tool is not there
 */
export async function keepTool(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const { anopodId } = anopod;
  return withTransaction(async (client) => {
    await lockAnopod(client, anopodId);
    const draft = await lockDraft(client, anopodId);
    if (draft === null || !draft.toolId.equals(toolId)) return refuse(404, 'tool not found');

    if (draft.changes === null) {
      const keep = await whetherPodCanKeep(anopodId, client);
      if (!keep.can) return limitRefusal(keep);
      if (!(await lockTool(client, toolId))) return refuse(404, 'tool not found');
      await insertKeep(client, anopodId, toolId);
      await deleteDraft(client, toolId);
      return ok(200, { toolId: toHex(toolId) });
    }

    const kept = (await lockTool(client, draft.changes)) ? await findTool(anopodId, draft.changes, client) : null;
    if (kept === null) return refuse(409, 'tool is gone');
    const changed = (await lockTool(client, toolId)) ? await findTool(anopodId, toolId, client) : null;
    if (changed === null) return refuse(404, 'tool not found');
    await updateTool(client, kept.toolId, changed);
    await moveButtonsAndLayouts(client, toolId, kept.toolId, kept.cloud === null ? null : LAYOUTS_MAX);
    if (changed.keeps !== kept.keeps) await moveEnds(client, kept.toolId, changed.keeps);
    if (kept.cloud === null) await deleteTypedOf(client, kept.toolId);
    else {
      await deleteTypedOutside(client, kept.toolId, changed.html);
      await countToolChange(client, kept.toolId, formerOwnersFields(kept, changed));
    }
    await deleteCopy(client, kept.toolId);
    await deleteToolRows(client, toolId);
    await deleteDraft(client, toolId);
    return ok(200, { toolId: toHex(kept.toolId) });
  });
}

/**
 * The tool that a message of the tool maker is about, as it stands:
 * { toolId, isDraft }. `changes` is null for a message about a new
 * tool, or the id of the kept tool that the message is to change, and
 * `cloud` says whether a new tool is to be an anoCloudTool. It is
 * the pod's draft, when the draft is of that thing; otherwise the kept
 * tool that the message names; otherwise null: the member has no tool
 * here yet. Joy's read_tool reads this tool, and her save_tool starts
 * from its layouts.
 */
export async function standingTool(anopodId, changes, cloud) {
  const draft = await findDraft(anopodId);
  if (draft !== null && isOf(draft, changes, cloud)) return { toolId: draft.toolId, isDraft: true };
  return changes === null ? null : { toolId: changes, isDraft: false };
}

/**
 * Writes the pod's draft at a hand-over that the check has taken. One
 * transaction, with the pod's row locked first, on a client that
 * listens for a lost connection: the check of the layouts on the AI
 * server can have taken its seconds, and the database can have gone
 * away meanwhile (inTransaction in anotools.queries.js).
 *
 *   anopodId  the pod
 *   changes   null for a new tool, or the id of the kept tool that the
 *             message changes
 *   keys      null for a new ordinary anoTool; for a new anoCloudTool
 *             { photoKey, photoKeyPq, keySha256, secret }, what the
 *             owner's wallet sent with the message: the public halves and
 *             the hash of the tool's keys, and the owner's own copy of its
 *             secret. They count when the draft is written for the first
 *             time and never again: what its try-out saves is encrypted
 *             with them. Not looked at for a change, whose draft has the
 *             kept tool's
 *   from      what the hand-over started from: { toolId, layouts },
 *             the id of the standing tool, or null when there was
 *             none, and that tool's layouts as they were read then,
 *             each { name, html, css }, in the order of their names
 *   tool      the tool as it is written: { title, icon, colour, html,
 *             css, script, libraries, fields, keeps, fullPhoto, buttons }, the
 *             buttons each { name, skill, settings }
 *   layouts   the layouts that the tool has from now on, each { name,
 *             html, css }: the ones that the check on the AI server
 *             took
 *
 * When the pod has a draft of the same thing, that draft is changed
 * where it stands: its row, the rows of its buttons and the rows of its
 * layouts are written anew, the ends of what its try-out saved are
 * moved when `keeps` changed, its typed words and its readable copy are
 * deleted, and its 24 hours begin anew. Its id stays, and so does what
 * its member saved while trying it. Otherwise a new draft is written
 * under a new id of 32 random bytes, for an anoCloudTool with its row of
 * anocloudtools and its owner's of anocloudtool_people, and a draft of
 * another thing is deleted first, as a tool is deleted.
 *
 * Returns { toolId, kept }: the draft's id, and for a change the kept
 * tool as its row is, null otherwise. Or { moved: true } when what the
 * hand-over started from is no longer what stands: the draft was kept,
 * thrown away or deleted meanwhile, or a layout of it was made or
 * written anew, so the layouts that were checked are not the ones that
 * would be written. Or { gone: true } when the kept tool that the
 * message changes is not there any more. Nothing is written in either
 * of those two.
 */
export async function writeDraft({ anopodId, changes, keys, from, tool, layouts }) {
  return inTransaction(async (client) => {
    await lockAnopod(client, anopodId);
    const draft = await lockDraft(client, anopodId);
    const same = draft !== null && isOf(draft, changes, keys !== null);

    let kept = null;
    if (changes !== null) {
      kept = (await lockTool(client, changes)) ? await findTool(anopodId, changes, client) : null;
      if (kept === null) return { gone: true };
    }
    // What the hand-over started from has to be what stands now, with the layouts that it had then.
    const standing = same ? draft.toolId : changes;
    if (!sameId(standing, from.toolId)) return { moved: true };
    const before = same && (await lockTool(client, draft.toolId)) ? await findTool(anopodId, draft.toolId, client) : null;
    if (same && before === null) return { moved: true };
    if (standing !== null && JSON.stringify(await listLayouts(standing, client)) !== JSON.stringify(from.layouts)) return { moved: true };

    if (same) {
      await updateTool(client, draft.toolId, tool);
      await writeButtons(client, draft.toolId, tool.buttons);
      await writeLayouts(client, draft.toolId, layouts);
      if (tool.keeps !== before.keeps) await moveEnds(client, draft.toolId, tool.keeps);
      await deleteTypedOf(client, draft.toolId);
      await deleteCopy(client, draft.toolId);
      if (before.cloud !== null) await countToolChange(client, draft.toolId, formerOwnersFields(before, tool));
      await touchDraft(client, draft.toolId);
      return { toolId: draft.toolId, kept };
    }

    // A draft of another thing is deleted first, as a tool is deleted.
    if (draft !== null) {
      if (await lockTool(client, draft.toolId)) await deleteToolRows(client, draft.toolId);
      await deleteDraft(client, draft.toolId);
    }
    const toolId = randomId();
    await insertTool(client, { ...tool, toolId, anopodId });
    await writeButtons(client, toolId, tool.buttons);
    await writeLayouts(client, toolId, layouts, changes);
    if (kept !== null && kept.cloud !== null) await copyCloudTool(client, kept.toolId, toolId, anopodId);
    else if (kept === null && keys !== null) {
      await insertCloudTool(client, { toolId, ...keys });
      await insertPerson(client, { toolId, anopodId, secret: keys.secret });
    }
    await insertDraft(client, { toolId, anopodId, changes });
    return { toolId, kept };
  });
}
