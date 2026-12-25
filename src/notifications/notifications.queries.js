import { query } from '../db/pool.js';
import { randomId, toHex } from '../util/ids.js';

/**
 * SQL for the notifications table. Ids are 32-byte Buffers, matching the
 * BYTEA columns; pg sends a Buffer parameter as bytea.
 */

/**
 * Writes one notification for `anopodId` on `client`, inside the
 * transaction of the event it reports: `kind` is one of the fifty-seven kinds
 * (notifications.service.js), `referenceId` the thing it is about. The five
 * kinds of the anoCloudTools are written by notifyOfTool, the eight of
 * anoShare by notifyOfShare (src/anoshare/anoshare.queries.js), and the
 * three of the events by notifyEach.
 */
export async function notify(client, anopodId, kind, referenceId) {
  await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id)
     VALUES ($1, $2, $3, $4)`,
    [randomId(), anopodId, kind, referenceId],
  );
}

/**
 * Writes one notification for each of the pods `anopodIds` on `client`, as
 * notify does, in one statement: the same `kind` and the same
 * `referenceId` for all of them. With no pod it writes nothing. The three
 * kinds of the events are written by it, for the members of an event
 * room (src/events/events.service.js).
 */
export async function notifyEach(client, anopodIds, kind, referenceId) {
  if (anopodIds.length === 0) return;
  await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id)
     SELECT n.number, n.anopod_id, $3, $4
     FROM unnest($1::bytea[], $2::bytea[]) AS n(number, anopod_id)`,
    [anopodIds.map(() => randomId()), anopodIds, kind, referenceId],
  );
}

/**
 * Writes one notification of the five kinds of the anoCloudTools as notify
 * does: `about` is { toolId, username, title }, the tool, the username of
 * the member who did what is told, and the title that the tool has at
 * this moment. The row keeps the two texts, because the tool can be gone
 * when the notification is read.
 *
 * With `once`, nothing is written while `anopodId` has an unread one of
 * the same kind about the same tool, as in notifyOnce: an owner who
 * invites somebody, withdraws the invitation and invites them again leaves
 * one notification and not ten. The caller's transaction holds the tool's
 * row, so two such writes come one after the other.
 */
export async function notifyOfTool(client, anopodId, kind, { toolId, username, title }, { once = false } = {}) {
  await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id, username, tool_title)
     SELECT $1::bytea, $2::bytea, $3::text, $4::bytea, $5::text, $6::text
      WHERE NOT ($7::boolean AND EXISTS (SELECT 1 FROM notifications n
                                          WHERE n.anopod_id = $2::bytea AND n.kind = $3::text AND n.reference_id = $4::bytea AND n.read_at IS NULL))`,
    [randomId(), anopodId, kind, toolId, username, title, once],
  );
}

/**
 * Writes one notification as notify does, unless `anopodId` has an unread
 * one of the same kind about the same thing: then nothing is written
 * (spec section 44). So a pod is told once that a post of its site has
 * new comments, and again only after it has read that. The wallet marks
 * a pod's notifications read when the pod opens its Notifications page.
 * The caller's transaction holds what makes two such writes come one
 * after the other, so that the second finds the first one's row: for a
 * post's new comments the post's row of site_post_counts, for a
 * site's answers the writer's lock of the site's own pod, which writes
 * every answer (feedback.queries.js), and for a payment on a business
 * site the lock of the business that is paid, which every completion of
 * a payment to it takes first (lockPod, site-payments.queries.js). The
 * test reads the notified pod's
 * rows by its index and has none of its own.
 */
export async function notifyOnce(client, anopodId, kind, referenceId) {
  await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id)
     SELECT $1::bytea, $2::bytea, $3::text, $4::bytea
     WHERE NOT EXISTS (SELECT 1 FROM notifications n
                        WHERE n.anopod_id = $2::bytea AND n.kind = $3::text AND n.reference_id = $4::bytea AND n.read_at IS NULL)`,
    [randomId(), anopodId, kind, referenceId],
  );
}

/**
 * The three numbers of `anopodId` that every answer of /list-notifications
 * carries (2026-11-25, spec section 34): { seq, count, unread }. `seq` is
 * the highest `seq` of the pod's rows, 0 when it has none, and never the
 * counter's own value; `count` is how many notifications the pod has, and
 * `unread` how many of them are unread. One statement, so the three are
 * the pod's rows at one moment.
 */
export async function numbersFor(anopodId) {
  const { rows } = await query(
    `SELECT coalesce(max(seq), 0) AS seq, count(*) AS count, count(*) FILTER (WHERE read_at IS NULL) AS unread
     FROM notifications
     WHERE anopod_id = $1`,
    [anopodId],
  );
  return { seq: Number(rows[0].seq), count: Number(rows[0].count), unread: Number(rows[0].unread) };
}

/**
 * At most `limit` notifications of `anopodId` in the order of `seq`, the
 * highest first, only the unread ones when `unreadOnly`, and none with a
 * `seq` above `highest`, the `seq` that numbersFor read before. `since`,
 * `before` and `kinds` are null, or keep only the rows with a `seq` above
 * `since`, with a `seq` below `before`, and of one of the `kinds`
 * (2026-11-25, spec section 34). For the rows of before that day the order
 * of `seq` is the order of before, created_at DESC and then the id. Each
 * in its wire form:
 * { notificationNumber, kind, referenceId, read, createdAt, seq }, for
 * the five kinds of the anoCloudTools also { username, title }, and for a
 * kind of anoShare that names a member also { username }.
 */
export async function listFor(anopodId, { unreadOnly, limit, highest, since, before, kinds }) {
  const { rows } = await query(
    `SELECT notification_number, kind, reference_id, read_at, created_at, seq, username, tool_title
     FROM notifications
     WHERE anopod_id = $1 AND seq <= $2 AND (NOT $3::boolean OR read_at IS NULL)
       AND ($4::bigint IS NULL OR seq > $4::bigint)
       AND ($5::bigint IS NULL OR seq < $5::bigint)
       AND ($6::text[] IS NULL OR kind = ANY($6::text[]))
     ORDER BY seq DESC
     LIMIT $7`,
    [anopodId, highest, unreadOnly, since, before, kinds, limit],
  );
  return rows.map((row) => ({
    notificationNumber: toHex(row.notification_number),
    kind: row.kind,
    referenceId: toHex(row.reference_id),
    read: row.read_at !== null,
    createdAt: row.created_at.toISOString(),
    seq: Number(row.seq),
    ...(row.username === null ? {} : { username: row.username }),
    ...(row.tool_title === null ? {} : { title: row.tool_title }),
  }));
}

/**
 * Marks the given notifications of `anopodId` read, those that were unread.
 * `numbers` are 32-byte Buffers. Returns how many rows changed.
 */
export async function markRead(anopodId, numbers) {
  const { rowCount } = await query(
    `UPDATE notifications SET read_at = now()
     WHERE anopod_id = $1 AND notification_number = ANY($2::bytea[]) AND read_at IS NULL`,
    [anopodId, numbers],
  );
  return rowCount;
}

/**
 * Marks every unread notification of `anopodId` read whose `seq` is `upTo`
 * or lower (2026-11-25, spec section 34). Returns how many rows changed.
 */
export async function markReadUpTo(anopodId, upTo) {
  const { rowCount } = await query(
    `UPDATE notifications SET read_at = now()
     WHERE anopod_id = $1 AND seq <= $2 AND read_at IS NULL`,
    [anopodId, upTo],
  );
  return rowCount;
}
