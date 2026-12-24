import { findById } from '../anopods/anopods.queries.js';
import { USERNAME_PATTERN } from '../anopods/anopods.service.js';
import { env } from '../config/env.js';
import { decodeBytes } from '../crypto/bytes.js';
import { withTransaction } from '../db/transaction.js';
import { closedTo } from '../keepers/keepers.service.js';
import { decodeId, toHex } from '../util/ids.js';
import { decodeBase64 } from '../util/images.js';
import { ok, refuse } from '../util/result.js';
import {
  acceptInvitations,
  countCircles,
  countPlaces,
  deleteCircle,
  deletePerson,
  deleteRowsOf,
  endPlaysOfOthers,
  findCircleOwner,
  findOwnCircle,
  findPerson,
  hasAccepted,
  hasInvitation,
  insertCircle,
  insertPerson,
  listOwnCircles,
  listOwnersFor,
  countPeople,
  listPeople,
  lockOwner,
  notifyOfShare,
  raiseNumbers,
  renameCircle,
} from './anoshare.queries.js';

/**
 * anoShare: a member shares keepers with their anoCircles. This file is
 * the circles and the people in them: ten routes with which a member
 * reads what the anoShare page shows, makes, renames and deletes a
 * circle, reads who is in one, invites somebody, takes an invitation
 * back, takes somebody out, answers an invitation, and stops being
 * shown what another member shares with them. The sharing of a keeper is
 * in anoshare.keepers.js, the likes and the comments in
 * anoshare.feedback.js, and the check of a shared video in
 * anoshare.checks.js.
 *
 * An anoCircle, a circle for short, is a list of people that belongs to
 * one member, its owner. Only the owner is handed a circle's name and the
 * list of its people. The name comes as ciphertext that the owner's
 * wallet made, and this server cannot read it. A person in a circle is
 * told that the owner shares with them, and never which circle they are
 * in: a circle is named to them by its id alone.
 *
 * A circle has a secret, 96 random bytes that the owner's wallet makes.
 * The keys of a keeper that is shared with the circle, and the texts of
 * the comments under it, are encrypted with keys that a wallet derives
 * from that secret. This server never has the secret. It keeps one copy
 * of it for the owner and one for each person, each encrypted by the
 * owner's wallet to that pod's chat public keys
 * (/get-chat-public-keys), and can decrypt none of them.
 *
 * How somebody gets into a circle. The owner picks them in the wallet
 * and sends the copy of the circle's secret for them. A person says yes
 * to an owner once: while they are in none of the owner's circles, the
 * row is an invitation that waits, and they are notified. With their yes
 * every invitation of that owner to them becomes a place in its circle.
 * From then on the owner puts them into further circles with no question
 * and no notification, for as long as they are in one of the owner's
 * circles. Nobody but the owner puts somebody into a circle.
 *
 * How somebody gets out. The owner takes them out of a circle, or they
 * leave all of the owner's circles at once. Their rows are deleted, and
 * with them their copies of the secrets. From that moment this server
 * hands them nothing of a circle that they are not in: no keeper, no
 * size, no like and no comment, and a play of a shared video that they
 * have under way is ended. The comments that they wrote stay. A circle's
 * secret stays the same: a wallet that still had it could decrypt nothing
 * with it, because this server sends that pod no row and no file of the
 * circle. Neither side is told of the other's leaving or removal.
 *
 * Every write here takes the owner's lock first (lockOwner,
 * anoshare.queries.js), so for one owner they come one after the other. A
 * request that has happened already, because its answer was lost and it
 * is sent again, is answered as done. The last write of each raises the
 * number of every pod that the change concerns (raiseNumbers), which
 * /check-anopod-status hands out: a wallet that shows something of
 * anoShare reads it again when its pod's number has risen.
 *
 * All ten are for a personal anoPod with a finished setup, and are off
 * while keepers are (closedTo, src/keepers/keepers.service.js). Each
 * function runs its route's checks in their order and returns
 * ok(status, body) or refuse(status, reason).
 */

const CIRCLE_GONE = 'circle not found';

