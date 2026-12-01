import { pool } from '../db/pool.js';
import { toHex } from '../util/ids.js';

/**
 * SQL for the personal sites (spec section 43): the table personal_sites,
 * the requests to follow of site_follow_requests, and the follows of a
 * personal site, which are rows of site_follows with a site_key. Ids are
 * 32-byte Buffers, matching the BYTEA columns.
 *
 * A personal site is the site of a personal anoPod. It is there once its
 * owner made it: the row of personal_sites says so, and holds the public
 * halves of the site's key and the owner's own wrapped copy of the key's
 * secret. What a personal site shows to everybody comes from four
 * places: the pod's anopods row (the username, and the person's own
 * name), the site's row here (when it was made), its sites row when it
 * has one (the few lines) and site_follows (how many follow it). Its
 * posts are handed to its owner and to its followers alone
 * (posts.queries.js).
 *
 * A statement here that reads anopods and site_follows names anopods
 * first: db/schema.sql locks both whole at every update, anopods first,
 * and a read that takes them in the file's order cannot wait in a ring
 * with an update (spec section 42 says it for the anoBox's reads).
 *
 * A write is held to the file's order too. A run of the file locks
 * against writers, one after the other and until it ends: notifications,
 * site_posts, site_follows, personal_sites, site_follow_requests and
 * site_post_texts (a table's ALTER, its trigger or its index each do it).
 * So a transaction that writes two of them writes them in that order: an
 * answer to a request reads the request's row under a row lock, which no
 * run of the file waits for, writes the notification and the follow, and
 * deletes the request last.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/**
 * The columns of a personal site, for a statement that has personal_sites
 * as ps, anopods as a, the reader's own follow as mine (a LEFT JOIN: null
 * for a reader who does not follow) and the reader's id as $1. `name` is
 * the person's own name, first and last. `followers` is how many pods
 * follow the site, `following` whether the reader does, and `requested`
 * whether the reader has asked to and has no answer yet.
 */
const PERSONAL_COLUMNS = `ps.anopod_id, a.username, btrim(a.first_name || ' ' || a.last_name) AS name, ps.created_at,
       (SELECT count(*)::int FROM site_follows f WHERE f.anopod_id = ps.anopod_id) AS followers,
       (mine.follower_anopod_id IS NOT NULL) AS following,
       EXISTS (SELECT 1 FROM site_follow_requests asked
                WHERE asked.anopod_id = ps.anopod_id AND asked.requester_anopod_id = $1) AS requested`;

const PERSONAL_JOINS = `FROM personal_sites ps
     JOIN anopods a ON a.anopod_id = ps.anopod_id`;

/** The reader's own follow of the site, when there is one. */
const OWN_FOLLOW = 'site_follows mine ON mine.anopod_id = ps.anopod_id AND mine.follower_anopod_id = $1';

/**
 * A personal site in its wire form (spec 43.3): the personal anoPod's id
 * and username, the person's own name, the kind, which is always
 * "personal", when the site was made, how many follow it, whether the
 * reader does, and whether the reader has an open request. A site that
 * is read alone also has `about`, the few lines, and `siteKey`: the
 * site's secret wrapped to the reader's chat key, as lowercase hex, for
 * its owner and for a follower, and null for everybody else. A row of a
 * list has neither.
 */
function personalSiteFromRow(row, inList = false) {
  const site = {
    anopodId: toHex(row.anopod_id),
    username: row.username,
    name: row.name,
    kind: 'personal',
    createdAt: row.created_at.toISOString(),
    followers: row.followers,
    following: row.following,
    requested: row.requested,
  };
  if (!inList) {
    site.about = row.about;
    site.siteKey = toHex(row.site_key);
  }
  return site;
}

/**
 * The row of the personal site of `anopodId`, or null when that pod has
 * made none: { anopodId, keyX25519, keyMlkem }, the public halves of the
 * site's key as Buffers. They are all this server needs of a site's key.
 */
export async function findPersonalSite(anopodId, db = pool) {
  const { rows } = await db.query('SELECT anopod_id, key_x25519, key_mlkem FROM personal_sites WHERE anopod_id = $1', [anopodId]);
  return rows.length === 0 ? null : { anopodId: rows[0].anopod_id, keyX25519: rows[0].key_x25519, keyMlkem: rows[0].key_mlkem };
}

/** True when the pod `anopodId` has made a personal site. It reads none of the row's columns: the keys are 1.6 kB. */
export async function hasPersonalSite(anopodId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM personal_sites WHERE anopod_id = $1', [anopodId]);
  return rows.length > 0;
}

/**
 * The same row on `client`, locked until the transaction ends, or null.
 * The write of a personal site's post reads the row this way first, as
 * the write of a business site's post locks the business pod's row: the
 * lock is taken before the post takes its running number and is held
 * until the post is committed. So a site's posts are committed in the
 * order of their numbers, and the number a follow begins at
 * (site_follows.from_seq) is exact for a personal site too.
 */
