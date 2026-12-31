import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
import { notify } from '../notifications/notifications.queries.js';
import { toHex } from '../util/ids.js';
import { ask } from './anocut.ask.js';
import { deleteEdit, stateOf } from './anocut.editing.js';
import { deleteOldEdits, deleteOverPlays, endAsFailed, endAsNotStarted, endAsReady, holdEdit, releaseEdit, takeEdits } from './anocut.queries.js';
import { anocutIsOn } from './anocut.service.js';

/**
 * The timer of anoCut. It runs in the primary process of each masterpod
 * (src/server.js), every ten seconds, and does what no request waits
 * for:
 *
 *   - it deletes the plays whose time is over: five minutes after the
 *     last request, thirty minutes after the start;
 *   - it deletes the edits that nothing has used for 24 hours and that
 *     are not being made, and has the editing server delete their
 *     files;
 *   - it asks the editing server where each edit that is being made
 *     stands, and acts on the answer. `waiting`, `reading` and `making`:
 *     nothing. `asking`: the edit has a sentence, and the editing server
 *     waits for the lines of the list of edits, which Google's model
 *     writes (anocut.ask.js). `done`: the row becomes `ready`, with the
 *     editing server's own facts and the finished video's, and the pod
 *     gets the notification anocutReady. `failed`, and an edit that
 *     the editing server does not have: the row becomes `failed`, with
 *     why, and the pod gets anocutFailed. `open`: the start never
 *     reached the editing server, and the row is `uploading` again.
 *
 * Three masterpods run it against one database. A row that one server's
 * timer has taken is passed over by the other two until its hold runs
 * out (takeEdits, anocut.queries.js). A server that is stopped in the
 * middle leaves the edit as it was, and a timer takes it again when the
 * hold has run out: so every step here is safe to start again. What a
 * second start of the asking costs is a second request to Google:
 * nothing of the first is kept anywhere but in the memory of the
 * process that made it.
 *
 * The asking of one edit can take minutes, while Google has no room on
 * its Flex tier. So a run does not wait for it: it starts a try and
 * goes on, and each later run starts the next try of an edit whose
 * asking has not ended. This process holds the edit for all of that
 * time, so that the other two servers leave it alone.
 */

const TIMER_EVERY_MS = 10_000;

/** How many edits one run asks the editing server about, and how many unused edits it deletes. */
const ASKED_A_RUN = 20;
const DELETED_A_RUN = 10;

/** For how many edits at the most this process asks Google at one time. An edit beyond them stays as it is, for another server's timer or a later run. */
const ASKING_AT_ONCE = 5;

/**
 * The holds, in seconds: for how long the other servers' timers pass a
 * taken edit over. ASK is for the question where the edit stands, and
 * is also how often an edit that is being made is asked about: a little
 * under the timer's ten seconds, so that the next run of a timer takes
 * it. ASKING is for one try at the asking, and is more than its steps'
 * time limits together. BETWEEN is what a try that has to be made again
 * adds to its wait: an edit stays held from one try to the next.
 */
const ASK_HOLD_SECONDS = 8;
const ASKING_HOLD_SECONDS = 360;
const BETWEEN_HOLD_SECONDS = 120;

/** The time limits of the calls, in milliseconds. */
const STATE_MS = 5_000;
const DELETE_MS = 6_000;

/** After how many seconds a try at the asking is made again when it broke off, which is what a database that does not answer makes it do. */
const BROKEN_AGAIN_SECONDS = 60;

let timer = null;
let ticking = false;

/**
 * The edits whose asking this process has begun and not ended, by their
 * ids in hex. An entry is { edit, dueAt, held, trying, notBefore }: the
 * edit's row; the moment until which this process holds it, as the
 * database handed it out; what the tries have of the edit so far
 * (anocut.ask.js); whether a try is under way; and the moment, by this
 * process's clock, before which no next try is made. What Google has
 * answered for an edit is in its entry alone, so an entry is dropped
 * only when its edit is no longer this process's to ask about.
 */
const asking = new Map();

/** What an error is called in the log: PostgreSQL's code for it, or its name. Never its own words. */
function named(err) {
  return typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error');
}

/** Writes that an edit's video is finished, and tells the pod, in one transaction. An edit that has ended meanwhile, or is deleted, is written no more, and no line is printed. */
async function endReady(edit, stands) {
  const ended = await withTransaction(async (client) => {
    const written = await endAsReady(client, edit.editId, stands.made, stands.finished);
    if (written) await notify(client, edit.anopodId, 'anocutReady', edit.editId);
    return written;
  });
  if (ended) console.log(`anocut: a video is made: ${stands.finished.bytes} bytes, ${Math.round(stands.finished.milliseconds / 1000)} s, ${stands.finished.width}x${stands.finished.height}`);
}

