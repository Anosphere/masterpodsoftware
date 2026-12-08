import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for paying on a business site (spec section 45): site_pay_accounts,
 * site_pay_buttons and site_payments. Ids are 32-byte Buffers, matching
 * the BYTEA columns. An amount is a BIGINT of millionths of an anos,
 * which pg hands out as a string; here it is a BigInt.
 *
 * A payment's row is written before its transfer is sent to a validator
 * and begins as "processing". It becomes "complete" when the validators
 * say that the transfer is written. It never goes back. A third state,
 * "before", is for a row that is no payment: three validators say that
 * its transfer was written before the row was.
 *
 * A write is held to the order in which db/schema.sql locks its tables
 * at an update. Of the tables that a transaction touches here the file
 * locks two against writers: notifications, early, and site_payments,
 * last of all. So the write that makes a payment complete locks the
 * payment's ROW first (lockPayment: a row lock, which no run of the file
 * waits for), then writes its notification, and changes the row last. A
 * statement that writes site_payments and could wait for a row that
 * another transaction holds would hold the table as a writer while it
 * waits, and the file waits for every writer: with a completion that
 * holds the row and waits for notifications, that is a ring of three. So
 * the statements that write rows they have not locked, the two claims,
 * the release of a claim, the mark of a row as no payment (markBefore)
 * and the delete of a row that is given up, skip a row that is held
 * (SKIP LOCKED) and never wait for one.
 * site_pay_accounts and
 * site_pay_buttons the file never locks against a writer: they have no
 * index of their own and no trigger.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first where they are
 * part of a transaction.
 */

/**
 * The number that names the advisory locks of this file among all
 * advisory locks of the database: the spec's section.
 */
const PAY_LOCKS = 45;

/**
 * Makes the writes of one pod come one after the other: an advisory lock
 * of PostgreSQL, named by the first four bytes of the pod's id and held
 * until the transaction ends. Three transactions take it before anything
 * else: a payment's start, by the paying pod, which makes the hour's
 * count exact; a new pay button, by the business, which makes the count
 * of its buttons exact; and the write that makes a payment complete, by
 * the business that is paid, which lets the second of two payments find
 * the notification that the first one wrote. It locks no row and no
 * table, so no run of db/schema.sql waits for it. Two pods whose ids
 * begin with the same four bytes wait for each other, which costs a
 * moment and nothing else.
 */
export async function lockPod(client, anopodId) {
  await client.query(`SELECT pg_advisory_xact_lock($1::int, ('x' || encode(substring($2::bytea from 1 for 4), 'hex'))::bit(32)::int)`, [PAY_LOCKS, anopodId]);
}

/** The account that the business `anopodId` picked to be paid into, as a Buffer, or null when it has picked none. */
export async function findPayAccount(anopodId, db = pool) {
  const { rows } = await db.query('SELECT account_id FROM site_pay_accounts WHERE anopod_id = $1', [anopodId]);
  return rows.length === 0 ? null : rows[0].account_id;
}

/** Writes the account that the business `anopodId` is paid into: its first pick, or the new one in the place of the one before. */
export async function setPayAccount(anopodId, accountId) {
  await pool.query(
    `INSERT INTO site_pay_accounts (anopod_id, account_id) VALUES ($1, $2)
     ON CONFLICT (anopod_id) DO UPDATE SET account_id = EXCLUDED.account_id`,
    [anopodId, accountId],
  );
}

/** Takes the pick of the business `anopodId` away: from then on nobody can pay on its site. Nothing happens when it had none. */
export async function clearPayAccount(anopodId) {
  await pool.query('DELETE FROM site_pay_accounts WHERE anopod_id = $1', [anopodId]);
}

/** A pay button in its wire form (spec section 45): { buttonId, what, amount }, the amount a decimal string of millionths. */
function buttonFromRow(row) {
  return { buttonId: toHex(row.button_id), what: row.what, amount: String(row.amount) };
}

