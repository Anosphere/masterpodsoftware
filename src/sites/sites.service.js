import { addPoints, removePoints } from '../anoscore/anoscore.queries.js';
import { findBusinessPod } from '../business/business-pods.queries.js';
import { withTransaction } from '../db/transaction.js';
import { findPayAccount, listPayButtons } from '../site-payments/site-payments.queries.js';
import { postVideoLimits } from '../videos/videos.service.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { findPersonalSite, findPersonalSiteFor, hasPersonalSite, listFollowedPersonalSites, listPersonalSites, listRequestedPersonalSites } from './personal.queries.js';
import { countFollowers, deleteFollow, findSite, insertFollow, listFollowedSites, listSites, upsertAbout } from './sites.queries.js';

/**
 * The sites of business pods (spec section 41). A business pod has a site:
 * a page of its own that every anoPod with a finished setup can read and
 * follow. Nothing makes a site. A business pod has one from its first paid
 * license on, and keeps it when the license runs out: the site then says
 * that the business is not active, and its owner can write nothing new on
 * it until the license is paid again.
 *
 * Here: the list of sites, one site, the few lines a business writes about
 * itself, and following. The posts are in posts.service.js, the reports
 * and a moderator's take-down of a post in reports.service.js, the likes
 * and the comments, with a moderator's take-down of a comment, in
 * feedback.service.js. Each function runs
 * its route's checks in the spec's order and returns ok(status, body) or
 * refuse(status, reason).
 *
 * Since spec section 43 a personal anoPod can have a site too, a personal
 * site, once it has made one (personal.service.js). The routes here serve
 * both kinds: the list has the personal sites as a list of their own,
 * /get-site answers for either kind, the few lines are written by the
 * same route, and so is Unfollow. Follow is a business site's alone: a
 * personal site is followed by a request that its owner approves.
 */

export const BAD_SHAPE = 'bad request shape';

/** The few lines a business writes about itself are at most this many characters, and since spec section 43 so are the few lines of a personal site. */
const ABOUT_MAX_CHARS = 1000;

/** The longest search word: a business's name has at most this many characters. Since spec section 43 the search of the personal sites has the same limit. */
const SEARCH_MAX_CHARS = 100;

/** Defaults and ceilings of the list of sites. */
const SITES_DEFAULT_LIMIT = 50;
const SITES_MAX_LIMIT = 200;

/** The character that PostgreSQL takes in no text. A text that holds it is refused here, with a reason, and never reaches the database. */
const NUL = String.fromCharCode(0);

/** A whole number from `value` within [min, max], `fallback` when absent; undefined when invalid. */
export function integerOption(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/**
 * True for a text that a person typed for a site: a string of at most
 * `maxChars` characters that PostgreSQL can store. The posts and the
 * reports ask it too. A text that is too long by any count is told before
 * its characters are counted: a character outside the basic plane is one
 * character and two units of the string's own length.
 */
export function isSiteText(value, maxChars) {
  return typeof value === 'string' && value.length <= maxChars * 2 && Array.from(value).length <= maxChars && !value.includes(NUL);
}

/**
 * The search word of /list-sites: a string of at most SEARCH_MAX_CHARS
 * characters, with the spaces around it taken off. Null when it is absent
 * or empty, which means no search; undefined when it is not a string or
 * too long.
 */
function searchOption(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!isSiteText(text, SEARCH_MAX_CHARS)) return undefined;
  return text === '' ? null : text;
}

/**
 * The caller's own business pod row, for a route that only a site's owner
 * calls: { row }, or { result } with the refusal. 403 not a business pod
 * for a personal anoPod. With `paid`, also 403 license not paid for a
 * business pod whose license is not paid at this moment, one that has
 * never paid among them: such a pod writes nothing on its site.
 */
export async function ownBusiness(anopod, paid) {
  const row = anopod.business ? await findBusinessPod(anopod.anopodId) : null;
  if (row === null) return { result: refuse(403, 'not a business pod') };
  if (paid && !row.active) return { result: refuse(403, 'license not paid') };
  return { row };
}

/** True when the business pod `anopodId` (a Buffer) has a site: it has paid a license at some time. */
export async function hasSite(anopodId) {
  const row = await findBusinessPod(anopodId);
  return row !== null && row.paidUntil !== null;
}

