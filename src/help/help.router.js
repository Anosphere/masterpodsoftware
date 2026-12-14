import { Router } from 'express';
import { mustBeModerator, requireModerator } from '../auth/require-moderator.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  endHelpChatHandler,
  getHelpRequestHandler,
  joinHelpChatHandler,
  listHelpChatKeysHandler,
  listHelpRequestsHandler,
  requestHelpHandler,
  startHelpChatHandler,
} from './help.handlers.js';

/**
 * Help requests feature router: a member asks the moderators for help.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case. The member's two routes are
 * level "setup": a help chat needs the member's chat keys. The
 * moderators' list and the end of a chat are level "moderator". The
 * three routes by which a moderator comes into a help chat are level
 * "setup" and "moderator" both, since that moderator needs chat keys:
 * requireSetup, and then the moderator's check.
 */
export const helpRouter = Router();

helpRouter.post('/request-help', requireSetup, requestHelpHandler);
helpRouter.post('/get-help-request', requireSetup, getHelpRequestHandler);
helpRouter.post('/list-help-requests', requireModerator, listHelpRequestsHandler);
helpRouter.post('/list-help-chat-keys', requireSetup, mustBeModerator, listHelpChatKeysHandler);
helpRouter.post('/start-help-chat', requireSetup, mustBeModerator, startHelpChatHandler);
helpRouter.post('/join-help-chat', requireSetup, mustBeModerator, joinHelpChatHandler);
helpRouter.post('/end-help-chat', requireModerator, endHelpChatHandler);
