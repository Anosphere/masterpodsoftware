import { removeLikePoints } from '../anoscore/anoscore.queries.js';
import { lockBusinessPod } from '../business/business-pods.queries.js';
import { HYBRID_OVERHEAD_BYTES, encryptToHybrid } from '../crypto/hybrid.js';
import { withTransaction } from '../db/transaction.js';
import { closeRoom, endLiveStreamOfPost } from '../live/live.ends.js';
import { scanPicture, scannerIsOn } from '../pictures/scanner.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { decodeBase64, decodeImage, imageSize, pictureProblem } from '../util/images.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { deletePostVideo } from '../videos/videos.queries.js';
import { changeCounts, deletePostComments, findStandingPostSite } from './feedback.queries.js';
import { isFollower, lockPersonalSite } from './personal.queries.js';
import {
  countPostsOfLastDay,
  deletePostPictures,
  deletePostText,
  findPostPicture,
  findStandingPost,
  insertPost,
  listPosts,
  removePost,
  updatePostBody,
  updatePostSealed,
} from './posts.queries.js';
import { BAD_SHAPE, integerOption, isSiteText, ownBusiness, ownPersonalSite, siteKindOf } from './sites.service.js';

/**
 * The posts of a site (spec section 41). A post is text and up to four
 * pictures, written by the site's own business pod while its license is
 * paid. The text is stored as it came, in the clear. With the image
 * scanner on (spec section 38) each picture is first drawn again by the
 * redraw server and judged by the AI server, and the redrawn JPEG is what
 * is stored; one picture that is stopped refuses the whole post. A picture
 * is handed out by its address alone, with nothing signed, as a sticker's
 * is. Each function runs its route's checks in the spec's order and
 * returns ok(status, body) or refuse(status, reason).
 *
 * Since spec section 43 the same four routes serve the posts of a
 * personal site, for the personal anoPod that made it. Such a post
 * differs in three things. Its text comes as ciphertext, `sealed`, which
 * the owner's wallet made under a key of the site: this server stores it
 * and cannot read it. Its pictures go through the image scanner as a
 * business's do, and then this server encrypts each to the site's public
 * key and stores that; the plain picture is gone when the request ends.
 * And its posts are handed to the owner and to the site's followers
 * alone. A personal site needs no license.
 *
 * A post can have one video in the place of its pictures. Such a post
 * is not written here: the wallet sends the video's file and the post's
 * text to the routes of the videos, and the timer of the videos writes
 * the post when the video has been converted and checked
 * (src/videos/). The routes here list it, change its text and delete it
 * as they do any post.
 */

/** A post's text is at most this many characters. The post of a live stream keeps the same limit (src/live/live.service.js). */
export const BODY_MAX_CHARS = 5000;

/** A post has at most this many pictures. */
const POST_MAX_PICTURES = 4;

/** A post's picture is at most this many pixels wide and high and at most this many bytes. The wallet sends a picture with its longer side at 720 pixels. */
const PICTURE_MAX_SIDE = 720;
const PICTURE_MAX_BYTES = 600_000;

/**
 * A personal site's picture is stored encrypted to the site's key, and
 * that is HYBRID_OVERHEAD_BYTES heavier than the picture (spec section
 * 43). The stored bytes keep PICTURE_MAX_BYTES, which is the table's own
 * limit, so the picture itself may weigh this much: 598,372 bytes. The
 * heaviest picture that the redraw server can write for 720 by 720
 * pixels had 369,725.
 */
const PERSONAL_PICTURE_MAX_BYTES = PICTURE_MAX_BYTES - HYBRID_OVERHEAD_BYTES;

/**
 * The text of a personal site's post as it comes (spec section 43): iv
 * (12) || ciphertext || tag (16), made by the owner's wallet. An empty
 * text is SEALED_EMPTY_BYTES long. This server cannot count the text's
 * characters: it takes as many bytes as BODY_MAX_CHARS characters of four
 * bytes each come to, and the wallet keeps the count of characters.
 */
const SEALED_EMPTY_BYTES = 28;
const SEALED_MAX_BYTES = BODY_MAX_CHARS * 4 + SEALED_EMPTY_BYTES;

/**
 * What goes in front of the authenticated data of a personal site's
 * picture (spec section 43). The data is this label, the post's id and
 * the picture's number, one byte. A wallet builds the same bytes to open
 * the picture, so a picture that is handed out under another post's
 * address or another number does not open.
 */