/** The pay buttons of the business `anopodId` in their wire form, in the order they were made. */
export async function listPayButtons(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT button_id, what, amount FROM site_pay_buttons
     WHERE anopod_id = $1
     ORDER BY created_at, button_id`,
    [anopodId],
  );
  return rows.map(buttonFromRow);
}

/** The pay button `buttonId` of the business `anopodId`: { what, amount }, the amount a BigInt, or null when the business has no such button. */
export async function findPayButton(anopodId, buttonId, db = pool) {
  const { rows } = await db.query('SELECT what, amount FROM site_pay_buttons WHERE anopod_id = $1 AND button_id = $2', [anopodId, buttonId]);
  return rows.length === 0 ? null : { what: rows[0].what, amount: BigInt(rows[0].amount) };
}

/** How many pay buttons the business `anopodId` has, on `client`. A new button's transaction reads it after lockPod, so the number holds until that transaction ends. */
export async function countPayButtons(client, anopodId) {
  const { rows } = await client.query('SELECT count(*)::int AS buttons FROM site_pay_buttons WHERE anopod_id = $1', [anopodId]);
  return rows[0].buttons;
}

/** Writes one pay button on `client`: { anopodId, buttonId, what, amount }, the amount a BigInt. */
export async function insertPayButton(client, row) {
  await client.query('INSERT INTO site_pay_buttons (anopod_id, button_id, what, amount) VALUES ($1, $2, $3, $4)', [
    row.anopodId,
    row.buttonId,
    row.what,
    row.amount.toString(),
  ]);
}

/** Writes new words and a new amount (a BigInt) onto the pay button `buttonId` of the business `anopodId`. Returns true when the business has such a button. */
export async function updatePayButton(anopodId, buttonId, what, amount) {
  const { rowCount } = await pool.query('UPDATE site_pay_buttons SET what = $3, amount = $4 WHERE anopod_id = $1 AND button_id = $2', [
    anopodId,
    buttonId,
    what,
    amount.toString(),
  ]);
  return rowCount === 1;
}

/** Deletes the pay button `buttonId` of the business `anopodId`. Returns true when the business had such a button. A payment that was made by it keeps its own copy of the words. */
export async function deletePayButton(anopodId, buttonId) {
  const { rowCount } = await pool.query('DELETE FROM site_pay_buttons WHERE anopod_id = $1 AND button_id = $2', [anopodId, buttonId]);
  return rowCount === 1;
}

const PAYMENT_COLUMNS = `transaction_id, seq, anopod_id_to, anopod_id, account_id, account_id_to, amount,
       button_id, what, quantity, state, chain_position, created_at, checked_at, completed_at`;

/** A site_payments row in camelCase. Byte columns stay Buffers, the amount is a BigInt, the position a number or null. */
function paymentRow(row) {
  return {
    transactionId: row.transaction_id,
    seq: Number(row.seq),
    anopodIdTo: row.anopod_id_to,
    anopodId: row.anopod_id,
    accountId: row.account_id,
    accountIdTo: row.account_id_to,
    amount: BigInt(row.amount),
    buttonId: row.button_id,
    what: row.what,
    quantity: row.quantity,
    state: row.state,
    chainPosition: row.chain_position === null ? null : Number(row.chain_position),
    createdAt: row.created_at,
    checkedAt: row.checked_at,
    completedAt: row.completed_at,
  };
}

/** The payment whose transfer has the id `transactionId`, or null. */
export async function findPayment(transactionId, db = pool) {
  const { rows } = await db.query(`SELECT ${PAYMENT_COLUMNS} FROM site_payments WHERE transaction_id = $1`, [transactionId]);
  return rows.length === 0 ? null : paymentRow(rows[0]);
}

/**
 * The same row on `client`, locked until the transaction ends, or null.
 * The write that makes a payment complete reads the row this way before
 * it writes anything, so of two such writes for one payment the second
 * finds it complete. It is a row lock: it waits for no run of
 * db/schema.sql, and none waits for it (the head of this file has the
 * order).
 */
export async function lockPayment(client, transactionId) {
  const { rows } = await client.query(`SELECT ${PAYMENT_COLUMNS} FROM site_payments WHERE transaction_id = $1 FOR UPDATE`, [transactionId]);
  return rows.length === 0 ? null : paymentRow(rows[0]);
}

/** How many payments `anopodId` started in the last `minutes` minutes, over all sites, on `client`. A payment's start reads it after lockPod, so the number holds until that transaction ends. A row that was deleted since is not counted. */
export async function countPaymentsSince(client, anopodId, minutes) {
  const { rows } = await client.query(
    'SELECT count(*)::int AS payments FROM site_payments WHERE anopod_id = $1 AND created_at > now() - make_interval(mins => $2)',
    [anopodId, minutes],
  );
  return rows[0].payments;
}

/**
 * Writes one payment on `client`, as processing: { transactionId,
 * anopodIdTo, anopodId, accountId, accountIdTo, amount (a BigInt),
 * buttonId (or null), what (or null), quantity }. A transfer that has a
 * row already throws a unique violation (db/transaction.js
 * isUniqueViolation). It is the last statement of its transaction: of the
 * tables that db/schema.sql locks, site_payments is written last.
 */
export async function insertPayment(client, row) {
  await client.query(
    `INSERT INTO site_payments (transaction_id, anopod_id_to, anopod_id, account_id, account_id_to, amount, button_id, what, quantity)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [row.transactionId, row.anopodIdTo, row.anopodId, row.accountId, row.accountIdTo, row.amount.toString(), row.buttonId, row.what, row.quantity],
  );
}

