import { answer } from '../util/result.js';
import { endCallForAll, joinCall, muteInCall, removeFromCall, startCall } from './calls.service.js';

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

/** POST /remove-chat-call-person */
export async function removeChatCallPersonHandler(req, res) {
  answer(res, await removeFromCall(req.anopod, req.body));
}

/** POST /mute-chat-call-person */
export async function muteChatCallPersonHandler(req, res) {
  answer(res, await muteInCall(req.anopod, req.body));
}

/** POST /end-chat-call */
export async function endChatCallHandler(req, res) {
  answer(res, await endCallForAll(req.anopod, req.body));
}
