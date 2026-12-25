import { pool } from '../db/pool.js';

/**
 * SQL for the four tables of the anoScore: anoscore_points, one row for
 * each thing that earned a pod points; anoscore_levels, each pod's
 * anoScore and level; anoscore_trades, the marketplace transactions that
 * a wallet has asked about; and anoscore_start, the one moment from which
 * a marketplace transaction can earn. The numbers of the anoScore are
 * here too. Ids are Buffers, matching the BYTEA columns. Reads take an
 * optional `db` (a client inside a transaction; the pool by default);
 * writes take the transaction's client first.
 *
 * A row of anoscore_points is written and deleted by the request that
 * writes or ends the thing itself, in that request's own transaction and
 * as its last statement: the likes in src/sites/feedback.service.js, the
 * followers in src/sites/sites.service.js and
 * src/sites/personal.service.js, a removed post in
 * src/sites/posts.service.js and src/sites/reports.service.js, the room
 * members and the days of chatting in src/chat/chat.service.js, a day of
 * chatting also in src/chat/chat-photos.service.js, and the marketplace
 * transactions in anoscore.service.js. The head of the
 * anoScore block in db/schema.sql says why the last statement, and why a
 * run of that file waits for none of them.
 */

/** How many points each kind of thing earns. A row of anoscore_points keeps the number it was written with. */
export const POINTS = Object.freeze({ like: 1, follower: 4, roomMember: 2, chatDay: 1, trade: 10 });

/** After how many hours earned points are added to a pod's anoScore. */
export const ADDED_AFTER_HOURS = 48;

/** The daily cap: of the points that a pod earned on one day of UTC, at most this many are added. */
export const DAILY_CAP = 30;

/** The points at which each level begins, Level 1 first. A pod is at the highest level whose points its anoScore has reached. */
export const LEVEL_BEGINS = Object.freeze([0, 25, 100, 400, 1600]);

/**
 * Writes on `client` that the pod `anopodId` earned the points of `kind`
 * for `thing`, from the pod `fromId`: 'like' with the post, 'follower'
 * with the site, which is the pod itself, and 'roomMember' with the
 * room. The thing's own row was written in this transaction, so no row
 * of points stands for it; where one does, left behind by a server that
 * ran the code of before the anoScore, it is the new row from this
 * moment on, and its 48 hours begin again.
 */
export async function addPoints(client, anopodId, kind, thing, fromId) {
  await client.query(
    `INSERT INTO anoscore_points (anopod_id, kind, thing, anopod_id_from, points) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (anopod_id, kind, thing, anopod_id_from) DO UPDATE SET points = EXCLUDED.points, created_at = now()`,
    [anopodId, kind, thing, fromId, POINTS[kind]],
  );
}

/** Deletes on `client` the points that the pod `anopodId` earned of `kind` for `thing` from the pod `fromId`: the thing has ended. Nothing happens when it earned none. */
export async function removePoints(client, anopodId, kind, thing, fromId) {
  await client.query('DELETE FROM anoscore_points WHERE anopod_id = $1 AND kind = $2 AND thing = $3 AND anopod_id_from = $4', [
    anopodId,
    kind,
    thing,
    fromId,
  ]);
}

/** Deletes on `client` the points of every like of the post `postId`, which is a post of the site of `siteId`: the post was removed. */
export async function removeLikePoints(client, siteId, postId) {
  await client.query(`DELETE FROM anoscore_points WHERE anopod_id = $1 AND kind = 'like' AND thing = $2`, [siteId, postId]);
}

/**
 * Writes on `client` the point of a day of chatting for the pod
 * `anopodId`, for the day of UTC that the database's clock is in, unless
 * the pod has that day's row: so a pod earns the point with its first
 * message into a public room on a day, and every later message of the
 * day finds the row and writes nothing.
 */
export async function addChatDay(client, anopodId) {
  await client.query(
    `INSERT INTO anoscore_points (anopod_id, kind, thing, anopod_id_from, points)
     VALUES ($1, 'chatDay', convert_to(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 'UTF8'), $1, $2)
     ON CONFLICT DO NOTHING`,
    [anopodId, POINTS.chatDay],
  );
}

/** The level of the pod `anopodId`, a number from 1 on: 1 for a pod that has no row of anoscore_levels. */
export async function levelOf(anopodId, db = pool) {
  const { rows } = await db.query('SELECT level FROM anoscore_levels WHERE anopod_id = $1', [anopodId]);
  return rows.length === 0 ? 1 : rows[0].level;
}

/**
 * The timer's one statement: every pod's anoScore and level, worked out
 * again from all rows of anoscore_points that are older than
 * ADDED_AFTER_HOURS hours, and written into anoscore_levels where they
 * are another than the row holds. A pod's anoScore is the sum, over the
 * days of UTC, of the points of its rows of that day, at most DAILY_CAP
 * for a day. Its level is the number of levels whose points the anoScore
 * has reached. A pod that has a row and no points that count any more
 * gets the anoScore 0 and Level 1. The rows are written in the order of
 * the pods' ids, so two runs at the same moment take them in the same
 * order. Returns how many rows it wrote.
 */
