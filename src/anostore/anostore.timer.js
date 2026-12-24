import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
import { findAddedToolForTimer, listIdleData, lockIdleData } from './anostore.queries.js';
import { close } from './anostore.records.js';

/**
 * The timer of the anoStore, in the shape of the anoTools' timer: one
 * tick at boot, then every TIMER_EVERY_MS, started from src/server.js
 * after listen and stopped in its shutdown.
 *
 * It closes the data stores that nobody has used for
 * ANOSTORE_MINUTES_OPEN minutes. A data store's records are rows that
 * are not encrypted while its tool is in use; no record may hang on
 * whose page is open, so this server looks by itself, once a minute.
 * For each such data store it does this in one transaction: it takes
 * the data store's row, and passes over one that another masterpod
 * holds; it reads all records and encrypts them as one blob, to the
 * public key of the added tool, the tool's own for an anoCloudTool and
 * the owner's anoPod's for any other, when something was written since
 * the newest blob; it deletes the oldest blob when the tool then has
 * more than ANOSTORE_BLOBS_KEPT; and it deletes the rows. Because all
 * of it is one transaction, a masterpod that dies in the middle, or a
 * database that changes its leader, loses nothing: the rows are still
 * there, and a later tick takes the data store again.
 *
 * A tick closes at most TOOLS_A_TICK data stores, the longest unused
 * first, one after the other. The closing of a large data store takes
 * many seconds, and a tick that is still at work when the next one
 * comes makes that one do nothing.
 */

const TIMER_EVERY_MS = 60_000;
const TOOLS_A_TICK = 200;

let timer = null;
let busy = false;

/** One tick: closes the idle data stores. Never throws: a data store whose closing fails is taken again by a later tick. */
export async function tick() {
  if (busy) return;
  busy = true;
  try {
    for (const { toolId } of await listIdleData(env.anostore.minutesOpen, TOOLS_A_TICK)) {
      try {
        await withTransaction(async (client) => {
          if (!(await lockIdleData(client, toolId, env.anostore.minutesOpen))) return;
          const tool = await findAddedToolForTimer(toolId, client);
          // A data store whose tool is gone is deleted with the tool, in the tool's own transaction.
          if (tool === null) return;
          await close(client, toolId, tool.recipient);
        });
      } catch (err) {
        console.log(`anostore: the closing of a data store failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
      }
    }
  } catch (err) {
    console.log(`anostore: the timer failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
  } finally {
    busy = false;
  }
}

/** Starts the timer: one tick now, then one every TIMER_EVERY_MS. */
export function startAnostoreTimer() {
  tick();
  timer = setInterval(tick, TIMER_EVERY_MS);
  timer.unref();
}

/** Stops the timer. A tick that is under way finishes its data store. */
export function stopAnostoreTimer() {
  if (timer !== null) clearInterval(timer);
  timer = null;
}