const PICTURE_AAD_LABEL = Buffer.from('masterpod/site-picture/v1', 'utf8');

/** A site takes at most this many posts in 24 hours: a high number that stops only a pod that posts without end. The post of a live stream is one of them. */
export const POSTS_PER_DAY = 100;

/**
 * A post's next picture is sent to the image scanner only while the post
 * has been with the scanner for at most this long, in milliseconds. One
 * picture takes 20 seconds at the most there (5 for the redraw, 15 for the
 * check; src/pictures/scanner.js), and the doormen in front of this server
 * wait 30 seconds for its answer. So the last picture of a post starts in
 * the post's first 8 seconds, and the answer comes inside 28. A post whose
 * pictures are not through by then is refused as a whole.
 */
const SCAN_START_LIMIT_MS = 8_000;

/** Defaults and ceilings of a site's list of posts. */
const POSTS_DEFAULT_LIMIT = 20;
const POSTS_MAX_LIMIT = 50;

/** A post's id and a picture's number as they stand in a picture's address. */
const POST_ID_IN_ADDRESS = /^[0-9a-f]{64}$/;
const NUMBER_IN_ADDRESS = /^[1-4]$/;

/**
 * What the scanner refused, said for the picture's place in its post: the
 * picture's number goes into the words of a stop and of a picture that
 * could not be used. "picture check unavailable" names no picture.
 */
function numbered(refusal, number) {
  return refuse(
    refusal.status,
    refusal.reason.replace(/^picture stopped: /, `picture ${number} stopped: `).replace(/^invalid picture: /, `invalid picture ${number}: `),
  );
}

/**
 * The pictures of a new post as they came, each checked as a room's
 * picture is, with a post's limits: { pictures }, each what decodeImage
 * returns, or { result } with the refusal, which names the picture by its
 * number. `maxBytes` is the most that one picture may weigh.
 */
function decodePictures(sent, maxBytes) {
  const pictures = [];
  for (const [index, value] of sent.entries()) {
    const number = index + 1;
    const picture = decodeImage(value);
    if (picture.reason) return { result: refuse(400, `invalid picture ${number}: ${picture.reason}`) };
    if (picture.bytes.length > maxBytes) return { result: refuse(400, `invalid picture ${number}: image must be at most ${maxBytes} bytes`) };
    const problem = pictureProblem(picture, PICTURE_MAX_SIDE);
    if (problem) return { result: refuse(400, `invalid picture ${number}: ${problem}`) };
    pictures.push(picture);
  }
  return { pictures };
}

/**
 * The pictures that are stored for a new post: { stored }, or { result }
 * with the refusal. With the image scanner on (spec section 38) every
 * picture is drawn again and judged, and the redrawn JPEG is stored. The
 * pictures go one after the other, in their order, so one post holds one
 * place at the redraw server and one at the AI server at a time, however
 * many pictures it has: the AI server judges one picture at a time and
 * lets six more wait. The first picture that is refused ends the post,
 * and the pictures after it are not sent. Neither is a picture whose turn
 * comes after SCAN_START_LIMIT_MS: the two servers are slow then, and the
 * post is refused as one whose check gave no answer. With the scanner off
 * the pictures are stored as they came. For a post of a personal site
 * (spec section 43) what is stored is each of these pictures encrypted to
 * the site's key (createPersonal below).
 */
async function scanPictures(pictures, maxBytes) {
  if (!scannerIsOn() || pictures.length === 0) return { stored: pictures };
  const stored = [];
  const startedAt = Date.now();
  for (const [index, picture] of pictures.entries()) {
    if (Date.now() - startedAt > SCAN_START_LIMIT_MS) {
      console.log(`sites: a post's pictures were not checked in time: picture ${index + 1} of ${pictures.length} was not sent`);
      return { result: refuse(503, 'picture check unavailable') };
    }
    const scanned = await scanPicture(picture, PICTURE_MAX_SIDE, maxBytes);
    if (scanned.refusal) return { result: numbered(scanned.refusal, index + 1) };
    stored.push(scanned.picture);
  }
  return { stored };
}

/**
 * POST /list-site-posts (setup). Body { anopodId, before, limit }: the
 * site, and optionally the number of a post, for the posts older than it,
 * and how many (20, at most 50). The posts, the newest first. The site's
 * own pod is also shown the posts that a moderator took down. A personal
 * site's posts (spec section 43) are handed to its owner and to its
 * followers alone, each with `sealed`, its text's ciphertext. Since spec
 * section 44 each post comes with `likes`, `comments` and `liked`.
 */
