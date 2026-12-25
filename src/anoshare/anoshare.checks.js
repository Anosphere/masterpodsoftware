import { env } from '../config/env.js';
import { VIDEO_PIECE_BYTES, openVideoPiece, piecesOf, storedPlaceOf } from '../crypto/video-pieces.js';
import { withTransaction } from '../db/transaction.js';
import { readRange } from '../keepers/keepers.buckets.js';
import { keepersAreOn } from '../keepers/keepers.service.js';
import { scanPicture } from '../pictures/scanner.js';
import { decodeId, toHex } from '../util/ids.js';
import { pictureProblem } from '../util/images.js';
import { addPart, deleteUpload, readPicture, stateOf } from '../videos/videos.convert.js';
import { writeShared } from './anoshare.keepers.js';
import { endCheck, findOwnCircle, findVideoOfKeeper, holdCheck, lockOwner, notifyOfShare, raiseNumbers, takeChecks, tryCheckAgain } from './anoshare.queries.js';

/**
 * anoShare: the check of a shared video. A video keeper that is shared
 * with no circle yet is checked before anybody else is handed it: its
 * still picture in the request that shares it (anoshare.keepers.js), and
 * the video itself here, by six pictures from inside it, as a chat's
 * video and a post's are checked when they are saved
 * (src/videos/videos.timer.js). The timer of the videos runs this in the
 * primary process of each masterpod, every ten seconds, with no request
 * waiting for it.
 *
 * What a check has. /share-keeper wrote one row of shared_video_checks:
 * the keeper, the video's key as the owner's wallet handed it over, and
 * the circles of the request with the keeper's keys as the wallet
 * encrypted them for each. The table is unlogged, as the table of the
 * plays is: the key is on the leading database server alone and in no
 * backup, and the row is gone when another database server becomes the
 * leader. Such a check ends with nothing shared and nobody told, and
 * the owner shares the video again.
 *
 * The steps of one check, each safe to start again:
 *
 *   1. the video's file is read from the bucket at Cloudflare, part
 *      after part, each piece is decrypted with the key, and the part is
 *      passed on to the converting server as a video that is converted
 *      already (addPart with `converted`, src/videos/videos.convert.js).
 *      This process holds one part at a time in its memory and writes
 *      nothing to a disk;
 *   2. the converting server reads what the file is and takes six
 *      pictures from it, with no conversion: one from the video's first
 *      second and five from moments that it picks by chance. It deletes
 *      the file as soon as the pictures are taken;
 *   3. the six pictures are fetched one after the other, and each goes
 *      through the image scanner as a post's picture does: the redraw
 *      server draws it again, and the AI server judges it. The first
 *      picture that is stopped ends the check, and the pictures after it
 *      are not sent;
 *   4. the converting server is told to delete what it has of the check;
 *   5. one transaction deletes the check's row, writes the keeper's row
 *      of shared_keepers for each circle of the check that is still its
 *      owner's, notifies the people in those circles and the owner, and
 *      raises the numbers (writeShared, anoshare.keepers.js). A video
 *      that was stopped is shared with nobody, and its owner is notified
 *      of that.
 *
 * Three masterpods run the timer against one database. A row that one
 * server's timer has taken is passed over by the other two until its
 * hold runs out (takeChecks, anoshare.queries.js), and whoever deletes
 * the row is the one that writes the outcome. A check that could not be
 * carried to its end CHECK_GIVE_UP_MINUTES after the request is given
 * up: the row is deleted, with the key, and the owner is notified that
 * the video could not be shared.
 *
 * No line of the log names a pod, a keeper, a check or a key.
 */

/** How many checks one run of the timer takes. They are carried on one after the other, so that this process holds one part of one video at a time. */
const CHECKS_A_RUN = 3;

/** The upload at the converting server is named by the check's id, and it asks for this many pictures. */
const PICTURES = 6;

/**
 * The holds, in seconds: for how long the other servers' timers pass a
 * taken check over. ASK is for the question where the converting server
 * stands, and is also how often a check that waits for its pictures is
 * asked about. WORK is for the passing on of one video and for the
 * judging of its six pictures, and is more than those steps' time limits
 * together. AGAIN is the wait after a step that could not be done now.
 */
const ASK_HOLD_SECONDS = 10;
const WORK_HOLD_SECONDS = 600;
const AGAIN_SECONDS = 30;

/** A check that has not ended so many minutes after its request is given up, and its key is deleted with its row. */
const CHECK_GIVE_UP_MINUTES = 60;

