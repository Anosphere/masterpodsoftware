import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import { joinChatCallHandler, startChatCallHandler } from './calls.handlers.js';

/**
 * Calls feature router: video calls in chat rooms. Both routes are level
 * "setup", as every chat route is.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const callsRouter = Router();

callsRouter.post('/start-chat-call', requireSetup, startChatCallHandler);
callsRouter.post('/join-chat-call', requireSetup, joinChatCallHandler);