/** How many people of a circle, or how many of its open invitations, one answer of /list-anocircle-people hands out. */
const PEOPLE_PAGE = 30;

/** A copy of a circle's secret: 96 bytes encrypted for one anoPod by a wallet (wrapSiteSecret in web_app src/app/services/crypto.service.ts). */
const SECRET_BYTES = 1725;

/**
 * A circle's name as it comes: iv (12) || ciphertext || tag (16), made by
 * the owner's wallet with a key that it derives from the anoPod's
 * encryption key. A name has 1 to NAME_MAX_CHARS characters, which the
 * wallet keeps; this server cannot count them, and takes as many bytes as
 * that many characters of four bytes each come to.
 */
const NAME_MAX_CHARS = 40;
const NAME_SEALED_EMPTY_BYTES = 28;
const NAME_SEALED_MAX_BYTES = NAME_MAX_CHARS * 4 + NAME_SEALED_EMPTY_BYTES;

/** A circle's name out of its field: the ciphertext as a Buffer, or null when the field is not base64 of a name's length. */
function decodeName(value) {
  const bytes = decodeBase64(value, NAME_SEALED_MAX_BYTES);
  return bytes !== null && bytes.length > NAME_SEALED_EMPTY_BYTES ? bytes : null;
}

/**
 * POST /list-anoshare (setup). Body { secrets }: false for an answer
 * without the copies of the circles' secrets, true when it is left out.
 * What the anoShare page shows: 200 { circles, sharing, invites, places,
 * circlesMax }.
 *
 *   circles     the caller's own circles, in the order in which they were
 *               made, each { circleId, secret, name, people, invited,
 *               createdAt }: the caller's own copy of the circle's
 *               secret, 1,725 bytes as hex; the name's ciphertext as
 *               base64; how many people are in it; and how many
 *               invitations to it wait. An answer that was asked for
 *               without the copies has no `secret`: a wallet that has
 *               them from an earlier answer of its login asks so
 *   sharing     the members who share with the caller, the one who
 *               shared last first, each { owner, keepers }: the owner's
 *               profile, and how many keepers that owner shares with the
 *               caller
 *   invites     the invitations to the caller that wait, the oldest
 *               first, each { owner, invitedAt }
 *   places      how many people a circle takes, an open invitation
 *               counted (ANOSHARE_PEOPLE_PER_CIRCLE)
 *   circlesMax  how many circles a pod has at the most (ANOSHARE_CIRCLES)
 *
 * No answer names a circle of another member's to the caller. The
 * refusals, in the order of the checks: those of closedTo; 400 invalid
 * secrets.
 */
export async function list(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const secrets = body.secrets ?? true;
  if (typeof secrets !== 'boolean') return refuse(400, 'invalid secrets');
  const [circles, others] = await Promise.all([listOwnCircles(anopod.anopodId, secrets), listOwnersFor(anopod.anopodId)]);
  return ok(200, { circles, ...others, places: env.anoshare.peoplePerCircle, circlesMax: env.anoshare.circles });
}

/**
 * POST /create-anocircle (setup). Body { circleId, secret, name }: 32
 * random bytes that the wallet makes for the circle; the caller's own
 * copy of the circle's secret, 1,725 bytes as hex; and the circle's name
 * as ciphertext, base64. 201 { circleId } when the circle is written;
 * 200 { circleId } when the caller has a circle with that id already,
 * which is how a request that was sent a second time is answered. The
 * refusals, in the order of the checks:
 *
 *   503 keepers are off
 *   403 not for a business pod
 *   400 invalid circleId, 400 invalid secret, 400 invalid name
 *   409 circle id taken        another pod has a circle with that id
 *   409 no circle left         the pod has ANOSHARE_CIRCLES circles; with
 *                              `circles`, that number
 */
