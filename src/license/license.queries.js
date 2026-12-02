import { pool } from '../db/pool.js';

/**
 * SQL for the business license (spec section 40): the record of prices,
 * license_prices, and the license column of business_pods, paid_until. Ids
 * are 32-byte Buffers, matching the BYTEA columns. A price is a BIGINT of
 * millionths of an anos, which pg hands out as a string; here it is a
 * BigInt.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default).
 */

/**
 * The record of prices, the oldest first: each { startsAt, price }, the
 * first day of the price as a Date and the price of one month in
 * millionths of an anos as a BigInt. The schema file writes the first
 * price into an empty table, so the record is empty only when its rows
 * were taken out by hand; then no price is in force and no license payment
 * is taken, until the schema file runs again.
 */
export async function listPrices(db = pool) {
  const { rows } = await db.query('SELECT starts_at, price FROM license_prices ORDER BY starts_at');
  return rows.map((row) => ({ startsAt: row.starts_at, price: BigInt(row.price) }));
}

/**
 * Writes one price of the record on `db`: `startsAt` (a Date) its first
 * day, `price` (a BigInt) the millionths of an anos that one month costs
 * from then on. A row with the same first day is replaced. The caller,
 * scripts/license-price.js, takes a first day that is still ahead and no
 * other, so no price that a payment was counted by is changed here.
 */
export async function putPrice(db, startsAt, price) {
  await db.query(
    `INSERT INTO license_prices (starts_at, price) VALUES ($1, $2)
     ON CONFLICT (starts_at) DO UPDATE SET price = EXCLUDED.price`,
    [startsAt, price.toString()],
  );
}

/**
 * Takes the price whose first day is `startsAt` (a Date) out of the record
 * on `db`. The caller, scripts/license-price.js, takes a first day that is
 * still ahead and no other. Returns true when there was such a row.
 */
export async function removePrice(db, startsAt) {
  const { rowCount } = await db.query('DELETE FROM license_prices WHERE starts_at = $1', [startsAt]);
  return rowCount === 1;
}

/**
 * The ids of the pod's spending accounts, the oldest first, as Buffers.
 * Only a spending account can pay into the fund (the validators' rule), so
 * these are the accounts a license payment can have come from.
 */
export async function listSpendingAccountIdsOf(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT account_id FROM anos_accounts
     WHERE anopod_id = $1 AND account_type = 'spending'
     ORDER BY created_at, account_id`,
    [anopodId],
  );
  return rows.map((row) => row.account_id);
}

/**
 * Writes what a count of the pod's license payments found: the date the
 * pod is paid until (a Date, or null when nothing was bought). The date on
 * the row only moves on: a count that found no date, or one that is not
 * after the row's, leaves the row as it is. Payments are only ever added
 * to the chain and a price that has started is never changed, so a count
 * that finds an earlier date has read less: it ran at the same moment as
 * another, or its validator was behind. To take a wrong date back by hand,
 * set the column to NULL; the next count writes what the chain says.
 * Returns true when the row was written.
 */
export async function writePaidUntil(anopodId, paidUntil, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE business_pods SET paid_until = $2
     WHERE anopod_id = $1 AND (paid_until IS NULL OR paid_until < $2)`,
    [anopodId, paidUntil],
  );
  return rowCount === 1;
}
