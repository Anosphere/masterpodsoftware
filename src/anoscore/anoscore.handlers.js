import { answer } from '../util/result.js';
import { confirmChatTrade } from './anoscore.service.js';

/**
 * Route handler of the anoScore. HTTP in and out only: the caller is
 * req.anopod, the route's object is req.body; the service checks and
 * answers.
 */

/** POST /confirm-chat-trade */
export async function confirmChatTradeHandler(req, res) {
  answer(res, await confirmChatTrade(req.anopod, req.body));
}
