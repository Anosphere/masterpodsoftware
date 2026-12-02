import { workedOutColumns } from '../business/business-pods.queries.js';
import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the reports about a business (spec section 41): the table
 * business_reports. Ids are 32-byte Buffers, matching the BYTEA columns.
 * A report is open while its outcome is null.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * Writes an open report on `client`: the business pod it is about, the pod
 * that sends it, and the reporter's words. A second open report of the
 * same pod about the same business throws a unique violation
 * (db/transaction.js isUniqueViolation).
 */
export async function insertReport(client, { reportId, anopodId, reporterId, words }) {
  await client.query(
    `INSERT INTO business_reports (report_id, anopod_id, reporter_anopod_id, words)
     VALUES ($1, $2, $3, $4)`,
    [reportId, anopodId, reporterId, words],
  );
}

/**
 * The open report with this id on `client`, locked until the transaction
 * ends, or null when there is none: no such report, or it is closed
 * already. { reportId, anopodId, reporterId }, the ids as Buffers. Two
 * moderators who close one report at the same moment come one after the
 * other here, and the second finds none.
 */
export async function lockOpenReport(client, reportId) {
  const { rows } = await client.query(
    `SELECT report_id, anopod_id, reporter_anopod_id
     FROM business_reports
     WHERE report_id = $1 AND outcome IS NULL
     FOR UPDATE`,
    [reportId],
  );
  if (rows.length === 0) return null;
  return { reportId: rows[0].report_id, anopodId: rows[0].anopod_id, reporterId: rows[0].reporter_anopod_id };
}

/** Closes the report on `client`: how, by which moderator, and now. */
export async function closeReport(client, reportId, outcome, moderatorId) {
  await client.query(
    `UPDATE business_reports SET outcome = $2, closed_by = $3, closed_at = now()
     WHERE report_id = $1`,
    [reportId, outcome, moderatorId],
  );
}

/**
 * The part of a statement that keeps the open reports a moderator is
 * handed, with business_reports as r, the reported business's row as b and
 * the moderator's id as $1. A report about a business that the moderator
 * is the person behind is left out, and so is one about the moderator's
 * own pod: the business is never told who sent a report, and that holds
 * for a moderator's own business too.
 */
const HANDED_TO = `r.outcome IS NULL AND r.anopod_id <> $1 AND b.person_anopod_id IS DISTINCT FROM $1`;

/** How many open reports the moderator `moderatorId` is handed in all. */
export async function countOpenReports(moderatorId, db = pool) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS open
     FROM business_reports r
     JOIN business_pods b ON b.anopod_id = r.anopod_id
     WHERE ${HANDED_TO}`,
    [moderatorId],
  );
  return rows[0].open;
}

/**
 * The open reports that the moderator `moderatorId` is handed, the oldest
 * first, at most `limit`, each in its wire form (spec 41.7): the report's
 * id, when it was sent and its words; `own`, whether the moderator sent it,
 * or a business pod that the moderator is the person behind did, in which
 * case another moderator has to close it; `business`, the pod it is about
 * with the business's facts as a moderator is handed them (the
 * registration number and the person behind the business among them),
 * where its anoCheck stands, whether its license is paid, and `earlier`,
 * how many reports about it were closed before, as upheld and as
 * dismissed; and `reporter`, the pod that sent it. No picture here: the
 * wallet reads the pictures through /get-anopod-profile, as it does for
 * the business pods that ask to be approved.
 */
export async function listOpenReports(moderatorId, limit) {
  const { rows } = await pool.query(
    `SELECT r.report_id, r.words, r.created_at,
            (r.reporter_anopod_id = $1 OR wb.person_anopod_id IS NOT DISTINCT FROM $1) AS own,
            b.anopod_id, a.username, a.first_name AS name, b.kind, b.country, b.registration_number,
            b.vouched_at, ${workedOutColumns('b.')},
            p.anopod_id AS person_anopod_id, p.username AS person_username,
            p.first_name AS person_first_name, p.last_name AS person_last_name,
            (SELECT count(*)::int FROM business_reports e
              WHERE e.anopod_id = r.anopod_id AND e.outcome = 'upheld') AS earlier_upheld,
            (SELECT count(*)::int FROM business_reports e
              WHERE e.anopod_id = r.anopod_id AND e.outcome = 'dismissed') AS earlier_dismissed,
            w.anopod_id AS reporter_anopod_id, w.username AS reporter_username,
            w.first_name AS reporter_first_name, w.last_name AS reporter_last_name
     FROM business_reports r
     JOIN business_pods b ON b.anopod_id = r.anopod_id
     JOIN anopods a ON a.anopod_id = r.anopod_id
     JOIN anopods w ON w.anopod_id = r.reporter_anopod_id
     LEFT JOIN business_pods wb ON wb.anopod_id = r.reporter_anopod_id
     LEFT JOIN anopods p ON p.anopod_id = b.person_anopod_id AND b.vouched_at IS NOT NULL
     WHERE ${HANDED_TO}
     ORDER BY r.created_at, r.report_id
     LIMIT $2`,
    [moderatorId, limit],
  );
  return rows.map((row) => ({
    reportId: toHex(row.report_id),
    createdAt: row.created_at.toISOString(),
    words: row.words,
    own: row.own,
    business: {
      anopodId: toHex(row.anopod_id),
      username: row.username,
      name: row.name,
      kind: row.kind,
      country: row.country,
      registrationNumber: row.registration_number,
      anoCheck: row.vouched_at === null ? null : row.ano_checked ? 'checked' : 'pending',
      anoCheckedAt: row.ano_checked_at === null ? null : row.ano_checked_at.toISOString(),
      active: row.active,
      person: row.person_anopod_id === null
        ? null
        : {
            anopodId: toHex(row.person_anopod_id),
            username: row.person_username,
            firstName: row.person_first_name,
            lastName: row.person_last_name,
          },
      earlier: { upheld: row.earlier_upheld, dismissed: row.earlier_dismissed },
    },
    reporter: {
      anopodId: toHex(row.reporter_anopod_id),
      username: row.reporter_username,
      firstName: row.reporter_first_name,
      lastName: row.reporter_last_name,
    },
  }));
}
