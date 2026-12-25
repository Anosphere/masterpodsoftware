import { withTransaction } from '../db/transaction.js';
import { closedTo } from '../keepers/keepers.service.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { decodeBase64 } from '../util/images.js';
import { ok, refuse } from '../util/result.js';
import {
  changeCounts,
  countCommentsOfLastDay,
  deleteComment,
  deleteLike,
  findComment,
  findSharedFor,
  insertComment,
  insertLike,
  likes,
  lockWriter,
  notifyOfShare,
  peopleOf,
  raiseNumbers,
  readComments,
} from './anoshare.queries.js';

/**
 * anoShare: the likes and the comments of a shared keeper. Five routes,
 * for the keeper's owner and for the people in the circle that it is
 * shared with: a like and its taking back, the list of the comments, a
 * comment, and its delete.
 *
 * A like and a comment belong to one row of shared_keepers, which is one
 * keeper in one circle. So a keeper that is shared with two circles has
 * two lists of comments and two numbers of likes, and a pod is handed
 * the ones of a circle that it is in, and no other. The owner is handed
 * each.
 *
 * They are written as under a post of a personal site
 * (src/sites/feedback.service.js). A like is one for a pod and a row,
 * and it can be taken back; who likes a keeper is in the clear here and
 * is handed to nobody, a reader is told how many do and whether they
 * do. A comment is a text of up to COMMENT_MAX_CHARS characters, or a
 * sticker, which is its code as the whole text; this server does not
 * tell the two apart. It comes as ciphertext, `sealed`, which the
 * writer's wallet made with a key that it derives from the circle's
 * secret: the wallets of the owner and of the people in the circle
 * derive that key too, and this server stores the bytes and cannot read
 * them. A comment's writer and its time are in the clear. A comment has
 * no reply.
 *
 * A comment's writer can delete it, and the keeper's owner can delete
 * any comment under a keeper that they shared. Nobody is told of a
 * delete. The owner is notified of a comment that somebody else wrote,
 * with one notification for a shared keeper while that one is unread.
 *
 * An id is no secret: a pod that was taken out of a circle still knows
 * the ids of what it was handed. So no route here leans on the id. Each
 * reads the row as the caller reaches it at this moment (findSharedFor,
 * anoshare.queries.js).
 *
 * Each write raises the number of the owner and of every person in the
 * circle (raiseNumbers), so that a wallet which shows that keeper reads
 * its likes and comments again by itself.
 *
 * All five are for a personal anoPod with a finished setup, and are off
 * while keepers are. Each function runs its route's checks in their
 * order and returns ok(status, body) or refuse(status, reason).
 */

const SHARED_GONE = 'shared keeper not found';

/** A comment's text is at most this many characters. */
const COMMENT_MAX_CHARS = 1000;

/**
 * The text of a comment as it comes: iv (12) || ciphertext || tag (16),
 * made by the writer's wallet. An empty text is SEALED_EMPTY_BYTES long,
 * and a comment has a text. This server cannot count the text's
 * characters: it takes as many bytes as COMMENT_MAX_CHARS characters of
 * four bytes each come to, and the wallet keeps the count of characters.
 */
const SEALED_EMPTY_BYTES = 28;
const SEALED_MAX_BYTES = COMMENT_MAX_CHARS * 4 + SEALED_EMPTY_BYTES;

/** One pod writes at most this many comments under shared keepers in 24 hours: a high number that stops only a pod that comments without end, as on the sites. It is counted inside the comment's transaction, under the writer's lock. */
const COMMENTS_PER_DAY = 200;

/** Defaults and ceilings of a shared keeper's list of comments. */
const COMMENTS_DEFAULT_LIMIT = 20;
const COMMENTS_MAX_LIMIT = 50;

/** The row that a like or a comment names, as the caller reaches it: { row }, or { result } with the refusal. */
async function reachable(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return { result: closed };
  const sharedId = decodeId(body.sharedId);
  if (sharedId === null) return { result: refuse(400, 'invalid sharedId') };
  const row = await findSharedFor(sharedId, anopod.anopodId);
  return row === null ? { result: refuse(404, SHARED_GONE) } : { row };
}

/** The pods whose wallets show a shared keeper: its owner and the people in its circle, as Buffers, read on `client`. */
async function shownTo(client, circleId, ownerId) {
  return [ownerId, ...(await peopleOf(client, [circleId]))];
}

/**
 * POST /like-shared-keeper and POST /unlike-shared-keeper (setup). Body
 * { sharedId }. The caller likes the shared keeper from now on, or no
 * longer does. A caller who liked it already, or who did not, gets the
 * same answer. 200 { sharedId, liked, likes }: `likes` is how many like
 * it after that. Nobody is notified, and no route hands out who likes a
 * shared keeper. The refusals, in the order of the checks: those of
 * closedTo; 400 invalid sharedId; 404 shared keeper not found.
 */
async function setLike(anopod, body, liked) {
  const { row, result } = await reachable(anopod, body);
  if (result) return result;
  return withTransaction(async (client) => {
    // The row is held from here to the commit: the likes and the comments of one shared keeper come one after the other.
    const held = await changeCounts(client, row.sharedId, 0, 0);
    if (held === null) return refuse(404, SHARED_GONE);
    const changed = liked ? await insertLike(client, row.sharedId, anopod.anopodId) : await deleteLike(client, row.sharedId, anopod.anopodId);
    if (!changed) return ok(200, { sharedId: toHex(row.sharedId), liked, likes: held.likes });
    const counts = await changeCounts(client, row.sharedId, liked ? 1 : -1, 0);
    await raiseNumbers(client, await shownTo(client, held.circleId, held.ownerId));
    return ok(200, { sharedId: toHex(row.sharedId), liked, likes: counts.likes });
  });
}

