import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import {
  answerAnoCircleInvite,
  createAnoCircle,
  createSharedKeeperComment,
  deleteAnoCircle,
  deleteSharedKeeperComment,
  getKeeperHeads,
  getSharedKeeper,
  inviteToAnoCircle,
  leaveAnoCircles,
  likeSharedKeeper,
  listAnoCirclePeople,
  listAnoShare,
  listKeeperCircles,
  listSharedKeeperComments,
  listSharedKeepers,
  removeFromAnoCircle,
  renameAnoCircle,
  shareKeeper,
  unlikeSharedKeeper,
  unshareKeeper,
  withdrawAnoCircleInvite,
} from './anoshare.handlers.js';

/**
 * anoShare feature router: a member shares keepers with their
 * anoCircles. Twenty-one routes at level "setup". Ten are the circles
 * and the people in them: what the anoShare page shows, a circle made,
 * renamed and deleted, who is in one, an invitation, its withdrawal and
 * its answer, somebody taken out, and a member's leaving of another
 * member's circles. Six are the sharing of a keeper: the heads of its
 * sizes, the sharing and the taking out, which circles it is shared
 * with, the keepers that a member shares with the caller, and one size
 * of one shared keeper. Five are the likes and the comments of a shared
 * keeper. A business pod is refused by all of them, and so is every pod
 * while keepers are off.
 *
 * A shared video is played through the routes of the videos
 * (src/videos/), and its check before it is shared runs in the timer of
 * the videos (anoshare.checks.js).
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anoshareRouter = Router();

anoshareRouter.post('/list-anoshare', requireSetup, listAnoShare);
anoshareRouter.post('/create-anocircle', requireSetup, createAnoCircle);
anoshareRouter.post('/rename-anocircle', requireSetup, renameAnoCircle);
anoshareRouter.post('/delete-anocircle', requireSetup, deleteAnoCircle);
anoshareRouter.post('/list-anocircle-people', requireSetup, listAnoCirclePeople);
anoshareRouter.post('/invite-to-anocircle', requireSetup, inviteToAnoCircle);
anoshareRouter.post('/withdraw-anocircle-invite', requireSetup, withdrawAnoCircleInvite);
anoshareRouter.post('/remove-from-anocircle', requireSetup, removeFromAnoCircle);
anoshareRouter.post('/answer-anocircle-invite', requireSetup, answerAnoCircleInvite);
anoshareRouter.post('/leave-anocircles', requireSetup, leaveAnoCircles);
anoshareRouter.post('/get-keeper-heads', requireSetup, getKeeperHeads);
anoshareRouter.post('/share-keeper', requireSetup, shareKeeper);
anoshareRouter.post('/unshare-keeper', requireSetup, unshareKeeper);
anoshareRouter.post('/list-keeper-circles', requireSetup, listKeeperCircles);
anoshareRouter.post('/list-shared-keepers', requireSetup, listSharedKeepers);
anoshareRouter.post('/get-shared-keeper', requireSetup, getSharedKeeper);
anoshareRouter.post('/like-shared-keeper', requireSetup, likeSharedKeeper);
anoshareRouter.post('/unlike-shared-keeper', requireSetup, unlikeSharedKeeper);
anoshareRouter.post('/list-shared-keeper-comments', requireSetup, listSharedKeeperComments);
anoshareRouter.post('/create-shared-keeper-comment', requireSetup, createSharedKeeperComment);
anoshareRouter.post('/delete-shared-keeper-comment', requireSetup, deleteSharedKeeperComment);
