import { answer, refuse } from '../util/result.js';
import { answerInvite, createCircle, invite, leave, list, people, remove, removeCircle, rename, withdraw } from './anoshare.circles.js';
import { createComment, like, listComments, removeComment, unlike } from './anoshare.feedback.js';
import { UNAVAILABLE, circlesOf, getShared, heads, listShared, share, unshare } from './anoshare.keepers.js';

/**
 * Route handlers for anoShare. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the services check and
 * answer. A service that throws, as a database that does not answer
 * makes it do, is answered `503 anoshare unavailable`.
 */

/**
 * Runs one route's function and answers `503 anoshare unavailable` when
 * it throws. The log gets one line: PostgreSQL's code for the error, or
 * for any other error its name. Never the error's own words.
 */
async function attempt(route, run) {
  try {
    return await run();
  } catch (err) {
    console.log(`anoshare: ${route} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return refuse(503, UNAVAILABLE);
  }
}

/** Sends a service's result. A refusal that carries a number beside its words gets it beside `error`: `people`, the places of a circle, or `circles`, the most circles of a pod. */
function send(res, result) {
  const more = ['people', 'circles'].filter((name) => result[name] !== undefined);
  if (!result.ok && more.length > 0) {
    console.log('failed:', result.reason);
    res.status(result.status).json({ error: result.reason, ...Object.fromEntries(more.map((name) => [name, result[name]])) });
    return;
  }
  answer(res, result);
}

/** One handler: the route's path, for the log line of a failure, and its service. */
const handler = (route, service) => async (req, res) => send(res, await attempt(route, () => service(req.anopod, req.body)));

/** The ten routes of the circles and of the people in them (anoshare.circles.js). */
export const listAnoShare = handler('/list-anoshare', list);
export const createAnoCircle = handler('/create-anocircle', createCircle);
export const renameAnoCircle = handler('/rename-anocircle', rename);
export const deleteAnoCircle = handler('/delete-anocircle', removeCircle);
export const listAnoCirclePeople = handler('/list-anocircle-people', people);
export const inviteToAnoCircle = handler('/invite-to-anocircle', invite);
export const withdrawAnoCircleInvite = handler('/withdraw-anocircle-invite', withdraw);
export const removeFromAnoCircle = handler('/remove-from-anocircle', remove);
export const answerAnoCircleInvite = handler('/answer-anocircle-invite', answerInvite);
export const leaveAnoCircles = handler('/leave-anocircles', leave);

/** The six routes of the sharing of a keeper (anoshare.keepers.js). */
export const getKeeperHeads = handler('/get-keeper-heads', heads);
export const shareKeeper = handler('/share-keeper', share);
export const unshareKeeper = handler('/unshare-keeper', unshare);
export const listKeeperCircles = handler('/list-keeper-circles', circlesOf);
export const listSharedKeepers = handler('/list-shared-keepers', listShared);
export const getSharedKeeper = handler('/get-shared-keeper', getShared);

/** The five routes of the likes and the comments of a shared keeper (anoshare.feedback.js). */
export const likeSharedKeeper = handler('/like-shared-keeper', like);
export const unlikeSharedKeeper = handler('/unlike-shared-keeper', unlike);
export const listSharedKeeperComments = handler('/list-shared-keeper-comments', listComments);
export const createSharedKeeperComment = handler('/create-shared-keeper-comment', createComment);
export const deleteSharedKeeperComment = handler('/delete-shared-keeper-comment', removeComment);