export async function list(anopod, body) {
  if (!isObject(body) || typeof body.anopodId !== 'string') return refuse(400, BAD_SHAPE);
  const siteId = decodeId(body.anopodId);
  if (siteId === null) return refuse(400, 'invalid anopodId');
  const before = integerOption(body.before, null, 1, Number.MAX_SAFE_INTEGER);
  if (before === undefined) return refuse(400, 'invalid before');
  const limit = integerOption(body.limit, POSTS_DEFAULT_LIMIT, 1, POSTS_MAX_LIMIT);
  if (limit === undefined) return refuse(400, 'invalid limit');
  const kind = await siteKindOf(siteId);
  if (kind === null) return refuse(404, 'site not found');
  const own = siteId.equals(anopod.anopodId);
  if (kind === 'personal' && !own && !(await isFollower(siteId, anopod.anopodId))) return refuse(403, 'not a follower');

  return ok(200, { posts: await listPosts(siteId, before, limit, own, anopod.anopodId) });
}

/**
 * POST /create-site-post (setup). For a business pod: body { body,
 * pictures }: the text, 0 to 5000 characters, and 0 to 4 pictures, each
 * { contentType, image }. Only a business pod whose license is paid. A
 * post has a text or a picture. Every picture is checked as a room's
 * picture is, with limits of its own, and with the image scanner on it is
 * drawn again and judged, one picture after the other; the redrawn JPEGs
 * are stored. For a personal anoPod the route writes a post on its
 * personal site (createPersonal below).
 */
export async function create(anopod, body) {
  if (!anopod.business) return createPersonal(anopod, body);
  if (!isObject(body) || typeof body.body !== 'string' || (body.pictures !== undefined && body.pictures !== null && !Array.isArray(body.pictures))) {
    return refuse(400, BAD_SHAPE);
  }
  const { result } = await ownBusiness(anopod, true);
  if (result) return result;
  if (!isSiteText(body.body, BODY_MAX_CHARS)) return refuse(400, 'invalid body');
  const sent = body.pictures ?? [];
  if (sent.length > POST_MAX_PICTURES) return refuse(400, `a post has at most ${POST_MAX_PICTURES} pictures`);
  if (body.body.trim() === '' && sent.length === 0) return refuse(400, 'empty post');
  const decoded = decodePictures(sent, PICTURE_MAX_BYTES);
  if (decoded.result) return decoded.result;
  if ((await countPostsOfLastDay(anopod.anopodId)) >= POSTS_PER_DAY) return refuse(429, 'too many posts today');

  // The image scanner, when it is on (scanPictures above).
  const scanned = await scanPictures(decoded.pictures, PICTURE_MAX_BYTES);
  if (scanned.result) return scanned.result;

  // The write. The scan can take its seconds, so the license and the
  // day's count are read once more here, with the pod's row locked: two
  // posts of one site come one after the other at this lock, and the
  // hundred holds for posts that are sent at the same moment too. Since
  // spec section 42 the anoBox leans on it as well: the lock is taken
  // before the post takes its running number and is held until the
  // commit, and that is what makes a follow's from_seq exact.
  const postId = randomId();
  return withTransaction(async (client) => {
    const row = await lockBusinessPod(client, anopod.anopodId);
    if (row === null) return refuse(403, 'not a business pod');
    if (!row.active) return refuse(403, 'license not paid');
    if ((await countPostsOfLastDay(anopod.anopodId, client)) >= POSTS_PER_DAY) return refuse(429, 'too many posts today');
    const written = await insertPost(client, {
      postId,
      anopodId: anopod.anopodId,
      body: body.body,
      pictures: scanned.stored.map((picture) => ({ ...picture, ...imageSize(picture.contentType, picture.bytes) })),
    });
    return ok(201, { postId: toHex(postId), seq: written.seq, createdAt: written.createdAt.toISOString() });
  });
}

/**
 * /create-site-post for a personal anoPod (spec section 43). Body
 * { sealed, pictures }: the text's ciphertext as base64, which the
 * owner's wallet made, and 0 to 4 pictures, each { contentType, image },
 * in the clear as a business's. Only a pod that has made its site. A post
 * has a text or a picture: a ciphertext of an empty text with no picture
 * is refused. The pictures are checked and scanned as a business's are.
 * Then each is encrypted to the site's public key, with the post's id and
 * the picture's number as authenticated data, and that is what is stored:
 * from here on only a wallet that holds the site's secret opens it. The
 * width and the height that a list hands out are the plain picture's.
 */
