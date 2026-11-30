import { findBusinessPod } from '../business/business-pods.queries.js';
import { withTransaction } from '../db/transaction.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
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
 * and a moderator's take-down in reports.service.js. Each function runs
 * its route's checks in the spec's order and returns ok(status, body) or
 * refuse(status, reason).
 */

export const BAD_SHAPE = 'bad request shape';

/** The few lines a business writes about itself are at most this many characters. */
const ABOUT_MAX_CHARS = 1000;

/** The longest search word: a business's name has at most this many characters. */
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
 * POST /list-sites (setup). Body { limit, offset, search, followed }, all
 * optional. The sites, the most followed first; `search` keeps the sites
 * whose business name or username holds it. With `followed: true` the
 * answer is the sites the caller follows, the one followed last first,
 * and a search does not go with it. A site in a list comes without its
 * few lines; /get-site has them.
 */
export async function list(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const limit = integerOption(body.limit, SITES_DEFAULT_LIMIT, 1, SITES_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const offset = integerOption(body.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === undefined) return refuse(400, 'invalid offset');
  const followed = body.followed ?? false;
  if (typeof followed !== 'boolean') return refuse(400, 'invalid followed');
  const search = searchOption(body.search);
  if (search === undefined || (followed && search !== null)) return refuse(400, 'invalid search');

  const sites = followed
    ? await listFollowedSites(anopod.anopodId, limit, offset)
    : await listSites(anopod.anopodId, limit, offset, search);
  return ok(200, { sites });
}

/**
 * POST /get-site (setup). Body { anopodId }: the business pod whose site
 * it is. The site as the caller is handed it. 404 site not found for a pod
 * that has no site: no business pod, or one that has never paid a license.
 */
export async function get(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const siteId = decodeId(body.anopodId);
  if (siteId === null) return refuse(400, 'invalid anopodId');
  const site = await findSite(siteId, anopod.anopodId);
  if (site === null) return refuse(404, 'site not found');
  return ok(200, { site });
}

/**
 * POST /set-site-about (setup). Body { about }: the few lines a business
 * writes about itself, 0 to 1000 characters; an empty text takes the lines
 * away. Only a business pod whose license is paid.
 */
export async function setAbout(anopod, body) {
  if (!isObject(body) || typeof body.about !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = await ownBusiness(anopod, true);
  if (result) return result;
  if (!isSiteText(body.about, ABOUT_MAX_CHARS)) return refuse(400, 'invalid about');

  await withTransaction((client) => upsertAbout(client, anopod.anopodId, body.about));
  return ok(200, { anopodId: toHex(anopod.anopodId), about: body.about });
}

/** The site a follow or an unfollow names: { siteId }, a Buffer, or { result } with the refusal. */
async function namedSite(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return { result: refuse(400, BAD_SHAPE) };
  const siteId = decodeId(body.anopodId);
  if (siteId === null) return { result: refuse(400, 'invalid anopodId') };
  if (!(await hasSite(siteId))) return { result: refuse(404, 'site not found') };
  if (siteId.equals(anopod.anopodId)) return { result: refuse(400, 'your own site') };
  return { siteId };
}

/**
 * POST /follow-site (setup). Body { anopodId }. The caller follows the
 * site from now on. Nobody is asked and nobody is told: a business site is
 * public. A caller who follows it already gets the same answer. Since
 * spec section 42 the site's posts of after this moment arrive in the
 * caller's anoBox: the row's from_seq, which a trigger sets, says where
 * the follow begins. A post of before it does not arrive, also not when
 * the caller followed the site once before.
 */
export async function follow(anopod, body) {
  const { siteId, result } = await namedSite(anopod, body);
  if (result) return result;
  await withTransaction((client) => insertFollow(client, siteId, anopod.anopodId));
  return ok(200, { anopodId: toHex(siteId), following: true, followers: await countFollowers(siteId) });
}

/**
 * POST /unfollow-site (setup). Body { anopodId }. The caller no longer
 * follows the site; a caller who did not gets the same answer. Since spec
 * section 42 the site's posts are gone from the caller's anoBox with the
 * row. A post that the caller moved into a folder stays in its folder.
 */
export async function unfollow(anopod, body) {
  const { siteId, result } = await namedSite(anopod, body);
  if (result) return result;
  await withTransaction((client) => deleteFollow(client, siteId, anopod.anopodId));
  return ok(200, { anopodId: toHex(siteId), following: false, followers: await countFollowers(siteId) });
}
