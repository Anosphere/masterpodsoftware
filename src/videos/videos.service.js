import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isSharedWith } from '../anoshare/anoshare.queries.js';
import { findRoom, isMember } from '../chat/chat.queries.js';
import { env } from '../config/env.js';
import { decodeDigest, sha256 } from '../crypto/hash.js';
import { decodeBytes } from '../crypto/bytes.js';
import { VIDEO_KEY_BYTES, VIDEO_PIECE_BYTES, isVideoRecipient, keyCheck, openVideoPiece, piecesOf, storedPlaceOf } from '../crypto/video-pieces.js';
import { withTransaction } from '../db/transaction.js';
import { readRange } from '../keepers/keepers.buckets.js';
import { findKeeperOwner, lockAnopod } from '../keepers/keepers.queries.js';
import { isTag, isTakenAt, keepersAreOn } from '../keepers/keepers.service.js';
import { scannerIsOn } from '../pictures/scanner.js';
import { isFollower } from '../sites/personal.queries.js';
import { countPostsOfLastDay } from '../sites/posts.queries.js';
import { BODY_MAX_CHARS, POSTS_PER_DAY, decodeSealed } from '../sites/posts.service.js';
import { isSiteText, ownBusiness, ownPersonalSite } from '../sites/sites.service.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { addPart as passPartOn } from './videos.convert.js';
import {
  deleteChatVideo,
  deletePlay,
  endUnfinishedUploads,
  findUpload,
  findVideo,
  insertPlay,
  insertUpload,
  otherVideosOfLastDay,
  readPieces,
  readPlay,
  recordPart,
  recordPlace,
  videoKeepersOfLastDay,
} from './videos.queries.js';

/**
 * The videos: a video that a member keeps on their anoPod, a video
 * keeper, a video in a post of a site, and a video in a chat. The wallet
 * sends the phone's
 * file, which is the file that the phone hands the wallet's page for a
 * picked video, in parts. This server writes no part anywhere: it passes
 * each one on to the converting server (videos.convert.js), which holds
 * the file and converts it when it is whole. The timer of the videos
 * (videos.timer.js) carries an upload to its end with no request
 * waiting for it.
 *
 * For a video keeper the timer encrypts the converted video in pieces
 * to the pod's own key, writes it to the keepers' two buckets and writes
 * the keeper, whose three pictures are the video's still picture. The
 * still picture is taken one second into the video, or at the moment
 * that the member chose in the wallet before the upload: the start of
 * the upload names that moment, and this server names it to the
 * converting server with every part.
 *
 * For a post's video the timer has six pictures of the video checked
 * as the pictures of a post are (src/pictures/scanner.js), writes the
 * video's pieces into the database (video_pieces), and writes the post
 * itself, with the text that came with the start of the upload. A
 * business site's video is not encrypted. A personal site's video is
 * encrypted in pieces to a public key that the owner's wallet made for
 * that one video and sent with the start; the wallets of the owner and
 * of the site's followers work the pair's private half out from the
 * site's secret, which this server never has. A post has one video, or
 * pictures.
 *
 * For a chat's video, which a member sends into a chat with one person,
 * a group chat or a public room, the timer has six pictures of the video
 * checked in the same way, encrypts the video in pieces to a public key
 * that the sender's wallet made for that one video and sent with the
 * start, and writes the pieces into the database, with the video's row,
 * which names the chat. The wallets of the chat's members work the
 * pair's private half out from the room's key, which this server has
 * for no room but an event room. This server writes no chat message:
 * the sender's wallet sends
 * one, under the room's key, when the phone's file is whole, and that
 * message names the video's id to the wallets that can read it. This
 * server knows which chat a video was sent into and not which message
 * names it. The sender deletes the video with /delete-video.
 *
 * A video is played by the player that is built into the member's
 * browser, which sends no signature. So the wallet starts a play, which
 * this server checks: a video keeper is its pod's, and the people's in
 * a circle that its pod shares it with (src/anoshare/), a post's video
 * is for whoever may read the post, and a chat's video is for the
 * members of its chat. For an encrypted video the
 * wallet works the video's key out and hands it over for this one play.
 * The play's row holds the key, and the play's 32 random bytes are its
 * address at the wallet's server program: this server answers a request
 * that names them with a range of the video, which it reads from
 * Cloudflare or from video_pieces, and decrypts as it sends it when the
 * video is encrypted. The row is deleted when the wallet says that the
 * play is over, and by the timer five minutes after the play's last
 * request and thirty minutes after its start.
 *
 * No line of the log names a pod, an upload, a video, a play or a key.
 */

const OFF = 'videos are off';
const BUSINESS = 'not for a business pod';

/** What a route answers when the converting server's disk is full, and when it, a bucket or the database gave no answer that can be used. */
const BUSY = 'videos busy';
export const UNAVAILABLE = 'videos unavailable';

/** What a video can be for: a video keeper of the caller's own, the video of a post on the caller's own site, or a video that the caller sends into a chat. */
const PURPOSES = ['keeper', 'post', 'chat'];

