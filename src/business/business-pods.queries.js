import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the business_pods table (spec section 39): one row for each
 * business pod, written with its anopods row by /create-anopod. A row holds
 * the business's facts, which never change, and where the pod's vouching by
 * the moderators stands: the request that is open, its first approval, the
 * second approval, which vouches the pod, and the last decline. The
 * business's name is not here: it is the pod's first_name in anopods. Ids
 * are 32-byte Buffers, matching the BYTEA columns.
 *
 * A row also holds the pod's license (spec section 40): paid_until, the
 * date the pod is paid until. It is read here with every row and written
 * by src/license/license.queries.js.
 *
 * And it holds ano_check_from (spec section 41): the moment the three
 * months of "pending anoCheck" run from once a report about the business
 * was upheld. It is read here with every row and written here, by
 * restartAnoCheck, for src/sites/reports.service.js.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * How long a vouched business pod is "pending anoCheck" before it is
 * "anoChecked" (spec 39.6), as PostgreSQL adds it to the time of the second
 * approval or, since spec section 41, to ano_check_from when a report
 * about the business was upheld. Nothing runs on that day: both columns
 * below are worked out each time a row is read.
 */
const ANO_CHECK_WINDOW = "interval '3 months'";

/**
 * The columns that are worked out at every read of a business_pods row,
 * for a statement that reads the table under `prefix` ('' for the table
 * alone, 'b.' for a join that names it b): ano_checked_at and ano_checked
 * (spec 39.6), and active (spec section 40). The three months run from the
 * second approval, vouched_at, or, once a report about the business was
 * upheld (spec section 41), from ano_check_from. src/sites/ reads a site's
 * row with a join and takes the columns from here, so the rule stands in
 * one place. Since spec section 42 src/anobox/ does the same for the
 * business above a post.
 */
export function workedOutColumns(prefix = '') {
  const checkedAt = `coalesce(${prefix}ano_check_from, ${prefix}vouched_at) + ${ANO_CHECK_WINDOW}`;
  return `${checkedAt} AS ano_checked_at,
       coalesce(now() >= ${checkedAt}, false) AS ano_checked,
       coalesce(now() < ${prefix}paid_until, false) AS active`;
}

const COLUMNS = `anopod_id, kind, country, registration_number,
       person_anopod_id, requested_at,
       first_approved_by, first_approved_at, second_approved_by, vouched_at,
       declined_by, declined_at, created_at, updated_at,
       paid_until, ano_check_from,
       ${workedOutColumns()}`;

/**
 * A business_pods row in camelCase. Byte columns stay Buffers.
 * anoCheckedAt is the moment the pod becomes "anoChecked", null while it
 * is not vouched; anoChecked says whether that moment has come. paidUntil
 * is the date the pod's license is paid until (spec section 40), null for
 * a pod that has bought nothing; active says whether that date is still
 * ahead, by the database's clock at the read. anoCheckFrom is the moment
 * the three months run from once a report about the business was upheld
 * (spec section 41), null for a business that no upheld report names.
 */
function businessRow(row) {
  return {
    anopodId: row.anopod_id,
    kind: row.kind,
    country: row.country,
    registrationNumber: row.registration_number,
    personAnopodId: row.person_anopod_id,
    requestedAt: row.requested_at,
    firstApprovedBy: row.first_approved_by,
    firstApprovedAt: row.first_approved_at,
    secondApprovedBy: row.second_approved_by,
    vouchedAt: row.vouched_at,
    declinedBy: row.declined_by,
    declinedAt: row.declined_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    anoCheckedAt: row.ano_checked_at,
    anoChecked: row.ano_checked,
    paidUntil: row.paid_until,
    active: row.active,
    anoCheckFrom: row.ano_check_from,
  };
}

/**
 * Inserts a business pod's row on `client`, in the transaction that inserts
 * its anopods row: `row` is { anopodId, kind, country, registrationNumber },
 * the number null for a solo business. No request is open yet.
 */
export async function insertBusinessPod(client, row) {
  await client.query(
    `INSERT INTO business_pods (anopod_id, kind, country, registration_number)
     VALUES ($1, $2, $3, $4)`,
    [row.anopodId, row.kind, row.country, row.registrationNumber],
  );
}

