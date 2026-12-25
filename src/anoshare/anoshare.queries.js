import { PROFILE_COLUMNS, profileFromRow } from '../anopods/anopods.queries.js';
import { pool } from '../db/pool.js';
import { randomId, toHex } from '../util/ids.js';

/**
 * SQL for anoShare (db/schema.sql, the block of anoShare): the circles of
 * a member, anocircles; the people in them and the invitations that wait,
 * anocircle_people; the keepers that are shared with a circle,
 * shared_keepers, with their likes, shared_keeper_likes, and their
 * comments, shared_keeper_comments; the videos that are being checked
 * before they are shared, shared_video_checks; and each pod's number of
 * changes, anoshare_numbers. Ids, keys and the copies of a circle's secret
 * are Buffers of raw bytes, matching the BYTEA columns.
 *
 * Three things keep the writes in order. Everything that changes the
 * circles of one owner, who is in them and which keepers are shared with
 * them, takes that owner's lock first (lockOwner): so for one owner those
 * writes come one after the other. A like and a comment change the row of
 * shared_keepers that they belong to, which holds it until the commit: so
 * the likes and the comments of one shared keeper come one after the
 * other, and its two numbers are exact. And a comment's transaction takes
 * its writer's lock before that (lockWriter), under which the day's count
 * holds.
 *
 * The number of every pod that a change concerns is raised last, in one
 * statement that takes the pods in the order of their ids (raiseNumbers),
 * so that two such writes never wait for each other in a ring.
 *
 * A write is held to the order in which db/schema.sql locks its tables at
 * an update. Of the tables that a transaction touches here, a run of the
 * file locks one against writers, notifications, and it locks anopods
 * whole after that. No run of the file locks one of the seven tables
 * here against a reader or a writer: they have no index by a statement of
 * their own, no trigger, and no ALTER but the one of shared_video_checks
 * that lets readers and writers through. So a transaction here writes its
 * own tables and notifications in whatever order it needs, and it never
 * reads anopods: a reader of anopods that then waited for notifications
 * would close a ring with a run of the file. Every statement that joins
 * anopods is one statement of its own, outside a transaction, and names
 * anopods first.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/** The numbers that name the two kinds of advisory lock of this file among all advisory locks of the database. */
const OWNER_LOCKS = 48;
const WRITER_LOCKS = 49;

/** An advisory lock of PostgreSQL, named by one of the two numbers and by the first four bytes of a pod's id, held until the transaction ends. It locks no row and no table, so no run of db/schema.sql waits for it. Two pods whose ids begin with the same four bytes wait for each other, which costs a moment and nothing else. */
async function lockBy(client, kind, anopodId) {
  await client.query(`SELECT pg_advisory_xact_lock($1::int, ('x' || encode(substring($2::bytea from 1 for 4), 'hex'))::bit(32)::int)`, [kind, anopodId]);
}

/** Makes every write about the circles of the owner `ownerId` come one after the other: the circles themselves, who is in them, and which keepers are shared with them. A transaction takes it before anything else. */
export function lockOwner(client, ownerId) {
  return lockBy(client, OWNER_LOCKS, ownerId);
}

/** Makes the comments of one writer under shared keepers come one after the other, so that the day's count holds. A comment's transaction takes it before anything else. */
export function lockWriter(client, anopodId) {
  return lockBy(client, WRITER_LOCKS, anopodId);
}

// ---------------------------------------------------------------- the number of a pod

/** The number of changes of the pod `anopodId`, as /check-anopod-status hands it out: 0 for a pod that has no row. */
export async function findNumber(anopodId, db = pool) {
  const { rows } = await db.query('SELECT number FROM anoshare_numbers WHERE anopod_id = $1', [anopodId]);
  return rows.length === 0 ? 0 : Number(rows[0].number);
}

/**
 * Raises the number of each pod of `anopodIds` by one, on `client`: a
 * wallet that shows something of anoShare reads it again when its pod's
 * number has risen. A pod that has no row gets one. One statement, which
 * takes the pods in the order of their ids, each once: a transaction
 * calls it once, as its last write.
 */
export async function raiseNumbers(client, anopodIds) {
  if (anopodIds.length === 0) return;
  await client.query(
    `INSERT INTO anoshare_numbers (anopod_id, number)
     SELECT pod, 1 FROM (SELECT DISTINCT pod FROM unnest($1::bytea[]) AS given(pod)) AS pods ORDER BY pod
     ON CONFLICT (anopod_id) DO UPDATE SET number = anoshare_numbers.number + 1`,
    [anopodIds],
  );
}

// ---------------------------------------------------------------- circles

