import { answer } from '../util/result.js';
import { activeDailyUsers } from './analytics.service.js';

/**
 * Route handler of the analytics. HTTP in and out only: the level's
 * middleware has checked the caller, and the service answers.
 */

/** POST /get-active-daily-users */
export async function getActiveDailyUsers(req, res) {
  answer(res, await activeDailyUsers());
}
