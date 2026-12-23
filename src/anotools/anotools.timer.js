import { CLOUDFLARE_MS, GOOGLE_MS, deleteFile } from './anotools.buckets.js';
import { photosAreOn } from './anotools.photos.js';
import {
  deleteDraft,
  deleteEndedDocuments,
  deleteEndedWithoutPhoto,
  deleteEntryRows,
  deleteOldCopies,
  deleteOldKeeps,
  deleteOldMakerMessages,
  deleteOldPhotoSaves,
  deletePictureRows,
  deleteToolRows,
  inTransaction,
  lockTimer,
  lockTool,
  notifyEntriesEnding,
  setTimer,
  takeEnded,
  takeEndedPictures,
  takeOldDrafts,
  toolsNearTheirEnd,
} from './anotools.queries.js';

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
 * set when the entry was saved, or when a change set the tool to keep
 * one year. From that moment no read of a tool
 * finds the entry, so it is gone for the member at once. Its row, and
 * the file of its photo in the two buckets, are still there, and no
 * record may hang on whose page is open. So once a minute this server
 * takes the ended entries and deletes them. It deletes the documents
 * that have ended and the ended pictures of the tools' own the same
 * way, the drafts of the tool maker that have waited their 24 hours,
 * and the readable copies of the tools that nobody uses. A tick does
 * nine things.
 *
 * 1. The ended entries, in rounds. First the ones with no photo, whose
 * rows are all there is of them: up to ROWS_AT_A_TIME of them a round,
 * the longest ended first, each round in one statement. A full tool can
 * have more than 100,000 of them, and when it is deleted their rows are
 * gone after a tick or two. Then the ones with a photo. A round takes up
 * to ROUND_SIZE of them, the longest ended first, in one transaction
 * that holds their rows; a row that another masterpod holds is passed
 * over and not waited for. Each photo's file is deleted at Cloudflare
 * and then at Google, the entries of a round side by side; a company's
 * answer that the file is not there counts as deleted. Then the rows of
 * the entries whose file is gone are deleted, and the transaction ends.
 * An entry whose file could not be deleted keeps its row and is taken
 * again by a later tick. A masterpod that dies in the middle of a round
 * has deleted no row, so another one takes its entries, is told that
 * their files are not there, and deletes the rows. A tick makes up to
 * ROUNDS rounds of each of the two; a round that took fewer than it
 * could, or that left a row because a file could not be deleted, is the
 * last of its kind in the tick. While a tool's photos are off, only the
 * ended entries that have no photo are taken.
 *
 * 2. The ended documents. A document of a tool that keeps one year ends
 * one year after it was made, or one year after a change that set the
 * tool to keep one year, and from that moment no read finds it.
 * Its row is deleted here, with one statement for all of them. A
 * document has no file. A member's delete and the delete of a tool
 * delete a document's row at once, so they leave nothing for the timer.
 *
 * 3. The ended pictures of the tools' own, in rounds, as the ended
 * entries that have a photo: a picture has ended when another upload
 * took its place under the same name or its tool was deleted. A round
 * takes up to ROUND_SIZE of them, deletes each one's file at Cloudflare
 * and then at Google, and then the rows of the ones whose file is gone.
 * While a tool's photos are off, no picture is taken.
 *
 * 4. The notification. A pod is told once for a tool, when the tool's
 * first entries come within 30 days of their end: one notification of
 * the kind anotoolEntriesEnding, about that tool. The table
 * anotool_timer has one row with one moment, up to which the timer has
 * looked. A tick takes that row; a masterpod that finds it held by
 * another does nothing. It looks for the entries whose end lies after
 * that moment plus 30 days and no later than now plus 30 days, which
 * are the entries that came within 30 days since the last look, writes
 * for each tool among them the notification for the tool's pod, and for an
 * anoCloudTool for everybody in it, unless
 * that pod has one about that tool already, read or unread, and sets
 * the row to now. An entry that was deleted is never told: its end
 * lies in the past. An entry with no end is never told. No
 * notification is written for a document.
 *
 * 5. The day's count. The rows of anotool_photo_saves that are older
 * than 24 hours are deleted: no count reads them any more.
 *
 * 6. The old drafts. A draft is a tool that Joy made in the tool maker
 * and that its member has not kept yet (anotools.drafts.js). It waits
 * 24 hours, counted from Joy's last change of it. A tick takes the
 * drafts that are older, DRAFTS_AT_A_TIME of them in one transaction
 * that holds their rows of anotool_drafts, and a row that another
 * masterpod, or a request of the draft's own pod, holds is passed over
 * and not waited for. Each is deleted as its member's own "Throw away"
 * deletes it, which is how /delete-anotool deletes a tool: what was
 * saved while the draft was tried gets its end at that moment, the rows of
 * a draft that is an anoCloudTool go from its three tables too, and the
 * things above delete the rows and the files at the next tick, since a
 * tick does them before this one. A tick makes up to ROUNDS such
 * rounds.
 *
 * 7. The kept tools of 24 hours. The rows of anotool_keeps that are
 * older than 24 hours are deleted: no count reads them any more.
 *
 * 8. The readable copies (anotools.readable.js). A copy whose tool was
 * not used for five minutes is deleted, with all its entries: from then
 * on a statement finds what the tool saved encrypted alone. A tick
 * deletes all such copies, in rounds of COPIES_AT_A_TIME, but for one
 * that a press is using at that moment: it is passed over and not waited
 * for. So a copy is gone about six minutes after the last use. It is the
 * first thing that a tick does, because the rounds of the entries with a
 * photo can wait for the two buckets. A tick that comes while the one
 * before it still waits there does nothing, and then the copies wait for
 * another masterpod's tick.
 *
 * 9. The old messages of the tool maker. A pod's row of
 * tool_maker_messages says where its last message in the tool maker
 * stands, and holds Joy's answer to it (anotools.maker.js). The rows
 * whose message came more than 24 hours ago are deleted, with one
 * statement, but for one whose message is still under way.
 *
 * Three masterpods run the timer at once on prod1, prod2 and prod3. One
 * tick at a time in a process: a tick that comes while one is under way
 * does nothing. Each of the nine things is tried by itself: one that
 * throws logs the error and the others run, and so does the next tick.
 *
 * The log gets one line for a tick that deleted or told something, with
 * the numbers alone, but none for one that deleted readable copies, rows
 * of the day's count, rows of the kept tools of 24 hours or old messages
 * of the tool maker and nothing
 * else. It gets one line for a call to a bucket that failed,
 * with the company, the call and its status (anotools.buckets.js). No
 * file's name, no id of a pod and no id of a tool goes into it.
 */

