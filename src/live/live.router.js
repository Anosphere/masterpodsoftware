import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import { announceLiveStreamHandler, endLiveStreamHandler, startLiveStreamHandler, watchLiveStreamHandler } from './live.handlers.js';

/**
 * Live streams feature router: the live streams of the sites. All four
 * routes are level "setup", as every route of the sites is: three for
 * the owner of a site, who starts a live stream, announces it and ends
 * it, and one for a viewer.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const liveRouter = Router();

liveRouter.post('/start-live-stream', requireSetup, startLiveStreamHandler);
liveRouter.post('/announce-live-stream', requireSetup, announceLiveStreamHandler);
liveRouter.post('/watch-live-stream', requireSetup, watchLiveStreamHandler);
liveRouter.post('/end-live-stream', requireSetup, endLiveStreamHandler);
