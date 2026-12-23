import { findById } from '../anopods/anopods.queries.js';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { withTransaction } from '../db/transaction.js';
import { notifyOfTool } from '../notifications/notifications.queries.js';
import { decodeId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { TOOL_GONE, readAgreed } from './anocloudtools.access.js';
import { countPlaces, deleteInvite, deletePerson, findInvite, insertInvite, insertPerson, isInTool, listInvitesOf, listPeople } from './anocloudtools.queries.js';
import { BUSINESS } from './anotools.photos.js';
import { findDraft, findToolForPress, findToolTitle, lockTool } from './anotools.queries.js';

/**
 * The people in an anoCloudTool: six routes with which its owner invites
 * somebody, takes an invitation back and takes somebody out, with which a
 * person answers an invitation and leaves, and with which everybody in it
 * sees who else is there. What an anoCloudTool is stands in
 * anotools.service.js, and who may do what in one in
 * anocloudtools.access.js.
 *
 * How somebody gets into a tool. The owner picks them in the wallet, by
 * a part of their name or username (/search-anopods), one at a time. The
 * owner's wallet encrypts a copy of the tool's secret
 * to the chat public keys of that person's anoPod, as a wallet does with
 * a private chat's room key (/get-chat-public-keys), and sends it with the
 * invitation. The person finds the invitation on their anoTools page
 * (/list-anotools), and with their yes the copy moves to their row of the
 * list of people, from where /get-anotool hands it to them. This server
 * can open none of these copies. Nobody can be put into a tool without
 * their yes, nobody but the owner can invite, and there is no link with
 * which somebody joins by themselves.
 *
 * How somebody gets out. They leave, or the owner takes them out. Their
 * row is deleted, and with it their copy of the secret and what they had
 * typed and not saved. From that moment every request of theirs for the
 * tool is answered as one for a tool that does not exist. What they saved
 * stays in the tool, under their username. The secret stays the same: this
 * server opens what the tool saved, for the people on the list and for
 * nobody else, so a wallet that still had the secret could do nothing with
 * it here.
 *
 * Each of these writes holds the tool's row, so for one tool they come
 * one after the other, and after or before a press that writes
 * (lockToWrite of anotools.queries.js). A request that has happened
 * already, because its answer was lost and it is sent again, is answered
 * as done. The notifications hold the username of whoever did it and the
 * tool's title, because the tool can be gone when they are read.
 *
 * All six are for a personal anoPod with a finished setup. Each function
 * runs its route's checks in their order and returns ok(status, body) or
 * refuse(status, reason).
 */

/** A copy of a tool's secret: 96 bytes encrypted for one anoPod by a wallet (wrapSiteSecret in web_app src/app/services/crypto.service.ts). */
const SECRET_BYTES = 1725;

/** The tool of a request that its owner alone may send: { toolId }, or { refusal }: 403 not for a business pod, 400 invalid toolId, 404 tool not found also for somebody who is in the tool and does not own it, and for an ordinary anoTool. */
async function ownCloudTool(anopod, body) {
  if (anopod.business) return { refusal: refuse(403, BUSINESS) };
  const toolId = decodeId(body.toolId);
  if (toolId === null) return { refusal: refuse(400, 'invalid toolId') };
  const tool = await findToolForPress(anopod.anopodId, toolId);
  return tool === null || tool.cloud === null || !tool.cloud.mine ? { refusal: refuse(404, TOOL_GONE) } : { toolId };
}

/**
 * POST /invite-to-anocloudtool (setup). Body { toolId, anopodId, secret }:
 * an anoCloudTool of the caller's own that is kept, the anoPod of the
 * person invited, and the copy of the tool's secret for them, 1,725 bytes
 * as hex. 201 { } when the invitation is written, with a notification for
 * the person, unless they have an unread one of an earlier invitation to
 * this tool; 200 { } when they have an open invitation to the tool already,
 * and nothing is written.
 *
 * The refusals, in the order of the checks:
 *
 *   403 not for a business pod
 *   400 invalid toolId
 *   404 tool not found            no anoCloudTool of the caller's own
 *   409 tool is a draft           the caller has not kept the tool yet
 *   400 invalid anopodId
 *   400 invalid secret            not 1,725 bytes
 *   409 invitee cannot be invited the person has no personal anoPod with a
 *                                 finished setup
 *   409 already in the tool       also for the owner
 *   409 no place left             the people in the tool and its open
 *                                 invitations are
 *                                 ANOTOOLS_PEOPLE_PER_TOOL; with `people`,
 *                                 that number
 */
export async function invite(anopod, body) {
  const { toolId, refusal } = await ownCloudTool(anopod, body);
  if (refusal) return refusal;
  const draft = await findDraft(anopod.anopodId);
  if (draft !== null && draft.toolId.equals(toolId)) return refuse(409, 'tool is a draft');
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null) return refuse(400, 'invalid anopodId');
  const secret = decodeBytes(body.secret, [SECRET_BYTES]);
  if (secret === null) return refuse(400, 'invalid secret');
  const person = await findById(anopodId);
  if (person === null || !person.setupComplete || person.business) return refuse(409, 'invitee cannot be invited');

  return withTransaction(async (client) => {
    if (!(await lockTool(client, toolId))) return refuse(404, TOOL_GONE);
    if (await isInTool(toolId, anopodId, client)) return refuse(409, 'already in the tool');
    if ((await findInvite(toolId, anopodId, client)) !== null) return ok(200, {});
    if ((await countPlaces(toolId, client)) >= env.anotools.peoplePerTool) return { ...refuse(409, 'no place left'), people: env.anotools.peoplePerTool };
    const title = await findToolTitle(toolId, client);
    await insertInvite(client, { toolId, anopodId, secret });
    await notifyOfTool(client, anopodId, 'anocloudtoolInvite', { toolId, username: anopod.username, title }, { once: true });
    return ok(201, {});
  });
}

