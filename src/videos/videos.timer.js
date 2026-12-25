import { randomBytes } from 'node:crypto';
import { carryChecks } from '../anoshare/anoshare.checks.js';
import { lockBusinessPod } from '../business/business-pods.queries.js';
import { env } from '../config/env.js';
import { VIDEO_PIECE_BYTES, beginVideoEncryption, piecesOf, storedBytesOf, storedPlaceOf } from '../crypto/video-pieces.js';
import { withTransaction } from '../db/transaction.js';
import { deleteFile, writeFile } from '../keepers/keepers.buckets.js';
import { findKeeperOwner, insertKeeper, lockAnopod } from '../keepers/keepers.queries.js';
import { REDRAW_PHOTO_MS, SIZES, sealKeeper } from '../keepers/keepers.service.js';
import { describeKeeper, redrawPhoto } from '../keepers/keepers.servers.js';
import { notify } from '../notifications/notifications.queries.js';
import { scanPicture, scannerIsOn } from '../pictures/scanner.js';
import { lockPersonalSite } from '../sites/personal.queries.js';
import { countPostsOfLastDay, insertPost } from '../sites/posts.queries.js';
import { POSTS_PER_DAY } from '../sites/posts.service.js';
import { randomId, toHex } from '../util/ids.js';
import { pictureProblem } from '../util/images.js';
import { deleteUpload, readConverted, readPicture, stateOf } from './videos.convert.js';
import {
  deleteOldUploads,
  deleteOverPlays,
  endStaleUploads,
  endUpload,
  findKeyOfUpload,
  findPodKey,
  findPostOfUpload,
  holdUpload,
  insertPieces,
  insertVideo,
  recordFilesGone,
  takeUploads,
  tryUploadAgain,
  uploadedLongAgo,
} from './videos.queries.js';
import { PICTURES_OF, videosAreOn } from './videos.service.js';

/**
 * The timer of the videos. It runs in the primary process of each
 * masterpod (src/server.js), every ten seconds, and does what no request
 * waits for:
 *
 *   - it carries an upload whose file is whole to its end: it asks the
 *     converting server where the conversion stands and, when the video
 *     is converted, saves it as a video keeper (saveKeeper below), as
 *     the video of a new post on the pod's site (savePost below) or as a
 *     video in a chat (saveChat below), or writes that it was refused.
 *     The pod gets a notification for either, but not for a chat's
 *     video: there the chat's own page shows where the video stands;
 *   - it ends an upload whose last part arrived more than an hour ago;
 *   - it has the converting server delete the files of every upload
 *     that has ended, in whatever way;
 *   - it deletes the rows of uploads that ended more than seven days
 *     ago;
 *   - it deletes the plays whose time is over: five minutes after the
 *     last request, thirty minutes after the start;
 *   - it carries the check of a shared video keeper to its end: the
 *     video's six pictures are judged before the keeper is shared with a
 *     circle (carryChecks, src/anoshare/anoshare.checks.js).
 *
 * Three masterpods run it against one database. A row that one server's
 * timer has taken is passed over by the other two until its hold runs
 * out (takeUploads, videos.queries.js). A server that is stopped in the
 * middle of a video leaves the upload as it was, and a timer takes it
 * again when the hold has run out: so every step here is safe to start
 * again. What a second start of a video keeper's saving can leave behind
 * is a file at Google that belongs to no keeper, since this server's key
 * can only add there. A post's video leaves nothing: its pieces, its row
 * and its post are written in one transaction. Neither does a chat's:
 * its pieces and its row are written in one transaction.
 */

const TIMER_EVERY_MS = 10_000;

/** How many uploads one run asks the converting server about, and how many ended uploads it has deleted there. */
const ASKED_A_RUN = 5;
const DELETED_A_RUN = 10;

/**
 * The holds, in seconds: for how long the other servers' timers pass a
 * taken upload over. ASK is for the question where the conversion
 * stands, and is also how often an upload that is still converted is
 * asked about. SAVE is for the saving of one video, and is more than its
 * steps' time limits together. AGAIN is the wait after a step that could
 * not be done now, and DELETE the wait after a delete that failed.
 */
