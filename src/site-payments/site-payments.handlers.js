import { answer } from '../util/result.js';
import { confirm, createButton, deleteButton, editButton, list, setAccount, start } from './site-payments.service.js';

/**
 * Route handlers for paying on a business site (spec section 45). HTTP in
 * and out only: the caller is req.anopod, the route's object is req.body;
 * the service checks and answers.
 */

/** POST /set-site-pay-account */
export async function setSitePayAccount(req, res) {
  answer(res, await setAccount(req.anopod, req.body));
}

/** POST /create-site-pay-button */
export async function createSitePayButton(req, res) {
  answer(res, await createButton(req.anopod, req.body));
}

/** POST /edit-site-pay-button */
export async function editSitePayButton(req, res) {
  answer(res, await editButton(req.anopod, req.body));
}

/** POST /delete-site-pay-button */
export async function deleteSitePayButton(req, res) {
  answer(res, await deleteButton(req.anopod, req.body));
}

/** POST /start-site-payment */
export async function startSitePayment(req, res) {
  answer(res, await start(req.anopod, req.body));
}

/** POST /confirm-site-payment */
export async function confirmSitePayment(req, res) {
  answer(res, await confirm(req.anopod, req.body));
}

/** POST /list-site-payments */
export async function listSitePayments(req, res) {
  answer(res, await list(req.anopod, req.body));
}