/** The row of the business pod with this id (a 32-byte Buffer), or null. */
export async function findBusinessPod(anopodId, db = pool) {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM business_pods WHERE anopod_id = $1`, [anopodId]);
  return rows.length === 0 ? null : businessRow(rows[0]);
}

/**
 * The same row on `client`, locked until the transaction ends, or null. A
 * request, an approval and a decline each read the row this way first, so
 * two of them at the same moment come one after the other and the second
 * sees what the first wrote. Since spec section 41 the write of a site's
 * post and the closing of a report about the business lock the row this
 * way too (src/sites/). Since spec section 42 a follower's anoBox leans
 * on the lock around a post's write: it is taken before the post takes
 * its running number and held until the post is committed, so a site's
 * posts are committed in the order of their numbers, and the number a
 * follow begins at (site_follows.from_seq) is exact.
 */
export async function lockBusinessPod(client, anopodId) {
  const { rows } = await client.query(`SELECT ${COLUMNS} FROM business_pods WHERE anopod_id = $1 FOR UPDATE`, [anopodId]);
  return rows.length === 0 ? null : businessRow(rows[0]);
}

/**
 * Opens a request on `client`: the personal anoPod it names and the moment.
 * A new request starts with no approval. Returns requested_at.
 */
export async function writeRequest(client, anopodId, personAnopodId) {
  const { rows } = await client.query(
    `UPDATE business_pods
     SET person_anopod_id = $2, requested_at = now(), first_approved_by = NULL, first_approved_at = NULL
     WHERE anopod_id = $1
     RETURNING requested_at`,
    [anopodId, personAnopodId],
  );
  return rows[0].requested_at;
}

/** Writes the first approval of the open request on `client`: the moderator and the moment. */
export async function writeFirstApproval(client, anopodId, moderatorId) {
  await client.query(
    'UPDATE business_pods SET first_approved_by = $2, first_approved_at = now() WHERE anopod_id = $1',
    [anopodId, moderatorId],
  );
}

/** Writes the second approval on `client`: the moderator, and the moment, which is the moment the pod is vouched. */
export async function writeSecondApproval(client, anopodId, moderatorId) {
  await client.query(
    'UPDATE business_pods SET second_approved_by = $2, vouched_at = now() WHERE anopod_id = $1',
    [anopodId, moderatorId],
  );
}

/**
 * Writes a decline on `client`: the open request and its first approval are
 * taken off the row, and the moderator and the moment are kept as the last
 * decline. The pod can ask again.
 */
export async function writeDecline(client, anopodId, moderatorId) {
  await client.query(
    `UPDATE business_pods
     SET person_anopod_id = NULL, requested_at = NULL, first_approved_by = NULL, first_approved_at = NULL,
         declined_by = $2, declined_at = now()
     WHERE anopod_id = $1`,
    [anopodId, moderatorId],
  );
}

/**
 * Starts the pod's three months again on `client` (spec section 41): the
 * moment they run from becomes now. Called when a moderator upholds a
 * report about the business. A pod that was "anoChecked" is "pending
 * anoCheck" again from this moment, for three months.
 */
export async function restartAnoCheck(client, anopodId) {
  await client.query('UPDATE business_pods SET ano_check_from = now() WHERE anopod_id = $1', [anopodId]);
}

/**
 * The requests that are open (asked for, and the pod not vouched yet),
 * the oldest first, each in its wire form (spec 39.5): the business pod
 * and its facts, when it asked, the personal anoPod it names, the first
 * approval if there is one, and the last decline if there was one. No
 * picture here: the wallet reads the two pictures through
 * /get-anopod-profile, as it does for a seed's vouch requests.
 */
export async function listOpenRequests() {
  const { rows } = await pool.query(
    `SELECT b.anopod_id, b.kind, b.country, b.registration_number, b.requested_at,
            b.first_approved_by, b.first_approved_at, b.declined_at,
            a.username, a.first_name AS name, a.created_at AS pod_created_at,
            p.anopod_id AS person_anopod_id, p.username AS person_username,
            p.first_name AS person_first_name, p.last_name AS person_last_name,
            m.username AS approver_username, d.username AS decliner_username
     FROM business_pods b
     JOIN anopods a ON a.anopod_id = b.anopod_id
     JOIN anopods p ON p.anopod_id = b.person_anopod_id
     LEFT JOIN anopods m ON m.anopod_id = b.first_approved_by
     LEFT JOIN anopods d ON d.anopod_id = b.declined_by
     WHERE b.requested_at IS NOT NULL AND b.vouched_at IS NULL
     ORDER BY b.requested_at, b.anopod_id`,
  );
  return rows.map((row) => ({
    anopodId: toHex(row.anopod_id),
    username: row.username,
    name: row.name,
    kind: row.kind,
    country: row.country,
    registrationNumber: row.registration_number,
    createdAt: row.pod_created_at.toISOString(),
    requestedAt: row.requested_at.toISOString(),
    person: {
      anopodId: toHex(row.person_anopod_id),
      username: row.person_username,
      firstName: row.person_first_name,
      lastName: row.person_last_name,
    },
    approvedBy: row.first_approved_by === null
      ? null
      : { anopodId: toHex(row.first_approved_by), username: row.approver_username, at: row.first_approved_at.toISOString() },
    declinedBefore: row.declined_at === null ? null : { username: row.decliner_username, at: row.declined_at.toISOString() },
  }));
}

/**
 * What a case page is told of a business pod (spec 39.10), in its wire
 * form: the kind, the country and the registration number, and `person`,
 * the personal anoPod that two moderators approved for it. Null for an
 * anoPod that is no business pod. `person` is null while the pod is not
 * vouched, and when that anoPod's row is gone. The moderators' and the
 * attestors' case reads hand this out beside the pod's profile: the
 * profile goes to every anoPod and holds none of it.
 */
export async function findCaseFacts(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT b.kind, b.country, b.registration_number,
            p.anopod_id AS person_anopod_id, p.username AS person_username,
            p.first_name AS person_first_name, p.last_name AS person_last_name
     FROM business_pods b
     LEFT JOIN anopods p ON p.anopod_id = b.person_anopod_id AND b.vouched_at IS NOT NULL
     WHERE b.anopod_id = $1`,
    [anopodId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    kind: row.kind,
    country: row.country,
    registrationNumber: row.registration_number,
    person: row.person_anopod_id === null
      ? null
      : {
          anopodId: toHex(row.person_anopod_id),
          username: row.person_username,
          firstName: row.person_first_name,
          lastName: row.person_last_name,
        },
  };
}