const ASK_HOLD_SECONDS = 15;
const SAVE_HOLD_SECONDS = 600;
const AGAIN_SECONDS = 60;
const DELETE_HOLD_SECONDS = 120;

/** An upload whose file became whole so many hours ago, and whose video is still not saved, is given up as failed. The converting server keeps an upload's files for 24 hours (its KEEP_HOURS). */
const GIVE_UP_HOURS = 6;

/** The time limits of the calls, in milliseconds. */
const STATE_MS = 5_000;
const PICTURE_MS = 10_000;
const PIECE_MS = 10_000;
const DESCRIBE_MS = 20_000;
const KEEPER_WRITE_MS = 10_000;
const VIDEO_WRITE_MS = 120_000;
const DELETE_MS = 6_000;

/** The limits that a converted video is held to, as the converting server makes one: 720 pixels on the shorter side, a still picture of 720 pixels on the longer side. */
const CONVERTED_MAX_BYTES = 268_435_456;
const CONVERTED_MAX_SIDE = 4096;
const PICTURE_MAX_BYTES = 4_194_304;

/** A picture of a post's video, and of a chat's, is checked as a post's picture is, with a post's limits: at most this many pixels a side, and the picture that is stored at most this many bytes (src/sites/posts.service.js). */
const POST_PICTURE_MAX_SIDE = 720;
const POST_PICTURE_MAX_BYTES = 600_000;

/** How the image scanner names a picture that the AI server stopped: the words that an upload's reason keeps. */
const STOPPED = /^picture stopped: [a-z]{2,20}$/;

/** Thrown inside the write of a post to undo it: the site cannot take the post any more. */
class CannotPost extends Error {}

let timer = null;
let ticking = false;

/** Deletes files of a try that did not end in rows, at Cloudflare. A delete that fails leaves its line in the log and the file where it is. */
async function dropFiles(...fileNames) {
  await Promise.all(fileNames.map((fileName) => deleteFile(fileName, DELETE_MS).catch(() => {})));
}

/** The kind of the notification that tells a pod that its video was not saved: a video keeper's, or a post's. Null for a chat's video, which has none: the sender reads in the chat why the video was not sent. */
const refusedKind = (upload) => (upload.purpose === 'post' ? 'videoPostRefused' : upload.purpose === 'chat' ? null : 'videoKeeperRefused');

/** Writes that an upload was refused and, for a video keeper and a post's video, tells the pod, in one transaction. An upload that has ended meanwhile, as a chat's has whose sender deleted the video, is refused no more: nothing is written, and no line is printed. */
async function refuseUpload(upload, reason) {
  const kind = refusedKind(upload);
  const refused = await withTransaction(async (client) => {
    const ended = await endUpload(client, upload.uploadId, 'refused', reason);
    if (ended && kind !== null) await notify(client, upload.anopodId, kind, upload.uploadId);
    return ended;
  });
  if (refused) console.log(`videos: a video was refused: ${reason}`);
}

/** Gives an upload up when its file has been whole for GIVE_UP_HOURS, and otherwise lets the timers take it again in a minute. */
async function againOrGiveUp(upload) {
  if (await uploadedLongAgo(upload.uploadId, GIVE_UP_HOURS)) await refuseUpload(upload, 'failed');
  else await tryUploadAgain(upload.uploadId, AGAIN_SECONDS);
}