/**
 * POST /withdraw-anocloudtool-invite (setup). Body { toolId, anopodId }: an
 * anoCloudTool of the caller's own, and the person whose invitation is
 * taken back. 200 { } when the invitation is gone, also when there was
 * none. The person is told nothing: the invitation stands on their page no
 * longer. The refusals, in the order of the checks: those of
 * ownCloudTool; 400 invalid anopodId; 409 already in the tool when they
 * have accepted meanwhile.
 */
export async function withdraw(anopod, body) {
  const { toolId, refusal } = await ownCloudTool(anopod, body);
  if (refusal) return refusal;
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null) return refuse(400, 'invalid anopodId');
  return withTransaction(async (client) => {
    if (!(await lockTool(client, toolId))) return refuse(404, TOOL_GONE);
    if (await isInTool(toolId, anopodId, client)) return refuse(409, 'already in the tool');
    await deleteInvite(client, toolId, anopodId);
    return ok(200, {});
  });
}

/**
 * POST /answer-anocloudtool-invite (setup). Body { toolId, accept, agreed }:
 * the tool that the caller was invited to, true for yes and false for no,
 * and with a yes what the caller agreed to, { script, ai }: that the
 * tool's script runs on their devices, and that buttons of it send texts
 * or photos to an AI company. The wallet says both before it asks, when
 * the tool has them (/list-anotools).
 *
 * 200 { toolId } when it is done. A yes puts the caller on the list of
 * people with the copy of the secret from the invitation. Both delete the
 * invitation and write the owner's notification. A yes of somebody who is
 * in the tool already, and a no to an invitation that is gone, are
 * answered as done. What the caller did not agree to is asked when the
 * tool opens (/get-anotool).
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 400 invalid accept; 404 invitation not found for a
 * yes to an invitation that the owner has withdrawn, or whose tool is
 * deleted.
 */
