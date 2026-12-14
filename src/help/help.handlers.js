import { answer } from '../util/result.js';
import {
  endHelpChat,
  getHelpRequest,
  joinHelpChat,
  listHelpChatKeys,
  listHelpRequests,
  requestHelp,
  startHelpChat,
} from './help.service.js';

/**
 * Route handlers for the help requests. HTTP in and out only: the caller
 * is req.anopod, the route's object is req.body; the service checks and
 * answers.
 */

/** POST /request-help */
export async function requestHelpHandler(req, res) {
  answer(res, await requestHelp(req.anopod));
}

/** POST /get-help-request */
export async function getHelpRequestHandler(req, res) {
  answer(res, await getHelpRequest(req.anopod));
}

/** POST /list-help-requests */
export async function listHelpRequestsHandler(req, res) {
  answer(res, await listHelpRequests(req.anopod, req.body));
}

/** POST /list-help-chat-keys */
export async function listHelpChatKeysHandler(req, res) {
  answer(res, await listHelpChatKeys(req.anopod, req.body));
}

/** POST /start-help-chat */
export async function startHelpChatHandler(req, res) {
  answer(res, await startHelpChat(req.anopod, req.body));
}

/** POST /join-help-chat */
export async function joinHelpChatHandler(req, res) {
  answer(res, await joinHelpChat(req.anopod, req.body));
}

/** POST /end-help-chat */
export async function endHelpChatHandler(req, res) {
  answer(res, await endHelpChat(req.anopod, req.body));
}
