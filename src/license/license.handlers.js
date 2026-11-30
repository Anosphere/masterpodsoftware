import { answer } from '../util/result.js';
import { checkBusinessLicense, checkFundPayment } from './license.service.js';

/**
 * Route handlers for the business license (spec section 40). HTTP in and
 * out only. /check-fund-payment has no caller: req.body is the plain JSON
 * body, as a validator sends it. On /check-business-license the caller is
 * req.anopod. The checking and the counting live in license.service.js.
 */

/** POST /check-fund-payment */
export async function checkFundPaymentHandler(req, res) {
  answer(res, await checkFundPayment(req.body));
}

/** POST /check-business-license */
export async function checkBusinessLicenseHandler(req, res) {
  answer(res, await checkBusinessLicense(req.anopod));
}
