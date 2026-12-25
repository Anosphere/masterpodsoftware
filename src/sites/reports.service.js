import { removeLikePoints } from '../anoscore/anoscore.queries.js';
import { findBusinessPod, lockBusinessPod, restartAnoCheck } from '../business/business-pods.queries.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { closeRoom, endLiveStreamOfPost } from '../live/live.ends.js';
import { notify } from '../notifications/notifications.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { removePost } from './posts.queries.js';
import { closeReport, countOpenReports, insertReport, listOpenReports, lockOpenReport } from './reports.queries.js';
import { BAD_SHAPE, hasSite, isSiteText } from './sites.service.js';

/**
 * The reports about a business, and a moderator's take-down of a post
 * (spec section 41). A person who has something to say against a business
 * presses Report business on its site and writes what is wrong. The report
 * goes to the moderators, who find it on their page "Business pods", next
 * to the business pods that ask to be approved. A moderator writes to the
 * reporter, or to the person behind the business, in an ordinary chat;
 * nothing is built here for that talk. One moderator closes a report, as
 * upheld or as dismissed. An upheld report starts the business's three
 * months again: a business that was "anoChecked" is "pending anoCheck"
 * once more. A moderator can also take a single post down, here, and a
 * single comment, by a route of feedback.service.js. No route closes a
 * whole site or takes an approval away.
 *
 * Each function runs its route's checks in the spec's order and returns
 * ok(status, body) or refuse(status, reason).
 */

/** A report's words are 1 to this many characters. */
const WORDS_MAX_CHARS = 2000;

/** The two ways a moderator closes a report. */
const OUTCOMES = ['upheld', 'dismissed'];

/** One answer of /list-business-reports holds at most this many reports, the oldest: a moderator's wallet asks for the list every 15 seconds. */
const REPORTS_LIMIT = 50;

/**
 * POST /report-business (setup). Body { anopodId, words }: the business
 * pod, and what is wrong in the caller's own words, 1 to 2000 characters.
 * The business needs a site: the button stands there. One caller has one
 * open report about one business at a time. Nobody is notified: the
 * moderators' pages find the report at their next read of the list.
 */
export async function report(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string' || typeof body.words !== 'string') return refuse(400, BAD_SHAPE);
  const businessId = decodeId(body.anopodId);
  if (businessId === null) return refuse(400, 'invalid anopodId');
  if (!(await hasSite(businessId))) return refuse(404, 'site not found');
  if (businessId.equals(anopod.anopodId)) return refuse(400, 'your own business');
  const words = body.words.trim();
  if (words === '' || !isSiteText(words, WORDS_MAX_CHARS)) return refuse(400, 'invalid words');

  const reportId = randomId();
  try {
    await withTransaction((client) => insertReport(client, { reportId, anopodId: businessId, reporterId: anopod.anopodId, words }));
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'report already open');
    throw err;
  }
  return ok(201, { reportId: toHex(reportId) });
}

/**
 * POST /list-business-reports (moderator). Body { }. The open reports
 * that the caller is handed, the oldest first, at most 50, and `open`,
 * how many there are in all. A report about a business that the caller is
 * the person behind is not among them: no business is told who sent a
 * report about it.
 */
export async function listReports(anopod) {
  const [reports, open] = await Promise.all([listOpenReports(anopod.anopodId, REPORTS_LIMIT), countOpenReports(anopod.anopodId)]);
  return ok(200, { reports, open });
}

/**
 * POST /close-business-report (moderator). Body { reportId, outcome }, the
 * outcome upheld or dismissed. With the report's row locked: 404 when no
 * such report is open (another moderator closed it); 403 your own report
 * when the caller sent it, or a business pod that the caller is the person
 * behind did; 403 your own business when the caller is the reported
 * business or the person behind it. Then the report is closed and its
 * sender is notified of the outcome. An upheld report also starts the
 * business's three months again, and the business is notified of that.
 * One moderator is enough, as for a decline.
 */
export async function close(anopod, body) {
  if (!isObject(body) || typeof body.reportId !== 'string' || typeof body.outcome !== 'string') return refuse(400, BAD_SHAPE);
  const reportId = decodeId(body.reportId);
  if (reportId === null) return refuse(400, 'invalid reportId');
  const { outcome } = body;
  if (!OUTCOMES.includes(outcome)) return refuse(400, 'invalid outcome');

  return withTransaction(async (client) => {
    const found = await lockOpenReport(client, reportId);
    if (found === null) return refuse(404, 'report not found');
    const isOf = (row) => row !== null && row.personAnopodId !== null && row.personAnopodId.equals(anopod.anopodId);
    if (found.reporterId.equals(anopod.anopodId) || isOf(await findBusinessPod(found.reporterId, client))) {
      return refuse(403, 'your own report');
    }
    if (found.anopodId.equals(anopod.anopodId) || isOf(await lockBusinessPod(client, found.anopodId))) {
      return refuse(403, 'your own business');
    }

    await closeReport(client, reportId, outcome, anopod.anopodId);
    if (outcome === 'upheld') {
      await restartAnoCheck(client, found.anopodId);
      await notify(client, found.anopodId, 'anoCheckRestarted', found.anopodId);
    }
    await notify(client, found.reporterId, outcome === 'upheld' ? 'businessReportUpheld' : 'businessReportDismissed', found.anopodId);
    return ok(200, { reportId: toHex(reportId), outcome });
  });
}

/**
 * POST /take-down-site-post (moderator). Body { postId }. The post is
 * removed: from then on no route hands it, its pictures or its video
 * out, but for the owner's own list, which shows it marked as taken
 * down. The rows of its pictures and of its video stay in their tables. The business
 * is notified. 404 when no such post stands, and since spec section 43
 * for a post of a personal site too: no moderator takes one down. When
 * the post is the post of a running live stream, the live stream ends
 * with it: its end is written in the same transaction, and then LiveKit
 * is asked to close the room (src/live/live.ends.js). The business can
 * go live again at once, as it can post again. The points of the
 * anoScore that the post's likes earned the business are deleted as the
 * transaction's last statement (src/anoscore/anoscore.queries.js).
 */
export async function takeDown(anopod, body) {
  if (!isObject(body) || typeof body.postId !== 'string') return refuse(400, BAD_SHAPE);
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');

  let endedLiveStream = null;
  const result = await withTransaction(async (client) => {
    const siteId = await removePost(client, postId, anopod.anopodId);
    if (siteId === null) return refuse(404, 'post not found');
    endedLiveStream = await endLiveStreamOfPost(client, postId, 'post taken down');
    await notify(client, siteId, 'sitePostTakenDown', postId);
    await removeLikePoints(client, siteId, postId);
    return ok(200, { postId: toHex(postId), takenDown: true });
  });
  if (endedLiveStream !== null) await closeRoom(endedLiveStream);
  return result;
}