async function createPersonal(anopod, body) {
  if (!isObject(body) || typeof body.sealed !== 'string' || (body.pictures !== undefined && body.pictures !== null && !Array.isArray(body.pictures))) {
    return refuse(400, BAD_SHAPE);
  }
  const { site, result } = await ownPersonalSite(anopod);
  if (result) return result;
  const sealed = decodeSealed(body.sealed);
  if (sealed === null) return refuse(400, 'invalid sealed');
  const sent = body.pictures ?? [];
  if (sent.length > POST_MAX_PICTURES) return refuse(400, `a post has at most ${POST_MAX_PICTURES} pictures`);
  if (sealed.length === SEALED_EMPTY_BYTES && sent.length === 0) return refuse(400, 'empty post');
  const decoded = decodePictures(sent, PERSONAL_PICTURE_MAX_BYTES);
  if (decoded.result) return decoded.result;
  if ((await countPostsOfLastDay(anopod.anopodId)) >= POSTS_PER_DAY) return refuse(429, 'too many posts today');

  const scanned = await scanPictures(decoded.pictures, PERSONAL_PICTURE_MAX_BYTES);
  if (scanned.result) return scanned.result;

  // The lock of each picture. The post's id is made first: it is part of
  // what each picture is locked with.
  const postId = randomId();
  const recipient = { x25519: site.keyX25519, mlkem: site.keyMlkem };
  const pictures = scanned.stored.map((picture, index) => ({
    contentType: picture.contentType,
    bytes: encryptToHybrid(recipient, picture.bytes, Buffer.concat([PICTURE_AAD_LABEL, postId, Buffer.from([index + 1])])),
    ...imageSize(picture.contentType, picture.bytes),
  }));

  // The write, with the site's row locked, as a business's post is written
  // with the business pod's row locked: for the hundred of a day, and for
  // the follows' from_seq (spec section 42).
  return withTransaction(async (client) => {
    if ((await lockPersonalSite(client, anopod.anopodId)) === null) return refuse(403, 'no personal site');
    if ((await countPostsOfLastDay(anopod.anopodId, client)) >= POSTS_PER_DAY) return refuse(429, 'too many posts today');
    const written = await insertPost(client, { postId, anopodId: anopod.anopodId, body: '', sealed, pictures });
    return ok(201, { postId: toHex(postId), seq: written.seq, createdAt: written.createdAt.toISOString() });
  });
}

/** The ciphertext of a personal post's text from its base64: a Buffer of SEALED_EMPTY_BYTES to SEALED_MAX_BYTES bytes, or null. */
export function decodeSealed(value) {
  const sealed = decodeBase64(value, SEALED_MAX_BYTES);
  return sealed !== null && sealed.length >= SEALED_EMPTY_BYTES ? sealed : null;
}

/**
 * POST /edit-site-post (setup). For a business pod: body { postId, body }:
 * a new text for a post of the caller's own site. Only a business pod
 * whose license is paid, and only a post that stands. The pictures stay
 * as they are; a post with no picture keeps a text, unless it is the
 * post of a live stream, which can have neither, or has a video. For a
 * personal anoPod
 * the body is { postId, sealed }, the new text's ciphertext (spec section
 * 43): the same, with no license asked.
 */