/**
 * Saves one converted video as a video keeper. `converted` is what the
 * converting server says of it: { video: { bytes, milliseconds, width,
 * height }, pictures: [bytes of the still picture] }. The steps:
 *
 *   1. the still picture is fetched from the converting server and goes
 *      to the redraw server, which draws the keeper's three pictures
 *      from it, and the 720-pixel one goes to the AI server, which
 *      describes it: a video keeper is found by a search as a photo is;
 *   2. the three pictures are encrypted to the pod's own key and joined:
 *      the keeper's file, as a photo's (sealKeeper, keepers.service.js);
 *   3. the converted video is fetched one piece after the other, and
 *      each piece is encrypted under a key that is made for this one
 *      video (src/crypto/video-pieces.js): the video's file. This
 *      process holds the encrypted video in its memory, never the
 *      converted one whole, and writes neither to a disk;
 *   4. both files are written to Cloudflare and then to Google;
 *   5. the rows of keepers, keeper_tags and videos, the upload's state
 *      and the pod's notification are written in one transaction.
 *
 * Returns true when the upload has ended here, saved or refused, and
 * false when a step could not be done now: the caller lets the timers
 * take the upload again. When a write to a bucket or the rows fails, the
 * files at Cloudflare are deleted. A file at Google stays.
 */
