import { addPoints, removePoints } from '../anoscore/anoscore.queries.js';
import { withTransaction } from '../db/transaction.js';
import { notifyOnce } from '../notifications/notifications.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { decodeBase64 } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  changeCounts,
  countCommentsOfLastDay,
  countsOf,
  deleteCommentRows,
  deleteLike,
  findStandingComment,
  findStandingPostSite,
  insertComment,
  insertLike,
  lockCounts,
  lockStandingPost,
  lockWriter,
  markCommentRemoved,
  readComments,
} from './feedback.queries.js';
import { isFollower } from './personal.queries.js';
import { BAD_SHAPE, hasSite, integerOption, isSiteText, ownBusiness } from './sites.service.js';

/**
 * The likes and the comments of a site's posts (spec section 44). Whoever
 * is handed a post can like it and write a comment under it: every anoPod
 * with a finished setup for a post of a business site, and the site's
 * owner and its followers for a post of a personal site.
 *
 * A like is one for a pod and a post, and it can be taken back. A comment
 * is a text of up to COMMENT_MAX_CHARS characters, or a sticker, which is
 * its code as the whole text, as in a chat; this server does not tell the
 * two apart. A comment has no picture. On a business site the text comes
 * and is stored in the clear, as the post's. On a personal site it comes
 * as ciphertext, `sealed`, which the writer's wallet made under the
 * site's text key, as the owner's wallet makes a post's text: every
 * follower's wallet holds that key, and this server stores the bytes and
 * cannot read them.
 *
 * A comment's writer can delete it. The site's own pod can delete any
 * comment on its site and can answer one: a reply is a comment that names
 * the comment it answers, and nobody else writes one. The replies under
 * a comment go with it. A moderator can take a comment down on a business
 * site, as a post; on a personal site no moderator can.
 *
 * A post's id is no secret: a pod that unfollowed a personal site, or
 * that its owner took out, still knows the ids of the posts it was
 * handed. So no route here leans on the id. Each reads the post's site
 * and, for a personal site, asks whether the caller is its owner or
 * follows it at this moment (reachablePost).
 *
 * Each function runs its route's checks in the spec's order and returns
 * ok(status, body) or refuse(status, reason).
 */

/** A comment's text is at most this many characters. */
const COMMENT_MAX_CHARS = 1000;

/**
 * The text of a comment on a personal site's post as it comes: iv (12) ||
 * ciphertext || tag (16), made by the writer's wallet, as a post's text
 * is (posts.service.js). An empty text is SEALED_EMPTY_BYTES long, and a
 * comment has a text. This server cannot count the text's characters: it
 * takes as many bytes as COMMENT_MAX_CHARS characters of four bytes each
 * come to, and the wallet keeps the count of characters.
 */
const SEALED_EMPTY_BYTES = 28;
const SEALED_MAX_BYTES = COMMENT_MAX_CHARS * 4 + SEALED_EMPTY_BYTES;

/** One pod writes at most this many comments in 24 hours, over all sites: a high number that stops only a pod that comments without end. It is counted inside the comment's transaction, where one pod's comments come one after the other, so many requests at the same moment do not get past it. */
const COMMENTS_PER_DAY = 200;

/** Defaults and ceilings of a post's list of comments. */
const COMMENTS_DEFAULT_LIMIT = 20;
const COMMENTS_MAX_LIMIT = 50;

/**
 * True for a text in which a reader would see nothing: blanks, line ends
 * and format characters alone, such as zero-width ones. The rule that a
 * folder's name of the anoBox keeps (anobox.service.js).
 */
function isBlank(text) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Z}]/gu, '') === '';
}

/** Thrown inside the transaction of a comment when the post, or the comment it answers, turns out to be gone, so that what was written before is rolled back. */
const POST_GONE = new Error('post gone');
const COMMENT_GONE = new Error('comment gone');

