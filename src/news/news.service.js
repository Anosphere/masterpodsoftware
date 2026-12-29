import { timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { sha256 } from '../crypto/hash.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { makeEdition } from './news.edition.js';
import { findPaper, findPicture } from './news.queries.js';
import { BOUNDS, COUNTRIES, LISTS, PAPERS, editionOf } from './news.rules.js';

/**
 * The news, anoNews: the news as headlines, made twice a day for each
 * country, in three papers. Three routes, none of which is signed by a
 * session.
 *
 * POST /make-news-edition is the news program's. That program runs on a
 * machine of its own, reads the feeds of news sites through the day and
 * sends a country's items here. This server answers at once and then
 * makes the country's edition from them (news.edition.js). The request
 * carries a secret, which that machine made and keeps. This server has
 * the secret's SHA-256 alone, the setting NEWS_SECRET_SHA256: it works
 * out the SHA-256 of what a request carries and holds the two against
 * each other. No timer of this server has a part in the news: an edition
 * is made when the items arrive.
 *
 * The two GETs are the readers'. The tools anoNewsUS and anoNewsTH of
 * the anoStore are pages with an origin of their own, which ask this
 * server directly, with nothing signed: an edition is the same for
 * everybody. So both answer with Access-Control-Allow-Origin: *, without
 * which such a page could not read the answer.
 *
 * Each function returns ok(status, body) or refuse(status, reason).
 */

/** Whether this server makes editions: with the secret's SHA-256 and OpenAI's key both set. */
export function newsIsOn() {
  return env.news.secretSha256 !== null && env.joy.openaiApiKey !== null;
}

/** One line for the log at the start: whether this server makes editions, and with which models. */
export function whetherNewsIsOn() {
  if (newsIsOn()) return `news: on, editions by ${env.news.model} at ${env.news.effort}, pictures by ${env.news.pictureModel}`;
  return `news: off (${env.news.secretSha256 === null ? 'NEWS_SECRET_SHA256' : 'OPENAI_API_KEY'} is not set)`;
}

/** Whether an Authorization header carries the secret: "Bearer " and 64 hex characters whose SHA-256 is the setting's. */
function carriesSecret(header) {
  const found = typeof header === 'string' ? /^Bearer ([0-9a-f]{64})$/.exec(header) : null;
  return found !== null && timingSafeEqual(sha256(Buffer.from(found[1], 'utf8')), env.news.secretSha256);
}

/** A text of 1 to `most` characters with no character that the database refuses; null for anything else. `least` is 0 for a text that may be empty. */
function text(value, most, least = 1) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length >= least && trimmed.length <= most && !trimmed.includes('\u0000') && trimmed.isWellFormed() ? trimmed : null;
}

/**
 * One item as this server takes it, or null for one that it cannot
 * take: a site and a headline, a list that is one of the four, a link
 * that begins with http:// or https://, a description that may be empty,
 * and a time, which is kept as it came when it can be read and is the
 * moment of the request when it cannot.
 */
