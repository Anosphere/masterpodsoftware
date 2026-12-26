import { env } from '../config/env.js';
import { toHex } from '../util/ids.js';
import { answer, refuse } from '../util/result.js';
import { requireSession } from './require-session.js';

/**
 * The analytics page is for the anoPods that the setting
 * ANALYTICS_ANOPODS names, and for no other. Two places hold a pod
 * against that setting: the level "analytics" below, for the request
 * that answers the numbers, and /unlock, for a login that was made at
 * the analytics page (src/anopods/anopods.service.js). The setting is
 * the rule: no row of appointments says it, and the page's own code
 * names nobody.
 */

/** What both places answer, with 403, to a pod that is not one of ANALYTICS_ANOPODS. */
export const NOT_FOR_THIS_ANOPOD = 'not for this anopod';

/** True when the pod `anopodId` (a Buffer) is one of ANALYTICS_ANOPODS. With the setting not set, no pod is. */
export function isAnalyticsAnopod(anopodId) {
  return env.analytics.anopods.has(toHex(anopodId));
}

/** After requireSession: the caller is one of ANALYTICS_ANOPODS; else 403 not for this anopod. */
export function mustBeAnalyticsAnopod(req, res, next) {
  if (!isAnalyticsAnopod(req.anopod.anopodId)) {
    return answer(res, refuse(403, NOT_FOR_THIS_ANOPOD));
  }
  next();
}

/**
 * Level "analytics": a signed session request from one of the anoPods of
 * ANALYTICS_ANOPODS. An array, so a route lists it like one middleware:
 * router.post('/x', requireAnalytics, handler). The one route of
 * src/analytics/. The check does not look at where the request comes
 * from: a pod that is not one of them is refused also when it is logged
 * in at its own wallet and sends the request by hand, and one of them is
 * answered from its wallet's login too.
 */
export const requireAnalytics = [requireSession, mustBeAnalyticsAnopod];