/** The time limits of the calls, in milliseconds. */
const STATE_MS = 5_000;
const READ_MS = 30_000;
const PART_MS = 20_000;
const PICTURE_MS = 10_000;
const DELETE_MS = 6_000;

/** The limits that the converting server's word about the video is held to, as the timer of the videos holds a converted video to them (src/videos/videos.timer.js). */
const VIDEO_MAX_BYTES = 268_435_456;
const VIDEO_MAX_SIDE = 4096;
const PICTURE_MAX_BYTES = 4_194_304;

/** A picture of a shared video is checked as a post's picture is, with a post's limits: at most this many pixels a side, and the redrawn picture at most this many bytes. */
const PICTURE_MAX_SIDE = 720;
const REDRAWN_MAX_BYTES = 600_000;

/** How the image scanner names a picture that the AI server stopped. */
const STOPPED = /^picture stopped: [a-z]{2,20}$/;

/** What the first step answers: the video is whole at the converting server; a step could not be done now; or the video cannot be checked at all. */
const SENT = 'sent';
const LATER = 'later';
const BROKEN = 'broken';

/**
 * Step 1: passes the video on to the converting server, part after part.
 * The first part is asked for at byte 0: a converting server that has
 * the file's beginning from an earlier try answers where the file
 * stands, and the sending goes on from there. A part holds whole pieces,
 * as many as VIDEO_PART_BYTES takes, each read from Cloudflare as it is
 * stored and decrypted with the check's key.
 */
async function sendVideo(check, video) {
  const id = toHex(check.checkId);
  const piecesAPart = Math.max(1, Math.floor(env.videos.partBytes / VIDEO_PIECE_BYTES));
  const pieces = piecesOf(video.bytes);
  let at = 0;
  // A part that begins where the file does not end is answered with where it stands; one such answer moves the sending there, and a second one in a row for the same place means that the two do not agree on the file.
  let moved = false;
  while (at < video.bytes) {
    if (at % VIDEO_PIECE_BYTES !== 0) return BROKEN;
    const first = at / VIDEO_PIECE_BYTES;
    const last = Math.min(first + piecesAPart, pieces) - 1;
    const from = storedPlaceOf(first, video.bytes);
    const to = storedPlaceOf(last, video.bytes);
    const read = await readRange(video.fileName, from.start, to.start + to.length - from.start, READ_MS);
    if (read.missing) return BROKEN;
    if (read.bytes === undefined) return LATER;
    const plain = [];
    for (let number = first; number <= last; number += 1) {
      const place = storedPlaceOf(number, video.bytes);
      const opened = openVideoPiece(read.bytes.subarray(place.start - from.start, place.start - from.start + place.length), check.key, video.videoId, number);
      if (opened === null) {
        console.log('anoshare: a piece of a shared video did not decrypt');
        return BROKEN;
      }
      plain.push(opened);
    }
    const part = Buffer.concat(plain);
    const passed = await addPart(id, at, video.bytes, PICTURES, null, part, PART_MS, true);
    part.fill(0);
    for (const one of plain) one.fill(0);
    if (passed.full || passed.failed) return LATER;
    if (passed.place !== undefined) {
      if (moved || passed.place === at) return BROKEN;
      moved = true;
      at = passed.place;
      continue;
    }
    moved = false;
    at = passed.received;
  }
  return SENT;
}

/**
 * Step 3: the six pictures, fetched and judged one after the other.
 * Returns { passed: true }; { stopped }, the image scanner's words for
 * the picture that the AI server stopped; { later: true } when the
 * converting server, the redraw server or the AI server gave no answer
 * that can be used; or { broken: true } for a picture that is no JPEG
 * within the limits, or that the redraw server could not open.
 */
async function judgePictures(id, sizes) {
  for (let number = 1; number <= sizes.length; number += 1) {
    const fetched = await readPicture(id, number, sizes[number - 1], PICTURE_MS);
    if (fetched.failed) return { later: true };
    const picture = { contentType: 'image/jpeg', bytes: fetched.bytes };
    if (pictureProblem(picture, PICTURE_MAX_SIDE) !== null) return { broken: true };
    const scanned = await scanPicture(picture, PICTURE_MAX_SIDE, REDRAWN_MAX_BYTES);
    if (scanned.refusal) {
      if (scanned.refusal.status === 503) return { later: true };
      return STOPPED.test(scanned.refusal.reason) ? { stopped: scanned.refusal.reason } : { broken: true };
    }
  }
  return { passed: true };
}

