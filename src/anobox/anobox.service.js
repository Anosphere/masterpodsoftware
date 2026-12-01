import { lockPod } from '../anos-accounts/anos-accounts.queries.js';
import { isUniqueViolation, withTransaction } from '../db/transaction.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import {
  countFolders,
  countNew,
  deleteFolderRows,
  deletePostRow,
  findHeldPost,
  hasFolder,
  insertFolder,
  listAnoBox,
  listFolderPosts,
  listFolders as readFolders,
  putPostRow,
  raiseSeen,
  seenSeqOf,
  updateFolderName,
} from './anobox.queries.js';

/**
 * The anoBox (spec section 42): where the posts of the sites a pod follows
 * arrive. A pod's anoBox holds the posts that a followed site wrote after
 * the pod began to follow it, the newest first, in the order they were
 * written and not sorted for anybody. The pod can move a post into a
 * folder of its own, move it back, and delete it from its anoBox. Nothing
 * here changes a post or a site: a post is stored once, in site_posts, and
 * one that its owner deleted or a moderator took down is gone from every
 * anoBox and every folder.
 *
 * The number on the wallet's menu is how many posts arrived since the pod
 * last opened its anoBox: /check-anopod-status counts the posts above the
 * pod's mark (countNewPosts), and /mark-anobox-seen raises the mark. A
 * move and a delete of a post above the mark raise it too (below), and
 * the number then counts the posts that are newer than that post.
 *
 * Every route here that writes, but the mark, locks the caller's own row
 * in anopods first: two requests of one pod about its posts and folders
 * come one after the other there. So a delete that was answered stays a
 * delete, and no post is left in a folder that is gone.
 *
 * One rule keeps the count of the new posts simple (countNew in
 * anobox.queries.js): no post above a pod's mark has a row of that pod in
 * anobox_posts. A move into a folder and a delete raise the mark to the
 * post's number before they write the post's first row. So every post up
 * to that number counts as seen from then on, on every site the pod
 * follows: a pod that does something with a post has had the anoBox in
 * front of it. A wallet sends its mark as soon as it has read the
 * anoBox, so there the raise changes something only when that mark
 * failed.
 *
 * Each function runs its route's checks in the spec's order and returns
 * ok(status, body) or refuse(status, reason).
 */

const BAD_SHAPE = 'bad request shape';

/** Defaults and ceilings of a list of posts, of the anoBox or of a folder. */
const POSTS_DEFAULT_LIMIT = 20;
const POSTS_MAX_LIMIT = 50;

/** The number of new posts is counted to this at the most: a wallet draws "99+" for it. */
const NEW_MAX = 100;

/** A folder's name is at most this many characters, and a pod has at most this many folders. */
const FOLDER_NAME_MAX_CHARS = 40;
const FOLDER_LIMIT = 50;

/** A whole number from `value` within [min, max], `fallback` when absent; undefined when invalid. */
function integerOption(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/**
 * A folder's name from what a pod typed: the text without the blanks at
 * its ends, when 1 to FOLDER_NAME_MAX_CHARS characters are left; null
 * otherwise. A blank at an end is what trim() takes off: a space, a tab,
 * a line end, a line or a paragraph separator. Refused too: a control
 * character or a line or paragraph separator in what is left, and a name
 * made of blanks and format characters alone, such as zero-width ones.
 * Other characters that show nothing are taken: the name is the pod's own and
 * is shown to nobody else. A text that is too long by any count is told
 * before its characters are counted: a character outside the basic plane
 * is one character and two units of the string's own length. (Half of
 * such a character never comes this far: a request that holds one has no
 * canonical form, so its signature is refused.)
 */
function folderName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (name.length > FOLDER_NAME_MAX_CHARS * 2) return null;
  const characters = Array.from(name).length;
  if (characters < 1 || characters > FOLDER_NAME_MAX_CHARS) return null;
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return null;
  return name.replace(/[\p{Cf}\p{Z}]/gu, '') === '' ? null : name;
}

/** How many new posts the anoBox of `anopod` holds, for /check-anopod-status: 0 for a pod that has not finished its setup, which follows no site. */
export async function countNewPosts(anopod) {
  return anopod.setupComplete ? countNew(anopod.anopodId, NEW_MAX) : 0;
}

