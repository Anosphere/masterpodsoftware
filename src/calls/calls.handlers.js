import { answer } from '../util/result.js';
import { joinCall, startCall } from './calls.service.js';

/**
 * Route handlers for the calls. HTTP in and out only: the caller is
 * req.anopod (requireSetup), the route's object is req.body; the service
 * checks and answers.
 */

/** POST /start-chat-call */
export async function startChatCallHandler(req, res) {
  answer(res, await startCall(req.anopod, req.body));
}

/** POST /join-chat-call */
export async function joinChatCallHandler(req, res) {
  answer(res, await joinCall(req.anopod, req.body));
}