export async function createCircle(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const secret = decodeBytes(body.secret, [SECRET_BYTES]);
  if (secret === null) return refuse(400, 'invalid secret');
  const name = decodeName(body.name);
  if (name === null) return refuse(400, 'invalid name');
  const ownerId = anopod.anopodId;
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    const holder = await findCircleOwner(circleId, client);
    if (holder !== null) return holder.equals(ownerId) ? ok(200, { circleId: toHex(circleId) }) : refuse(409, 'circle id taken');
    if ((await countCircles(ownerId, client)) >= env.anoshare.circles) return { ...refuse(409, 'no circle left'), circles: env.anoshare.circles };
    await insertCircle(client, { circleId, ownerId, secret, name });
    await raiseNumbers(client, [ownerId]);
    return ok(201, { circleId: toHex(circleId) });
  });
}

/** POST /rename-anocircle (setup). Body { circleId, name }: a circle of the caller's own and its new name, as ciphertext, base64. 200 { circleId }. The refusals, in the order of the checks: those of closedTo; 400 invalid circleId; 400 invalid name; 404 circle not found. */
export async function rename(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const name = decodeName(body.name);
  if (name === null) return refuse(400, 'invalid name');
  const ownerId = anopod.anopodId;
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    if (!(await renameCircle(client, ownerId, circleId, name))) return refuse(404, CIRCLE_GONE);
    await raiseNumbers(client, [ownerId]);
    return ok(200, { circleId: toHex(circleId) });
  });
}

/**
 * POST /delete-anocircle (setup). Body { circleId }: a circle of the
 * caller's own. It is deleted with everything that is of it: the people
 * in it and its open invitations, with their copies of the secret, and
 * the keepers that are shared with it, with their likes and comments.
 * The keepers themselves stay as they are, and so does a circle of a
 * video's check that is under way, which finds no circle to share with
 * at its end. A play of a shared video that somebody has under way who
 * is then no longer handed it is ended. Nobody is told. 200 { circleId },
 * also when the caller has no such circle. The refusals: those of
 * closedTo; 400 invalid circleId.
 */
export async function removeCircle(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const ownerId = anopod.anopodId;
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    const people = await deleteCircle(client, ownerId, circleId);
    if (people !== null) {
      await endPlaysOfOthers(client, ownerId);
      await raiseNumbers(client, [ownerId, ...people]);
    }
    return ok(200, { circleId: toHex(circleId) });
  });
}

/**
 * POST /list-anocircle-people (setup). Body { circleId, invited, after }:
 * a circle of the caller's own. A circle can have thousands of people,
 * so its people and its open invitations are handed out PEOPLE_PAGE at a
 * time, each in the order of the usernames.
 *
 * Without `after`: 200 { people, peopleNext, peopleTotal, invites,
 * invitesNext, invitesTotal, places }. `people` is the first people,
 * each { anopodId, username, firstName, lastName, vouched, isSeed,
 * isSuperSeed, at }; `invites` is the first open invitations, the same
 * with the moment of the invitation as `at`; each total counts all of
 * them; `peopleNext` and `invitesNext` are the username to ask on with,
 * or null when the answer holds the last one; and `places` is how many
 * places a circle has.
 *
 * With `after`, a username: the ones after it. 200 { people, peopleNext },
 * or with `invited: true` { invites, invitesNext }.
 *
 * The refusals, in the order of the checks: those of closedTo; 400
 * invalid circleId; 400 invalid invited; 400 invalid after; 404 circle
 * not found, also for a circle that the caller is in and does not own.
 */
export async function people(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const invited = body.invited ?? false;
  if (typeof invited !== 'boolean') return refuse(400, 'invalid invited');
  const after = body.after ?? null;
  if (after !== null && !(typeof after === 'string' && USERNAME_PATTERN.test(after))) return refuse(400, 'invalid after');
  if ((await findOwnCircle(anopod.anopodId, circleId)) === null) return refuse(404, CIRCLE_GONE);
  // One more row than is handed out says whether there are more.
  const some = async (ofInvited, from) => {
    const rows = await listPeople(circleId, ofInvited, from, PEOPLE_PAGE + 1);
    const shown = rows.slice(0, PEOPLE_PAGE);
    return { shown, next: rows.length > PEOPLE_PAGE ? shown[shown.length - 1].username : null };
  };
  if (after !== null) {
    const { shown, next } = await some(invited, after);
    return ok(200, invited ? { invites: shown, invitesNext: next } : { people: shown, peopleNext: next });
  }
  const [inCircle, waiting, totals] = await Promise.all([some(false, null), some(true, null), countPeople(circleId)]);
  return ok(200, {
    people: inCircle.shown,
    peopleNext: inCircle.next,
    peopleTotal: totals.people,
    invites: waiting.shown,
    invitesNext: waiting.next,
    invitesTotal: totals.invites,
    places: env.anoshare.peoplePerCircle,
  });
}

