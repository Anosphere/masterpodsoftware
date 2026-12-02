import { pool, query } from '../db/pool.js';

/**
 * SQL for the anos_accounts table. Ids and blobs are Buffers of raw bytes,
 * matching the BYTEA columns; pg sends a Buffer parameter as bytea. The
 * creation is stored as JSONB, sent as JSON text; JSONB keeps the value, not
 * the key order, which is fine because the validators rebuild the signed
 * bytes canonically.
 */

/** An anos_accounts row in camelCase. Byte columns stay Buffers. */
function accountRow(row) {
  return {
    accountId: row.account_id,
    anopodId: row.anopod_id,
    accountType: row.account_type,
    keyBlob: row.key_blob,
    firstKeyBlob: row.first_key_blob,
    creation: row.creation,
    submittedAt: row.submitted_at,
    breakGlassBlob: row.break_glass_blob,
    createdAt: row.created_at,
  };
}

const COLUMNS = 'account_id, anopod_id, account_type, key_blob, first_key_blob, creation, submitted_at, break_glass_blob, created_at';


/** The row with this account id (a 32-byte Buffer), or null. */
export async function findAccount(accountId, db = pool) {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM anos_accounts WHERE account_id = $1`, [accountId]);
  return rows.length === 0 ? null : accountRow(rows[0]);
}

/**
 * For /get-anos-account and, since spec section 40, for
 * /check-fund-payment: the pod that made the account and the pod's
 * vouched flag, { anopodId, vouched }, or null when there is no such
 * account. A pod row that vanished reads as vouched false.
 */
export async function findAccountOf(accountId, db = pool) {
  const { rows } = await db.query(
    `SELECT x.anopod_id, COALESCE(a.vouched, false) AS vouched
     FROM anos_accounts x
     LEFT JOIN anopods a ON a.anopod_id = x.anopod_id
     WHERE x.account_id = $1`,
    [accountId],
  );
  return rows.length === 0 ? null : { anopodId: rows[0].anopod_id, vouched: rows[0].vouched };
}

/**
 * Locks this pod's row in anopods for the rest of the transaction on
 * `client` (SELECT ... FOR UPDATE). /create-anos-account locks it before it
 * counts, so two creations of one pod sent at the same moment wait for each
 * other and cannot both pass on the same count (spec section 17).
 * /create-listing locks it too, before it counts the pod's open listings
 * (2026-11-20, spec section 23). So do /add-alert-email and
 * /add-alert-phone, before they count the emails and the phones of the
 * pod's security alerts (2026-11-21, spec section 25). And so do five
 * routes of the anoBox (spec section 42): /create-anobox-folder before
 * it counts the pod's folders, and /move-anobox-post, /delete-anobox-post,
 * /rename-anobox-folder and /delete-anobox-folder before they read or
 * write a post's place or a folder, so that two of one pod's requests
 * about its posts and folders come one after the other.
 */
export async function lockPod(client, anopodId) {
  await client.query('SELECT 1 FROM anopods WHERE anopod_id = $1 FOR UPDATE', [anopodId]);
}

/**
 * How many anos_accounts rows this pod made in the last `days` days, counted
 * back from now(), on `client`: the number the account limit reads (spec
 * section 17). Every row of the pod's counts, also one whose creation never
 * reached a validator.
 */
export async function countAccountsSince(client, anopodId, days) {
  const { rows } = await client.query(
    'SELECT count(*)::int AS count FROM anos_accounts WHERE anopod_id = $1 AND created_at > now() - make_interval(days => $2)',
    [anopodId, days],
  );
  return rows[0].count;
}

/**
 * Inserts one account: { accountId, anopodId, accountType, keyBlob,
 * firstKeyBlob, creation }, submitted_at null. firstKeyBlob is a Buffer,
 * or null when the wallet sent none (spec section 22). A duplicate account
 * id throws a unique violation (db/transaction.js isUniqueViolation).
 */
export async function insertAccount({ accountId, anopodId, accountType, keyBlob, firstKeyBlob, creation }, db = pool) {
  await db.query(
    `INSERT INTO anos_accounts (account_id, anopod_id, account_type, key_blob, first_key_blob, creation)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [accountId, anopodId, accountType, keyBlob, firstKeyBlob, JSON.stringify(creation)],
  );
}