/** The circle `circleId` when it is the pod's own: { circleId, name, secret }; or null. With a client, inside its transaction. */
export async function findOwnCircle(ownerId, circleId, db = pool) {
  const { rows } = await db.query('SELECT circle_id, name, secret FROM anocircles WHERE circle_id = $2 AND anopod_id = $1', [ownerId, circleId]);
  return rows.length === 0 ? null : { circleId: rows[0].circle_id, name: rows[0].name, secret: rows[0].secret };
}

/** The pod that has the circle `circleId`, as a Buffer, or null when there is no such circle. */
export async function findCircleOwner(circleId, db = pool) {
  const { rows } = await db.query('SELECT anopod_id FROM anocircles WHERE circle_id = $1', [circleId]);
  return rows.length === 0 ? null : rows[0].anopod_id;
}

/** How many circles the pod has. */
export async function countCircles(ownerId, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS circles FROM anocircles WHERE anopod_id = $1', [ownerId]);
  return rows[0].circles;
}

/** Writes a circle on `client`: { circleId, ownerId, secret, name }, the owner's own copy of the circle's secret and the circle's name as ciphertext. */
export async function insertCircle(client, { circleId, ownerId, secret, name }) {
  await client.query('INSERT INTO anocircles (circle_id, anopod_id, secret, name) VALUES ($1, $2, $3, $4)', [circleId, ownerId, secret, name]);
}

/** Writes another name into a circle of the pod's own, on `client`: true when there is such a circle. */
export async function renameCircle(client, ownerId, circleId, name) {
  const { rowCount } = await client.query('UPDATE anocircles SET name = $3 WHERE circle_id = $2 AND anopod_id = $1', [ownerId, circleId, name]);
  return rowCount === 1;
}

/**
 * Deletes a circle of the pod's own on `client`, with everything that is
 * of it: the people in it and its open invitations, the keepers that are
 * shared with it, and their likes and comments. Returns the pods that
 * were in it or invited to it, as Buffers, or null when the pod has no
 * such circle.
 */
export async function deleteCircle(client, ownerId, circleId) {
  const { rowCount } = await client.query('DELETE FROM anocircles WHERE circle_id = $2 AND anopod_id = $1', [ownerId, circleId]);
  if (rowCount === 0) return null;
  await client.query('DELETE FROM shared_keeper_likes WHERE shared_id IN (SELECT shared_id FROM shared_keepers WHERE circle_id = $1)', [circleId]);
  await client.query('DELETE FROM shared_keeper_comments WHERE shared_id IN (SELECT shared_id FROM shared_keepers WHERE circle_id = $1)', [circleId]);
  await client.query('DELETE FROM shared_keepers WHERE circle_id = $1', [circleId]);
  const { rows } = await client.query('DELETE FROM anocircle_people WHERE circle_id = $1 RETURNING anopod_id', [circleId]);
  return rows.map((row) => row.anopod_id);
}

/** The pod's own circles, in the order in which they were made: each { circleId, secret, name, people, invited, createdAt }, the ids and the bytes in their wire forms, with how many people are in it and how many invitations to it wait. With `secrets` false no circle has its `secret`, and the column is not read. */
export async function listOwnCircles(ownerId, secrets = true) {
  const { rows } = await pool.query(
    `SELECT c.circle_id, ${secrets ? 'c.secret' : 'NULL::bytea AS secret'}, c.name, c.created_at,
            (SELECT count(*)::int FROM anocircle_people p WHERE p.circle_id = c.circle_id AND p.accepted_at IS NOT NULL) AS people,
            (SELECT count(*)::int FROM anocircle_people p WHERE p.circle_id = c.circle_id AND p.accepted_at IS NULL) AS invited
       FROM anocircles c
      WHERE c.anopod_id = $1
      ORDER BY c.created_at, c.circle_id`,
    [ownerId],
  );
  return rows.map((row) => ({ circleId: toHex(row.circle_id), ...(row.secret === null ? {} : { secret: toHex(row.secret) }), name: row.name.toString('base64'), people: row.people, invited: row.invited, createdAt: row.created_at.toISOString() }));
}

// ---------------------------------------------------------------- the people in a circle

/** The row of the pod in the circle: { accepted }, whether the pod has said yes; or null when it has none. */
export async function findPerson(circleId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT accepted_at IS NOT NULL AS accepted FROM anocircle_people WHERE circle_id = $1 AND anopod_id = $2', [circleId, anopodId]);
  return rows.length === 0 ? null : { accepted: rows[0].accepted };
}

/** Whether the pod has said yes to the owner: it is in one of the owner's circles. */
export async function hasAccepted(ownerId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM anocircle_people WHERE anopod_id = $2 AND owner_id = $1 AND accepted_at IS NOT NULL LIMIT 1', [ownerId, anopodId]);
  return rows.length === 1;
}