/**
 * POST /invite-to-anocircle (setup). Body { circleId, anopodId, secret }:
 * a circle of the caller's own, the anoPod of the person, and the copy of
 * the circle's secret for them, 1,725 bytes as hex.
 *
 * 201 { state } when the row is written: `invited` for a person who is
 * in none of the caller's circles, who is notified, unless they have an
 * unread notification of an earlier invitation of the caller's; and
 * `added` for a person who is in another of the caller's circles, who
 * has said yes to the caller and is in this one at once, with no
 * notification. 200 { state } when the person has a row in this circle
 * already, and nothing is written.
 *
 * The refusals, in the order of the checks:
 *
 *   503 keepers are off
 *   403 not for a business pod
 *   400 invalid circleId
 *   400 invalid anopodId          also for the caller's own
 *   400 invalid secret            not 1,725 bytes
 *   409 invitee cannot be invited the person has no personal anoPod with a
 *                                 finished setup
 *   404 circle not found          no circle of the caller's own
 *   409 no place left             the people in the circle and its open
 *                                 invitations are
 *                                 ANOSHARE_PEOPLE_PER_CIRCLE; with
 *                                 `people`, that number
 */
export async function invite(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null || anopodId.equals(anopod.anopodId)) return refuse(400, 'invalid anopodId');
  const secret = decodeBytes(body.secret, [SECRET_BYTES]);
  if (secret === null) return refuse(400, 'invalid secret');
  // Read here, before the transaction: a read of anopods inside it would come before the notification's write (anoshare.queries.js says why that must not be).
  const person = await findById(anopodId);
  if (person === null || !person.setupComplete || person.business) return refuse(409, 'invitee cannot be invited');
  const ownerId = anopod.anopodId;

  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    if ((await findOwnCircle(ownerId, circleId, client)) === null) return refuse(404, CIRCLE_GONE);
    const has = await findPerson(circleId, anopodId, client);
    if (has !== null) return ok(200, { state: has.accepted ? 'added' : 'invited' });
    if ((await countPlaces(circleId, client)) >= env.anoshare.peoplePerCircle) return { ...refuse(409, 'no place left'), people: env.anoshare.peoplePerCircle };
    const accepted = await hasAccepted(ownerId, anopodId, client);
    await insertPerson(client, { circleId, ownerId, anopodId, secret, accepted });
    if (!accepted) await notifyOfShare(client, anopodId, 'anoshareInvite', ownerId, anopod.username, { once: true });
    await raiseNumbers(client, [ownerId, anopodId]);
    return ok(201, { state: accepted ? 'added' : 'invited' });
  });
}

/**
 * POST /withdraw-anocircle-invite (setup). Body { circleId, anopodId }: a
 * circle of the caller's own, and the person whose invitation to it is
 * taken back. 200 { } when the invitation is gone, also when there was
 * none. The person is told nothing: the invitation stands on their page
 * no longer, unless another circle of the caller's still invites them.
 * The refusals, in the order of the checks: those of closedTo; 400
 * invalid circleId; 400 invalid anopodId; 404 circle not found; 409
 * already in the circle when they have accepted meanwhile.
 */
export async function withdraw(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null) return refuse(400, 'invalid anopodId');
  const ownerId = anopod.anopodId;
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    if ((await findOwnCircle(ownerId, circleId, client)) === null) return refuse(404, CIRCLE_GONE);
    if ((await findPerson(circleId, anopodId, client))?.accepted) return refuse(409, 'already in the circle');
    if ((await deletePerson(client, circleId, anopodId, 'invited')) !== null) await raiseNumbers(client, [ownerId, anopodId]);
    return ok(200, {});
  });
}

