import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
import { deleteHelpChat, listHelpChatsToDelete, lockChatRoomsForWrite, takeEndedHelpRequest } from './help.queries.js';

/**
 * The timer of the help chats, in the shape of
 * src/anotools/anotools.timer.js: one tick at boot, then every
 * TIMER_EVERY_MS, started from src/server.js after listen and stopped in
 * its shutdown.
 *
 * It deletes a help chat HELP_CHAT_KEEP_DAYS days after its help request
 * was ended: the room's row, the member rows, the wrapped keys, the
 * messages and the photos that were sent into it. Until then the member who asked and the moderators who were
 * in the chat can still read it. A chat's entry in a chat list carries
 * the moment before which nothing is deleted. The help request's own row
 * stays for good.
 *
 * A tick reads the chats that are old enough, the longest ended first,
 * CHATS_AT_A_TICK at the most, and deletes them one by one, each in a
 * transaction of its own. That transaction takes the help request's row
 * first, with a lock that waits for nobody: three masterpods run the
 * timer at once on prod1, prod2 and prod3, and of those that come to the
 * same chat at the same moment one deletes it and the others pass it
 * over. One that comes to it later finds no row left to delete. Then it
 * takes the lock on chat_rooms that a write takes, and deletes the rows
 * in the order that the head of the help block in db/schema.sql gives.
 *
 * One tick at a time in a process: a tick that comes while one is under
 * way does nothing. A chat whose delete fails is left whole, since its
 * transaction is rolled back, and does not hold back the chats after it;
 * the next tick comes to it again. A tick in which something failed logs
 * one line and the next tick runs. The log gets one line for a tick that
 * deleted a chat, with the number alone: no id of a chat, of a help
 * request or of a pod goes into it.
 */

/** How often the timer ticks, in milliseconds. */
const TIMER_EVERY_MS = 60_000;

/** How many help chats one tick deletes at the most. */
const CHATS_AT_A_TICK = 50;

let timer = null;
let ticking = false;

/** Deletes one help chat that is old enough, in a transaction of its own: true when this tick deleted it. */
async function deleteOne(chat) {
  return withTransaction(async (client) => {
    if (!(await takeEndedHelpRequest(client, chat.helpRequestId, env.helpChatKeepDays))) return false;
    await lockChatRoomsForWrite(client);
    return deleteHelpChat(client, chat.chatRoomId, chat.helpRequestId);
  });
}

/**
 * One tick: the help chats whose help request was ended more than
 * HELP_CHAT_KEEP_DAYS days ago are deleted. Returns { deleted }, how many
 * chats this tick deleted; 0 for a tick that came while one was under
 * way. Never throws: a failure is one line in the log, for the read of
 * the chats or for the chats that were not deleted, with the first one's
 * reason.
 */
export async function tick() {
  const done = { deleted: 0 };
  if (ticking) return done;
  ticking = true;
  let notDeleted = 0;
  let why = null;
  try {
    for (const chat of await listHelpChatsToDelete(env.helpChatKeepDays, CHATS_AT_A_TICK)) {
      try {
        if (await deleteOne(chat)) done.deleted += 1;
      } catch (err) {
        notDeleted += 1;
        why ??= said(err);
      }
    }
  } catch (err) {
    console.error(`help timer: failed: ${said(err)}`);
  } finally {
    ticking = false;
  }
  if (notDeleted > 0) console.error(`help timer: ${notDeleted} help chats were not deleted: ${why}`);
  if (done.deleted > 0) console.log(`help timer: ${done.deleted} ended help chats deleted`);
  return done;
}

/** What a log line says of an error: PostgreSQL's code for it, or the error's name, and never its words. */
function said(err) {
  return typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error');
}

/** Starts the timer: once now, then every TIMER_EVERY_MS. Starting it twice does nothing. */
export function startHelpTimer() {
  if (timer !== null) return;
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
  void tick();
}

/** Stops the timer; a tick already running finishes on its own. */
export function stopHelpTimer() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