/** Whether an invitation of the owner to the pod waits for its answer, in whichever of the owner's circles. */
export async function hasInvitation(ownerId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM anocircle_people WHERE anopod_id = $2 AND owner_id = $1 AND accepted_at IS NULL LIMIT 1', [ownerId, anopodId]);
  return rows.length === 1;
}

/** How many of a circle's places are taken: the people in it and its open invitations. */
export async function countPlaces(circleId, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS taken FROM anocircle_people WHERE circle_id = $1', [circleId]);
  return rows[0].taken;
}

/** Writes a person's row on `client`: { circleId, ownerId, anopodId, secret, accepted }, the copy of the circle's secret that only this person's wallet decrypts, and whether the person is in the circle at once or is invited. */
export async function insertPerson(client, { circleId, ownerId, anopodId, secret, accepted }) {
  await client.query(
    `INSERT INTO anocircle_people (circle_id, anopod_id, owner_id, secret, accepted_at) VALUES ($1, $2, $3, $4, CASE WHEN $5::boolean THEN now() END)`,
    [circleId, anopodId, ownerId, secret, accepted],
  );
}

/** Deletes the row of the pod in the circle on `client`, an invitation that waits or a person who is in it: { accepted }, what the row was, or null when there was none. `only` keeps the delete to a row of that kind: 'invited' or 'accepted'. */
export async function deletePerson(client, circleId, anopodId, only = null) {
  const { rows } = await client.query(
    `DELETE FROM anocircle_people WHERE circle_id = $1 AND anopod_id = $2
        AND ($3::text IS NULL OR (accepted_at IS NOT NULL) = ($3::text = 'accepted'))
     RETURNING accepted_at IS NOT NULL AS accepted`,
    [circleId, anopodId, only],
  );
  return rows.length === 0 ? null : { accepted: rows[0].accepted };
}

/** Writes the pod's yes to the owner on `client`: every invitation of that owner to the pod that waits becomes a place in its circle. Returns how many there were. */
export async function acceptInvitations(client, ownerId, anopodId) {
  const { rowCount } = await client.query('UPDATE anocircle_people SET accepted_at = now() WHERE anopod_id = $2 AND owner_id = $1 AND accepted_at IS NULL', [ownerId, anopodId]);
  return rowCount;
}

/** Deletes the pod's rows in the owner's circles on `client`: with `invitedOnly` the invitations that wait, which is the pod's no; without it every row, which is the pod's leaving. Returns how many there were. */
export async function deleteRowsOf(client, ownerId, anopodId, invitedOnly) {
  const { rowCount } = await client.query('DELETE FROM anocircle_people WHERE anopod_id = $2 AND owner_id = $1 AND (NOT $3::boolean OR accepted_at IS NULL)', [ownerId, anopodId, invitedOnly]);
  return rowCount;
}

/**
 * Some of a circle's people, or of its open invitations (`invited`), in
 * the order of their usernames: up to `limit` of them, the ones after the
 * username `after`, or the first ones when `after` is null. Each is
 * { ...profile, at }, the profile as every list hands one out, and when
 * the person said yes or was invited. A circle can have thousands of
 * people, so no statement reads all of them for an answer.
 */
export async function listPeople(circleId, invited, after, limit) {
  const { rows } = await pool.query(
    `SELECT ${PROFILE_COLUMNS}, p.accepted_at, p.invited_at
       FROM anopods a
       JOIN anocircle_people p ON p.anopod_id = a.anopod_id
      WHERE p.circle_id = $1 AND (p.accepted_at IS NULL) = $2::boolean AND ($3::text IS NULL OR a.username > $3::text)
      ORDER BY a.username
      LIMIT $4`,
    [circleId, invited, after, limit],
  );
  return rows.map((row) => ({ ...profileFromRow(row), at: (row.accepted_at ?? row.invited_at).toISOString() }));
}

/** How many people a circle has, and how many open invitations: { people, invites }. */
export async function countPeople(circleId) {
  const { rows } = await pool.query(
    'SELECT count(*) FILTER (WHERE accepted_at IS NOT NULL)::int AS people, count(*) FILTER (WHERE accepted_at IS NULL)::int AS invites FROM anocircle_people WHERE circle_id = $1',
    [circleId],
  );
  return rows[0];
}

/** The pods that are in the circle, as Buffers, on `client`: the people who have said yes. */
export async function peopleOf(client, circleIds) {
  const { rows } = await client.query('SELECT DISTINCT anopod_id FROM anocircle_people WHERE circle_id = ANY($1::bytea[]) AND accepted_at IS NOT NULL', [circleIds]);
  return rows.map((row) => row.anopod_id);
}