async function saveKeeper(upload, converted) {
  const id = toHex(upload.uploadId);
  const recipient = await findPodKey(upload.anopodId);
  if (recipient === null) {
    await refuseUpload(upload, 'failed');
    return true;
  }

  // 1. The still picture, the keeper's three pictures and what the AI server says of them.
  const still = await readPicture(id, 1, converted.pictures[0], PICTURE_MS);
  if (still.failed) return false;
  const drawn = await redrawPhoto(still.bytes, 'image/jpeg', SIZES, REDRAW_PHOTO_MS);
  if (drawn.notAPicture) {
    await refuseUpload(upload, 'failed');
    return true;
  }
  if (drawn.failed) return false;
  const described = await describeKeeper(drawn.pictures[1], DESCRIBE_MS);
  if (described.busy || described.failed) return false;

  // 2. The keeper's file.
  let keeper;
  let encryption;
  try {
    keeper = sealKeeper(recipient, upload.uploadId, drawn.pictures);
    encryption = beginVideoEncryption(recipient, upload.uploadId);
  } catch {
    console.log("videos: the encryption failed: the pod's own key is no key");
    await refuseUpload(upload, 'failed');
    return true;
  }

  // 3. The video's file: the head, then each piece as it comes from the converting server.
  const { bytes } = converted.video;
  const stored = Buffer.allocUnsafe(storedBytesOf(bytes));
  encryption.head.copy(stored, 0);
  try {
    for (let number = 0; number < piecesOf(bytes); number += 1) {
      const first = number * VIDEO_PIECE_BYTES;
      const piece = await readConverted(id, first, Math.min(bytes, first + VIDEO_PIECE_BYTES) - 1, PIECE_MS);
      if (piece.failed) return false;
      encryption.seal(number, piece.bytes).copy(stored, storedPlaceOf(number, bytes).start);
    }
  } finally {
    encryption.end();
  }

  // 4. Cloudflare, then Google, for each file. The names of this try are its own, so a second try never writes over a file at Google.
  const pod = toHex(upload.anopodId);
  const keeperFile = `${pod}/${id}-${randomBytes(8).toString('hex')}`;
  const videoFile = `${pod}/${id}-${randomBytes(8).toString('hex')}-video`;
  const written =
    (await writeFile('cloudflare', keeperFile, keeper.file, KEEPER_WRITE_MS)) &&
    (await writeFile('google', keeperFile, keeper.file, KEEPER_WRITE_MS)) &&
    (await writeFile('cloudflare', videoFile, stored, VIDEO_WRITE_MS)) &&
    (await writeFile('google', videoFile, stored, VIDEO_WRITE_MS));
  if (!written) {
    await dropFiles(keeperFile, videoFile);
    return false;
  }

  // 5. The rows. An earlier try can have written them although its answer never came: then this try's files go.
  let saved;
  try {
    saved = await withTransaction(async (client) => {
      await lockAnopod(client, upload.anopodId);
      if ((await findKeeperOwner(upload.uploadId, client)) !== null) {
        // Saved by an earlier try, whose row of the upload says so already. Or the id has become a photo keeper's since the upload began: the video is given up.
        if (await endUpload(client, upload.uploadId, 'refused', 'failed')) await notify(client, upload.anopodId, 'videoKeeperRefused', upload.uploadId);
        return false;
      }
      if (!(await endUpload(client, upload.uploadId, 'saved'))) return false;
      await insertKeeper(client, {
        keeperId: upload.uploadId,
        anopodId: upload.anopodId,
        fileName: keeperFile,
        thumbnailBytes: keeper.sealed[0].length,
        mediumBytes: keeper.sealed[1].length,
        originalBytes: keeper.sealed[2].length,
        takenAt: upload.takenAt,
        takenKnown: upload.takenKnown,
        latitude: null,
        longitude: null,
        gemmaTags: described.tags,
        gemmaText: described.text,
        numbers: described.numbers,
        tags: upload.tags,
      });
      await insertVideo(client, {
        videoId: upload.uploadId,
        anopodId: upload.anopodId,
        keeperId: upload.uploadId,
        fileName: videoFile,
        bytes,
        pieceBytes: VIDEO_PIECE_BYTES,
        milliseconds: converted.video.milliseconds,
        width: converted.video.width,
        height: converted.video.height,
        head: encryption.head,
        keyCheck: encryption.check,
      });
      await notify(client, upload.anopodId, 'videoKeeperSaved', upload.uploadId);
      return true;
    });
  } catch (err) {
    // The write threw. When that was at its very end, the rows can be
    // there all the same: one look tells. Only rows that are not there
    // let the files go; while the look itself fails, the files stay.
    console.log(`videos: the rows failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    let now;
    try {
      now = await findKeeperOwner(upload.uploadId);
    } catch {
      return false;
    }
    if (now !== null && now.fileName === keeperFile) return true;
    await dropFiles(keeperFile, videoFile);
    return now !== null;
  }
  if (!saved) {
    await dropFiles(keeperFile, videoFile);
    return true;
  }
  console.log(`videos: a video keeper is saved: ${bytes} bytes, ${Math.round(converted.video.milliseconds / 1000)} s, ${converted.video.width}x${converted.video.height}`);
  return true;
}

/**
 * The six pictures of a post's video or of a chat's, checked: what both
 * savings begin with. They are fetched from the converting server one
 * after the other, the still picture first, and each goes through the
 * image scanner as a post's picture does (src/pictures/scanner.js): the
 * redraw server draws it again, and the AI server judges it. The first
 * picture that is stopped refuses the whole video, with the rule's name
 * as the reason, and the pictures after it are not sent. The still
 * picture as the redraw server drew it is what is kept. With the image
 * scanner off, nothing is checked and the still picture is kept as the
 * converting server made it. The converting server is not believed:
 * what it hands over is read as a picture first.
 *
 * Returns { still }, the still picture's bytes; { again: true } when a
 * step could not be done now, because the converting server, the redraw
 * server or the AI server gave no answer that can be used; or
 * { ended: true } when the video was refused here.
 */
async function checkPictures(upload, id, converted) {
  let still = null;
  for (let number = 1; number <= converted.pictures.length && (scannerIsOn() || number === 1); number += 1) {
    const fetched = await readPicture(id, number, converted.pictures[number - 1], PICTURE_MS);
    if (fetched.failed) return { again: true };
    const picture = { contentType: 'image/jpeg', bytes: fetched.bytes };
    if (pictureProblem(picture, POST_PICTURE_MAX_SIDE) !== null || (!scannerIsOn() && fetched.bytes.length > POST_PICTURE_MAX_BYTES)) {
      console.log('videos: a picture of a video is no JPEG within the limits');
      await refuseUpload(upload, 'failed');
      return { ended: true };
    }
    let kept = fetched.bytes;
    if (scannerIsOn()) {
      const scanned = await scanPicture(picture, POST_PICTURE_MAX_SIDE, POST_PICTURE_MAX_BYTES);
      if (scanned.refusal) {
        // The redraw server or the AI server gave no answer that can be used: a timer tries the video again.
        if (scanned.refusal.status === 503) return { again: true };
        await refuseUpload(upload, STOPPED.test(scanned.refusal.reason) ? scanned.refusal.reason : 'failed');
        return { ended: true };
      }
      kept = scanned.picture.bytes;
    }
    if (number === 1) still = kept;
  }
  return { still };
}

/**
 * The pieces of a post's video or of a chat's, each as it is stored,
 * and the still picture as it is stored: what both savings go on with.
 * The converted video is fetched from the converting server one piece
 * after the other. With `key`, { p256, mlkem }, each piece is encrypted
 * under a key that is made for this one video, to that public key, and
 * so is the still picture; with null nothing is encrypted. This process
 * holds the pieces in its memory and writes nothing to a disk.
 *
 * Returns { pieces, still, head, keyCheck }, the last two null for a
 * video that is not encrypted; { again: true } when the converting
 * server did not hand a piece out; or { ended: true } when the public
 * key is no key and the video was refused here.
 */
async function fetchPieces(upload, id, converted, key, still) {
  let encryption = null;
  if (key !== null) {
    try {
      encryption = beginVideoEncryption(key, upload.uploadId);
    } catch {
      console.log('videos: the encryption failed: the public key of the video is no key');
      await refuseUpload(upload, 'failed');
      return { ended: true };
    }
  }
  const { bytes } = converted.video;
  const pieces = [];
  try {
    for (let number = 0; number < piecesOf(bytes); number += 1) {
      const first = number * VIDEO_PIECE_BYTES;
      const piece = await readConverted(id, first, Math.min(bytes, first + VIDEO_PIECE_BYTES) - 1, PIECE_MS);
      if (piece.failed) return { again: true };
      pieces.push(encryption === null ? piece.bytes : encryption.seal(number, piece.bytes));
    }
    return { pieces, still: encryption === null ? still : encryption.sealStill(still), head: encryption === null ? null : encryption.head, keyCheck: encryption === null ? null : encryption.check };
  } finally {
    if (encryption !== null) encryption.end();
  }
}

/**
 * Saves one converted video as the video of a new post on the pod's
 * site, and writes that post. `converted` is what the converting server
 * says of it: { video: { bytes, milliseconds, width, height }, pictures:
 * [the bytes of each of its six pictures] }. The steps:
 *
 *   1. the six pictures are checked (checkPictures above);
 *   2. the converted video is fetched one piece after the other
 *      (fetchPieces above). For a personal site each piece is encrypted
 *      under a key that is made for this one video, to the public key
 *      that the owner's wallet sent with the start, and so is the still
 *      picture. For a business site nothing is encrypted;
 *   3. one transaction writes the upload's state, the pieces, the pod's
 *      notification, the post and the video's row. The pieces and the
 *      notification come first. Then the site's row is taken, as
 *      /create-site-post takes it, the business's license and the site's
 *      posts of a day are read once more, and the post takes its running
 *      number.
 *
 * Returns true when the upload has ended here, saved or refused, and
 * false when a step could not be done now: the caller lets the timers
 * take the upload again. Nothing is left behind by a try that did not
 * end in rows.
 */
async function savePost(upload, converted) {
  const id = toHex(upload.uploadId);
  const post = await findPostOfUpload(upload.uploadId);
  if (post === null) {
    await refuseUpload(upload, 'failed');
    return true;
  }

  // 1. The six pictures, checked one after the other.
  const checked = await checkPictures(upload, id, converted);
  if (checked.still === undefined) return checked.ended === true;

  // 2. The pieces, each as it is stored, and the still picture.
  const stored = await fetchPieces(upload, id, converted, post.key, checked.still);
  if (stored.pieces === undefined) return stored.ended === true;
  const { bytes } = converted.video;

  // 3. The rows. Another server's timer that came to the same upload finds it saved, and writes nothing.
  const postId = randomId();
  let saved;
  try {
    saved = await withTransaction(async (client) => {
      if (!(await endUpload(client, upload.uploadId, 'saved'))) return false;
      await insertPieces(client, upload.uploadId, stored.pieces);
      // The notification is written before the site's row is taken. A run of db/schema.sql locks notifications before it locks the sites' tables, so a transaction that writes them in that order cannot wait in a ring with such a run (src/sites/personal.queries.js says it for the sites' own writes). When the site cannot take the post, the transaction is undone, and the notification with it.
      await notify(client, upload.anopodId, 'videoPostSaved', upload.uploadId);
      // The site's row, held from here to the commit: the post takes its running number under it, as a post of /create-site-post does.
      if (post.sealed === null) {
        const row = await lockBusinessPod(client, upload.anopodId);
        if (row === null || !row.active) throw new CannotPost('the license is not paid');
      } else if ((await lockPersonalSite(client, upload.anopodId)) === null) {
        throw new CannotPost('no personal site');
      }
      if ((await countPostsOfLastDay(upload.anopodId, client)) >= POSTS_PER_DAY) throw new CannotPost('the posts of a day');
      await insertPost(client, { postId, anopodId: upload.anopodId, body: post.body ?? '', sealed: post.sealed, pictures: [] });
      await insertVideo(client, {
        videoId: upload.uploadId,
        anopodId: upload.anopodId,
        postId,
        bytes,
        pieceBytes: VIDEO_PIECE_BYTES,
        milliseconds: converted.video.milliseconds,
        width: converted.video.width,
        height: converted.video.height,
        head: stored.head,
        keyCheck: stored.keyCheck,
        still: stored.still,
      });
      return true;
    });
  } catch (err) {
    if (err instanceof CannotPost) {
      // The site cannot take the post any more: nothing of the try is written, and the video is given up.
      console.log(`videos: a post could not be written: ${err.message}`);
      await refuseUpload(upload, 'failed');
      return true;
    }
    // The write threw, and what it had written is undone. When it threw at its very end, the rows can be there all the same: then the upload says saved, and no timer takes it again.
    console.log(`videos: the rows failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return false;
  }
  if (saved) console.log(`videos: a video is posted: ${bytes} bytes, ${Math.round(converted.video.milliseconds / 1000)} s, ${converted.video.width}x${converted.video.height}, ${stored.head === null ? 'not encrypted' : 'encrypted'}`);
  return true;
}

/**
 * Saves one converted video as a video in a chat. `converted` is what
 * the converting server says of it, as for a post's video. The steps:
 *
 *   1. the six pictures are checked (checkPictures above), in a chat
 *      with one person as in a public room;
 *   2. the converted video is fetched one piece after the other, and
 *      each piece is encrypted under a key that is made for this one
 *      video, to the public key that the sender's wallet sent with the
 *      start, and so is the still picture (fetchPieces above);
 *   3. one transaction writes the upload's state, the pieces and the
 *      video's row, which names the chat.
 *
 * No message is written here: a chat's message is ciphertext under the
 * room's key, which this server has for no room but an event room. The
 * sender's wallet sent the
 * message when the phone's file was whole, and the wallets of the
 * chat's members ask /get-video where the video stands. And nobody is
 * sent a notification. A video whose sender has left the chat in the
 * meantime is saved all the same: the message that names it stands.
 *
 * Returns true when the upload has ended here, saved or refused, and
 * false when a step could not be done now: the caller lets the timers
 * take the upload again. Nothing is left behind by a try that did not
 * end in rows.
 */
async function saveChat(upload, converted) {
  const id = toHex(upload.uploadId);
  const key = await findKeyOfUpload(upload.uploadId);
  // No key, or no chat: the upload was ended meanwhile, by its sender's delete, or it is no upload of a chat's video.
  if (key === null || upload.chatRoomId === null) {
    await refuseUpload(upload, 'failed');
    return true;
  }

  // 1. The six pictures, checked one after the other.
  const checked = await checkPictures(upload, id, converted);
  if (checked.still === undefined) return checked.ended === true;

  // 2. The pieces and the still picture, encrypted.
  const stored = await fetchPieces(upload, id, converted, key, checked.still);
  if (stored.pieces === undefined) return stored.ended === true;
  const { bytes } = converted.video;

  // 3. The rows. Another server's timer that came to the same upload finds it saved, and writes nothing; so does this one when the sender has deleted the video since the taking.
  let saved;
  try {
    saved = await withTransaction(async (client) => {
      if (!(await endUpload(client, upload.uploadId, 'saved'))) return false;
      await insertPieces(client, upload.uploadId, stored.pieces);
      await insertVideo(client, {
        videoId: upload.uploadId,
        anopodId: upload.anopodId,
        chatRoomId: upload.chatRoomId,
        bytes,
        pieceBytes: VIDEO_PIECE_BYTES,
        milliseconds: converted.video.milliseconds,
        width: converted.video.width,
        height: converted.video.height,
        head: stored.head,
        keyCheck: stored.keyCheck,
        still: stored.still,
      });
      return true;
    });
  } catch (err) {
    // The write threw, and what it had written is undone. When it threw at its very end, the rows can be there all the same: then the upload says saved, and no timer takes it again.
    console.log(`videos: the rows failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return false;
  }
  if (saved) console.log(`videos: a video is saved for a chat: ${bytes} bytes, ${Math.round(converted.video.milliseconds / 1000)} s, ${converted.video.width}x${converted.video.height}`);
  return true;
}

/** One taken upload whose file is whole: asks the converting server where it stands, and acts on the answer. */
async function carryOn(upload) {
  const limits = { maxBytes: CONVERTED_MAX_BYTES, maxSide: CONVERTED_MAX_SIDE, maxSeconds: env.videos.maxSeconds, pictureMaxBytes: PICTURE_MAX_BYTES };
  const stands = await stateOf(toHex(upload.uploadId), PICTURES_OF[upload.purpose], limits, STATE_MS);
  if (stands.failed) return againOrGiveUp(upload);
  // The converting server does not know the upload: its files are gone, and the video with them.
  if (stands.unknown || stands.state === 'failed') return refuseUpload(upload, 'failed');
  if (stands.state === 'refused') return refuseUpload(upload, stands.reason);
  // Not converted yet: the hold of the taking runs out by itself, and a timer asks again.
  if (stands.state !== 'done') return undefined;
  // The saving takes its minutes: the upload is held for them, unless another server's timer has taken it since.
  if (!(await holdUpload(upload.uploadId, upload.dueAt, SAVE_HOLD_SECONDS))) return undefined;
  const save = upload.purpose === 'post' ? savePost : upload.purpose === 'chat' ? saveChat : saveKeeper;
  if (!(await save(upload, stands))) await againOrGiveUp(upload);
  return undefined;
}

/** One ended upload: has the converting server delete its files. */
async function clearAway(upload) {
  if (await deleteUpload(toHex(upload.uploadId), DELETE_MS)) await recordFilesGone(upload.uploadId);
}

/** One step of a run, which never stops the steps after it: its failure is one line of the log. */
async function step(name, run) {
  try {
    await run();
  } catch (err) {
    console.error(`videos timer: ${name} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
  }
}

/**
 * One run of the timer. The uploads are carried on one after the other,
 * so that this process holds one video at a time in its memory. A run
 * that is still at work when the next one is due lets that one pass.
 */
export async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await step('the plays', deleteOverPlays);
    await step('the stale uploads', endStaleUploads);
    await step('the old uploads', deleteOldUploads);
    await step('the uploads', async () => {
      for (const upload of await takeUploads('uploaded', ASKED_A_RUN, ASK_HOLD_SECONDS)) await step('an upload', () => carryOn(upload));
    });
    await step('the ended uploads', async () => {
      for (const upload of await takeUploads('ended', DELETED_A_RUN, DELETE_HOLD_SECONDS)) await step('an ended upload', () => clearAway(upload));
    });
    await step('the shared videos', carryChecks);
  } finally {
    ticking = false;
  }
}

/** Starts the timer in this process. Nothing is started while videos are off. */
export function startVideosTimer() {
  if (timer !== null || !videosAreOn()) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer. A run that is at work goes on until the process ends. */
export function stopVideosTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
