import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import { checkBusinessLicenseHandler, checkFundPaymentHandler } from './license.handlers.js';

/**
 * Business license feature router (spec section 40). One route at level
 * none, /check-fund-payment, for the validators: the question a validator
 * asks before it takes a payment to the fund. It is unsigned, like
 * /get-anos-account. One at level setup, /check-business-license, for a
 * business pod: its license as the wallet's License page shows it.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const licenseRouter = Router();

licenseRouter.post('/check-fund-payment', checkFundPaymentHandler);
licenseRouter.post('/check-business-license', requireSetup, checkBusinessLicenseHandler);