/**
 * The owners who share with the pod, and the owners whose invitation to
 * the pod waits: { sharing, invites }. `sharing` is one for each owner in
 * one of whose circles the pod is: { owner, keepers }, the owner's
 * profile and how many keepers the owner shares with the pod, a keeper
 * that is shared with two of those circles counted twice, as the pod is
 * shown it twice; the owner who shared last comes first. `invites` is
 * one for each owner with an invitation that waits, the oldest first:
 * { owner, invitedAt }. An owner whose invitation waits while the pod is
 * in another of their circles is in `sharing` alone.
 */
export async function listOwnersFor(anopodId) {
  const { rows } = await pool.query(
    `SELECT ${PROFILE_COLUMNS}, mine.accepted, mine.invited_at, mine.keepers, mine.last_at
       FROM anopods a
       JOIN (SELECT p.owner_id,
                    bool_or(p.accepted_at IS NOT NULL) AS accepted,
                    min(p.invited_at) FILTER (WHERE p.accepted_at IS NULL) AS invited_at,
                    coalesce(sum((SELECT count(*) FROM shared_keepers k WHERE k.circle_id = p.circle_id)) FILTER (WHERE p.accepted_at IS NOT NULL), 0)::int AS keepers,
                    max((SELECT max(k.shared_at) FROM shared_keepers k WHERE k.circle_id = p.circle_id)) FILTER (WHERE p.accepted_at IS NOT NULL) AS last_at
               FROM anocircle_people p
              WHERE p.anopod_id = $1
              GROUP BY p.owner_id) mine ON mine.owner_id = a.anopod_id
      ORDER BY mine.last_at DESC NULLS LAST, a.username`,
    [anopodId],
  );
  return {
    sharing: rows.filter((row) => row.accepted).map((row) => ({ owner: profileFromRow(row), keepers: row.keepers })),
    invites: rows
      .filter((row) => !row.accepted)
      .sort((one, other) => one.invited_at - other.invited_at)
      .map((row) => ({ owner: profileFromRow(row), invitedAt: row.invited_at.toISOString() })),
  };
}

/** The circles of the owner that the pod is in, with the pod's copy of each one's secret: a list of { circleId, secret }, Buffers. Empty when the pod is in none. */
export async function circlesWith(ownerId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT circle_id, secret FROM anocircle_people WHERE anopod_id = $2 AND owner_id = $1 AND accepted_at IS NOT NULL', [ownerId, anopodId]);
  return rows.map((row) => ({ circleId: row.circle_id, secret: row.secret }));
}

// ---------------------------------------------------------------- shared keepers

/** A row of shared_keepers in camelCase, the ids as Buffers. */
function sharedRow(row) {
  return {
    sharedId: row.shared_id,
    circleId: row.circle_id,
    keeperId: row.keeper_id,
    ownerId: row.anopod_id,
    keys: row.keys,
    likes: row.likes,
    comments: row.comments,
    seq: Number(row.seq),
    sharedAt: row.shared_at,
  };
}

const SHARED = 'k.shared_id, k.circle_id, k.keeper_id, k.anopod_id, k.keys, k.likes, k.comments, k.seq, k.shared_at';

/** The row `sharedId`, or null. With a client, inside its transaction. */
export async function findShared(sharedId, db = pool) {
  const { rows } = await db.query(`SELECT ${SHARED} FROM shared_keepers k WHERE k.shared_id = $1`, [sharedId]);
  return rows.length === 0 ? null : sharedRow(rows[0]);
}

/**
 * The row `sharedId` as the pod `anopodId` reaches it at this moment, or
 * null: the pod is the keeper's owner, or it is in the circle that the
 * keeper is shared with. The row comes with `secret`, the pod's own copy
 * of that circle's secret. Every route that names a shared keeper reads
 * it through here, so that an id which a pod once held gets it nothing
 * after the pod has left the circle.
 */
