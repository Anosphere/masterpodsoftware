import { revokeAppointment } from '../src/appointments/appointments.queries.js';
import { closePool, pool } from '../src/db/pool.js';
import { removeFromHelpChats } from '../src/help/help.queries.js';
import { decodeId, toHex } from '../src/util/ids.js';

/**
 * Ends a pod's appointment, whichever of the four roles it holds (spec
 * section 16; validator and masterPod since 2026-11-10, 16.7):
 *
 *   npm run revoke -- <anopod id, 64 hex characters>
 *
 * sets revoked_at on the pod's live appointments row, in one transaction.
 * The row stays, so who held what when is on record. The role is gone at
 * once: the masterpod refuses a revoked moderator or attestor, and
 * /get-anos-account and /check-anopod-status answer null for the pod's
 * role, whichever of the four it was. The stake the pod holds at the
 * validators comes back through the guardians' fund proposal payout. A pod
 * with no live appointment is said so (exit 0). Exits 1 on an unknown id,
 * 2 on a malformed one. There is no route for this.
 *
 * A moderator is also taken out of the help chats, in the same
 * transaction, after the appointment is ended: its help invites are
 * deleted, and its wrapped key and its member row in every help chat but
 * the chat of a help request that it asked for itself
 * (removeFromHelpChats, src/help/help.queries.js). From then on this
 * server hands that pod nothing of those chats, and the wallet of every
 * person in such a chat is handed the new list of who is in it. What the
 * pod's browser received before stays in that browser. A pod that is
 * appointed again later is not put back. The start of a help chat and
 * the join of one lock the rows of appointments that they read, and the
 * update here waits for that lock: so a start or a join of the same
 * moderator comes wholly before this transaction, which then finds its
 * rows, or wholly after it, and is then refused.
 *
 * The pod's name is read before the transaction, and the transaction's
 * first statement is the write that ends the appointment: so it takes
 * the tables in the order of db/schema.sql (src/help/help.queries.js
 * says why).
 */

const anopodId = decodeId(process.argv[2]);
if (anopodId === null) {
  console.error('usage: npm run revoke -- <anopod id, 64 hex characters>');
  process.exit(2);
}
const hex = toHex(anopodId);

const client = await pool.connect();
let exitCode = 0;
try {
  const { rows } = await client.query('SELECT username FROM anopods WHERE anopod_id = $1', [anopodId]);
  if (rows.length === 0) {
    console.error(`${hex}: no anopod with this id`);
    exitCode = 1;
  } else {
    const { username } = rows[0];
    await client.query('BEGIN');
    const live = await revokeAppointment(client, anopodId);
    if (live === null) {
      await client.query('ROLLBACK');
      console.log(`${username} (${hex}): holds no appointment`);
    } else {
      const help = live === 'moderator' ? await removeFromHelpChats(client, anopodId) : null;
      await client.query('COMMIT');
      console.log(`${username} (${hex}): revoked as ${live}`);
      if (help !== null) console.log(`taken out of ${help.chats} help chats, and ${help.invites} help invites deleted`);
    }
  }
} catch (err) {
  await client.query('ROLLBACK');
  console.error(err.message);
  exitCode = 1;
} finally {
  client.release();
  await closePool();
}
process.exit(exitCode);
