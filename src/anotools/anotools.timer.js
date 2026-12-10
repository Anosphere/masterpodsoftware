import { CLOUDFLARE_MS, GOOGLE_MS, deleteFile } from './anotools.buckets.js';
import { photosAreOn } from './anotools.photos.js';
import { deleteEntryRows, deleteOldPhotoSaves, inTransaction, lockTimer, notifyEntriesEnding, setTimer, takeEnded, toolsNearTheirEnd } from './anotools.queries.js';

/**
 * The timer of the anoTools, in the shape of
 * src/site-payments/payment-clock.js: one tick at boot, then every
 * TIMER_EVERY_MS, started from src/server.js after listen and stopped
 * in its shutdown.
 *
 * It is what deletes an entry of a tool. An entry has ended when the
 * moment in its row at which it ends has passed, and three things make
 * that so: a member's delete and the delete of a tool, which set the
 * moment to now, and the year of a tool that keeps one year, which was
 * set when the entry was saved. From that moment no read of a tool
 * finds the entry, so it is gone for the member at once. Its row, and
 * the file of its photo in the two buckets, are still there, and no
 * record may hang on whose page is open. So once a minute this server
 * takes the ended entries and deletes them. A tick does three things.
 *
 * 1. The ended entries, in rounds. A round takes up to ROUND_SIZE of
 * them, the longest ended first, in one transaction that holds their
 * rows; a row that another masterpod holds is passed over and not
 * waited for. For each entry that has a photo, the photo's file is
 * deleted at Cloudflare and then at Google, the entries of a round side
 * by side; a company's answer that the file is not there counts as
 * deleted. Then the rows of the entries whose file is gone, and of the
 * entries that had none, are deleted, and the transaction ends. An
 * entry whose file could not be deleted keeps its row and is taken
 * again by a later tick. A masterpod that dies in the middle of a round
 * has deleted no row, so another one takes its entries, is told that
 * their files are not there, and deletes the rows. A tick makes up to
 * ROUNDS rounds; a round that took fewer than ROUND_SIZE entries, or
 * that left a row because a file could not be deleted, is the tick's
 * last. While a tool's photos are off, only the ended entries that have
 * no photo are taken.
 *
 * 2. The notification. A pod is told once for a tool, when the tool's
 * first entries come within 30 days of their end: one notification of
 * the kind anotoolEntriesEnding, about that tool. The table
 * anotool_timer has one row with one moment, up to which the timer has
 * looked. A tick takes that row; a masterpod that finds it held by
 * another does nothing. It looks for the entries whose end lies after
 * that moment plus 30 days and no later than now plus 30 days, which
 * are the entries that came within 30 days since the last look, writes
 * for each tool among them the notification for the tool's pod, unless
 * that pod has one about that tool already, read or unread, and sets
 * the row to now. An entry that was deleted is never told: its end
 * lies in the past. An entry with no end is never told.
 *
 * 3. The day's count. The rows of anotool_photo_saves that are older
 * than 24 hours are deleted: no count reads them any more.
 *
 * Three masterpods run the timer at once on prod1, prod2 and prod3. One
 * tick at a time in a process: a tick that comes while one is under way
 * does nothing. Each of the three things is tried by itself: one that
 * throws logs the error and the others run, and so does the next tick.
 *
 * The log gets one line for a tick that deleted or told something, with
 * the numbers alone, and one line for a call to a bucket that failed,
 * with the company, the call and its status (anotools.buckets.js). No
 * file's name, no id of a pod and no id of a tool goes into it.
 */

/** How often the timer ticks, in milliseconds. */
const TIMER_EVERY_MS = 60_000;

/** How many rounds one tick makes at most, and how many ended entries one round takes. */
const ROUNDS = 10;
const ROUND_SIZE = 50;

let timer = null;
let ticking = false;

/** Deletes one ended entry's file, at Cloudflare and then at Google: true when it is gone at both, or the entry has none. */
async function fileGone(entry) {
  if (entry.fileName === null) return true;
  if (!(await deleteFile('cloudflare', entry.fileName, CLOUDFLARE_MS))) return false;
  return deleteFile('google', entry.fileName, GOOGLE_MS);
}

/**
 * One round of the ended entries: { taken, deleted }, how many entries
 * it took and how many of their rows it deleted. Its transaction, and
 * the one of the notification below, is one whose client listens for
 * the loss of its connection (inTransaction, anotools.queries.js): a
 * tick's first statement to the database is a BEGIN, also in the minute
 * after the database went away, and a round holds its rows while the
 * two buckets are asked, for seconds.
 */
async function round(withFiles) {
  return inTransaction(async (client) => {
    const entries = await takeEnded(client, ROUND_SIZE, withFiles);
    const gone = await Promise.all(entries.map(fileGone));
    const deleted = await deleteEntryRows(client, entries.filter((_, index) => gone[index]).map((entry) => entry.entryId));
    return { taken: entries.length, deleted };
  });
}

/** 1. The ended entries: the rounds. Returns how many rows were deleted. */
async function deleteEnded() {
  const withFiles = photosAreOn();
  let deleted = 0;
  for (let n = 0; n < ROUNDS; n += 1) {
    const one = await round(withFiles);
    deleted += one.deleted;
    if (one.taken < ROUND_SIZE || one.deleted < one.taken) break;
  }
  return deleted;
}

/** 2. The notification. Returns how many were written; 0 also when another masterpod held the timer's row. */
async function tell() {
  return inTransaction(async (client) => {
    const toldUntil = await lockTimer(client);
    if (toldUntil === null) return 0;
    let written = 0;
    for (const tool of await toolsNearTheirEnd(client, toldUntil)) {
      if (await notifyEntriesEnding(client, tool.anopodId, tool.toolId)) written += 1;
    }
    await setTimer(client);
    return written;
  });
}

/** One of a tick's three things: what it returns, or 0 after one line in the log when it throws. The line holds PostgreSQL's code for the error, or the error's name, and never its words. */
async function attempt(which, run) {
  try {
    return await run();
  } catch (err) {
    console.error(`anotools timer: ${which} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return 0;
  }
}

/**
 * One tick: the ended entries, the notification, the day's count.
 * Returns { deleted, told, swept }: how many entries' rows were deleted,
 * how many notifications were written, and how many rows of the day's
 * count were deleted; all 0 for a tick that came while one was under
 * way. Never throws.
 */
export async function tick() {
  const done = { deleted: 0, told: 0, swept: 0 };
  if (ticking) return done;
  ticking = true;
  try {
    done.deleted = await attempt('the ended entries', deleteEnded);
    done.told = await attempt('the notification', tell);
    done.swept = await attempt("the day's count", deleteOldPhotoSaves);
    if (done.deleted > 0 || done.told > 0) {
      console.log(`anotools timer: ${done.deleted} ended entries deleted, ${done.told} notifications written, ${done.swept} rows of the day's count deleted`);
    }
  } finally {
    ticking = false;
  }
  return done;
}

/** Starts the timer: once now, then every TIMER_EVERY_MS. Starting it twice does nothing. */
export function startAnotoolsTimer() {
  if (timer !== null) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer; a tick already running finishes on its own. */
export function stopAnotoolsTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