export async function findSharedFor(sharedId, anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT ${SHARED},
            CASE WHEN k.anopod_id = $2 THEN (SELECT c.secret FROM anocircles c WHERE c.circle_id = k.circle_id)
                 ELSE (SELECT p.secret FROM anocircle_people p WHERE p.circle_id = k.circle_id AND p.anopod_id = $2 AND p.accepted_at IS NOT NULL) END AS secret
       FROM shared_keepers k
      WHERE k.shared_id = $1`,
    [sharedId, anopodId],
  );
  return rows.length === 0 || rows[0].secret === null ? null : { ...sharedRow(rows[0]), secret: rows[0].secret };
}

/** The circles that the keeper is shared with, in the order in which it was shared: a list of rows as findShared hands one out. With a client, inside its transaction. */
export async function listSharedOf(keeperId, db = pool) {
  const { rows } = await db.query(`SELECT ${SHARED} FROM shared_keepers k WHERE k.keeper_id = $1 ORDER BY k.seq`, [keeperId]);
  return rows.map(sharedRow);
}

/** Writes that the keeper is shared with a circle, on `client`: { circleId, keeperId, ownerId, keys }. A keeper that is shared with that circle already keeps its row. Returns the row's id, a Buffer, and whether this call wrote it. */
export async function insertShared(client, { circleId, keeperId, ownerId, keys }) {
  const sharedId = randomId();
  const { rows } = await client.query(
    `INSERT INTO shared_keepers (shared_id, circle_id, keeper_id, anopod_id, keys) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (circle_id, keeper_id) DO NOTHING
     RETURNING shared_id`,
    [sharedId, circleId, keeperId, ownerId, keys],
  );
  if (rows.length === 1) return { sharedId, written: true };
  const has = await client.query('SELECT shared_id FROM shared_keepers WHERE circle_id = $1 AND keeper_id = $2', [circleId, keeperId]);
  return { sharedId: has.rows[0].shared_id, written: false };
}

/** Deletes the keeper's rows for those circles on `client`, each with its likes and its comments. Returns the circles that it was shared with, as Buffers. */
export async function deleteShared(client, keeperId, circleIds) {
  const { rows } = await client.query('DELETE FROM shared_keepers WHERE keeper_id = $1 AND circle_id = ANY($2::bytea[]) RETURNING shared_id, circle_id', [keeperId, circleIds]);
  const sharedIds = rows.map((row) => row.shared_id);
  if (sharedIds.length > 0) {
    await client.query('DELETE FROM shared_keeper_likes WHERE shared_id = ANY($1::bytea[])', [sharedIds]);
    await client.query('DELETE FROM shared_keeper_comments WHERE shared_id = ANY($1::bytea[])', [sharedIds]);
  }
  return rows.map((row) => row.circle_id);
}

/**
 * The keepers that are shared with the circles `circleIds`, the one that
 * was shared last first, at most `limit`: each a row as findShared hands
 * one out, with where its thumbnail lies, { fileName, thumbnailBytes },
 * and `videoMs`, the length of a video keeper's video in thousandths of
 * a second, null for a photo. `before`, when it is not null, keeps the
 * rows with a running number below it. And `total`, how many keepers are
 * shared with those circles in all.
 */
export async function listSharedWith(circleIds, before, limit) {
  const { rows } = await pool.query(
    `SELECT ${SHARED}, f.file_name, f.thumbnail_bytes,
            (SELECT v.milliseconds FROM videos v WHERE v.keeper_id = k.keeper_id) AS video_ms
       FROM shared_keepers k
       JOIN keepers f ON f.keeper_id = k.keeper_id
      WHERE k.circle_id = ANY($1::bytea[]) AND ($2::bigint IS NULL OR k.seq < $2::bigint)
      ORDER BY k.seq DESC
      LIMIT $3`,
    [circleIds, before, limit],
  );
  const total = await pool.query('SELECT count(*)::int AS total FROM shared_keepers WHERE circle_id = ANY($1::bytea[])', [circleIds]);
  return { rows: rows.map((row) => ({ ...sharedRow(row), fileName: row.file_name, thumbnailBytes: row.thumbnail_bytes, videoMs: row.video_ms })), total: total.rows[0].total };
}

/** Where the three sizes of a keeper lie, whoever's it is: { fileName, lengths, videoMs }, the name of its file, the lengths of the thumbnail, the 720-pixel size and the original as they lie in it, and the length of a video keeper's video in thousandths of a second, null for a photo. Null when there is no such keeper. */
export async function findKeeperFile(keeperId, db = pool) {
  const { rows } = await db.query(
    `SELECT f.anopod_id, f.file_name, f.thumbnail_bytes, f.medium_bytes, f.original_bytes,
            (SELECT v.milliseconds FROM videos v WHERE v.keeper_id = f.keeper_id) AS video_ms
       FROM keepers f WHERE f.keeper_id = $1`,
    [keeperId],
  );
  return rows.length === 0 ? null : { ownerId: rows[0].anopod_id, fileName: rows[0].file_name, lengths: [rows[0].thumbnail_bytes, rows[0].medium_bytes, rows[0].original_bytes], videoMs: rows[0].video_ms };
}

/** Whether the pod is handed the keeper `keeperId` of another pod at this moment: the keeper is shared with a circle that the pod is in. What the videos' check of who may play a video asks for a video keeper. */
export async function isSharedWith(keeperId, anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT 1 FROM shared_keepers k
       JOIN anocircle_people p ON p.circle_id = k.circle_id
      WHERE k.keeper_id = $1 AND p.anopod_id = $2 AND p.accepted_at IS NOT NULL
      LIMIT 1`,
    [keeperId, anopodId],
  );
  return rows.length === 1;
}