/** How often the timer ticks, in milliseconds. */
const TIMER_EVERY_MS = 60_000;

/** How many rounds one tick makes at most, of the ended entries with no photo, of those with one, of the ended pictures and of the old drafts each. */
const ROUNDS = 10;

/** How many ended entries with no photo one round deletes, and how many entries with a photo, or pictures, one round takes: for each of these the two buckets are asked. */
const ROWS_AT_A_TIME = 10_000;
const ROUND_SIZE = 50;

/** How many old drafts one round takes. A draft is a whole tool, so a round takes fewer of them. */
const DRAFTS_AT_A_TIME = 20;

/** How many readable copies one round deletes. A copy can have 100,000 rows and more, and a list that asks for one of them at that moment waits for the round. */
const COPIES_AT_A_TIME = 5;

let timer = null;
let ticking = false;

/** Deletes one ended entry's file, or one ended picture's, at Cloudflare and then at Google: true when it is gone at both. */
async function fileGone(entry) {
  if (!(await deleteFile('cloudflare', entry.fileName, CLOUDFLARE_MS))) return false;
  return deleteFile('google', entry.fileName, GOOGLE_MS);
}

/**
 * One round of the ended entries that have a photo: { taken, deleted },
 * how many it took and how many of their rows it deleted. Its
 * transaction, the one of a round of the ended pictures and the one of
 * the notification below are each one whose client listens for the loss
 * of its connection (inTransaction, anotools.queries.js): a tick's first
 * statement to the database is a BEGIN, also in the minute after the
 * database went away, and a round holds its rows while the two buckets
 * are asked, for seconds.
 */
async function round() {
  return inTransaction(async (client) => {
    const entries = await takeEnded(client, ROUND_SIZE);
    const gone = await Promise.all(entries.map(fileGone));
    const deleted = await deleteEntryRows(client, entries.filter((_, index) => gone[index]).map((entry) => entry.entryId));
    return { taken: entries.length, deleted };
  });
}

/** 1. The ended entries: the rounds. Returns how many rows were deleted. */
async function deleteEnded() {
  let deleted = 0;
  for (let n = 0; n < ROUNDS; n += 1) {
    const gone = await inTransaction((client) => deleteEndedWithoutPhoto(client, ROWS_AT_A_TIME));
    deleted += gone;
    if (gone < ROWS_AT_A_TIME) break;
  }
  if (!photosAreOn()) return deleted;
  for (let n = 0; n < ROUNDS; n += 1) {
    const one = await round();
    deleted += one.deleted;
    if (one.taken < ROUND_SIZE || one.deleted < one.taken) break;
  }
  return deleted;
}

