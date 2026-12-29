import { answer } from '../util/result.js';
import { readPaper, readPicture, takeItems } from './news.service.js';

/**
 * Route handlers for the news. HTTP in and out only; the service
 * answers.
 */

/** POST /make-news-edition */
export function makeNewsEdition(req, res) {
  answer(res, takeItems(req.headers.authorization, req.body));
}

/**
 * GET /news/:country/:paper. Every answer may be read by a page of any
 * origin, a refusal and an error too: the header is set before anything
 * else. An edition's answer is kept by a browser, which asks at each
 * opening whether it has changed (Cache-Control: no-cache, with the
 * answer's ETag).
 */
export async function getNews(req, res) {
  res.set('Access-Control-Allow-Origin', '*');
  const result = await readPaper(req.params.country, req.params.paper, req.headers['if-none-match']);
  if (!result.ok) return answer(res, result);
  res.set({ 'Cache-Control': 'no-cache', ETag: result.etag });
  if (result.status === 304) return res.status(304).end();
  return res.status(200).type('application/json').send(result.json);
}

/**
 * GET /news-picture/:id. The picture's bytes, as image/jpeg. A browser
 * may keep them for a year and need not ask again: a picture never
 * changes under its id. A refusal is JSON like every other.
 */
export async function getNewsPicture(req, res) {
  res.set('Access-Control-Allow-Origin', '*');
  const result = await readPicture(req.params.id);
  if (!result.ok) return answer(res, result);
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  return res.status(200).type('image/jpeg').send(result.body);
}