/**
 * Ends the plays of the owner's video keepers that are under way for a
 * pod which is no longer handed the video, on `client`: a pod other than
 * the owner, in none of the circles that the keeper is shared with. What
 * a transaction does after it has taken a person out of a circle, has
 * taken a keeper out of one or has deleted a circle. Returns how many
 * plays were ended.
 */
export async function endPlaysOfOthers(client, ownerId) {
  const { rowCount } = await client.query(
    `DELETE FROM video_plays pl
      USING videos v
      WHERE v.video_id = pl.video_id AND v.keeper_id IS NOT NULL AND v.anopod_id = $1 AND pl.anopod_id <> $1
        AND NOT EXISTS (SELECT 1 FROM shared_keepers k
                          JOIN anocircle_people p ON p.circle_id = k.circle_id
                         WHERE k.keeper_id = v.keeper_id AND p.anopod_id = pl.anopod_id AND p.accepted_at IS NOT NULL)`,
    [ownerId],
  );
  return rowCount;
}

// ---------------------------------------------------------------- likes and comments

/**
 * Adds `likes` and `comments`, each a whole number that may be below
 * zero, to the two numbers of the row `sharedId` on `client`, and returns
 * them as they then stand, with the row's circle and owner: { likes,
 * comments, circleId, ownerId }; or null when the row is gone. The row
 * stays locked until the transaction ends, which is what makes the likes
 * and the comments of one shared keeper come one after the other. With
 * nothing added it is that lock and that read alone.
 */
export async function changeCounts(client, sharedId, likes, comments) {
  const { rows } = await client.query(
    `UPDATE shared_keepers SET likes = greatest(likes + $2::int, 0), comments = greatest(comments + $3::int, 0)
      WHERE shared_id = $1
      RETURNING likes, comments, circle_id, anopod_id`,
    [sharedId, likes, comments],
  );
  return rows.length === 0 ? null : { likes: rows[0].likes, comments: rows[0].comments, circleId: rows[0].circle_id, ownerId: rows[0].anopod_id };
}

/** Whether the pod likes the row `sharedId`. */
export async function likes(sharedId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM shared_keeper_likes WHERE shared_id = $1 AND anopod_id = $2', [sharedId, anopodId]);
  return rows.length === 1;
}

