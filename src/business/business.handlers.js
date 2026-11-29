import { answer } from '../util/result.js';
import { approve, decline, listVouchRequests, requestVouch } from './business.service.js';

/**
 * Route handlers for the business pods feature (spec section 39). HTTP in
 * and out only: the caller is req.anopod, the route's object is req.body;
 * the service checks and answers.
 */

/** POST /request-business-vouch */
export async function requestBusinessVouch(req, res) {
  answer(res, await requestVouch(req.anopod, req.body));
}

/** POST /list-business-vouch-requests */
export async function listBusinessVouchRequests(req, res) {
  answer(res, await listVouchRequests());
}

/** POST /approve-business-pod */
export async function approveBusinessPod(req, res) {
  answer(res, await approve(req.anopod, req.body));
}

/** POST /decline-business-pod */
export async function declineBusinessPod(req, res) {
  answer(res, await decline(req.anopod, req.body));
}