export async function answerInvite(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const { accept } = body;
  if (typeof accept !== 'boolean') return refuse(400, 'invalid accept');
  const agreed = readAgreed(body.agreed);
  const { anopodId, username } = anopod;
  const done = ok(200, { toolId: toHex(toolId) });
  return withTransaction(async (client) => {
    const there = await lockTool(client, toolId);
    const found = there ? await findInvite(toolId, anopodId, client) : null;
    if (found === null) return !accept || (there && (await isInTool(toolId, anopodId, client))) ? done : refuse(404, 'invitation not found');
    if (accept) await insertPerson(client, { toolId, anopodId, secret: found.secret, agreedScript: agreed.script, agreedAi: agreed.ai });
    await deleteInvite(client, toolId, anopodId);
    const [owner] = await listPeople(toolId, client);
    const title = await findToolTitle(toolId, client);
    await notifyOfTool(client, decodeId(owner.anopodId), accept ? 'anocloudtoolAccepted' : 'anocloudtoolDeclined', { toolId, username, title });
    return done;
  });
}

/**
 * POST /list-anocloudtool-people (setup). Body { toolId }: an anoCloudTool
 * that the caller is in. 200 { title, mine, people, invites, places }: the
 * tool's title; whether the caller is its owner; everybody in it, the
 * owner first, then in the order in which they joined, each { anopodId,
 * username, firstName, lastName, vouched, isSeed, isSuperSeed, joinedAt,
 * owner }; for the owner the open invitations, each the same profile with
 * `invitedAt`, and an empty list for anybody else; and how many places the
 * tool has (ANOTOOLS_PEOPLE_PER_TOOL). The refusals, in the order of the
 * checks: 403 not for a business pod; 400 invalid toolId; 404 tool not
 * found, also for an ordinary anoTool.
 */
export async function people(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const tool = await findToolForPress(anopod.anopodId, toolId);
  if (tool === null || tool.cloud === null) return refuse(404, TOOL_GONE);
  const { mine } = tool.cloud;
  return ok(200, { title: await findToolTitle(toolId), mine, people: await listPeople(toolId), invites: mine ? await listInvitesOf(toolId) : [], places: env.anotools.peoplePerTool });
}

/**
 * POST /leave-anocloudtool (setup). Body { toolId }: an anoCloudTool of
 * somebody else's that the caller is in. 200 { toolId } when the caller is
 * out of it, also when they were not in it. The owner is told nothing. The
 * refusals, in the order of the checks: 403 not for a business pod; 400
 * invalid toolId; 409 the owner cannot leave: an owner deletes the tool.
 */
export async function leave(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const tool = await findToolForPress(anopod.anopodId, toolId);
  if (tool !== null && (tool.cloud === null || tool.cloud.mine)) return refuse(409, 'the owner cannot leave');
  return withTransaction(async (client) => {
    if (await lockTool(client, toolId)) await deletePerson(client, toolId, anopod.anopodId);
    return ok(200, { toolId: toHex(toolId) });
  });
}

/**
 * POST /remove-from-anocloudtool (setup). Body { toolId, anopodId }: an
 * anoCloudTool of the caller's own, and the person who is taken out. 200
 * { } when they are out, also when they were not in it. They get a
 * notification when they were. The refusals, in the order of the checks:
 * those of ownCloudTool; 400 invalid anopodId, also for the owner's own.
 */
export async function remove(anopod, body) {
  const { toolId, refusal } = await ownCloudTool(anopod, body);
  if (refusal) return refusal;
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null || anopodId.equals(anopod.anopodId)) return refuse(400, 'invalid anopodId');
  return withTransaction(async (client) => {
    if (!(await lockTool(client, toolId))) return refuse(404, TOOL_GONE);
    if (await deletePerson(client, toolId, anopodId)) {
      const title = await findToolTitle(toolId, client);
      await notifyOfTool(client, anopodId, 'anocloudtoolRemoved', { toolId, username: anopod.username, title });
    }
    return ok(200, {});
  });
}
