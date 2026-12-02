import { Router } from 'express';
import { requireModerator } from '../auth/require-moderator.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  approveSiteFollow,
  closeBusinessReport,
  createPersonalSite,
  createSiteComment,
  createSitePost,
  deleteSiteComment,
  deleteSitePost,
  editSitePost,
  followSite,
  getSite,
  getSitePostPicture,
  likeSitePost,
  listBusinessReports,
  listSiteComments,
  listSiteFollowRequests,
  listSiteFollowers,
  listSitePosts,
  listSites,
  rejectSiteFollow,
  removeSiteFollower,
  reportBusiness,
  requestSiteFollow,
  setSiteAbout,
  takeDownSiteComment,
  takeDownSitePost,
  unfollowSite,
  unlikeSitePost,
} from './sites.handlers.js';

/**
 * Business sites feature router (spec section 41). Ten routes at level
 * "setup": the reads of the sites and their posts, following, a report,
 * and the four that only a site's own business pod is answered on. Three
 * at level "moderator": the list of reports, the closing of one, and the
 * take-down of a post. And one at level "none", a GET: a post's picture,
 * which a page fetches by its address alone, with nothing signed, as it
 * fetches a sticker's.
 *
 * Since spec section 43 seven more routes at level "setup" are the
 * personal sites': making one, asking to follow one, and the owner's
 * five (who asks, the two answers, who follows, and the removal of a
 * follower). The ten above serve a personal site too, where the spec
 * says so, and the GET hands out a personal site's picture as it is
 * stored, encrypted to the site's key.
 *
 * Since spec section 44 six more routes are the likes and the comments
 * of a site's posts, of either kind of site: five at level "setup"
 * (a like and its taking back, the comments under a post, a new comment
 * and the delete of one) and one at level "moderator", the take-down of
 * a comment on a business site.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const sitesRouter = Router();

sitesRouter.post('/list-sites', requireSetup, listSites);
sitesRouter.post('/get-site', requireSetup, getSite);
sitesRouter.post('/list-site-posts', requireSetup, listSitePosts);
sitesRouter.post('/follow-site', requireSetup, followSite);
sitesRouter.post('/unfollow-site', requireSetup, unfollowSite);
sitesRouter.post('/report-business', requireSetup, reportBusiness);
sitesRouter.post('/set-site-about', requireSetup, setSiteAbout);
sitesRouter.post('/create-site-post', requireSetup, createSitePost);
sitesRouter.post('/edit-site-post', requireSetup, editSitePost);
sitesRouter.post('/delete-site-post', requireSetup, deleteSitePost);
sitesRouter.post('/list-business-reports', requireModerator, listBusinessReports);
sitesRouter.post('/close-business-report', requireModerator, closeBusinessReport);
sitesRouter.post('/take-down-site-post', requireModerator, takeDownSitePost);
sitesRouter.get('/site-post-picture/:postId/:number', getSitePostPicture);
sitesRouter.post('/create-personal-site', requireSetup, createPersonalSite);
sitesRouter.post('/request-site-follow', requireSetup, requestSiteFollow);
sitesRouter.post('/list-site-follow-requests', requireSetup, listSiteFollowRequests);
sitesRouter.post('/approve-site-follow', requireSetup, approveSiteFollow);
sitesRouter.post('/reject-site-follow', requireSetup, rejectSiteFollow);
sitesRouter.post('/list-site-followers', requireSetup, listSiteFollowers);
sitesRouter.post('/remove-site-follower', requireSetup, removeSiteFollower);
sitesRouter.post('/like-site-post', requireSetup, likeSitePost);
sitesRouter.post('/unlike-site-post', requireSetup, unlikeSitePost);
sitesRouter.post('/list-site-comments', requireSetup, listSiteComments);
sitesRouter.post('/create-site-comment', requireSetup, createSiteComment);
sitesRouter.post('/delete-site-comment', requireSetup, deleteSiteComment);
sitesRouter.post('/take-down-site-comment', requireModerator, takeDownSiteComment);