/** Writes that an edit's video could not be made, and tells the pod, in one transaction. `why` is `failed`, or `gone` when the editing server has the edit no more. */
async function endFailed(edit, why) {
  const ended = await withTransaction(async (client) => {
    const written = await endAsFailed(client, edit.editId, why);
    if (written) await notify(client, edit.anopodId, 'anocutFailed', edit.editId);
    return written;
  });
  if (ended) console.log(`anocut: a video was not made: ${why}`);
}

/**
 * One try at the asking of an edit that this process holds. The edit is
 * held anew for the try, and the same statement says whether the
 * minutes of the Flex tier have passed. A try that ended the asking
 * lets the edit go; one that has to be made again keeps it held until
 * the next try. An entry whose hold another server's timer has taken
 * over, or whose edit is not being made any more, is dropped. Never
 * throws. A try that broke off is one line of the log, and its entry
 * stays, with what it has: the try is made again a minute later, and
 * its first statement finds out whether this process still holds the
 * edit. Google is then not asked a second time for what it has
 * answered.
 */
async function tryAsking(entry) {
  if (entry.trying || Date.now() < entry.notBefore) return;
  entry.trying = true;
  const id = toHex(entry.edit.editId);
  try {
    const hold = await holdEdit(entry.edit.editId, entry.dueAt, ASKING_HOLD_SECONDS, env.anocut.flexMinutes);
    if (hold === null) {
      asking.delete(id);
      return;
    }
    entry.dueAt = hold.dueAt;
    const outcome = await ask({ ...entry.edit, flexOver: hold.flexOver }, entry.held);
    if (outcome.done) {
      asking.delete(id);
      await releaseEdit(entry.edit.editId, entry.dueAt);
      return;
    }
    const dueAt = await holdEdit(entry.edit.editId, entry.dueAt, outcome.wait + BETWEEN_HOLD_SECONDS);
    if (dueAt === null) {
      asking.delete(id);
      return;
    }
    entry.dueAt = dueAt;
    entry.notBefore = Date.now() + outcome.wait * 1000;
  } catch (err) {
    entry.notBefore = Date.now() + BROKEN_AGAIN_SECONDS * 1000;
    console.error(`anocut timer: the asking of an edit failed: ${named(err)}`);
  } finally {
    entry.trying = false;
  }
}

/** One taken edit that is being made: asks the editing server where it stands, and acts on the answer. */
async function carryOn(edit) {
  const stands = await stateOf(toHex(edit.editId), env.videos.maxFileBytes, STATE_MS);
  // No usable answer: the hold of the taking runs out by itself, and a timer asks again.
  if (stands.failed) return undefined;
  // The editing server does not know the edit: its files are gone.
  if (stands.unknown) return endFailed(edit, 'gone');
  if (stands.state === 'failed') return endFailed(edit, 'failed');
  if (stands.state === 'done') return endReady(edit, stands);
  if (stands.state === 'open') {
    // The row says started, and the editing server has no start: the start never reached it.
    await endAsNotStarted(edit.editId);
    return undefined;
  }
  if (stands.state === 'asking' && asking.size < ASKING_AT_ONCE && !asking.has(toHex(edit.editId))) {
    const entry = { edit, dueAt: edit.dueAt, held: { lines: null, found: null, final: null, sent: false }, trying: false, notBefore: 0 };
    asking.set(toHex(edit.editId), entry);
    // Not waited for: tryAsking never throws.
    tryAsking(entry);
  }
  // `waiting`, `reading` and `making`: nothing to do yet.
  return undefined;
}

/** Deletes the edits that nothing has used for 24 hours, and has the editing server delete the files of each, all at the same moment. A delete there that fails leaves its line in the log: the editing server deletes the files of an edit by itself 24 hours after anything last asked about it. */
async function clearOldEdits() {
  const editIds = await deleteOldEdits(DELETED_A_RUN);
  await Promise.all(editIds.map((editId) => deleteEdit(toHex(editId), DELETE_MS)));
}

/** One step of a run, which never stops the steps after it: its failure is one line of the log. */
async function step(name, run) {
  try {
    await run();
  } catch (err) {
    console.error(`anocut timer: ${name} failed: ${named(err)}`);
  }
}

/**
 * One run of the timer. The taken edits are asked about at the same
 * moment: each is one short question to the editing server and at the
 * most one small write, and an editing server that does not answer
 * holds a run up for one time limit, not for one after the other. A run
 * that is still at work when the next one is due lets that one pass. A
 * try at the asking of an edit is started and not waited for.
 */
export async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await step('the plays', deleteOverPlays);
    await step('the unused edits', clearOldEdits);
    for (const entry of asking.values()) tryAsking(entry);
    await step('the edits', async () => {
      const edits = await takeEdits(ASKED_A_RUN, ASK_HOLD_SECONDS);
      await Promise.all(edits.map((edit) => step('an edit', () => carryOn(edit))));
    });
  } finally {
    ticking = false;
  }
}

/** Starts the timer in this process. Nothing is started while anoCut is off. */
export function startAnocutTimer() {
  if (timer !== null || !anocutIsOn()) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer. A run that is at work, and a try at the asking of an edit, go on until the process ends. */
export function stopAnocutTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