/**
 * The post that a like or a comment names, as the caller reaches it:
 * { post }, which is { siteId, personal, own }, or { result } with the
 * refusal. `own` says that the post is on the caller's own site. 404
 * post not found when no such post stands, and for a post of a business
 * pod that has no site. 403 not a follower for a post of a personal site
 * whose owner the caller is not and which the caller does not follow:
 * the answer /list-site-posts gives such a caller.
 */
async function reachablePost(anopod, postId) {
  const post = await findStandingPostSite(postId);
  if (post === null) return { result: refuse(404, 'post not found') };
  const own = post.siteId.equals(anopod.anopodId);
  if (post.personal) {
    if (!own && !(await isFollower(post.siteId, anopod.anopodId))) return { result: refuse(403, 'not a follower') };
  } else if (!(await hasSite(post.siteId))) {
    return { result: refuse(404, 'post not found') };
  }
  return { post: { ...post, own } };
}

/**
 * POST /like-site-post and POST /unlike-site-post (setup). Body
 * { postId }. The caller likes the post from now on, or no longer does.
 * A caller who liked it already, or who did not, gets the same answer.
 * `likes` is how many like the post after it. Nobody is told, and no
 * route hands out who likes a post.
 *
 * A like that is written earns the pod whose site the post is on a
 * point of the anoScore, and a like that is taken back takes the point
 * with it (src/anoscore/anoscore.queries.js), each as the last statement
 * of the like's own transaction. A like on a post of the caller's own
 * site earns nothing.
 */
async function setLike(anopod, body, liked) {
  if (!isObject(body) || typeof body.postId !== 'string') return refuse(400, BAD_SHAPE);
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');
  const { post, result } = await reachablePost(anopod, postId);
  if (result) return result;

  const likes = await withTransaction(async (client) => {
    const changed = liked ? await insertLike(client, postId, anopod.anopodId) : await deleteLike(client, postId, anopod.anopodId);
    const count = changed ? (await changeCounts(client, postId, liked ? 1 : -1, 0)).likes : (await countsOf(postId, client)).likes;
    if (changed && !post.own) {
      if (liked) await addPoints(client, post.siteId, 'like', postId, anopod.anopodId);
      else await removePoints(client, post.siteId, 'like', postId, anopod.anopodId);
    }
    return count;
  });
  return ok(200, { postId: toHex(postId), liked, likes });
}

/** POST /like-site-post (setLike above). */
export async function like(anopod, body) {
  return setLike(anopod, body, true);
}

/** POST /unlike-site-post (setLike above). */
export async function unlike(anopod, body) {
  return setLike(anopod, body, false);
}

/**
 * POST /list-site-comments (setup). Body { postId, before, limit }: the
 * post, and optionally the running number of a comment, for the comments
 * older than it, and how many (20, at most 50). The comments that answer
 * none, the newest first, each followed by the replies under it, the
 * oldest first; a comment's replies all come with it. `total` is how
 * many comments stand under the post, replies among them.
 */