/**
 * Marks the payment complete on `client`, with the position of its
 * transfer on the validators' chain, and gives it a new running number:
 * a business's payments are handed out by that number, the highest
 * first, so a payment stands first in the list at the moment it is
 * complete, however long ago it began. The caller holds the row
 * (lockPayment) and has written the notification before: this is the
 * transaction's last statement. Returns completed_at.
 */
export async function markComplete(client, transactionId, chainPosition) {
  const { rows } = await client.query(
    `UPDATE site_payments SET state = 'complete', completed_at = now(), chain_position = $2, seq = nextval('site_payment_seq')
     WHERE transaction_id = $1
     RETURNING completed_at`,
    [transactionId, chainPosition],
  );
  return rows[0].completed_at;
}

/**
 * The payments of the business `anopodId` that it is shown, the newest
 * first, at most `limit`, in their wire form (spec section 45): the ones
 * that are complete, and the ones that are still processing and began
 * less than `shownMinutes` minutes ago. The order is the running
 * number's: a complete payment stands where it was completed, one that
 * is processing where it began. `before`, when it is not null, keeps the
 * payments with a running number below it: how a page reads older ones.
 * A payment is { transactionId, seq, state, amount, what,
 * quantity, byButton, createdAt, completedAt, from }; `from` is the pod
 * that pays, { anopodId, username, firstName, lastName, business }, read
 * from its own row at this read. `what` is null for a payment by the
 * open Pay that is not complete yet: the payer's own words are handed
 * out with a payment that went through, and not before.
 *
 * anopods and business_pods come first and in this order, which is the
 * order in which db/schema.sql locks them whole at an update
 * (src/anobox/anobox.queries.js says why).
 */
export async function listPaymentsOf(anopodId, before, limit, shownMinutes) {
  const { rows } = await pool.query(
    `SELECT p.transaction_id, p.seq, p.state, p.amount, p.what, p.quantity, p.button_id, p.created_at, p.completed_at,
            a.anopod_id AS payer_id, a.username, a.first_name, a.last_name, (b.anopod_id IS NOT NULL) AS business
     FROM anopods a
     LEFT JOIN business_pods b ON b.anopod_id = a.anopod_id
     JOIN site_payments p ON p.anopod_id = a.anopod_id
     WHERE p.anopod_id_to = $1
       AND (p.state = 'complete' OR (p.state = 'processing' AND p.created_at > now() - make_interval(mins => $4)))
       AND ($2::bigint IS NULL OR p.seq < $2::bigint)
     ORDER BY p.seq DESC
     LIMIT $3`,
    [anopodId, before, limit, shownMinutes],
  );
  return rows.map((row) => ({
    transactionId: toHex(row.transaction_id),
    seq: Number(row.seq),
    state: row.state,
    amount: String(row.amount),
    what: row.state === 'complete' || row.button_id !== null ? row.what : null,
    quantity: row.quantity,
    byButton: row.button_id !== null,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at === null ? null : row.completed_at.toISOString(),
    from: { anopodId: toHex(row.payer_id), username: row.username, firstName: row.first_name, lastName: row.last_name, business: row.business },
  }));
}

/**
 * Takes up to `limit` payments that are due for the clock's question to
 * the validators, and writes on each that it was taken now (checked_at).
 * A payment is due when it is processing, began more than
 * `beat.afterSeconds` seconds ago, and was not taken lately. Not lately
 * is: never; in its first `beat.shownMinutes` minutes, more than
 * `beat.everySeconds` seconds ago; when its last ask settled nothing
 * (unanswered, releaseClaim), more than `beat.everySeconds` seconds ago
 * too, whatever its age; after its first minutes, not yet since they
 * ended, so the first ask after a payment has left the business's list
 * comes with the next run and not an hour later; and from then on, more
 * than `beat.laterEveryMinutes` minutes ago. The young ones come first,
 * then the ones that were taken longest ago. One statement, which holds
 * nothing afterwards; a row that another server's clock or a completion
 * holds at that moment is skipped (SKIP LOCKED), so three masterpods
 * that run the clock do not ask about the same payment at the same
 * moment, and the statement never waits for a row (the head of this
 * file says why that matters). Returns the rows taken.
 */