/**
 * Steps 4 and 5: the end of a check. `outcome` is 'shared', 'stopped' or
 * 'failed'. The converting server is told first to delete what it has;
 * when it does not answer, the check is tried again, unless it is given
 * up. Then one transaction deletes the check's row and writes what
 * follows from the outcome. A row that is gone by then was ended by
 * another server's timer, or its owner took the keeper out of its last
 * circle: nothing is written.
 */
async function finish(check, outcome, giveUp = false) {
  if (!(await deleteUpload(toHex(check.checkId), DELETE_MS)) && !giveUp) return tryCheckAgain(check.checkId, AGAIN_SECONDS);
  const ended = await withTransaction(async (client) => {
    await lockOwner(client, check.ownerId);
    const row = await endCheck(client, check.checkId);
    if (row === null) return null;
    row.key?.fill(0);
    if (outcome !== 'shared') {
      await notifyOfShare(client, check.ownerId, outcome === 'stopped' ? 'anoshareVideoStopped' : 'anoshareVideoFailed', check.keeperId, null);
      await raiseNumbers(client, [check.ownerId]);
      return outcome;
    }
    // The circles of the request that are still the owner's: one that the owner deleted meanwhile gets nothing.
    const circles = [];
    for (const one of row.circles) {
      const circleId = decodeId(one.circleId);
      const keys = Buffer.from(one.keys, 'hex');
      if (circleId !== null && (await findOwnCircle(check.ownerId, circleId, client)) !== null) circles.push({ circleId, keys });
    }
    if (circles.length === 0) {
      await raiseNumbers(client, [check.ownerId]);
      return 'no circle left';
    }
    // The people's notification names the owner by the username that the check's row holds: nothing of anopods is read inside this transaction.
    await writeShared(client, { ownerId: check.ownerId, username: row.username, keeperId: check.keeperId, circles });
    await notifyOfShare(client, check.ownerId, 'anoshareVideoShared', check.keeperId, null);
    return outcome;
  });
  if (ended !== null) console.log(`anoshare: the check of a shared video ended: ${ended}`);
  return undefined;
}

/** One taken check: asks the converting server where it stands, and acts on the answer. */
async function carryOn(check) {
  if (check.key === null || Date.now() - check.createdAt.getTime() > CHECK_GIVE_UP_MINUTES * 60_000) return finish(check, 'failed', true);
  const video = await findVideoOfKeeper(check.keeperId);
  if (video === null) return finish(check, 'failed', true);
  const id = toHex(check.checkId);
  const limits = { maxBytes: VIDEO_MAX_BYTES, maxSide: VIDEO_MAX_SIDE, maxSeconds: env.videos.maxSeconds, pictureMaxBytes: PICTURE_MAX_BYTES };
  const stands = await stateOf(id, PICTURES, limits, STATE_MS);
  if (stands.failed) return tryCheckAgain(check.checkId, AGAIN_SECONDS);
  if (stands.state === 'refused' || stands.state === 'failed') return finish(check, 'failed');
  // The converting server does not have the file, or not all of it: it is passed on. The work takes its minutes, so the check is held for them, unless another server's timer has taken it since.
  if (stands.unknown || stands.state === 'receiving') {
    if (!(await holdCheck(check.checkId, check.dueAt, WORK_HOLD_SECONDS))) return undefined;
    const sent = await sendVideo(check, video);
    if (sent === BROKEN) return finish(check, 'failed');
    return tryCheckAgain(check.checkId, sent === SENT ? 1 : AGAIN_SECONDS);
  }
  // The pictures are not taken yet: the hold of the taking runs out by itself, and a timer asks again.
  if (stands.state !== 'done') return undefined;
  if (!(await holdCheck(check.checkId, check.dueAt, WORK_HOLD_SECONDS))) return undefined;
  const judged = await judgePictures(id, stands.pictures);
  if (judged.later) return tryCheckAgain(check.checkId, AGAIN_SECONDS);
  return finish(check, judged.passed ? 'shared' : judged.stopped ? 'stopped' : 'failed');
}

/**
 * One run of the checks, which the timer of the videos calls as one of
 * its steps: up to CHECKS_A_RUN checks are taken and carried on, one
 * after the other. A check whose step fails leaves one line in the log,
 * and the checks after it get their turn. Nothing is taken while keepers
 * are off.
 */
export async function carryChecks() {
  if (!keepersAreOn()) return;
  for (const check of await takeChecks(CHECKS_A_RUN, ASK_HOLD_SECONDS)) {
    try {
      await carryOn(check);
    } catch (err) {
      console.error(`anoshare: a check failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    } finally {
      check.key?.fill(0);
    }
  }
}
