import { workedOutColumns } from '../business/business-pods.queries.js';
import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the sites of business pods (spec section 41): the site as a
 * reader is handed it, the few lines of the table sites, and the follows
 * of site_follows. Ids are 32-byte Buffers, matching the BYTEA columns.
 *
 * A site has no table of its own that says it is there. A business pod has
 * a site once its business_pods.paid_until is set, which its first license
 * payment does, and it keeps it for good. What a site shows comes from
 * four places: the pod's anopods row (the username, and the business's
 * name as first_name), its business_pods row (the kind, the country, the
 * second approval, the license), its sites row when it has one (the few
 * lines), and site_follows (how many follow it).
 *
 * Since spec section 43 three statements here serve a personal site too:
 * the write of the few lines (upsertAbout), the delete of a follow
 * (deleteFollow) and the count of the followers (countFollowers). A
 * personal site's own SQL is in personal.queries.js.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * The columns of a site, for a statement that has business_pods as b,
 * anopods as a, sites as s (a LEFT JOIN: a site may have no lines) and the
 * reader's id as $1. `followers` is how many pods follow the site, and
 * `following` whether the reader does.
 *
 * SITE_JOINS names anopods before business_pods since the personal sites
 * (spec section 43): db/schema.sql locks both whole at every update,
 * anopods first, and a read that names them in the file's order cannot
 * wait in a ring with an update. It named business_pods first until
 * then. Every look at a personal site passes through findSite before it
 * reaches the personal site's own read.
 */
const SITE_COLUMNS = `b.anopod_id, a.username, a.first_name AS name, b.kind, b.country, b.vouched_at,
       ${workedOutColumns('b.')},
       coalesce(s.about, '') AS about,
       (SELECT count(*)::int FROM site_follows f WHERE f.anopod_id = b.anopod_id) AS followers,
       EXISTS (SELECT 1 FROM site_follows mine
                WHERE mine.anopod_id = b.anopod_id AND mine.follower_anopod_id = $1) AS following`;

const SITE_JOINS = `FROM anopods a
     JOIN business_pods b ON b.anopod_id = a.anopod_id
     LEFT JOIN sites s ON s.anopod_id = b.anopod_id`;

/** A business pod has a site once it has paid a license: its date is set, in the future or in the past. */
const HAS_SITE = 'b.paid_until IS NOT NULL';

/** A time in its wire form, or null. */
function iso(time) {
  return time === null ? null : time.toISOString();
}

/**
 * A site in its wire form (spec 41.3): the business pod's id and username,
 * the business's name, kind and country, when two moderators approved it,
 * `anoCheck` (pending or checked), `anoCheckedAt` (while it is pending,
 * the moment from which it is checked), `active` (whether its license is
 * paid at this moment), the few lines, how many follow it and whether the
 * reader does. The registration number and the person behind the business
 * are not in it: a site hands neither out. And `anoCheckedAt` is null once
 * the business is checked: beside `approvedAt` it would tell every reader,
 * for good, that a report about the business was once upheld, and on
 * which day. A pod that has paid a license was approved first, so the
 * values of the approval are there; a row that was changed by hand and
 * has none gets nulls and no error.
 *
 * A row of a list is the same without `about` (`inList`): a list's page
 * draws no lines, and the lists are read again at every key of a search,
 * so up to a thousand characters for each of fifty sites stay at home.
 */
function siteFromRow(row, inList = false) {
  const site = {
    anopodId: toHex(row.anopod_id),
    username: row.username,
    name: row.name,
    kind: row.kind,
    country: row.country,
    approvedAt: iso(row.vouched_at),
    anoCheck: row.vouched_at === null ? null : row.ano_checked ? 'checked' : 'pending',
    anoCheckedAt: row.ano_checked ? null : iso(row.ano_checked_at),
    active: row.active,
    about: row.about,
    followers: row.followers,
    following: row.following,
  };
  if (inList) delete site.about;
  return site;
}

/**
 * The site of the business pod `anopodId`, as `readerId` is handed it, or
 * null when that pod has no site: it is no business pod, or it has never
 * paid a license.
 */
export async function findSite(anopodId, readerId, db = pool) {
  const { rows } = await db.query(
    `SELECT ${SITE_COLUMNS}
     ${SITE_JOINS}
     WHERE b.anopod_id = $2 AND ${HAS_SITE}`,
    [readerId, anopodId],
  );
  return rows.length === 0 ? null : siteFromRow(rows[0]);
}

/**
 * The sites, the most followed first and then the newest pod first, at
 * most `limit` from `offset` on, as `readerId` is handed them. `search`,
 * when it is not null, keeps the sites whose business name or username
 * holds it anywhere, capital and small letters alike. It is compared as
 * text, so % and _ mean themselves. A site whose license has run out
 * stays in the list: `active` says so.
 */
export async function listSites(readerId, limit, offset, search = null) {
  const { rows } = await pool.query(
    `SELECT ${SITE_COLUMNS}
     ${SITE_JOINS}
     WHERE ${HAS_SITE}
       AND ($4::text IS NULL OR strpos(lower(a.first_name), lower($4::text)) > 0 OR strpos(a.username, lower($4::text)) > 0)
     ORDER BY followers DESC, a.created_at DESC, b.anopod_id
     LIMIT $2 OFFSET $3`,
    [readerId, limit, offset, search],
  );
  return rows.map((row) => siteFromRow(row, true));
}

/**
 * The sites that `readerId` follows, the one followed last first, at most
 * `limit` from `offset` on.
 */
export async function listFollowedSites(readerId, limit, offset) {
  const { rows } = await pool.query(
    `SELECT ${SITE_COLUMNS}
     ${SITE_JOINS}
     JOIN site_follows own ON own.anopod_id = b.anopod_id AND own.follower_anopod_id = $1
     WHERE ${HAS_SITE}
     ORDER BY own.created_at DESC, b.anopod_id
     LIMIT $2 OFFSET $3`,
    [readerId, limit, offset],
  );
  return rows.map((row) => siteFromRow(row, true));
}

/**
 * Writes the few lines of the site of `anopodId` on `client`: its first
 * row, or the new lines in place of the ones it has.
 */
export async function upsertAbout(client, anopodId, about) {
  await client.query(
    `INSERT INTO sites (anopod_id, about) VALUES ($1, $2)
     ON CONFLICT (anopod_id) DO UPDATE SET about = EXCLUDED.about`,
    [anopodId, about],
  );
}

/** `followerId` follows the site of `anopodId` from now on; a pod that follows it already stays as it is. The row's from_seq, where the follow begins for the follower's anoBox (spec section 42), is not named here: the trigger site_follows_set_from_seq sets it. Returns true when the row was written, false when the pod followed the site already. */
export async function insertFollow(client, anopodId, followerId) {
  const { rowCount } = await client.query(
    `INSERT INTO site_follows (anopod_id, follower_anopod_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [anopodId, followerId],
  );
  return rowCount > 0;
}

/** `followerId` no longer follows the site of `anopodId`; nothing happens when it did not. */
export async function deleteFollow(client, anopodId, followerId) {
  await client.query('DELETE FROM site_follows WHERE anopod_id = $1 AND follower_anopod_id = $2', [anopodId, followerId]);
}

/** How many pods follow the site of `anopodId`. */
export async function countFollowers(anopodId, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS followers FROM site_follows WHERE anopod_id = $1', [anopodId]);
  return rows[0].followers;
}