export async function lockPersonalSite(client, anopodId) {
  const { rows } = await client.query('SELECT anopod_id, key_x25519, key_mlkem FROM personal_sites WHERE anopod_id = $1 FOR UPDATE', [anopodId]);
  return rows.length === 0 ? null : { anopodId: rows[0].anopod_id, keyX25519: rows[0].key_x25519, keyMlkem: rows[0].key_mlkem };
}

/**
 * Writes the row of a new personal site on `client`: the public halves of
 * its key and the owner's own wrapped copy of the secret. A pod that has
 * a site already throws a unique violation (db/transaction.js
 * isUniqueViolation).
 */
export async function insertPersonalSite(client, { anopodId, keyX25519, keyMlkem, ownerKey }) {
  await client.query('INSERT INTO personal_sites (anopod_id, key_x25519, key_mlkem, owner_key) VALUES ($1, $2, $3, $4)', [anopodId, keyX25519, keyMlkem, ownerKey]);
}

/**
 * The personal site of `anopodId`, as `readerId` is handed it, or null
 * when that pod has made none. `siteKey` is the owner's own wrapped copy
 * for the owner, the follower's for a follower, and null for anybody
 * else.
 */
export async function findPersonalSiteFor(anopodId, readerId, db = pool) {
  const { rows } = await db.query(
    `SELECT ${PERSONAL_COLUMNS},
            coalesce(s.about, '') AS about,
            CASE WHEN ps.anopod_id = $1 THEN ps.owner_key ELSE mine.site_key END AS site_key
     ${PERSONAL_JOINS}
     LEFT JOIN sites s ON s.anopod_id = ps.anopod_id
     LEFT JOIN ${OWN_FOLLOW}
     WHERE ps.anopod_id = $2`,
    [readerId, anopodId],
  );
  return rows.length === 0 ? null : personalSiteFromRow(rows[0]);
}

/**
 * The personal sites, the most followed first and then the newest site
 * first, at most `limit` from `offset` on, as `readerId` is handed them.
 * `search`, when it is not null, keeps the sites whose person's name or
 * username holds it anywhere, capital and small letters alike. It is
 * compared as text, so % and _ mean themselves.
 */
export async function listPersonalSites(readerId, limit, offset, search = null) {
  const { rows } = await pool.query(
    `SELECT ${PERSONAL_COLUMNS}
     ${PERSONAL_JOINS}
     LEFT JOIN ${OWN_FOLLOW}
     WHERE ($4::text IS NULL OR strpos(lower(a.first_name || ' ' || a.last_name), lower($4::text)) > 0 OR strpos(a.username, lower($4::text)) > 0)
     ORDER BY followers DESC, ps.created_at DESC, ps.anopod_id
     LIMIT $2 OFFSET $3`,
    [readerId, limit, offset, search],
  );
  return rows.map((row) => personalSiteFromRow(row, true));
}

/** The personal sites that `readerId` follows, the one followed last first, at most `limit` from `offset` on. */
export async function listFollowedPersonalSites(readerId, limit, offset) {
  const { rows } = await pool.query(
    `SELECT ${PERSONAL_COLUMNS}
     ${PERSONAL_JOINS}
     JOIN ${OWN_FOLLOW}
     ORDER BY mine.created_at DESC, ps.anopod_id
     LIMIT $2 OFFSET $3`,
    [readerId, limit, offset],
  );
  return rows.map((row) => personalSiteFromRow(row, true));
}

/** The personal sites that `readerId` has asked to follow and that have not answered, the one asked last first, at most `limit` from `offset` on. */
export async function listRequestedPersonalSites(readerId, limit, offset) {
  const { rows } = await pool.query(
    `SELECT ${PERSONAL_COLUMNS}
     ${PERSONAL_JOINS}
     LEFT JOIN ${OWN_FOLLOW}
     JOIN site_follow_requests own_request ON own_request.anopod_id = ps.anopod_id AND own_request.requester_anopod_id = $1
     ORDER BY own_request.created_at DESC, ps.anopod_id
     LIMIT $2 OFFSET $3`,
    [readerId, limit, offset],
  );
  return rows.map((row) => personalSiteFromRow(row, true));
}

/** True when `anopodId` follows the site of `siteId`. */
export async function isFollower(siteId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM site_follows WHERE anopod_id = $1 AND follower_anopod_id = $2', [siteId, anopodId]);
  return rows.length > 0;
}

/** True when `requesterId` has an open request to follow the site of `siteId`. */
export async function followRequestOpen(siteId, requesterId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM site_follow_requests WHERE anopod_id = $1 AND requester_anopod_id = $2', [siteId, requesterId]);
  return rows.length > 0;
}

/**
 * Writes a request to follow on `client`: `requesterId` asks to follow
 * the site of `siteId`. A second request of the same pod for the same
 * site throws a unique violation.
 */
export async function insertFollowRequest(client, { requestId, siteId, requesterId }) {
  await client.query('INSERT INTO site_follow_requests (request_id, anopod_id, requester_anopod_id) VALUES ($1, $2, $3)', [requestId, siteId, requesterId]);
}