/** How many pictures the converting server takes from a video: one, its still picture, for a video keeper, which the picture check does not look at; and six for a post's video and for a chat's, the still picture and five from moments picked at random, which are all checked. */
export const PICTURES_OF = Object.freeze({ keeper: 1, post: 6, chat: 6 });

/** How many tags a video keeper takes, as a photo keeper (keepers.service.js). */
const TAGS_MAX = 10;

/** The latest moment that a start can name for a video keeper's still picture, in thousandths of a second: the longest video's length and a second. The converting server refuses a video of that length or more as too long, so no video that it takes has a later moment. */
function stillMax() {
  return (env.videos.maxSeconds + 1) * 1000;
}

/**
 * How many pieces one answer to a player holds at the most. A player
 * asks for a range that is open at its end, or for everything to the
 * video's end, and is answered with the pieces that hold the range's
 * first bytes: it asks for what follows when it needs it. Answered with
 * everything, it takes far more than is watched, and this server would
 * decrypt a whole video for a member who watches its first seconds.
 */
const PIECES_AN_ANSWER = 2;

/** The time limits, in milliseconds: of one part's way to the converting server, and of one read of a play's pieces from Cloudflare. */
const PART_MS = 20_000;
const PLAY_READ_MS = 15_000;

/** The type of a converted video, which a player is told. */
const VIDEO_TYPE = 'video/mp4';

/** Thrown inside the transaction of a start to undo what the transaction did, and to answer `result`. */
class Undone extends Error {
  constructor(result) {
    super('undone');
    this.result = result;
  }
}

/** True when videos are on: the converting server's address is set. */
export function videosAreOn() {
  return env.videos.convertUrl !== null;
}

/** True when video keepers are on: videos are on, and so are keepers, whose two buckets a video keeper is written to. A post's video needs no bucket. */
function videoKeepersAreOn() {
  return videosAreOn() && keepersAreOn();
}

/** Two lines for the log at the start: whether videos are on, and why; and, while they are on, how many videos a pod sends into posts and chats and whether they are checked. */
export function whetherVideosAreOn() {
  if (env.videos.convertUrl === null) return ['videos: off (VIDEO_CONVERT_URL is not set)'];
  const posts = `videos in posts and chats: ${env.videos.othersPerDay} a pod in 24 hours; six pictures of each are ${scannerIsOn() ? 'checked before the video is saved' : 'NOT checked (the image scanner is off)'}`;
  if (!keepersAreOn()) return [`videos: on, no video keepers (keepers are off), a phone's file of ${env.videos.maxFileBytes} bytes at the most in parts of ${env.videos.partBytes}; the converting server at ${env.videos.convertUrl}`, posts];
  return [`videos: on, ${env.videos.keepersPerDay} video keepers a pod in 24 hours, a phone's file of ${env.videos.maxFileBytes} bytes at the most in parts of ${env.videos.partBytes}; the converting server at ${env.videos.convertUrl}`, posts];
}

/**
 * Runs one route's function and answers `503 videos unavailable` when it
 * throws, which is what a database that does not answer makes it do.
 * The log gets one line: PostgreSQL's code for the error, or for any
 * other error its name. Never the error's own words.
 */