function itemOf(value, moment) {
  if (!isObject(value)) return null;
  const site = text(value.site, BOUNDS.site);
  const headline = text(value.headline, BOUNDS.headline);
  const description = text(value.description, BOUNDS.description, 0);
  const link = text(value.link, BOUNDS.link);
  if (site === null || headline === null || description === null || link === null || !LISTS.includes(value.list)) return null;
  if (!/^https?:\/\//i.test(link) || !URL.canParse(link)) return null;
  const time = typeof value.time === 'string' && !Number.isNaN(Date.parse(value.time)) ? new Date(value.time).toISOString() : moment.toISOString();
  return { site, list: value.list, headline, link, time, description };
}

/**
 * POST /make-news-edition (no session; the news program's secret).
 *
 *   Authorization: Bearer <the secret, 64 hex characters>
 *   { "country": "US",
 *     "items": [{ "site", "list", "headline", "link", "time", "description" }, ...] }
 *
 * The checks, in order: this server makes editions (503 news off); the
 * header carries the secret (401 wrong secret); the body names a country
 * that has an edition and holds 1 to BOUNDS.items items (400 bad request
 * shape); at least one item can be taken (400 no item). An item that
 * cannot be taken is left out, and the others are taken.
 *
 * The answer comes at once: 202 { accepted, country, date, edition,
 * items, leftOut }, the edition that will be made, how many items were
 * taken and how many were left out. The edition is made after it
 * (makeEdition), which takes minutes: the news program does not wait
 * for it, and the doormen in front of this server would not let it.
 * Whether the edition was made stands in this server's log.
 */
export function takeItems(authorization, body, moment = new Date()) {
  if (!newsIsOn()) return refuse(503, 'news off');
  if (!carriesSecret(authorization)) return refuse(401, 'wrong secret');
  if (!isObject(body) || typeof body.country !== 'string' || !Object.hasOwn(COUNTRIES, body.country) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > BOUNDS.items) return refuse(400, 'bad request shape');
  const items = body.items.map((item) => itemOf(item, moment)).filter((item) => item !== null);
  if (items.length === 0) return refuse(400, 'no item');
  const { day, edition } = editionOf(body.country, moment);
  // Not waited for: makeEdition() never throws, and writes its own line into the log.
  makeEdition(body.country, items, moment);
  return ok(202, { accepted: true, country: body.country, date: day, edition, items: items.length, leftOut: body.items.length - items.length });
}

/**
 * GET /news/:country/:paper (no session). One paper of a country's
 * edition: `country` is us or th, in small letters, and `paper` is left,
 * center or right.
 *
 *   200 { country, paper, date, edition, madeAt, headlines: [{ section,
 *         headline, description, link, site, red, picture }] }
 *   304 with no body, when the request's If-None-Match names the
 *       answer's ETag: the browser has this edition already
 *   404 no such paper, or no edition yet
 *
 * The headlines come in the order in which a paper shows them: the main
 * headline, its supporting headlines, and the topics politics, top_news,
 * war, finance and mixed, which `section` names. `picture` is the id of
 * the headline's picture, for GET /news-picture, or null.
 *
 * Returns ok(200) with `json`, the body as text, and `etag`; or
 * { ok: true, status: 304, etag }; or a refusal. The ETag is the SHA-256
 * of the body, so it changes when the edition does and at no other time.
 */
export async function readPaper(countryWord, paper, ifNoneMatch) {
  const country = typeof countryWord === 'string' && /^[a-z]{2}$/.test(countryWord) ? countryWord.toUpperCase() : null;
  if (country === null || !Object.hasOwn(COUNTRIES, country) || !PAPERS.includes(paper)) return refuse(404, 'no such paper');
  const found = await findPaper(country, paper);
  if (found === null) return refuse(404, 'no edition yet');
  const json = JSON.stringify({
    country,
    paper,
    date: found.day,
    edition: found.edition,
    madeAt: found.madeAt.toISOString(),
    headlines: found.headlines.map(({ pictureId, ...headline }) => ({ ...headline, picture: toHex(pictureId) })),
  });
  const etag = `"${toHex(sha256(Buffer.from(json, 'utf8')))}"`;
  const named = typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((entry) => entry.trim().replace(/^W\//, '') === etag);
  return named ? { ok: true, status: 304, etag } : { ok: true, status: 200, etag, json };
}

/**
 * GET /news-picture/:id (no session). One picture of an edition, by its
 * id: its bytes, a JPEG, as a Buffer. An id that cannot be one gets the
 * same answer as a picture that is not there, and the database is not
 * asked. A picture's bytes never change under its id: a new edition's
 * pictures get new ids.
 */
export async function readPicture(idText) {
  const pictureId = typeof idText === 'string' && /^[0-9a-f]{64}$/.test(idText) ? decodeId(idText) : null;
  if (pictureId === null) return refuse(404, 'no picture');
  const image = await findPicture(pictureId);
  return image === null ? refuse(404, 'no picture') : ok(200, image);
}