/**
 * POST /remove-from-anocircle (setup). Body { circleId, anopodId }: a
 * circle of the caller's own, and the person who is taken out of it. 200
 * { } when they are out, also when they were not in it. Their row is
 * deleted, with their copy of the circle's secret, and a play of a shared
 * video that they have under way and are then no longer handed is ended.
 * They are told nothing. A person who is then in none of the caller's
 * circles is invited anew when the caller puts them into one again. The
 * refusals, in the order of the checks: those of closedTo; 400 invalid
 * circleId; 400 invalid anopodId; 404 circle not found.
 */
export async function remove(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const circleId = decodeId(body.circleId);
  if (circleId === null) return refuse(400, 'invalid circleId');
  const anopodId = decodeId(body.anopodId);
  if (anopodId === null) return refuse(400, 'invalid anopodId');
  const ownerId = anopod.anopodId;
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    if ((await findOwnCircle(ownerId, circleId, client)) === null) return refuse(404, CIRCLE_GONE);
    if ((await deletePerson(client, circleId, anopodId, 'accepted')) !== null) {
      await endPlaysOfOthers(client, ownerId);
      await raiseNumbers(client, [ownerId, anopodId]);
    }
    return ok(200, {});
  });
}

/**
 * POST /answer-anocircle-invite (setup). Body { anopodId, accept }: the
 * member whose invitation the caller answers, and true for yes or false
 * for no. It is one answer to that member, whichever of their circles
 * invite the caller: a yes puts the caller into each of them, and a no
 * deletes each of those invitations. Both write the owner's notification.
 * 200 { anopodId } when it is done. A yes of somebody who is in one of
 * that member's circles already and has no invitation that waits, and a
 * no to an invitation that is gone, are answered as done. The refusals,
 * in the order of the checks: those of closedTo; 400 invalid anopodId;
 * 400 invalid accept; 404 invitation not found for a yes to an invitation
 * that the owner has withdrawn.
 */
export async function answerInvite(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const ownerId = decodeId(body.anopodId);
  if (ownerId === null) return refuse(400, 'invalid anopodId');
  const { accept } = body;
  if (typeof accept !== 'boolean') return refuse(400, 'invalid accept');
  const { anopodId, username } = anopod;
  const done = ok(200, { anopodId: toHex(ownerId) });
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    if (!(await hasInvitation(ownerId, anopodId, client))) return !accept || (await hasAccepted(ownerId, anopodId, client)) ? done : refuse(404, 'invitation not found');
    if (accept) await acceptInvitations(client, ownerId, anopodId);
    else await deleteRowsOf(client, ownerId, anopodId, true);
    await notifyOfShare(client, ownerId, accept ? 'anoshareAccepted' : 'anoshareDeclined', anopodId, username);
    await raiseNumbers(client, [ownerId, anopodId]);
    return done;
  });
}

/**
 * POST /leave-anocircles (setup). Body { anopodId }: a member who shares
 * with the caller. The caller leaves every circle of that member's: their
 * rows are deleted, with their copies of the secrets and with an
 * invitation of that member's that waits, and a play of a shared video
 * of that member's that the caller has under way is ended. The member is
 * told nothing. To be shown that member's keepers again, the caller
 * needs a new invitation. 200 { anopodId }, also when the caller was in
 * none. The refusals: those of closedTo; 400 invalid anopodId.
 */
export async function leave(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const ownerId = decodeId(body.anopodId);
  if (ownerId === null) return refuse(400, 'invalid anopodId');
  const { anopodId } = anopod;
  return withTransaction(async (client) => {
    await lockOwner(client, ownerId);
    if ((await deleteRowsOf(client, ownerId, anopodId, false)) > 0) {
      await endPlaysOfOthers(client, ownerId);
      await raiseNumbers(client, [ownerId, anopodId]);
    }
    return ok(200, { anopodId: toHex(ownerId) });
  });
}