/**
 * The caller's own personal site (spec section 43), for a route that only
 * its owner calls: { site }, the site's row with the public halves of its
 * key, or { result } with the refusal: 403 no personal site for a pod
 * that has made none, a business pod among them.
 */
export async function ownPersonalSite(anopod) {
  const site = anopod.business ? null : await findPersonalSite(anopod.anopodId);
  return site === null ? { result: refuse(403, 'no personal site') } : { site };
}

/**
 * Which kind of site the pod `anopodId` (a Buffer) has: 'business' for a
 * business pod that has paid a license at some time, 'personal' for a
 * personal anoPod that has made its site (spec section 43), and null for
 * a pod that has no site.
 */
export async function siteKindOf(anopodId) {
  if (await hasSite(anopodId)) return 'business';
  return (await findPersonalSite(anopodId)) === null ? null : 'personal';
}

/**
 * POST /list-sites (setup). Body { limit, offset, search, followed,
 * personal }, all optional. The sites of the business pods, the most
 * followed first; `search` keeps the sites whose business name or
 * username holds it. With `personal: true` (spec section 43) the answer
 * is the personal sites in the place of the business sites, the most
 * followed first, and `search` goes by the person's name or username.
 * With `followed: true` the answer is the sites the caller follows, the
 * one followed last first, and a search does not go with it; since spec
 * section 43 it has two lists more, `personal`, the personal sites the
 * caller follows, and `requested`, the personal sites the caller has
 * asked to follow and that have not answered. `limit` and `offset` hold
 * for each list by itself. A site in a list comes without its few lines;
 * /get-site has them.
 *
 * Every answer also says `ownPersonalSite`: true when the caller is a
 * personal anoPod that has made its site, false for one that has not and
 * for a business pod. The wallet's Sites page reads a list when it opens,
 * and so knows whether to offer "Create your site" with no request of its
 * own: /get-site for a pod with no site is a refusal, and a page that is
 * opened in the ordinary way sends none.
 */
