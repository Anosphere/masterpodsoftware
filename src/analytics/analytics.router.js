import { Router } from 'express';
import { requireAnalytics } from '../auth/require-analytics.js';
import { getActiveDailyUsers } from './analytics.handlers.js';

/**
 * The analytics' router: one route at level "analytics", with which the
 * analytics page asks for the numbers of active daily users
 * (analytics.service.js). The counting is no route: the session check
 * does it for every other signed request, and knows this route's path as
 * ACTIVE_DAILY_USERS_PATH (active-daily-users.js).
 *
 * Mounted at the root in app.js, so the path below is the full public
 * path. Paths are lowercase kebab-case.
 */
export const analyticsRouter = Router();

analyticsRouter.post('/get-active-daily-users', requireAnalytics, getActiveDailyUsers);
