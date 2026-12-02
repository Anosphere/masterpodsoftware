import { Router } from 'express';
import { requireModerator } from '../auth/require-moderator.js';
import { requireSession } from '../auth/require-session.js';
import {
  approveBusinessPod,
  declineBusinessPod,
  listBusinessVouchRequests,
  requestBusinessVouch,
} from './business.handlers.js';

/**
 * Business pods feature router (spec section 39).
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case. The request is level "session":
 * the business pod that asks is not vouched yet. The list, the approval
 * and the decline are level "moderator".
 */
export const businessRouter = Router();

businessRouter.post('/request-business-vouch', requireSession, requestBusinessVouch);
businessRouter.post('/list-business-vouch-requests', requireModerator, listBusinessVouchRequests);
businessRouter.post('/approve-business-pod', requireModerator, approveBusinessPod);
businessRouter.post('/decline-business-pod', requireModerator, declineBusinessPod);