/** POST /like-shared-keeper (setLike above). */
export function like(anopod, body) {
  return setLike(anopod, body, true);
}

/** POST /unlike-shared-keeper (setLike above). */
export function unlike(anopod, body) {
  return setLike(anopod, body, false);
}

/**
 * POST /list-shared-keeper-comments (setup). Body { sharedId, before,
 * limit }: the shared keeper, and optionally the running number of a
 * comment, for the comments older than it, and how many (20, at most
 * 50). 200 { comments, total, likes, liked }: the comments, the newest
 * first, each { commentId, seq, sealed, createdAt, from }, the text's
 * ciphertext as base64 and its writer's profile; how many comments stand
 * under the shared keeper; how many like it; and whether the caller
 * does. The two numbers and `liked` come with every answer, so that a
 * wallet which shows the keeper reads all of it again with one request.
 * The refusals, in the order of the checks: those of closedTo; 400
 * invalid sharedId; 404 shared keeper not found; 400 invalid before; 400
 * invalid limit.
 */
export async function listComments(anopod, body) {
  const { row, result } = await reachable(anopod, body);
  if (result) return result;
  const before = body.before ?? null;
  if (before !== null && !(Number.isSafeInteger(before) && before >= 1)) return refuse(400, 'invalid before');
  const limit = body.limit ?? COMMENTS_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > COMMENTS_MAX_LIMIT) return refuse(400, 'invalid limit');
  const [comments, liked] = await Promise.all([readComments(row.sharedId, before, limit), likes(row.sharedId, anopod.anopodId)]);
  return ok(200, { comments, total: row.comments, likes: row.likes, liked });
}

/**
 * POST /create-shared-keeper-comment (setup). Body { sharedId, sealed }:
 * the shared keeper, and the text's ciphertext as base64, which the
 * caller's wallet made with a key that it derives from the circle's
 * secret. 201 { commentId, seq, createdAt, comments }: the comment's id
 * and running number, when it was written, and how many comments then
 * stand under the shared keeper. The keeper's owner is notified of a
 * comment that somebody else wrote, with one notification for a shared
 * keeper while that one is unread. The refusals, in the order of the
 * checks: those of closedTo; 400 invalid sharedId; 404 shared keeper not
 * found; 400 invalid sealed; 400 empty comment; 429 too many comments
 * today.
 */
export async function createComment(anopod, body) {
  const { row, result } = await reachable(anopod, body);
  if (result) return result;
  const sealed = typeof body.sealed === 'string' ? decodeBase64(body.sealed, SEALED_MAX_BYTES) : null;
  if (sealed === null || sealed.length < SEALED_EMPTY_BYTES) return refuse(400, 'invalid sealed');
  if (sealed.length === SEALED_EMPTY_BYTES) return refuse(400, 'empty comment');
  const commentId = randomId();
  const writerId = anopod.anopodId;
  return withTransaction(async (client) => {
    await lockWriter(client, writerId);
    if ((await countCommentsOfLastDay(writerId, client)) >= COMMENTS_PER_DAY) return refuse(429, 'too many comments today');
    const counts = await changeCounts(client, row.sharedId, 0, 1);
    if (counts === null) return refuse(404, SHARED_GONE);
    if (!counts.ownerId.equals(writerId)) await notifyOfShare(client, counts.ownerId, 'anoshareCommented', row.sharedId, null, { once: true });
    const written = await insertComment(client, { commentId, sharedId: row.sharedId, anopodId: writerId, sealed });
    await raiseNumbers(client, await shownTo(client, counts.circleId, counts.ownerId));
    return ok(201, { commentId: toHex(commentId), seq: written.seq, createdAt: written.createdAt.toISOString(), comments: counts.comments });
  });
}

/**
 * POST /delete-shared-keeper-comment (setup). Body { commentId }: a
 * comment that the caller wrote, or any comment under a keeper that the
 * caller shared. Its row is deleted. Nobody is told. 200 { commentId,
 * deleted: true, comments }: how many comments then stand under the
 * shared keeper. The caller has to reach the shared keeper as for every
 * other route here: a writer who is no longer in the circle gets 404,
 * and the comment stays until the owner deletes it. The refusals, in
 * the order of the checks: those of closedTo; 400 invalid commentId; 404
 * comment not found; 403 not your comment.
 */
export async function removeComment(anopod, body) {
  const closed = closedTo(anopod);
  if (closed) return closed;
  const commentId = decodeId(body.commentId);
  if (commentId === null) return refuse(400, 'invalid commentId');
  const comment = await findComment(commentId);
  const row = comment === null ? null : await findSharedFor(comment.sharedId, anopod.anopodId);
  if (row === null) return refuse(404, 'comment not found');
  if (!row.ownerId.equals(anopod.anopodId) && !comment.writerId.equals(anopod.anopodId)) return refuse(403, 'not your comment');
  return withTransaction(async (client) => {
    const held = await changeCounts(client, row.sharedId, 0, 0);
    if (held === null || !(await deleteComment(client, commentId))) return refuse(404, 'comment not found');
    const counts = await changeCounts(client, row.sharedId, 0, -1);
    await raiseNumbers(client, await shownTo(client, held.circleId, held.ownerId));
    return ok(200, { commentId: toHex(commentId), deleted: true, comments: counts.comments });
  });
}