/** Writes on `client` that the pod likes the row `sharedId`. True when the row was written, false when the pod liked it already. */
export async function insertLike(client, sharedId, anopodId) {
  const { rowCount } = await client.query('INSERT INTO shared_keeper_likes (shared_id, anopod_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [sharedId, anopodId]);
  return rowCount > 0;
}

/** Takes the pod's like off the row `sharedId` on `client`. True when there was one. */
export async function deleteLike(client, sharedId, anopodId) {
  const { rowCount } = await client.query('DELETE FROM shared_keeper_likes WHERE shared_id = $1 AND anopod_id = $2', [sharedId, anopodId]);
  return rowCount > 0;
}

/** How many comments the pod wrote under shared keepers in the last 24 hours. A comment that was deleted since is not counted: its row is gone. A comment's transaction reads it after lockWriter, so the number holds until that transaction ends. */
export async function countCommentsOfLastDay(anopodId, db = pool) {
  const { rows } = await db.query(`SELECT count(*)::int AS comments FROM shared_keeper_comments WHERE anopod_id = $1 AND created_at > now() - interval '24 hours'`, [anopodId]);
  return rows[0].comments;
}

/** Writes a comment on `client`: { commentId, sharedId, anopodId, sealed }, the text's ciphertext as a Buffer. Returns { seq, createdAt }: the comment's running number, as a number, and when it was written. */
export async function insertComment(client, { commentId, sharedId, anopodId, sealed }) {
  const { rows } = await client.query('INSERT INTO shared_keeper_comments (comment_id, shared_id, anopod_id, sealed) VALUES ($1, $2, $3, $4) RETURNING seq, created_at', [commentId, sharedId, anopodId, sealed]);
  return { seq: Number(rows[0].seq), createdAt: rows[0].created_at };
}

/** The comment `commentId`: { sharedId, writerId }, two Buffers; or null. With a client, inside its transaction. */
export async function findComment(commentId, db = pool) {
  const { rows } = await db.query('SELECT shared_id, anopod_id FROM shared_keeper_comments WHERE comment_id = $1', [commentId]);
  return rows.length === 0 ? null : { sharedId: rows[0].shared_id, writerId: rows[0].anopod_id };
}

/** Deletes the comment `commentId` on `client`. True when there was one. */
export async function deleteComment(client, commentId) {
  const { rowCount } = await client.query('DELETE FROM shared_keeper_comments WHERE comment_id = $1', [commentId]);
  return rowCount > 0;
}

/**
 * The comments of the row `sharedId`, the newest first, at most `limit`:
 * each in its wire form, { commentId, seq, sealed, createdAt, from }, the
 * text's ciphertext as base64, and who wrote it, as every profile names a
 * pod. `before`, when it is not null, keeps the comments with a running
 * number below it: how a page reads older comments.
 */
export async function readComments(sharedId, before, limit) {
  const { rows } = await pool.query(
    `SELECT ${PROFILE_COLUMNS}, c.comment_id, c.seq, c.sealed, c.created_at
       FROM anopods a
       JOIN shared_keeper_comments c ON c.anopod_id = a.anopod_id
      WHERE c.shared_id = $1 AND ($2::bigint IS NULL OR c.seq < $2::bigint)
      ORDER BY c.seq DESC
      LIMIT $3`,
    [sharedId, before, limit],
  );
  return rows.map((row) => ({ commentId: toHex(row.comment_id), seq: Number(row.seq), sealed: row.sealed.toString('base64'), createdAt: row.created_at.toISOString(), from: profileFromRow(row) }));
}

/** The profile of the pod `anopodId`, as every list hands one out, or null. */
export async function findProfile(anopodId) {
  const { rows } = await pool.query(`SELECT ${PROFILE_COLUMNS} FROM anopods a WHERE a.anopod_id = $1`, [anopodId]);
  return rows.length === 0 ? null : profileFromRow(rows[0]);
}

// ---------------------------------------------------------------- the notifications

/**
 * Writes one notification of anoShare on `client`, as notify does
 * (src/notifications/notifications.queries.js): `kind` is one of the
 * eight kinds that begin with anoshare, `referenceId` the thing it is
 * about, and `username` the username of the member who did what is told,
 * or null for a kind that names nobody. The row keeps the username,
 * because that member can be out of the circle when it is read. With
 * `once`, nothing is written while the pod has an unread one of the same
 * kind about the same thing: the caller's transaction holds what makes
 * two such writes come one after the other, the owner's lock or the
 * shared keeper's row.
 */
export async function notifyOfShare(client, anopodId, kind, referenceId, username, { once = false } = {}) {
  await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id, username)
     SELECT $1::bytea, $2::bytea, $3::text, $4::bytea, $5::text
      WHERE NOT ($6::boolean AND EXISTS (SELECT 1 FROM notifications n
                                          WHERE n.anopod_id = $2::bytea AND n.kind = $3::text AND n.reference_id = $4::bytea AND n.read_at IS NULL))`,
    [randomId(), anopodId, kind, referenceId, username, once],
  );
}

/**
 * Tells the people of circles that their owner shared new keepers with
 * them (anoshareShared), on `client`, in one statement: one notification
 * for each pod of `anopodIds`, which holds each pod once, that has no
 * unread one of that kind from that owner. A circle can have thousands
 * of people, so the rows are not written one statement a person.
 */
export async function notifyPeopleOfShare(client, anopodIds, ownerId, username) {
  if (anopodIds.length === 0) return;
  await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id, username)
     SELECT given.number, given.pod, 'anoshareShared', $3::bytea, $4::text
       FROM unnest($1::bytea[], $2::bytea[]) AS given(number, pod)
      WHERE NOT EXISTS (SELECT 1 FROM notifications n
                         WHERE n.anopod_id = given.pod AND n.kind = 'anoshareShared' AND n.reference_id = $3::bytea AND n.read_at IS NULL)`,
    [anopodIds.map(() => randomId()), anopodIds, ownerId, username],
  );
}

// ---------------------------------------------------------------- the check of a shared video

/** A row of shared_video_checks in camelCase: { checkId, keeperId, ownerId, username, key, circles, dueAt, createdAt }. `username` is the owner's, for the notifications of the people in the circles; `circles` is the list that the request carried, each { circleId, keys } as hex; `dueAt` is the text in which the taking handed it out, which keeps every digit of it. */
function checkRow(row) {
  return { checkId: row.check_id, keeperId: row.keeper_id, ownerId: row.anopod_id, username: row.username, key: row.video_key, circles: row.circles, dueAt: row.due_at, createdAt: row.created_at };
}

const CHECK = 'check_id, keeper_id, anopod_id, username, video_key, circles, due_at::text AS due_at, created_at';