export async function edit(anopod, body) {
  if (!anopod.business) return editPersonal(anopod, body);
  if (!isObject(body) || typeof body.postId !== 'string' || typeof body.body !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = await ownBusiness(anopod, true);
  if (result) return result;
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');
  if (!isSiteText(body.body, BODY_MAX_CHARS)) return refuse(400, 'invalid body');
  const post = await findStandingPost(postId, anopod.anopodId);
  if (post === null) return refuse(404, 'post not found');
  if (body.body.trim() === '' && post.pictures === 0 && !post.live && !post.video) return refuse(400, 'empty post');

  const editedAt = await withTransaction((client) => updatePostBody(client, postId, anopod.anopodId, body.body));
  if (editedAt === null) return refuse(404, 'post not found');
  return ok(200, { postId: toHex(postId), editedAt: editedAt.toISOString() });
}

/** /edit-site-post for a personal anoPod (spec section 43): body { postId, sealed }. */
async function editPersonal(anopod, body) {
  if (!isObject(body) || typeof body.postId !== 'string' || typeof body.sealed !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = await ownPersonalSite(anopod);
  if (result) return result;
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');
  const sealed = decodeSealed(body.sealed);
  if (sealed === null) return refuse(400, 'invalid sealed');
  const post = await findStandingPost(postId, anopod.anopodId);
  if (post === null) return refuse(404, 'post not found');
  if (sealed.length === SEALED_EMPTY_BYTES && post.pictures === 0 && !post.live && !post.video) return refuse(400, 'empty post');

  const editedAt = await withTransaction((client) => updatePostSealed(client, postId, anopod.anopodId, sealed));
  if (editedAt === null) return refuse(404, 'post not found');
  return ok(200, { postId: toHex(postId), editedAt: editedAt.toISOString() });
}

/**
 * POST /delete-site-post (setup). Body { postId }: a post of the caller's
 * own site. From then on no route hands the post out, and its pictures
 * are deleted from the table in the same transaction, and so are the
 * rows of its video when it has one: the video's row, its pieces and the
 * plays of it that are under way. A business pod
 * whose license is not paid can still delete: it takes something away and
 * writes nothing new. For a post of a personal site (spec section 43) the
 * ciphertext of its text is deleted with the pictures, and since spec
 * section 44 so are the comments under it, which are ciphertext too. That
 * delete first reads whether the post is the caller's own and stands,
 * and then takes the post's row of site_post_counts, before it touches
 * the post's row, as a comment's write and a comment's delete do
 * (feedback.queries.js): so none of them is under way while the comments
 * go, and the post's number of comments ends at zero with its rows. It
 * takes the row with changeCounts and nothing added, which waits for a
 * row that a first like or comment is just writing and makes one where
 * there is none: a plain lock of the row would find nothing in both
 * cases, and the delete would then take the row last, where a comment
 * takes it first. The comments under a business site's post stay in
 * their table; no route hands out the comments of a post that does not
 * stand.
 *
 * When the post is the post of a running live stream, the live stream
 * ends with it: its end is written in the same transaction, after the
 * post is removed, and then LiveKit is asked to close the room
 * (src/live/live.ends.js).
 *
 * The points of the anoScore that the post's likes earned the caller are
 * deleted as the transaction's last statement
 * (src/anoscore/anoscore.queries.js). The likes' own rows stay.
 */
export async function remove(anopod, body) {
  if (!isObject(body) || typeof body.postId !== 'string') return refuse(400, BAD_SHAPE);
  const { result } = anopod.business ? await ownBusiness(anopod, false) : await ownPersonalSite(anopod);
  if (result) return result;
  const postId = decodeId(body.postId);
  if (postId === null) return refuse(400, 'invalid postId');

  let endedLiveStream = null;
  const siteId = await withTransaction(async (client) => {
    if (!anopod.business) {
      const post = await findStandingPostSite(postId, client);
      if (post === null || !post.siteId.equals(anopod.anopodId)) return null;
      await changeCounts(client, postId, 0, 0);
    }
    const removed = await removePost(client, postId, anopod.anopodId, anopod.anopodId);
    if (removed !== null) {
      await deletePostPictures(client, postId);
      await deletePostVideo(client, postId);
      if (!anopod.business) {
        await deletePostText(client, postId);
        await deletePostComments(client, postId);
      }
      endedLiveStream = await endLiveStreamOfPost(client, postId, 'post deleted');
      await removeLikePoints(client, removed, postId);
    }
    return removed;
  });
  if (siteId === null) return refuse(404, 'post not found');
  if (endedLiveStream !== null) await closeRoom(endedLiveStream);
  return ok(200, { postId: toHex(postId), deleted: true });
}

/**
 * GET /site-post-picture/:postId/:number (none). One picture of a post
 * that stands: { contentType, bytes, locked }. An id or a number that
 * cannot be one gets the same answer as a picture that is not there, and
 * the database is not asked. A picture of a personal site's post (spec
 * section 43) is handed out here too, to whoever has its address, as it
 * is stored: encrypted to the site's key (`locked`).
 */
export async function getPicture(postId, number) {
  if (!POST_ID_IN_ADDRESS.test(postId) || !NUMBER_IN_ADDRESS.test(number)) return refuse(404, 'no picture');
  const picture = await findPostPicture(Buffer.from(postId, 'hex'), Number(number));
  if (picture === null) return refuse(404, 'no picture');
  return ok(200, picture);
}
