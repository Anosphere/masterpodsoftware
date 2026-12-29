import { Router } from 'express';
import { getNews, getNewsPicture, makeNewsEdition } from './news.handlers.js';

/**
 * The news' router: three routes, all at level "none". POST
 * /make-news-edition is called by the news program, a program of ours on
 * a machine of its own, and carries that program's secret in its
 * Authorization header. The two GETs hand an edition out to anybody: a
 * tool of the anoStore loads it by its address alone, with nothing
 * signed, like /sticker-picture and /anostore-file.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const newsRouter = Router();

newsRouter.post('/make-news-edition', makeNewsEdition);
newsRouter.get('/news/:country/:paper', getNews);
newsRouter.get('/news-picture/:id', getNewsPicture);
