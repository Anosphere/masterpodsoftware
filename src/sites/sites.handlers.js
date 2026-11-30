import { answer } from '../util/result.js';
import { create, edit, getPicture, list as listPosts, remove } from './posts.service.js';
import { close, listReports, report, takeDown } from './reports.service.js';
import { follow, get, list, setAbout, unfollow } from './sites.service.js';

/**
 * Route handlers for the sites of business pods (spec section 41). HTTP in
 * and out only: the caller is req.anopod, the route's object is req.body;
 * the services check and answer.
 */

/** POST /list-sites */
export async function listSites(req, res) {
  answer(res, await list(req.anopod, req.body));
}

/** POST /get-site */
export async function getSite(req, res) {
  answer(res, await get(req.anopod, req.body));
}

/** POST /set-site-about */
export async function setSiteAbout(req, res) {
  answer(res, await setAbout(req.anopod, req.body));
}

/** POST /follow-site */
export async function followSite(req, res) {
  answer(res, await follow(req.anopod, req.body));
}

/** POST /unfollow-site */
export async function unfollowSite(req, res) {
  answer(res, await unfollow(req.anopod, req.body));
}

/** POST /list-site-posts */
export async function listSitePosts(req, res) {
  answer(res, await listPosts(req.anopod, req.body));
}

/** POST /create-site-post */
export async function createSitePost(req, res) {
  answer(res, await create(req.anopod, req.body));
}

/** POST /edit-site-post */
export async function editSitePost(req, res) {
  answer(res, await edit(req.anopod, req.body));
}

/** POST /delete-site-post */
export async function deleteSitePost(req, res) {
  answer(res, await remove(req.anopod, req.body));
}

/**
 * GET /site-post-picture/:postId/:number. Like a sticker's picture, the
 * answer is no JSON: the picture's bytes, with the type they are stored
 * under, and the word to a browser that it is to take them as that type
 * and as nothing else. A refusal is JSON like every other.
 */
export async function getSitePostPicture(req, res) {
  const result = await getPicture(req.params.postId, req.params.number);
  if (!result.ok) return answer(res, result);
  res.status(result.status).set('X-Content-Type-Options', 'nosniff').type(result.body.contentType).send(result.body.bytes);
}

/** POST /report-business */
export async function reportBusiness(req, res) {
  answer(res, await report(req.anopod, req.body));
}

/** POST /list-business-reports */
export async function listBusinessReports(req, res) {
  answer(res, await listReports(req.anopod));
}

/** POST /close-business-report */
export async function closeBusinessReport(req, res) {
  answer(res, await close(req.anopod, req.body));
}

/** POST /take-down-site-post */
export async function takeDownSitePost(req, res) {
  answer(res, await takeDown(req.anopod, req.body));
}