export async function listComments(anopod, body) {
  if (!isObject(body) || typeof body.postId !== 'string') return refuse(400, BAD_SHAPE);
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');
  const before = integerOption(body.before, null, 1, Number.MAX_SAFE_INTEGER);
  if (before === undefined) return refuse(400, 'invalid before');
  const limit = integerOption(body.limit, COMMENTS_DEFAULT_LIMIT, 1, COMMENTS_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const { result } = await reachablePost(anopod, postId);
  if (result) return result;

  const comments = await readComments(postId, before, limit);
  return ok(200, { comments, total: (await countsOf(postId)).comments });
}

/**
 * POST /create-site-comment (setup). Body { postId, body, replyTo } for a
 * post of a business site: the text, 1 to 1000 characters, in the clear.
 * For a post of a personal site `sealed`, the text's ciphertext as
 * base64, stands in the place of `body`. `replyTo`, optional, is the
 * comment that this one answers: only the site's own pod sends it, and
 * it names a comment of the same post that answers none itself. A
 * business pod whose license is not paid writes no comment on its own
 * site, as it writes no post there. One caller writes at most
 * COMMENTS_PER_DAY comments in 24 hours.
 *
 * The site's own pod is notified of a comment that somebody else wrote,
 * with one notification for a post while that one is unread
 * (notifyOnce), and a comment's writer is notified of an answer in the
 * same way, once for a site. On a personal site a writer who no longer
 * follows the site is not notified: that pod is handed nothing of the
 * site any more.
 */
export async function createComment(anopod, body) {
  if (
    !isObject(body) ||
    typeof body.postId !== 'string' ||
    (typeof body.body === 'string') === (typeof body.sealed === 'string') ||
    (body.replyTo !== undefined && body.replyTo !== null && typeof body.replyTo !== 'string')
  ) {
    return refuse(400, BAD_SHAPE);
  }
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');
  const replyTo = typeof body.replyTo === 'string' ? decodeId(body.replyTo) : null;
  if (typeof body.replyTo === 'string' && replyTo === null) return refuse(400, 'invalid replyTo');
  const { post, result } = await reachablePost(anopod, postId);
  if (result) return result;

  // The text, in the form of the site's kind: a personal site's comes as ciphertext, a business site's in the clear.
  let text;
  if (post.personal) {
    if (typeof body.sealed !== 'string') return refuse(400, BAD_SHAPE);
    const sealed = decodeBase64(body.sealed, SEALED_MAX_BYTES);
    if (sealed === null || sealed.length < SEALED_EMPTY_BYTES) return refuse(400, 'invalid sealed');
    if (sealed.length === SEALED_EMPTY_BYTES) return refuse(400, 'empty comment');
    text = { body: null, sealed };
  } else {
    if (typeof body.body !== 'string') return refuse(400, BAD_SHAPE);
    if (!isSiteText(body.body, COMMENT_MAX_CHARS)) return refuse(400, 'invalid body');
    if (isBlank(body.body)) return refuse(400, 'empty comment');
    text = { body: body.body, sealed: null };
  }

  // What only the site's own pod does, and what a business does only while its license is paid.
  if (replyTo !== null && !post.own) return refuse(403, 'not your site');
  if (post.own && !post.personal) {
    const { result: unpaid } = await ownBusiness(anopod, true);
    if (unpaid) return unpaid;
  }
  // Who is told of an answer: the answered comment's writer, unless the site
  // answers its own comment, and on a personal site only a writer who
  // still follows. It is read here, before the transaction: a read of
  // site_follows inside it would come before the notification's write,
  // and db/schema.sql locks notifications before site_follows.
  let toldOfAnswer = null;
  if (replyTo !== null) {
    const answered = await findStandingComment(replyTo);
    if (answered === null || !answered.postId.equals(postId) || answered.replyTo !== null) return refuse(404, 'comment not found');
    const follows = !post.personal || (await isFollower(post.siteId, answered.writerId));
    if (!answered.writerId.equals(anopod.anopodId) && follows) toldOfAnswer = answered.writerId;
  }

  // The write, in this order. The writer's lock, under which the caller's
  // comments come one after the other, and the day's count under it. The
  // post's row of the two numbers, which holds it until the commit: the
  // comments, the deletes and the take-downs of one post come one after
  // the other there. The notifications. Then the post is read once more
  // with its row locked, and the answered comment once more: an owner's
  // delete or a take-down that was committed since the reads above ends
  // the comment with nothing written. Last the comment's own row.
  // feedback.queries.js says why the notifications come before the post's
  // row and before the comment's.
  const commentId = randomId();
  try {
    return await withTransaction(async (client) => {
      await lockWriter(client, anopod.anopodId);
      if ((await countCommentsOfLastDay(anopod.anopodId, client)) >= COMMENTS_PER_DAY) return refuse(429, 'too many comments today');
      const counts = await changeCounts(client, postId, 0, 1);
      if (!post.own) await notifyOnce(client, post.siteId, 'sitePostCommented', postId);
      if (toldOfAnswer !== null) await notifyOnce(client, toldOfAnswer, 'siteCommentAnswered', post.siteId);
      if (!(await lockStandingPost(client, postId))) throw POST_GONE;
      if (replyTo !== null && (await findStandingComment(replyTo, client)) === null) throw COMMENT_GONE;
      const written = await insertComment(client, { commentId, postId, anopodId: anopod.anopodId, replyTo, ...text });
      return ok(201, { commentId: toHex(commentId), seq: written.seq, createdAt: written.createdAt.toISOString(), comments: counts.comments });
    });
  } catch (err) {
    if (err === POST_GONE) return refuse(404, 'post not found');
    if (err === COMMENT_GONE) return refuse(404, 'comment not found');
    throw err;
  }
}

/**
 * Takes the comment `commentId` of the post `postId` away, with the
 * replies under it, and returns how many comments then stand under the
 * post, or null when the comment no longer stood. On a personal site the
 * rows are deleted; on a business site they are marked, with `removedBy`
 * as the pod that did it. The post's row of the two numbers is locked
 * before the comment's rows are touched, as a comment's write takes it
 * before it locks its post and writes its row.
 */
async function takeAway(commentId, postId, personal, removedBy) {
  return withTransaction(async (client) => {
    await lockCounts(client, postId);
    const gone = personal ? await deleteCommentRows(client, commentId) : await markCommentRemoved(client, commentId, removedBy);
    return gone === 0 ? null : (await changeCounts(client, postId, 0, -gone)).comments;
  });
}

/**
 * POST /delete-site-comment (setup). Body { commentId }: a comment that
 * the caller wrote, or any comment on the caller's own site. The replies
 * under it go with it. Nobody is told. A business pod whose license is
 * not paid can still delete a comment on its site: it takes something
 * away and writes nothing new. On a personal site the caller has
 * to reach the post as for every other route here: a writer who no
 * longer follows the site gets 403 not a follower, and the comment stays
 * until the owner deletes it.
 */
export async function deleteComment(anopod, body) {
  if (!isObject(body) || typeof body.commentId !== 'string') return refuse(400, BAD_SHAPE);
  const commentId = decodeId(body.commentId);
  if (commentId === null) return refuse(400, 'invalid commentId');
  const comment = await findStandingComment(commentId);
  if (comment === null) return refuse(404, 'comment not found');
  const { post, result } = await reachablePost(anopod, comment.postId);
  if (result) return result.status === 404 ? refuse(404, 'comment not found') : result;
  if (!post.own && !comment.writerId.equals(anopod.anopodId)) return refuse(403, 'not your comment');

  const comments = await takeAway(commentId, comment.postId, post.personal, anopod.anopodId);
  if (comments === null) return refuse(404, 'comment not found');
  return ok(200, { commentId: toHex(commentId), deleted: true, comments });
}

/**
 * POST /take-down-site-comment (moderator). Body { commentId }: a
 * comment on a business site's post. It is removed, with the replies
 * under it: no route hands it out again, and its row stays, marked with
 * the moderator's pod. Nobody is told, as nobody is told of a delete.
 * 404 when no such comment stands, when its post does not, and for a
 * comment on a personal site's post: no moderator reads one or takes one
 * down.
 */
export async function takeDownComment(anopod, body) {
  if (!isObject(body) || typeof body.commentId !== 'string') return refuse(400, BAD_SHAPE);
  const commentId = decodeId(body.commentId);
  if (commentId === null) return refuse(400, 'invalid commentId');
  const comment = await findStandingComment(commentId);
  if (comment === null || comment.personal || (await findStandingPostSite(comment.postId)) === null) return refuse(404, 'comment not found');

  const comments = await takeAway(commentId, comment.postId, false, anopod.anopodId);
  if (comments === null) return refuse(404, 'comment not found');
  return ok(200, { commentId: toHex(commentId), takenDown: true, comments });
}
