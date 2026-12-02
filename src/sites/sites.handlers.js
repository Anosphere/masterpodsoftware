import { answer } from '../util/result.js';
import { createComment, deleteComment, like, listComments, takeDownComment, unlike } from './feedback.service.js';
import { approve, createSite, listFollowers, listRequests, reject, removeFollower, requestFollow } from './personal.service.js';
import { create, edit, getPicture, list as listPosts, remove } from './posts.service.js';
import { close, listReports, report, takeDown } from './reports.service.js';
import { follow, get, list, setAbout, unfollow } from './sites.service.js';

/**
 * Route handlers for the sites of business pods (spec section 41) and,
 * since spec section 43, for the personal sites, and since spec section
 * 44 for the likes and the comments of a site's posts. HTTP in and out only:
 * the caller is req.anopod, the route's object is req.body; the services
 * check and answer.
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
 * and as nothing else. A refusal is JSON like every other. A picture of
 * a personal site's post (spec section 43) is no picture to a browser:
 * its bytes are encrypted to the site's key, and they go out as
 * application/octet-stream. A wallet that holds the site's secret opens
 * them.
 */
export async function getSitePostPicture(req, res) {
  const result = await getPicture(req.params.postId, req.params.number);
  if (!result.ok) return answer(res, result);
  const type = result.body.locked ? 'application/octet-stream' : result.body.contentType;
  res.status(result.status).set('X-Content-Type-Options', 'nosniff').type(type).send(result.body.bytes);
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

/** POST /create-personal-site */
export async function createPersonalSite(req, res) {
  answer(res, await createSite(req.anopod, req.body));
}

/** POST /request-site-follow */
export async function requestSiteFollow(req, res) {
  answer(res, await requestFollow(req.anopod, req.body));
}

/** POST /list-site-follow-requests */
export async function listSiteFollowRequests(req, res) {
  answer(res, await listRequests(req.anopod));
}

/** POST /approve-site-follow */
export async function approveSiteFollow(req, res) {
  answer(res, await approve(req.anopod, req.body));
}

/** POST /reject-site-follow */
export async function rejectSiteFollow(req, res) {
  answer(res, await reject(req.anopod, req.body));
}

/** POST /list-site-followers */
export async function listSiteFollowers(req, res) {
  answer(res, await listFollowers(req.anopod, req.body));
}

/** POST /remove-site-follower */
export async function removeSiteFollower(req, res) {
  answer(res, await removeFollower(req.anopod, req.body));
}

/** POST /like-site-post */
export async function likeSitePost(req, res) {
  answer(res, await like(req.anopod, req.body));
}

/** POST /unlike-site-post */
export async function unlikeSitePost(req, res) {
  answer(res, await unlike(req.anopod, req.body));
}

/** POST /list-site-comments */
export async function listSiteComments(req, res) {
  answer(res, await listComments(req.anopod, req.body));
}

/** POST /create-site-comment */
export async function createSiteComment(req, res) {
  answer(res, await createComment(req.anopod, req.body));
}

/** POST /delete-site-comment */
export async function deleteSiteComment(req, res) {
  answer(res, await deleteComment(req.anopod, req.body));
}

/** POST /take-down-site-comment */
export async function takeDownSiteComment(req, res) {
  answer(res, await takeDownComment(req.anopod, req.body));
}
