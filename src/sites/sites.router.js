import { Router } from 'express';
import { requireModerator } from '../auth/require-moderator.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  closeBusinessReport,
  createSitePost,
  deleteSitePost,
  editSitePost,
  followSite,
  getSite,
  getSitePostPicture,
  listBusinessReports,
  listSitePosts,
  listSites,
  reportBusiness,
  setSiteAbout,
  takeDownSitePost,
  unfollowSite,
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
