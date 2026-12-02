import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import {
  confirmSitePayment,
  createSitePayButton,
  deleteSitePayButton,
  editSitePayButton,
  listSitePayments,
  setSitePayAccount,
  startSitePayment,
} from './site-payments.handlers.js';

/**
 * Site payments feature router (spec section 45): paying on a business
 * site. Seven routes at level "setup". Five are a business pod's own:
 * the account it is paid into, its three for a pay button, and the list
 * of its payments. Two are the payer's: the start of a payment, before
 * its transfer is sent to a validator, and the question whether it is
 * complete, after it.
 *
 * What a reader of a site needs for paying comes with /get-site
 * (src/sites/sites.service.js): the account that receives and the pay
 * buttons. The validators are asked by this server alone
 * (confirm.client.js), from the question's route and from the payment
 * clock (payment-clock.js).
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const sitePaymentsRouter = Router();

sitePaymentsRouter.post('/set-site-pay-account', requireSetup, setSitePayAccount);
sitePaymentsRouter.post('/create-site-pay-button', requireSetup, createSitePayButton);
sitePaymentsRouter.post('/edit-site-pay-button', requireSetup, editSitePayButton);
sitePaymentsRouter.post('/delete-site-pay-button', requireSetup, deleteSitePayButton);
sitePaymentsRouter.post('/start-site-payment', requireSetup, startSitePayment);
sitePaymentsRouter.post('/confirm-site-payment', requireSetup, confirmSitePayment);
sitePaymentsRouter.post('/list-site-payments', requireSetup, listSitePayments);