/**
 * The open request `requestId` of the site of `siteId` on `client`, its
 * row locked until the transaction ends: an approval and a rejection both
 * begin here. Returns the id of the pod that asked, a Buffer, or null
 * when that site has no such request: an owner answers the requests of
 * its own site alone, and of two answers to one request the second waits
 * for the first at this lock and then finds nothing. The answer deletes
 * the row as its last write (deleteFollowRequest).
 */
export async function lockFollowRequest(client, requestId, siteId) {
  const { rows } = await client.query('SELECT requester_anopod_id FROM site_follow_requests WHERE request_id = $1 AND anopod_id = $2 FOR UPDATE', [requestId, siteId]);
  return rows.length === 0 ? null : rows[0].requester_anopod_id;
}

/** Deletes the request `requestId` on `client`: the last write of an approval and of a rejection, after lockFollowRequest has locked its row. */
export async function deleteFollowRequest(client, requestId) {
  await client.query('DELETE FROM site_follow_requests WHERE request_id = $1', [requestId]);
}

/**
 * The open requests to follow the site of `siteId`, the oldest first, at
 * most `limit`, each as { requestId, createdAt, from: { anopodId,
 * username, firstName, lastName, business } }: who asks, as every profile
 * names a pod. `business` is true for a business pod: its firstName is
 * the business's name and its lastName is empty, and the owner's page
 * says that a business asks. business_pods is named right after anopods,
 * which is the order of db/schema.sql.
 */
export async function listFollowRequests(siteId, limit) {
  const { rows } = await pool.query(
    `SELECT r.request_id, r.created_at, a.anopod_id, a.username, a.first_name, a.last_name, (b.anopod_id IS NOT NULL) AS business
     FROM anopods a
     LEFT JOIN business_pods b ON b.anopod_id = a.anopod_id
     JOIN site_follow_requests r ON r.requester_anopod_id = a.anopod_id
     WHERE r.anopod_id = $1
     ORDER BY r.created_at, r.request_id
     LIMIT $2`,
    [siteId, limit],
  );
  return rows.map((row) => ({
    requestId: toHex(row.request_id),
    createdAt: row.created_at.toISOString(),
    from: { anopodId: toHex(row.anopod_id), username: row.username, firstName: row.first_name, lastName: row.last_name, business: row.business },
  }));
}

/** How many requests to follow the site of `siteId` are open. */
export async function countFollowRequests(siteId) {
  const { rows } = await pool.query('SELECT count(*)::int AS open FROM site_follow_requests WHERE anopod_id = $1', [siteId]);
  return rows[0].open;
}

/**
 * Writes on `client` that `followerId` follows the personal site of
 * `siteId` from now on, with `siteKey`: the site's secret wrapped to the
 * follower's chat key by the owner's wallet. The row's from_seq, where
 * the follow begins for the follower's anoBox (spec section 42), is not
 * named here: the trigger site_follows_set_from_seq sets it. A pod that
 * follows the site already throws a unique violation.
 */
export async function insertApprovedFollow(client, siteId, followerId, siteKey) {
  await client.query('INSERT INTO site_follows (anopod_id, follower_anopod_id, site_key) VALUES ($1, $2, $3)', [siteId, followerId, siteKey]);
}

/**
 * The pods that follow the site of `siteId`, the one that began last
 * first, at most `limit` from `offset` on, each as { anopodId, username,
 * firstName, lastName, business, since }; `business` as in
 * listFollowRequests. Only a personal site's owner is handed it
 * (personal.service.js). The three tables are named in the order of
 * db/schema.sql: anopods, business_pods, site_follows.
 */
export async function listFollowers(siteId, limit, offset) {
  const { rows } = await pool.query(
    `SELECT a.anopod_id, a.username, a.first_name, a.last_name, (b.anopod_id IS NOT NULL) AS business, f.created_at
     FROM anopods a
     LEFT JOIN business_pods b ON b.anopod_id = a.anopod_id
     JOIN site_follows f ON f.follower_anopod_id = a.anopod_id
     WHERE f.anopod_id = $1
     ORDER BY f.created_at DESC, f.follower_anopod_id
     LIMIT $2 OFFSET $3`,
    [siteId, limit, offset],
  );
  return rows.map((row) => ({
    anopodId: toHex(row.anopod_id),
    username: row.username,
    firstName: row.first_name,
    lastName: row.last_name,
    business: row.business,
    since: row.created_at.toISOString(),
  }));
}

/**
 * Takes `followerId` out of the followers of the site of `siteId` on
 * `client`: its row of site_follows is deleted, and its wrapped copy of
 * the site's secret with it. Returns true when the pod followed the
 * site.
 */
export async function deleteFollower(client, siteId, followerId) {
  const { rowCount } = await client.query('DELETE FROM site_follows WHERE anopod_id = $1 AND follower_anopod_id = $2', [siteId, followerId]);
  return rowCount > 0;
}