export async function attempt(route, run) {
  try {
    return await run();
  } catch (err) {
    console.log(`videos: ${route} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return refuse(503, UNAVAILABLE);
  }
}

/**
 * What /list-keeper-tags hands the wallet about videos, so that the
 * page for an upload needs no request of its own: null while videos are
 * off, and the wallet then shows no way to pick a video. Otherwise
 * { perDay, left, nextAt, maxFileBytes, partBytes, maxSeconds }: how
 * many video keepers a pod saves in any 24 hours, how many this pod can
 * still start now, the moment at which it can start one more (null
 * while it can), the most bytes a phone's file may have, how many bytes
 * one part of an upload holds, and the longest video in seconds.
 */
export async function videoLimits(anopod) {
  if (!videoKeepersAreOn()) return null;
  const day = await videoKeepersOfLastDay(anopod.anopodId, env.videos.keepersPerDay);
  return {
    perDay: env.videos.keepersPerDay,
    left: Math.max(0, env.videos.keepersPerDay - day.saved),
    nextAt: day.nextAt === null ? null : day.nextAt.toISOString(),
    maxFileBytes: env.videos.maxFileBytes,
    partBytes: env.videos.partBytes,
    maxSeconds: env.videos.maxSeconds,
  };
}

/**
 * What /get-site hands the owner of a site about a post's video, so
 * that the site's page needs no request of its own: null while videos
 * are off, and the page then shows no way to add a video. Otherwise
 * { perDay, left, nextAt, maxFileBytes, partBytes, maxSeconds }, as
 * videoLimits says them: `perDay` is how many videos a pod sends into
 * posts and chats in any 24 hours, beside its video keepers.
 */
export async function postVideoLimits(anopodId) {
  if (!videosAreOn()) return null;
  const day = await otherVideosOfLastDay(anopodId, env.videos.othersPerDay);
  return {
    perDay: env.videos.othersPerDay,
    left: Math.max(0, env.videos.othersPerDay - day.saved),
    nextAt: day.nextAt === null ? null : day.nextAt.toISOString(),
    maxFileBytes: env.videos.maxFileBytes,
    partBytes: env.videos.partBytes,
    maxSeconds: env.videos.maxSeconds,
  };
}

/**
 * What /list-chat-rooms hands a wallet about a chat's video, with the
 * whole chat list: null while videos are off, and a chat's page then
 * shows no way to send a video. Otherwise { perDay, maxFileBytes,
 * maxSeconds }: how many videos a pod sends into posts and chats in any
 * 24 hours, the most bytes a phone's file may have, and the longest
 * video in seconds. They are settings of this server, the same for
 * every pod, so nothing is read from the database for them: whether a
 * pod has its videos of 24 hours is answered by the start of an upload.
 */
export function chatVideoSettings() {
  if (!videosAreOn()) return null;
  return { perDay: env.videos.othersPerDay, maxFileBytes: env.videos.maxFileBytes, maxSeconds: env.videos.maxSeconds };
}

/** Where an upload stands, as its routes hand it out. */
function standing(upload) {
  return { uploadId: toHex(upload.uploadId), state: upload.state, received: upload.receivedBytes, partBytes: env.videos.partBytes };
}

/**
 * What a video keeper's start brings, checked: { tags, takenAt,
 * takenKnown, stillMilliseconds }, or { result } with the refusal.
 * `stillMilliseconds` is null for a start that names no moment for the
 * still picture.
 */
function keeperStart(anopod, body) {
  if (!keepersAreOn()) return { result: refuse(503, OFF) };
  if (anopod.business) return { result: refuse(403, BUSINESS) };
  if (!isTakenAt(body.takenAt)) return { result: refuse(400, 'invalid takenAt') };
  if (typeof body.takenKnown !== 'boolean') return { result: refuse(400, 'invalid takenKnown') };
  const tags = body.tags;
  if (!Array.isArray(tags) || tags.length > TAGS_MAX || !tags.every(isTag) || new Set(tags).size !== tags.length) return { result: refuse(400, 'invalid tags') };
  const still = body.stillMilliseconds;
  if (still !== undefined && (!Number.isInteger(still) || still < 0 || still > stillMax())) return { result: refuse(400, 'invalid stillMilliseconds') };
  return { tags, takenAt: body.takenAt, takenKnown: body.takenKnown, stillMilliseconds: still ?? null };
}

/**
 * What the start of a post's video brings, checked: { body } for a
 * business pod, the post's text; { sealed, key } for a personal anoPod,
 * the ciphertext of the post's text and the public key that the video is
 * encrypted to; or { result } with the refusal. Who may post is asked as
 * /create-site-post asks it: a business pod whose license is paid, and a
 * personal anoPod that has made its site.
 */
async function postStart(anopod, body) {
  if (anopod.business) {
    const { result } = await ownBusiness(anopod, true);
    if (result) return { result };
    if (!isSiteText(body.body, BODY_MAX_CHARS)) return { result: refuse(400, 'invalid body') };
    return { body: body.body };
  }
  const { result } = await ownPersonalSite(anopod);
  if (result) return { result };
  const sealed = decodeSealed(body.sealed);
  if (sealed === null) return { result: refuse(400, 'invalid sealed') };
  const p256 = isObject(body.publicKey) ? decodeBytes(body.publicKey.p256, [33]) : null;
  const mlkem = isObject(body.publicKey) ? decodeBytes(body.publicKey.mlkem, [1568]) : null;
  if (p256 === null || mlkem === null || !isVideoRecipient({ p256, mlkem })) return { result: refuse(400, 'invalid publicKey') };
  return { sealed, key: { p256, mlkem } };
}

/** True for a room into which a video can be sent: a chat with one person or a group chat, which is a private room about no listing and no attestor case that is no help chat, and a public room. No video goes into a chat about a listing, an old marketplace room, a chat about a case or a help chat: those are the rooms in which no message is edited or deleted (src/chat/chat.service.js). */
function takesVideos(room) {
  return room !== null && (room.type === 'public' || (room.type === 'private' && room.listingId === null && room.caseId === null && room.helpRequestId === null));
}

/**
 * What the start of a chat's video brings, checked: { chatRoomId, key },
 * the chat that the video is sent into and the public key that the
 * video is encrypted to; or { result } with the refusal. The caller is
 * a member of that chat, and the chat is one that takes videos.
 */
async function chatStart(anopod, body) {
  const chatRoomId = decodeId(body.chatRoomId);
  if (chatRoomId === null) return { result: refuse(400, 'invalid chatRoomId') };
  if (!(await isMember(chatRoomId, anopod.anopodId))) return { result: refuse(403, 'not a member') };
  if (!takesVideos(await findRoom(chatRoomId))) return { result: refuse(403, 'no videos in this chat') };
  const p256 = isObject(body.publicKey) ? decodeBytes(body.publicKey.p256, [33]) : null;
  const mlkem = isObject(body.publicKey) ? decodeBytes(body.publicKey.mlkem, [1568]) : null;
  if (p256 === null || mlkem === null || !isVideoRecipient({ p256, mlkem })) return { result: refuse(400, 'invalid publicKey') };
  return { chatRoomId, key: { p256, mlkem } };
}

/**
 * POST /start-video-upload (setup). Body { uploadId, purpose, fileBytes }
 * and what the purpose asks for:
 *
 *   uploadId    32 random bytes that the wallet makes for this video. It
 *               is the video's id, and for a video keeper the keeper's
 *               id too
 *   purpose     `keeper`: a video keeper of the caller's own. `post`: the
 *               video of a post on the caller's own site. `chat`: a
 *               video that the caller sends into a chat
 *   fileBytes   how many bytes the phone's file has
 *
 * For a video keeper, { takenAt, takenKnown, tags } and, when the member
 * chose the moment of the still picture, { stillMilliseconds }:
 *
 *   takenAt     the day and time the video was filmed, YYYY-MM-DDTHH:MM:SS
 *               with no time zone; the phone's own day and time when the
 *               phone named none
 *   takenKnown  whether the phone named that day and time
 *   tags        the member's own tags for the keeper, 10 at the most,
 *               each of 1 to 40 characters and each once
 *   stillMilliseconds
 *               the moment of the still picture, in thousandths of a
 *               second from the video's start: a whole number from 0 to
 *               the longest video's length and a second. Left out when
 *               the member chose none: the still picture is then taken
 *               one second into the video. A start for a post's video
 *               or a chat's that names it is not refused for it, and
 *               the field is not read
 *
 * For a post's video the post's text comes with the start, because this
 * server writes the post by itself when the video has been converted
 * and checked. From a business pod, { body }: the text, 0 to 5000
 * characters. From a personal anoPod, { sealed, publicKey }: the text's
 * ciphertext as base64, as /create-site-post takes it, and
 * { p256, mlkem }, as hex, the public key that the video is encrypted
 * to: the P-256 half compressed, 33 bytes, and the ML-KEM-1024 half,
 * 1568 bytes, of a pair that the owner's wallet made for this one video.
 *
 * For a chat's video, { chatRoomId, publicKey }: the chat that the video
 * is sent into, which is a chat with one person, a group chat or a
 * public room that the caller is a member of; and { p256, mlkem }, as
 * hex, the public key that the video is encrypted to, of a pair that
 * the sender's wallet works out for this one video from the room's key.
 * No message comes with the start: this server writes none, and
 * the sender's wallet sends it when the file is whole.
 *
 * 201 { uploadId, state, received, partBytes } when the upload is
 * started: `state` is `uploading`, `received` 0, and `partBytes` how
 * many bytes each part holds, the last one what is left. The pod's
 * other uploads whose file is not whole are ended by it: a pod sends
 * one video at a time. 200 with the same four fields when this pod has
 * an upload with that id already, which is how a start that was sent a
 * second time is answered, and how a wallet learns where to go on. The
 * refusals, in the order of the checks:
 *
 *   503 videos are off           VIDEO_CONVERT_URL is not set; for a
 *                                video keeper also when keepers are off
 *   400 invalid uploadId, invalid purpose, invalid fileBytes
 *   403 not for a business pod   a video keeper from a business pod
 *   403 not a business pod, 403 license not paid, 403 no personal site
 *                                a post's video from a pod that cannot
 *                                post, as /create-site-post answers
 *   400 invalid chatRoomId       a chat's video that names no chat, or
 *                                one that is not there; it comes before
 *                                the two refusals of a chat below
 *   403 not a member             a chat's video from a pod that is not
 *                                in that chat
 *   403 no videos in this chat   the chat is about a listing or a case,
 *                                is a help chat or an old marketplace
 *                                room
 *   400 invalid <field>          a field of the purpose has a wrong shape
 *   413 video too large          the phone's file has more bytes than
 *                                VIDEO_MAX_FILE_BYTES
 *   409 video id taken           another pod has an upload with that id,
 *                                or a keeper or a saved video has it
 *   429 too many posts today     the site has its posts of 24 hours
 *   429 too many videos today    the pod has VIDEO_KEEPERS_PER_DAY video
 *                                keepers of the last 24 hours, or for a
 *                                post's video and a chat's
 *                                VIDEO_OTHERS_PER_DAY videos that it
 *                                sent into posts and chats, counting
 *                                the ones on their way and the ones
 *                                that it deleted when the file was
 *                                whole; with `nextAt`
 *
 * A start that is answered with one of the two 429s has ended nothing:
 * its transaction is undone, and the pod's unfinished upload goes on.
 */
export async function startUpload(anopod, body) {
  if (!videosAreOn()) return refuse(503, OFF);
  const uploadId = decodeId(body.uploadId);
  if (uploadId === null) return refuse(400, 'invalid uploadId');
  if (!PURPOSES.includes(body.purpose)) return refuse(400, 'invalid purpose');
  if (!Number.isSafeInteger(body.fileBytes) || body.fileBytes < 1) return refuse(400, 'invalid fileBytes');
  const keeper = body.purpose === 'keeper';
  const what = keeper ? keeperStart(anopod, body) : body.purpose === 'post' ? await postStart(anopod, body) : await chatStart(anopod, body);
  if (what.result) return what.result;
  if (body.fileBytes > env.videos.maxFileBytes) return refuse(413, 'video too large');
  const perDay = keeper ? env.videos.keepersPerDay : env.videos.othersPerDay;

  // The pod's row is held, so that two starts of one pod come one after the other: the day's count holds, and one upload is left.
  try {
    return await withTransaction(async (client) => {
      await lockAnopod(client, anopod.anopodId);
      const has = await findUpload(uploadId, client);
      if (has !== null) return has.anopodId.equals(anopod.anopodId) ? ok(200, standing(has)) : refuse(409, 'video id taken');
      // A video keeper has its video's id. A post's video keeps its id for as long as the post stands, and a chat's until its sender deletes it, also after the row of its upload is deleted.
      if ((await findKeeperOwner(uploadId, client)) !== null || (await findVideo(uploadId, {}, client)) !== null) return refuse(409, 'video id taken');
      await endUnfinishedUploads(client, anopod.anopodId);
      // The day's numbers are read with the unfinished uploads ended, which this start takes the place of. A start that is refused for one of them undoes the transaction, so that it has ended nothing.
      // A site takes its posts of a day and no more: a video that could not become a post is not sent. The timer asks again when it writes the post.
      if (body.purpose === 'post' && (await countPostsOfLastDay(anopod.anopodId, client)) >= POSTS_PER_DAY) throw new Undone(refuse(429, 'too many posts today'));
      const day = keeper ? await videoKeepersOfLastDay(anopod.anopodId, perDay, client) : await otherVideosOfLastDay(anopod.anopodId, perDay, client);
      if (day.saved >= perDay) throw new Undone({ ...refuse(429, 'too many videos today'), nextAt: day.nextAt.toISOString() });
      await insertUpload(client, { uploadId, anopodId: anopod.anopodId, purpose: body.purpose, fileBytes: body.fileBytes, ...what });
      return ok(201, { uploadId: toHex(uploadId), state: 'uploading', received: 0, partBytes: env.videos.partBytes });
    });
  } catch (err) {
    if (err instanceof Undone) return err.result;
    throw err;
  }
}

/**
 * POST /add-video-part (setup). One part of the phone's file. The
 * request is a form upload (src/auth/photo-upload.js): the signed
 * request in its part `request`, and the bytes in its part `part`. The
 * route's object is { uploadId, at, partBytes, partSha256 }: the upload,
 * the byte of the phone's file at which this part begins, and the part's
 * number of bytes and the SHA-256 of its bytes, which the part is held
 * against. Every part has VIDEO_PART_BYTES bytes and the last one what
 * is left of the file. `part` is the bytes of the part, or null for a
 * request that brought none.
 *
 * 200 { received, state }: how many bytes of the file have arrived, and
 * `uploading`, or `uploaded` when that is the whole file: the video is
 * converted then, and /get-video tells how it goes on. The refusals:
 *
 *   503 videos are off
 *   400 invalid <field>          a field has a wrong shape, or partBytes
 *                                is not the size this part has to have
 *   400 invalid part             no part, or not the one that the signed
 *                                request names
 *   404 upload not found         no upload of this pod has that id
 *   409 upload ended             the upload is not uploading any more;
 *                                with `state`
 *   409 wrong place              the upload does not stand at `at`; with
 *                                `received`, the byte at which the next
 *                                part has to begin. A part that arrived
 *                                and is sent again is answered so
 *   503 videos busy              the converting server's disk is full
 *   503 videos unavailable       the converting server or the database
 *                                gave no answer that can be used
 *
 * A part that is larger than VIDEO_PART_BYTES is answered 413 before the
 * route.
 */
export async function addPart(anopod, body, part) {
  if (!videosAreOn()) return refuse(503, OFF);
  const uploadId = decodeId(body.uploadId);
  if (uploadId === null) return refuse(400, 'invalid uploadId');
  if (!Number.isSafeInteger(body.at) || body.at < 0) return refuse(400, 'invalid at');
  if (!Number.isInteger(body.partBytes) || body.partBytes < 1 || body.partBytes > env.videos.partBytes) return refuse(400, 'invalid partBytes');
  const digest = decodeDigest(body.partSha256);
  if (digest === null) return refuse(400, 'invalid partSha256');
  if (part === null || part === undefined || part.length !== body.partBytes || !sha256(part).equals(digest)) return refuse(400, 'invalid part');

  const upload = await findUpload(uploadId);
  if (upload === null || !upload.anopodId.equals(anopod.anopodId)) return refuse(404, 'upload not found');
  if (upload.state !== 'uploading') return { ...refuse(409, 'upload ended'), state: upload.state };
  const wrongPlace = (received) => ({ ...refuse(409, 'wrong place'), received });
  if (body.at !== upload.receivedBytes) return wrongPlace(upload.receivedBytes);
  if (body.partBytes !== Math.min(env.videos.partBytes, upload.fileBytes - body.at)) return refuse(400, 'invalid partBytes');

  // The converting server is told with every part how many pictures it takes from the video: one for a video keeper, six for a post's video and for a chat's. And it is told the moment of the still picture, for a video keeper whose member chose one.
  const passed = await passPartOn(toHex(uploadId), body.at, upload.fileBytes, PICTURES_OF[upload.purpose], upload.stillMilliseconds, part, PART_MS);
  if (passed.full) return refuse(503, BUSY);
  if (passed.failed) return refuse(503, UNAVAILABLE);
  if (passed.place !== undefined) {
    // The converting server stands elsewhere: it has a part whose row was not written here. Its word holds.
    await recordPlace(uploadId, passed.place);
    return wrongPlace(passed.place);
  }
  const state = await recordPart(uploadId, body.at, passed.received);
  if (state === null) {
    // Another request wrote this part's row first, or the upload ended meanwhile.
    const now = await findUpload(uploadId);
    if (now === null) return refuse(404, 'upload not found');
    return now.state === 'uploading' || now.state === 'uploaded' ? ok(200, { received: now.receivedBytes, state: now.state }) : { ...refuse(409, 'upload ended'), state: now.state };
  }
  return ok(200, { received: passed.received, state });
}

/**
 * Whether the pod `anopod` is handed the saved video `video` (what
 * findVideo returns): a video keeper is its own pod's, and it is handed
 * to a pod that is in a circle which its own pod shares the keeper with,
 * at this moment (isSharedWith, src/anoshare/anoshare.queries.js): a pod
 * that was taken out of the circle is not handed it, and neither is one
 * that holds the video's key from the time when it was in it. A post's
 * video is for whoever is handed the post: the site's own pod; for a
 * business site every pod with a finished setup, which every caller of
 * these routes has; for a personal site the site's followers. And only
 * while the post stands: a video whose post a moderator took down is
 * handed to nobody, its owner included. A chat's video is for the pods
 * that are members of its chat at this moment: a pod that has left the
 * chat is not handed it, its sender included, and neither is a pod that
 * holds the room's key from the time when it was a member.
 */
async function isHandedVideo(anopod, video) {
  if (video.chatRoomId !== null) return isMember(video.chatRoomId, anopod.anopodId);
  if (video.postId === null) return video.anopodId.equals(anopod.anopodId) || isSharedWith(video.keeperId, anopod.anopodId);
  if (!video.stands) return false;
  if (!video.personal || video.siteId.equals(anopod.anopodId)) return true;
  return isFollower(video.siteId, anopod.anopodId);
}

/**
 * POST /get-video (setup). Body { videoId }: a video, by the id that its
 * upload was started with. 200, for a video keeper of the caller's own
 * that is saved, { videoId, state, keeperId, bytes, milliseconds, width,
 * height, head }: `state` is `saved`; the keeper that the video is; how
 * many bytes the video has, how long it is in thousandths of a second,
 * and its picture's width and height; and `head`, as base64, the 1,601
 * bytes from which the pod's wallet works the video's key out. A pod in
 * a circle that the keeper is shared with is answered the same: its
 * wallet has the video's key from the shared keeper's row, and does not
 * need the head.
 *
 * For a post's video that is saved, to whoever is handed the post,
 * { videoId, state, postId, bytes, milliseconds, width, height, head,
 * still }: the post that the video stands in; `head`, as base64, for a
 * personal site's video, from which a wallet that holds the site's
 * secret works the video's key out, and null for a business site's
 * video, which is not encrypted; and `still`, as base64, the video's
 * still picture: a JPEG for a business site, and for a personal site
 * the JPEG encrypted under the video's key.
 *
 * For a chat's video that is saved, to a member of its chat, { videoId,
 * state, chatRoomId, bytes, milliseconds, width, height, head, still }:
 * the chat that the video was sent into; `head`, from which a wallet
 * that holds the room's key works the video's key out; and `still`, the
 * still picture encrypted under the video's key.
 *
 * For an upload of the caller's own that is not saved, { videoId, state,
 * received, fileBytes, reason }: `uploading`; `uploaded` while the video
 * is converted and saved; `refused`, with the reason `not a video`, `too
 * long`, `failed`, or for a post's video and a chat's `picture stopped: `
 * and the name of the rule under which the AI server stopped one of its
 * six pictures; or `ended`. `reason` is null unless the video was
 * refused. The upload of a chat's video also names `chatRoomId`.
 *
 * For the upload of a chat's video that is not saved, to another member
 * of its chat, { videoId, state, chatRoomId } and no more: the member's
 * wallet shows that a video is on its way while the state is `uploading`
 * or `uploaded`, and that it is not available otherwise. Why a video was
 * refused is told to its sender alone.
 *
 * 404 video not found for an id that names no video that the caller is
 * handed, no upload of the caller's own and no upload of a video for a
 * chat that the caller is in; and for the upload of a video that was
 * saved and is not there any more.
 */
export async function get(anopod, body) {
  if (!videosAreOn()) return refuse(503, OFF);
  const videoId = decodeId(body.videoId);
  if (videoId === null) return refuse(400, 'invalid videoId');
  let video = await findVideo(videoId, { still: true });
  let upload = null;
  if (video === null) {
    upload = await findUpload(videoId);
    // The two reads are two statements. An upload that says `saved` when no video's row was found before it was saved between the two, by the timer: the video's row is read once more.
    if (upload !== null && upload.state === 'saved') video = await findVideo(videoId, { still: true });
  }
  if (video !== null) {
    if (!(await isHandedVideo(anopod, video))) return refuse(404, 'video not found');
    // A video keeper's video lies in the keepers' buckets: with keepers off it is not handed out.
    if (video.keeperId !== null && !videoKeepersAreOn()) return refuse(503, OFF);
    const saved = { videoId: toHex(videoId), state: 'saved' };
    const facts = { bytes: video.bytes, milliseconds: video.milliseconds, width: video.width, height: video.height };
    if (video.keeperId !== null) return ok(200, { ...saved, keeperId: toHex(video.keeperId), ...facts, head: video.head.toString('base64') });
    if (video.chatRoomId !== null) return ok(200, { ...saved, chatRoomId: toHex(video.chatRoomId), ...facts, head: video.head.toString('base64'), still: video.still.toString('base64') });
    return ok(200, { ...saved, postId: toHex(video.postId), ...facts, head: video.head === null ? null : video.head.toString('base64'), still: video.still.toString('base64') });
  }
  // A row that says `saved` with no video's row beside it even then is the upload of a post's video whose post the owner has deleted since, or of a chat's video that its sender has deleted.
  if (upload === null || upload.state === 'saved') return refuse(404, 'video not found');
  const room = upload.chatRoomId === null ? {} : { chatRoomId: toHex(upload.chatRoomId) };
  if (upload.anopodId.equals(anopod.anopodId)) return ok(200, { videoId: toHex(videoId), state: upload.state, received: upload.receivedBytes, fileBytes: upload.fileBytes, reason: upload.reason, ...room });
  // Another member of the chat that a video is on its way into learns where it stands, and nothing else of it.
  if (upload.chatRoomId === null || !(await isMember(upload.chatRoomId, anopod.anopodId))) return refuse(404, 'video not found');
  return ok(200, { videoId: toHex(videoId), state: upload.state, ...room });
}

/**
 * POST /start-video-play (setup). Body { videoId, videoKey }: a video
 * that the caller is handed, as /get-video says, and for an encrypted
 * video its key, 32 bytes as hex, which the caller's wallet works out
 * from the video's head; for a business site's video, which is not
 * encrypted, no key. 201 { playId, bytes, milliseconds }: the play's 32
 * random bytes, which are what a request of the player names
 * (GET /video-play), and the video's bytes and length. The pod's other
 * plays are ended by it: a pod has one play. The refusals:
 *
 *   503 videos are off           also for a video keeper while keepers
 *                                are off
 *   400 invalid videoId, 400 invalid videoKey
 *   404 video not found          no video that the caller is handed has
 *                                that id
 *   400 wrong video key          the key is not this video's; no key
 *                                came for an encrypted video; or a key
 *                                came for a video that has none
 */
export async function startPlay(anopod, body) {
  if (!videosAreOn()) return refuse(503, OFF);
  const videoId = decodeId(body.videoId);
  if (videoId === null) return refuse(400, 'invalid videoId');
  const handed = body.videoKey !== undefined && body.videoKey !== null;
  const key = typeof body.videoKey === 'string' && /^[0-9a-f]{64}$/.test(body.videoKey) ? Buffer.from(body.videoKey, 'hex') : null;
  if (handed && (key === null || key.length !== VIDEO_KEY_BYTES)) return refuse(400, 'invalid videoKey');
  const video = await findVideo(videoId);
  if (video === null || !(await isHandedVideo(anopod, video))) return refuse(404, 'video not found');
  if (video.keeperId !== null && !videoKeepersAreOn()) return refuse(503, OFF);
  if (video.keyCheck === null ? key !== null : key === null || !timingSafeEqual(keyCheck(key, videoId), video.keyCheck)) return refuse(400, 'wrong video key');
  const playId = randomBytes(32);
  await insertPlay(playId, videoId, anopod.anopodId, key);
  if (key !== null) key.fill(0);
  return ok(201, { playId: toHex(playId), bytes: video.bytes, milliseconds: video.milliseconds });
}

/** POST /end-video-play (setup). Body { playId }: a play of the caller's own. 200 { ended: true }, also for a play that was over already. */
export async function endPlay(anopod, body) {
  if (!videosAreOn()) return refuse(503, OFF);
  const playId = decodeId(body.playId);
  if (playId === null) return refuse(400, 'invalid playId');
  await deletePlay(playId, anopod.anopodId);
  return ok(200, { ended: true });
}

/**
 * POST /delete-video (setup). Body { videoId }: a video that the caller
 * sent into a chat. What the sender's wallet asks for when the member
 * deletes the chat message that names the video: this server cannot
 * read a message, so it is told. The video is deleted for everybody:
 * the plays of it that are under way, its pieces and its row. A video
 * that is still on its way is ended, and is never saved. 200 { videoId,
 * deleted: true }, also for a video that was deleted before, for as
 * long as the row of its upload is kept, which is seven days. 404 video
 * not found for an id that names no chat's video of the caller: another
 * pod's video, a video keeper and a post's video are not deleted here.
 * The route answers while videos are off too: it writes to the database
 * alone, and a member can always take a video of their own away.
 */
export async function remove(anopod, body) {
  const videoId = decodeId(body.videoId);
  if (videoId === null) return refuse(400, 'invalid videoId');
  const found = await withTransaction((client) => deleteChatVideo(client, videoId, anopod.anopodId));
  return found ? ok(200, { videoId: toHex(videoId), deleted: true }) : refuse(404, 'video not found');
}

/** The bytes that a Range header asks for of a video of `total` bytes: { first, last }, with `last` the video's last byte for a range that is open at its end; null for a header that names no one range inside the video. */
function rangeOf(header, total) {
  const match = typeof header === 'string' ? /^bytes=([0-9]{0,15})-([0-9]{0,15})$/.exec(header.trim()) : null;
  if (match === null || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') {
    // The last so many bytes.
    const count = Number(match[2]);
    return count === 0 ? null : { first: Math.max(0, total - count), last: total - 1 };
  }
  const first = Number(match[1]);
  const last = match[2] === '' ? total - 1 : Math.min(Number(match[2]), total - 1);
  return first >= total || last < first ? null : { first, last };
}

/**
 * GET /video-play (no session: the player that is built into a browser
 * sends no signature, and the play's 32 random bytes are what lets a
 * request in). `playIdHex` is the request's header X-Video-Play, in
 * which the wallet's server program hands the play's bytes on, and
 * `range` its Range header. Returns
 * { status, headers, bytes }:
 *
 *   206   the first bytes of the asked range, PIECES_AN_ANSWER pieces at
 *         the most, with Content-Range naming what is sent and the
 *         video's whole length. The player asks for what follows
 *   404   the play is not there, or its time is over; no body
 *   416   no Range header, or a range that is not inside the video; with
 *         Content-Range naming the video's length
 *   503   Cloudflare did not hand the pieces out, a piece is not in the
 *         database, or a piece did not decrypt; no body
 *
 * Nothing of an answer is kept by a browser or by a server between
 * (Cache-Control: no-store).
 */
export async function play(playIdHex, range) {
  const none = (status, headers = {}) => ({ status, headers: { 'cache-control': 'no-store', ...headers }, bytes: null });
  const playId = decodeId(playIdHex);
  if (playId === null || !videosAreOn()) return none(404);
  const found = await readPlay(playId);
  if (found === null) return none(404);
  const asked = rangeOf(range, found.bytes);
  if (asked === null) return none(416, { 'content-range': `bytes */${found.bytes}` });

  // The pieces that hold the first bytes of the range: a keeper's video from Cloudflare in one read, a post's video and a chat's from the database in one statement.
  const firstPiece = Math.floor(asked.first / VIDEO_PIECE_BYTES);
  const lastPiece = Math.min(Math.floor(asked.last / VIDEO_PIECE_BYTES), firstPiece + PIECES_AN_ANSWER - 1, piecesOf(found.bytes) - 1);
  const done = () => {
    if (found.key !== null) found.key.fill(0);
  };
  let stored;
  if (found.fileName === null) {
    stored = await readPieces(found.videoId, firstPiece, lastPiece);
    if (stored.length !== lastPiece - firstPiece + 1) {
      done();
      console.log('videos: a piece of a stored video is not in the database');
      return none(503);
    }
  } else {
    const from = storedPlaceOf(firstPiece, found.bytes);
    const to = storedPlaceOf(lastPiece, found.bytes);
    const read = await readRange(found.fileName, from.start, to.start + to.length - from.start, PLAY_READ_MS);
    if (read.bytes === undefined) {
      done();
      return none(503);
    }
    stored = [];
    for (let number = firstPiece; number <= lastPiece; number += 1) {
      const place = storedPlaceOf(number, found.bytes);
      stored.push(read.bytes.subarray(place.start - from.start, place.start - from.start + place.length));
    }
  }
  // A video that is not encrypted is sent as it is stored.
  const plain = [];
  for (const [index, piece] of stored.entries()) {
    const opened = found.key === null ? piece : openVideoPiece(piece, found.key, found.videoId, firstPiece + index);
    if (opened === null) {
      done();
      console.log('videos: a piece of a stored video did not decrypt');
      return none(503);
    }
    plain.push(opened);
  }
  done();
  const last = Math.min(asked.last, (lastPiece + 1) * VIDEO_PIECE_BYTES - 1);
  const bytes = Buffer.concat(plain).subarray(asked.first - firstPiece * VIDEO_PIECE_BYTES, last - firstPiece * VIDEO_PIECE_BYTES + 1);
  return {
    status: 206,
    headers: {
      'content-type': VIDEO_TYPE,
      'content-length': String(bytes.length),
      'content-range': `bytes ${asked.first}-${last}/${found.bytes}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    },
    bytes,
  };
}