export async function list(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const limit = integerOption(body.limit, SITES_DEFAULT_LIMIT, 1, SITES_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const offset = integerOption(body.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === undefined) return refuse(400, 'invalid offset');
  const followed = body.followed ?? false;
  if (typeof followed !== 'boolean') return refuse(400, 'invalid followed');
  const personal = body.personal ?? false;
  if (typeof personal !== 'boolean' || (personal && followed)) return refuse(400, 'invalid personal');
  const search = searchOption(body.search);
  if (search === undefined || (followed && search !== null)) return refuse(400, 'invalid search');

  const ownPersonalSite = anopod.business ? false : await hasPersonalSite(anopod.anopodId);
  if (followed) {
    const [sites, personalSites, requested] = await Promise.all([
      listFollowedSites(anopod.anopodId, limit, offset),
      listFollowedPersonalSites(anopod.anopodId, limit, offset),
      listRequestedPersonalSites(anopod.anopodId, limit, offset),
    ]);
    return ok(200, { sites, personal: personalSites, requested, ownPersonalSite });
  }
  const sites = personal ? await listPersonalSites(anopod.anopodId, limit, offset, search) : await listSites(anopod.anopodId, limit, offset, search);
  return ok(200, { sites, ownPersonalSite });
}

/**
 * POST /get-site (setup). Body { anopodId }: the pod whose site it is. The
 * site as the caller is handed it: a business pod's, or since spec
 * section 43 a personal anoPod's, whose `kind` is "personal". 404 site
 * not found for a pod that has no site: a business pod that has never
 * paid a license, a personal anoPod that has made none, or no pod at all.
 *
 * Since spec section 45 a business's site has two values more, for
 * paying on it: `payTo`, the anos account that the business picked to be
 * paid into, and `payButtons`, its pay buttons, each { buttonId, what,
 * amount }. A payer's wallet builds its transfer to `payTo`. While
 * nobody can pay on the site, `payTo` is null and `payButtons` is empty:
 * the business has picked no account, or its license is not paid.
 *
 * The caller's own site, of either kind, has one value more, `video`:
 * what the site's page needs to add a video to a post
 * (src/videos/videos.service.js postVideoLimits), or null while videos
 * are off. Nobody else's site has it.
 */
export async function get(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const siteId = decodeId(body.anopodId);
  if (siteId === null) return refuse(400, 'invalid anopodId');
  const business = await findSite(siteId, anopod.anopodId);
  if (business !== null) {
    const payTo = business.active ? await findPayAccount(siteId) : null;
    const payButtons = payTo === null ? [] : await listPayButtons(siteId);
    return ok(200, { site: { ...business, payTo: toHex(payTo), payButtons, ...(await ownVideo(siteId, anopod)) } });
  }
  const site = await findPersonalSiteFor(siteId, anopod.anopodId);
  if (site === null) return refuse(404, 'site not found');
  return ok(200, { site: { ...site, ...(await ownVideo(siteId, anopod)) } });
}

/** `video` for the caller's own site, and nothing for anybody else's: what /get-site adds to a site for its owner. */
async function ownVideo(siteId, anopod) {
  return siteId.equals(anopod.anopodId) ? { video: await postVideoLimits(anopod.anopodId) } : {};
}

/**
 * POST /set-site-about (setup). Body { about }: the few lines a business
 * writes about itself, 0 to 1000 characters; an empty text takes the lines
 * away. Only a business pod whose license is paid, or, since spec section
 * 43, a personal anoPod that has made its site, which writes the few
 * lines of that site. They are in the clear for either kind.
 */
export async function setAbout(anopod, body) {
  if (!isObject(body) || typeof body.about !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = anopod.business ? await ownBusiness(anopod, true) : await ownPersonalSite(anopod);
  if (result) return result;
  if (!isSiteText(body.about, ABOUT_MAX_CHARS)) return refuse(400, 'invalid about');

  await withTransaction((client) => upsertAbout(client, anopod.anopodId, body.about));
  return ok(200, { anopodId: toHex(anopod.anopodId), about: body.about });
}

/** The site a follow or an unfollow names: { siteId, kind }, the id as a Buffer and 'business' or 'personal', or { result } with the refusal. */
async function namedSite(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return { result: refuse(400, BAD_SHAPE) };
  const siteId = decodeId(body.anopodId);
  if (siteId === null) return { result: refuse(400, 'invalid anopodId') };
  const kind = await siteKindOf(siteId);
  if (kind === null) return { result: refuse(404, 'site not found') };
  if (siteId.equals(anopod.anopodId)) return { result: refuse(400, 'your own site') };
  return { siteId, kind };
}

/**
 * POST /follow-site (setup). Body { anopodId }. The caller follows the
 * site from now on. Nobody is asked and nobody is told: a business site is
 * public. A caller who follows it already gets the same answer. Since
 * spec section 42 the site's posts of after this moment arrive in the
 * caller's anoBox: the row's from_seq, which a trigger sets, says where
 * the follow begins. A post of before it does not arrive, also not when
 * the caller followed the site once before. A personal site (spec section
 * 43) is not followed this way: 403 follow by request, and
 * /request-site-follow asks its owner. A follow that is written earns the
 * business pod the points of a follower of the anoScore
 * (src/anoscore/anoscore.queries.js), in the same transaction; a caller
 * who follows the site already earns it nothing.
 */
export async function follow(anopod, body) {
  const { siteId, kind, result } = await namedSite(anopod, body);
  if (result) return result;
  if (kind === 'personal') return refuse(403, 'follow by request');
  await withTransaction(async (client) => {
    if (await insertFollow(client, siteId, anopod.anopodId)) await addPoints(client, siteId, 'follower', siteId, anopod.anopodId);
  });
  return ok(200, { anopodId: toHex(siteId), following: true, followers: await countFollowers(siteId) });
}

/**
 * POST /unfollow-site (setup). Body { anopodId }. The caller no longer
 * follows the site; a caller who did not gets the same answer. Since spec
 * section 42 the site's posts are gone from the caller's anoBox with the
 * row. A post that the caller moved into a folder stays in its folder.
 * Since spec section 43 the same route ends the follow of a personal
 * site: the row holds the caller's wrapped copy of the site's secret,
 * which is deleted with it, and from then on the caller is handed none
 * of that site's posts. The points of the anoScore that the follow
 * earned the site's pod are deleted in the same transaction.
 */
export async function unfollow(anopod, body) {
  const { siteId, result } = await namedSite(anopod, body);
  if (result) return result;
  await withTransaction(async (client) => {
    await deleteFollow(client, siteId, anopod.anopodId);
    await removePoints(client, siteId, 'follower', siteId, anopod.anopodId);
  });
  return ok(200, { anopodId: toHex(siteId), following: false, followers: await countFollowers(siteId) });
}