/**
 * POST /list-anobox (setup). Body { folderId, before, limit }, all
 * optional. Without `folderId`: the posts of the caller's anoBox, the
 * newest first. With it: the posts the caller moved into that folder.
 * `before` is the running number of a post, for the posts older than it,
 * and `limit` how many (20, at most 50). `seenSeq` is the caller's mark as
 * it stands: a post with a higher number arrived since the caller last
 * opened the anoBox. `siteKeys` (spec section 43) is the caller's own
 * wrapped copy of the secret of each personal site among the posts, once
 * for a site: the caller's wallet opens those posts with it.
 */
export async function list(anopod, body) {
  if (!isObject(body) || (body.folderId !== undefined && body.folderId !== null && typeof body.folderId !== 'string')) {
    return refuse(400, BAD_SHAPE);
  }
  const inFolder = typeof body.folderId === 'string';
  const folderId = inFolder ? decodeId(body.folderId) : null;
  if (inFolder && folderId === null) return refuse(400, 'invalid folderId');
  const before = integerOption(body.before, null, 1, Number.MAX_SAFE_INTEGER);
  if (before === undefined) return refuse(400, 'invalid before');
  const limit = integerOption(body.limit, POSTS_DEFAULT_LIMIT, 1, POSTS_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  if (inFolder && !(await hasFolder(anopod.anopodId, folderId))) return refuse(404, 'folder not found');

  // The mark is read first: a post that is written between the two reads is in the list and above the mark, so it is drawn as new.
  const seenSeq = await seenSeqOf(anopod.anopodId);
  const { posts, siteKeys } = inFolder ? await listFolderPosts(anopod.anopodId, folderId, before, limit) : await listAnoBox(anopod.anopodId, before, limit);
  return ok(200, { posts, seenSeq, siteKeys });
}

/**
 * POST /mark-anobox-seen (setup). Body { upTo }, the running number of the
 * newest post the caller's page shows. The caller's mark is raised to it;
 * it is never lowered, and never set above the highest number a post has.
 * The answer is the mark as this request left it and the number of new
 * posts above the pod's mark as it stands a moment later, which is 0
 * unless a post arrived meanwhile.
 */
export async function markSeen(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  if (!Number.isSafeInteger(body.upTo) || body.upTo < 0) return refuse(400, 'invalid upTo');

  const seenSeq = await raiseSeen(anopod.anopodId, body.upTo);
  return ok(200, { seenSeq, anoBoxNew: await countNew(anopod.anopodId, NEW_MAX) });
}

/**
 * POST /move-anobox-post (setup). Body { postId, folderId }: a post that
 * the caller holds, in the anoBox or in a folder, and the folder it goes
 * into, or null for back to the anoBox. A post goes back only when it
 * stands in the caller's anoBox without its row: the caller follows its
 * site, and began to before the post was written. Otherwise the post
 * lives in its folder alone, and 409 post cannot go back keeps it there.
 * A post that goes from the anoBox into a folder gets its first row: the
 * caller's mark is raised to the post's number first.
 */
export async function movePost(anopod, body) {
  if (!isObject(body) || typeof body.postId !== 'string' || (body.folderId !== null && typeof body.folderId !== 'string')) {
    return refuse(400, BAD_SHAPE);
  }
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');
  const folderId = body.folderId === null ? null : decodeId(body.folderId);
  if (body.folderId !== null && folderId === null) return refuse(400, 'invalid folderId');

  return withTransaction(async (client) => {
    // The caller's row is locked first: a delete of the same post or of the same folder waits here, or is done already.
    await lockPod(client, anopod.anopodId);
    if (folderId !== null && !(await hasFolder(anopod.anopodId, folderId, client))) return refuse(404, 'folder not found');
    const held = await findHeldPost(anopod.anopodId, postId, client);
    if (held === null) return refuse(404, 'post not found');
    if (folderId !== null) {
      if (held.folderId === null) await raiseSeen(anopod.anopodId, held.seq, client);
      await putPostRow(client, anopod.anopodId, postId, folderId);
    } else if (held.folderId !== null) {
      if (!held.canGoBack) return refuse(409, 'post cannot go back');
      await deletePostRow(client, anopod.anopodId, postId);
    }
    return ok(200, { postId: toHex(postId), folderId: toHex(folderId) });
  });
}

/**
 * POST /delete-anobox-post (setup). Body { postId }: a post that the
 * caller holds, in the anoBox or in a folder. From then on it is in no
 * list of the caller's. The post itself stays on its site, and in the
 * anoBox of everybody else who follows that site. A post that is deleted
 * from the anoBox itself gets its first row: the caller's mark is raised
 * to the post's number first.
 */
export async function deletePost(anopod, body) {
  if (!isObject(body) || typeof body.postId !== 'string') return refuse(400, BAD_SHAPE);
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');

  return withTransaction(async (client) => {
    await lockPod(client, anopod.anopodId);
    const held = await findHeldPost(anopod.anopodId, postId, client);
    if (held === null) return refuse(404, 'post not found');
    if (held.folderId === null) await raiseSeen(anopod.anopodId, held.seq, client);
    await putPostRow(client, anopod.anopodId, postId, null);
    return ok(200, { postId: toHex(postId), deleted: true });
  });
}

/** POST /list-anobox-folders (setup). Body { }. The caller's folders, by their names, each with how many posts it holds, and how many of those cannot go back to the anoBox: a wallet says that number before a folder is deleted. */
export async function listFolders(anopod) {
  return ok(200, { folders: await readFolders(anopod.anopodId) });
}

/**
 * POST /create-anobox-folder (setup). Body { name }: 1 to 40 characters
 * once the blanks at its ends are taken off. With the caller's row
 * locked, the caller's folders are counted: at FOLDER_LIMIT or more
 * nothing is written. A name the caller has already, capital and small
 * letters alike, is refused.
 */
export async function createFolder(anopod, body) {
  if (!isObject(body) || typeof body.name !== 'string') return refuse(400, BAD_SHAPE);
  const name = folderName(body.name);
  if (name === null) return refuse(400, 'invalid name');

  const folderId = randomId();
  try {
    return await withTransaction(async (client) => {
      await lockPod(client, anopod.anopodId);
      if ((await countFolders(client, anopod.anopodId)) >= FOLDER_LIMIT) return refuse(403, 'folder limit reached');
      await insertFolder(client, { folderId, anopodId: anopod.anopodId, name });
      return ok(201, { folderId: toHex(folderId), name });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'folder name taken');
    throw err;
  }
}

/**
 * POST /rename-anobox-folder (setup). Body { folderId, name }: a folder of
 * the caller's and its new name, as for a new folder. With the caller's
 * row locked, as in every route here that writes a folder or a post's
 * place: two renames at the same moment that would swap two names come
 * one after the other, and each is told that its name is taken.
 */
export async function renameFolder(anopod, body) {
  if (!isObject(body) || typeof body.folderId !== 'string' || typeof body.name !== 'string') return refuse(400, BAD_SHAPE);
  const folderId = decodeId(body.folderId);
  if (folderId === null) return refuse(400, 'invalid folderId');
  const name = folderName(body.name);
  if (name === null) return refuse(400, 'invalid name');

  try {
    const renamed = await withTransaction(async (client) => {
      await lockPod(client, anopod.anopodId);
      return updateFolderName(client, anopod.anopodId, folderId, name);
    });
    if (!renamed) return refuse(404, 'folder not found');
    return ok(200, { folderId: toHex(folderId), name });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse(409, 'folder name taken');
    throw err;
  }
}

/**
 * POST /delete-anobox-folder (setup). Body { folderId }: a folder of the
 * caller's. The folder is deleted, and the posts in it have no row any
 * more: each is back in the caller's anoBox, when the caller follows its
 * site and began to before the post was written. A post that cannot go
 * back, the one that /move-anobox-post answers with 409, leaves with the
 * folder: it is in no list of the caller's any more.
 */
export async function deleteFolder(anopod, body) {
  if (!isObject(body) || typeof body.folderId !== 'string') return refuse(400, BAD_SHAPE);
  const folderId = decodeId(body.folderId);
  if (folderId === null) return refuse(400, 'invalid folderId');

  return withTransaction(async (client) => {
    await lockPod(client, anopod.anopodId);
    if (!(await hasFolder(anopod.anopodId, folderId, client))) return refuse(404, 'folder not found');
    await deleteFolderRows(client, anopod.anopodId, folderId);
    return ok(200, { folderId: toHex(folderId), deleted: true });
  });
}