/** One round of the ended pictures of the tools' own: { taken, deleted }, how many pictures it took and how many of their rows it deleted. A picture whose file could not be deleted keeps its row and is taken again by a later tick. */
async function pictureRound() {
  return inTransaction(async (client) => {
    const pictures = await takeEndedPictures(client, ROUND_SIZE);
    const gone = await Promise.all(pictures.map(fileGone));
    const deleted = await deletePictureRows(client, pictures.filter((_, index) => gone[index]).map((picture) => picture.pictureId));
    return { taken: pictures.length, deleted };
  });
}

/** 3. The ended pictures of the tools' own: the rounds. Returns how many rows were deleted; 0 while a tool's photos are off. */
async function deleteEndedPictures() {
  if (!photosAreOn()) return 0;
  let deleted = 0;
  for (let n = 0; n < ROUNDS; n += 1) {
    const one = await pictureRound();
    deleted += one.deleted;
    if (one.taken < ROUND_SIZE || one.deleted < one.taken) break;
  }
  return deleted;
}

/** 4. The notification. Returns how many were written; 0 also when another masterpod held the timer's row. */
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

/**
 * One round of the old drafts: how many it took and deleted. Its
 * transaction is one whose client listens for the loss of its
 * connection, as a round of the ended entries is. A draft's own row of
 * anotools is locked before its rows are deleted, so a press that saves
 * into the draft at that moment comes before the delete or finds the
 * tool gone, as with /delete-anotool.
 */
async function draftRound() {
  return inTransaction(async (client) => {
    const drafts = await takeOldDrafts(client, DRAFTS_AT_A_TIME);
    for (const draft of drafts) {
      if (await lockTool(client, draft.toolId)) await deleteToolRows(client, draft.toolId);
      await deleteDraft(client, draft.toolId);
    }
    return drafts.length;
  });
}

/** 6. The old drafts: the rounds. Returns how many drafts were deleted. */
async function deleteOldDrafts() {
  let deleted = 0;
  for (let n = 0; n < ROUNDS; n += 1) {
    const taken = await draftRound();
    deleted += taken;
    if (taken < DRAFTS_AT_A_TIME) break;
  }
  return deleted;
}

/** 8. The readable copies of the tools that were not used for five minutes: the rounds. Returns how many were deleted. */
async function deleteUnusedCopies() {
  let deleted = 0;
  let taken = 0;
  do {
    taken = await inTransaction((client) => deleteOldCopies(client, COPIES_AT_A_TIME));
    deleted += taken;
  } while (taken === COPIES_AT_A_TIME);
  return deleted;
}

/** One of a tick's nine things: what it returns, or 0 after one line in the log when it throws. The line holds PostgreSQL's code for the error, or the error's name, and never its words. */
async function attempt(which, run) {
  try {
    return await run();
  } catch (err) {
    console.error(`anotools timer: ${which} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return 0;
  }
}

/**
 * One tick: the unused readable copies, the ended entries, the ended
 * documents, the ended pictures, the notification, the day's count, the
 * old drafts, the kept tools of 24 hours, the old messages of the tool
 * maker. Returns { copies, deleted,
 * documents, pictures, told, swept, drafts, keeps, messages }: how many readable
 * copies, entries' rows, documents' rows and pictures' rows were
 * deleted, how many notifications were written, how many rows of the
 * day's count were deleted, how many old drafts were deleted, how
 * many rows of the kept tools of 24 hours, and how many old messages of
 * the tool maker; all 0 for a tick that came
 * while one was under way. Never throws.
 */
export async function tick() {
  const done = { copies: 0, deleted: 0, documents: 0, pictures: 0, told: 0, swept: 0, drafts: 0, keeps: 0, messages: 0 };
  if (ticking) return done;
  ticking = true;
  try {
    done.copies = await attempt('the unused readable copies', deleteUnusedCopies);
    done.deleted = await attempt('the ended entries', deleteEnded);
    done.documents = await attempt('the ended documents', deleteEndedDocuments);
    done.pictures = await attempt('the ended pictures', deleteEndedPictures);
    done.told = await attempt('the notification', tell);
    done.swept = await attempt("the day's count", deleteOldPhotoSaves);
    done.drafts = await attempt('the old drafts', deleteOldDrafts);
    done.keeps = await attempt('the kept tools of 24 hours', deleteOldKeeps);
    done.messages = await attempt('the old messages of the tool maker', deleteOldMakerMessages);
    if (done.deleted > 0 || done.documents > 0 || done.pictures > 0 || done.told > 0 || done.drafts > 0) {
      console.log(
        `anotools timer: ${done.deleted} ended entries deleted, ${done.documents} ended documents deleted, ${done.pictures} ended pictures deleted, ${done.told} notifications written, ${done.swept} rows of the day's count deleted, ${done.drafts} old drafts deleted, ${done.keeps} rows of the kept tools of 24 hours deleted, ${done.copies} unused readable copies deleted, ${done.messages} old messages of the tool maker deleted`,
      );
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