/**
 * Writes the check of one video on `client`: { checkId, keeperId,
 * ownerId, username, key, circles }, the owner's username, the video's
 * key as the wallet handed it over, and the circles that the keeper is
 * shared with once the check has ended, each with the keeper's keys as
 * the wallet encrypted them for it.
 * The key is a value of the statement and stands in no log (the block of
 * anoShare in db/schema.sql). False when a check of that keeper is under
 * way already, and nothing is written then.
 */
export async function insertCheck(client, { checkId, keeperId, ownerId, username, key, circles }) {
  const { rowCount } = await client.query(
    `INSERT INTO shared_video_checks (check_id, keeper_id, anopod_id, username, video_key, circles) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (keeper_id) DO NOTHING`,
    [checkId, keeperId, ownerId, username, key, JSON.stringify(circles)],
  );
  return rowCount === 1;
}

/** The check of the keeper that is under way: the circles that it is for, as hex; or null when there is none. With a client, inside its transaction. */
export async function findCheckOf(keeperId, db = pool) {
  const { rows } = await db.query('SELECT circles FROM shared_video_checks WHERE keeper_id = $1', [keeperId]);
  return rows.length === 0 ? null : rows[0].circles.map((one) => one.circleId);
}

/**
 * Takes up to `limit` checks for the timer and sets the moment ahead from
 * which they can be taken again, by `holdSeconds`, in one statement: the
 * timers of the other two servers pass a row over that one server has
 * taken, and a row that another statement holds at that moment is skipped
 * (SKIP LOCKED). The ones that have waited longest come first.
 */
export async function takeChecks(limit, holdSeconds) {
  const { rows } = await pool.query(
    `UPDATE shared_video_checks SET due_at = now() + make_interval(secs => $2)
      WHERE check_id IN (SELECT check_id FROM shared_video_checks WHERE due_at <= now() ORDER BY due_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING ${CHECK}`,
    [limit, holdSeconds],
  );
  return rows.map(checkRow);
}

/** Holds a check that this server's timer has taken for longer, for work that takes its minutes. Only while the row still has the moment that this timer set when it took it: false when another server's timer has taken the row since, or the row is gone. */
export async function holdCheck(checkId, dueAt, holdSeconds) {
  const { rows } = await pool.query(
    `UPDATE shared_video_checks SET due_at = now() + make_interval(secs => $3) WHERE check_id = $1 AND due_at = $2::timestamptz RETURNING check_id`,
    [checkId, dueAt, holdSeconds],
  );
  return rows.length === 1;
}

/** Lets the timers take a check again after `seconds`: for a step that could not be done now. */
export async function tryCheckAgain(checkId, seconds) {
  await pool.query('UPDATE shared_video_checks SET due_at = now() + make_interval(secs => $2) WHERE check_id = $1', [checkId, seconds]);
}

/** Deletes a check on `client` and hands its row back, or null when it is gone already: whoever deletes the row is the one that writes how the check ended. */
export async function endCheck(client, checkId) {
  const { rows } = await client.query(`DELETE FROM shared_video_checks WHERE check_id = $1 RETURNING ${CHECK}`, [checkId]);
  return rows.length === 0 ? null : checkRow(rows[0]);
}

/** Takes the circles `circleIds`, as hex, out of the check of a keeper that is under way, on `client`: what a keeper's owner does who takes a tick off before the check has ended. A check that is left with no circle is deleted, with its key: its id is returned, a Buffer, and null otherwise. */
export async function dropCirclesOfCheck(client, keeperId, circleIds) {
  await client.query(
    `UPDATE shared_video_checks
        SET circles = coalesce((SELECT jsonb_agg(one) FROM jsonb_array_elements(circles) AS one WHERE NOT (one->>'circleId' = ANY($2::text[]))), '[]'::jsonb)
      WHERE keeper_id = $1`,
    [keeperId, circleIds],
  );
  const { rows } = await client.query(`DELETE FROM shared_video_checks WHERE keeper_id = $1 AND circles = '[]'::jsonb RETURNING check_id`, [keeperId]);
  return rows.length === 0 ? null : rows[0].check_id;
}

/** What the timer needs of a video keeper's video to decrypt it: { videoId, ownerId, fileName, bytes, keyCheck }; or null when the keeper is no video keeper. */
export async function findVideoOfKeeper(keeperId) {
  const { rows } = await pool.query('SELECT video_id, anopod_id, file_name, bytes, key_check, head FROM videos WHERE keeper_id = $1', [keeperId]);
  return rows.length === 0 ? null : { videoId: rows[0].video_id, ownerId: rows[0].anopod_id, fileName: rows[0].file_name, bytes: rows[0].bytes, keyCheck: rows[0].key_check, head: rows[0].head };
}