export async function workOutLevels() {
  const { rowCount } = await pool.query(
    `WITH days AS (
       SELECT anopod_id, sum(points) AS points
         FROM anoscore_points
        WHERE created_at <= now() - make_interval(hours => $1::int)
        GROUP BY anopod_id, (created_at AT TIME ZONE 'UTC')::date
     ), scores AS (
       SELECT anopod_id, sum(LEAST(points, $2::int))::int AS score
         FROM days
        GROUP BY anopod_id
     ), wanted AS (
       SELECT anopod_id, score FROM scores
       UNION ALL
       SELECT l.anopod_id, 0 FROM anoscore_levels l
        WHERE NOT EXISTS (SELECT 1 FROM scores s WHERE s.anopod_id = l.anopod_id)
     )
     INSERT INTO anoscore_levels (anopod_id, score, level)
     SELECT w.anopod_id, w.score, (SELECT count(*) FROM unnest($3::int[]) AS begins WHERE begins <= w.score)
       FROM wanted w
      ORDER BY w.anopod_id
     ON CONFLICT (anopod_id) DO UPDATE
        SET score = EXCLUDED.score, level = EXCLUDED.level, changed_at = now()
      WHERE anoscore_levels.score <> EXCLUDED.score OR anoscore_levels.level <> EXCLUDED.level`,
    [ADDED_AFTER_HOURS, DAILY_CAP, [...LEVEL_BEGINS]],
  );
  return rowCount;
}

// ---------------------------------------------------------------------------
// The marketplace transactions
// ---------------------------------------------------------------------------

/**
 * The trade `transactionId` as chat_room_trades holds it, for
 * /confirm-chat-trade: { chatRoomId, createdAt, beforeStart }, the
 * marketplace chat that the trade was started in, when its row was
 * written, and whether that was before anoscore_start's moment, in
 * which case the trade earns nothing. Null when no chat holds the id.
 * Neither table is ever locked by a run of db/schema.sql.
 */
export async function findRecordedTrade(transactionId, db = pool) {
  const { rows } = await db.query(
    `SELECT chat_room_id, created_at, COALESCE(created_at < (SELECT started_at FROM anoscore_start), true) AS before_start
       FROM chat_room_trades WHERE transaction_id = $1`,
    [transactionId],
  );
  return rows.length === 0 ? null : { chatRoomId: rows[0].chat_room_id, createdAt: rows[0].created_at, beforeStart: rows[0].before_start };
}

/** True when this server is done with the trade `transactionId`: its row of anoscore_trades says so. False for a trade that has no row. */
export async function tradeIsDone(transactionId, db = pool) {
  const { rows } = await db.query('SELECT done FROM anoscore_trades WHERE transaction_id = $1', [transactionId]);
  return rows.length > 0 && rows[0].done;
}

/** True when a dispute case stands, or stood, on the trade `transactionId`: a row of escrow_disputes of any status. The table has no index by the id alone and is read whole: it holds one row for each case that an attestor ever opened. */
export async function disputeCaseExists(transactionId, db = pool) {
  const { rows } = await db.query('SELECT EXISTS (SELECT 1 FROM escrow_disputes WHERE transaction_id = $1) AS disputed', [transactionId]);
  return rows[0].disputed;
}

/** Writes that this server is done with the trade `transactionId`, with no points written: the trade's row is made, or the row it has is marked. */
export async function closeTrade(transactionId) {
  await pool.query(
    `INSERT INTO anoscore_trades (transaction_id, done) VALUES ($1, true)
     ON CONFLICT (transaction_id) DO UPDATE SET done = true`,
    [transactionId],
  );
}

/**
 * Takes the trade `transactionId` for one question to the validators,
 * and writes on its row that it was taken now. A trade that has no row
 * gets one and is taken. A trade that has one is taken only when this
 * server is not done with it and it was not taken in the last
 * `seconds` seconds, or, once it was taken `quick` times, in the last
 * `minutes` minutes: so one trade brings one ask of the validators every
 * few seconds at the most, however often and from however many wallets
 * it is asked about, and a trade that is asked about without end, one
 * whose transfer was never sent for one, brings an ask every few minutes
 * at the most. One statement: of two requests at the same moment one
 * takes the row. Returns true when the row was taken.
 */
export async function takeTrade(transactionId, seconds, quick, minutes) {
  const { rowCount } = await pool.query(
    `INSERT INTO anoscore_trades (transaction_id, asks) VALUES ($1, 1)
     ON CONFLICT (transaction_id) DO UPDATE SET asked_at = now(), asks = anoscore_trades.asks + 1
      WHERE NOT anoscore_trades.done
        AND anoscore_trades.asked_at < now() - CASE WHEN anoscore_trades.asks < $3::int
                                                    THEN make_interval(secs => $2::int)
                                                    ELSE make_interval(mins => $4::int) END`,
    [transactionId, seconds, quick, minutes],
  );
  return rowCount > 0;
}

/**
 * Marks the trade `transactionId` as done on `client` and writes its
 * points: one row for each of the trade's two traders, each from the
 * other. Only when the trade's row is not marked yet, so the points of a
 * trade are written once, also when two requests come here at the same
 * moment: the second waits for the first one's row and finds it marked.
 * Returns true when this call wrote the points.
 */
export async function writeTradePoints(client, transactionId, traderId, otherId) {
  const { rowCount } = await client.query('UPDATE anoscore_trades SET done = true WHERE transaction_id = $1 AND NOT done', [transactionId]);
  if (rowCount === 0) return false;
  await client.query(
    `INSERT INTO anoscore_points (anopod_id, kind, thing, anopod_id_from, points)
     VALUES ($1, 'trade', $3, $2, $4), ($2, 'trade', $3, $1, $4)
     ON CONFLICT DO NOTHING`,
    [traderId, otherId, transactionId, POINTS.trade],
  );
  return true;
}