/**
 * Stores the first key blob on this pod's account (spec section 22,
 * /store-first-key-blob): pair one's private halves alone. Written once: a
 * row that already has one is left as it is. Returns true when the row is
 * this pod's, had none and was written; false otherwise.
 */
export async function setFirstKeyBlob(accountId, anopodId, blob) {
  const { rowCount } = await query(
    'UPDATE anos_accounts SET first_key_blob = $3 WHERE account_id = $1 AND anopod_id = $2 AND first_key_blob IS NULL',
    [accountId, anopodId, blob],
  );
  return rowCount === 1;
}

/**
 * Sets submitted_at on this pod's account, once: COALESCE keeps the first
 * time. Returns the submitted_at Date, or null when the row is not this
 * pod's or does not exist.
 */
export async function markSubmitted(accountId, anopodId) {
  const { rows } = await query(
    `UPDATE anos_accounts SET submitted_at = COALESCE(submitted_at, now())
     WHERE account_id = $1 AND anopod_id = $2
     RETURNING submitted_at`,
    [accountId, anopodId],
  );
  return rows.length === 0 ? null : rows[0].submitted_at;
}

/** The pod's accounts, oldest first. */
export async function listAccountsOf(anopodId) {
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM anos_accounts WHERE anopod_id = $1 ORDER BY created_at, account_id`,
    [anopodId],
  );
  return rows.map(accountRow);
}

/**
 * How many anos_accounts rows this pod made up to the opening of the
 * recovery case `caseId`, as a number: a row counts when its created_at is
 * not after the created_at of the case's recovery_cases row. It is what
 * /get-recovery-pod answers as `anosAccounts`, so the recovery wait page
 * knows how many account keys to wait for. The accounts that the finish's
 * Move your money makes are newer than the case and do not count
 * (2026-11-12; until then every row of the pod's counted, so the number
 * went up in the middle of the finish). The two times are compared here,
 * in the SQL: read into JavaScript they would be Dates, which drop the
 * microseconds. A case id with no row counts 0.
 */
export async function countAccountsOf(anopodId, caseId) {
  const { rows } = await query(
    `SELECT count(*)::int AS count FROM anos_accounts
     WHERE anopod_id = $1
       AND created_at <= (SELECT created_at FROM recovery_cases WHERE case_id = $2)`,
    [anopodId, caseId],
  );
  return rows[0].count;
}

/**
 * Stores the break-glass blob on this pod's account (spec 12.4.5,
 * /store-break-glass-blob): the account's break-glass seed under the pod's
 * encryption key, written at the finish of a recovery; a second call
 * replaces it. Returns true when the row is this pod's and was written,
 * false when there is no such account of the pod's.
 */
export async function setBreakGlassBlob(accountId, anopodId, blob) {
  const { rowCount } = await query(
    'UPDATE anos_accounts SET break_glass_blob = $3 WHERE account_id = $1 AND anopod_id = $2',
    [accountId, anopodId, blob],
  );
  return rowCount === 1;
}

/**
 * For the DAO snapshot (spec 15.6): the pod of each of these accounts
 * (32-byte Buffers), as a Map from the account id in lowercase hex to the
 * pod's id as a Buffer. An account the masterpod does not know has no
 * entry.
 */
export async function findPodsForAccounts(accountIds, db = pool) {
  const { rows } = await db.query(
    'SELECT account_id, anopod_id FROM anos_accounts WHERE account_id = ANY ($1::bytea[])',
    [accountIds],
  );
  return new Map(rows.map((row) => [row.account_id.toString('hex'), row.anopod_id]));
}
