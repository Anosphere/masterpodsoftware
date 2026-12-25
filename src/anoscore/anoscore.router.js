import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import { confirmChatTradeHandler } from './anoscore.handlers.js';

/**
 * The anoScore's router: one route at level "setup", with which a wallet
 * says that the anos of a marketplace chat's trade were released, and
 * this server asks three validators before it writes the trade's points
 * (anoscore.service.js). The other points of the anoScore are written
 * by the routes of the things themselves, in src/sites/ and src/chat/,
 * and a pod's level is answered by /get-anopod-profile, in
 * src/anopods/: none of them is here.
 *
 * Mounted at the root in app.js, so the path below is the full public
 * path. Paths are lowercase kebab-case.
 */
export const anoscoreRouter = Router();

anoscoreRouter.post('/confirm-chat-trade', requireSetup, confirmChatTradeHandler);