export async function claimDue(limit, beat) {
  const { rows } = await pool.query(
    `UPDATE site_payments SET checked_at = now(), unanswered = false
     WHERE transaction_id IN (
       SELECT transaction_id FROM site_payments
       WHERE state = 'processing'
         AND created_at < now() - make_interval(secs => $2)
         AND (checked_at IS NULL
              OR (created_at > now() - make_interval(mins => $3) AND checked_at < now() - make_interval(secs => $4))
              OR (unanswered AND checked_at < now() - make_interval(secs => $4))
              OR (created_at <= now() - make_interval(mins => $3) AND checked_at < created_at + make_interval(mins => $3))
              OR checked_at < now() - make_interval(mins => $5))
       ORDER BY (created_at > now() - make_interval(mins => $3)) DESC, checked_at NULLS FIRST, created_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED)
     RETURNING ${PAYMENT_COLUMNS}`,
    [limit, beat.afterSeconds, beat.shownMinutes, beat.everySeconds, beat.laterEveryMinutes],
  );
  return rows.map(paymentRow);
}

/**
 * Takes one payment for the question of its payer's wallet
 * (/confirm-site-payment), and writes on it that it was taken now. Only
 * a payment that is processing, began less than `minutes` minutes ago
 * and was not taken in the last `seconds` seconds: so one payment
 * brings one ask of the validators every few seconds at the most,
 * however often its payer asks, and a payer's asks end with the minutes
 * in which the business is shown the payment; after them the clock
 * alone asks. One statement that skips a held row, as claimDue does.
 * Returns the row taken, or null.
 */
export async function claimOne(transactionId, seconds, minutes) {
  const { rows } = await pool.query(
    `UPDATE site_payments SET checked_at = now(), unanswered = false
     WHERE transaction_id IN (
       SELECT transaction_id FROM site_payments
       WHERE transaction_id = $1 AND state = 'processing'
         AND created_at > now() - make_interval(mins => $3)
         AND (checked_at IS NULL OR checked_at < now() - make_interval(secs => $2))
       FOR UPDATE SKIP LOCKED)
     RETURNING ${PAYMENT_COLUMNS}`,
    [transactionId, seconds, minutes],
  );
  return rows.length === 0 ? null : paymentRow(rows[0]);
}

/**
 * Writes on a payment that the ask which the clock took it for settled
 * nothing (unanswered), so that it does not count as the ask: the
 * payment is due again `beat.everySeconds` seconds after it was taken,
 * which is the clock's next run, or the one after it when the run that
 * took it ran long, whatever the payment's age. Without
 * this a payment that the validators could not be asked about in its
 * tenth minute would wait an hour for its next ask. The moment it was
 * taken stays as it is: so the payment is not due at once, in the next
 * round of the same run or on another server a second later, and a
 * payer's own question keeps its three seconds. `seq` is the running
 * number of the row that was taken: another payment that was started
 * under the same transfer since is left alone. A row that another
 * transaction holds is left too (SKIP LOCKED).
 */
export async function releaseClaim(transactionId, seq) {
  await pool.query(
    `UPDATE site_payments SET unanswered = true
     WHERE transaction_id IN (
       SELECT transaction_id FROM site_payments
       WHERE transaction_id = $1 AND seq = $2 AND state = 'processing'
       FOR UPDATE SKIP LOCKED)`,
    [transactionId, seq],
  );
}

/**
 * Writes on the payment that its transfer was written before it began
 * (the state "before"): three validators have the transfer, and every
 * one of them wrote it more than the clocks' room before the payment's
 * row. From then on no list hands the row out, neither the clock nor its
 * payer's question takes it again, and it is never deleted: it is no
 * payment, and it stays as the record of who started it. `seq` is the
 * running number of the row that the validators were asked about. A row
 * that another transaction holds is left (SKIP LOCKED): the next ask
 * comes to the same. Returns true when the row was marked.
 */
export async function markBefore(transactionId, seq) {
  const { rowCount } = await pool.query(
    `UPDATE site_payments SET state = 'before'
     WHERE transaction_id IN (
       SELECT transaction_id FROM site_payments
       WHERE transaction_id = $1 AND seq = $2 AND state = 'processing'
       FOR UPDATE SKIP LOCKED)`,
    [transactionId, seq],
  );
  return rowCount === 1;
}

/**
 * Deletes the payment when it is still processing and began more than
 * `minutes` minutes ago: a row that is given up. The caller has just
 * been told by three validators that no plain transfer with that id is
 * written at all. `seq`
 * is the running number of the row that the validators were asked
 * about. A row that another transaction holds at that moment is left
 * (SKIP LOCKED): the clock takes it again. Returns true when the row
 * was deleted.
 */
export async function deleteGivenUp(transactionId, seq, minutes) {
  const { rowCount } = await pool.query(
    `DELETE FROM site_payments
     WHERE transaction_id IN (
       SELECT transaction_id FROM site_payments
       WHERE transaction_id = $1 AND seq = $2 AND state = 'processing' AND created_at < now() - make_interval(mins => $3)
       FOR UPDATE SKIP LOCKED)`,
    [transactionId, seq, minutes],
  );
  return rowCount === 1;
}
