import { pool } from '../db/pool.js';

/**
 * SQL for the table cost_limits (db/schema.sql, the block of the limits
 * by cost): one row for each anoPod, which says what the pod has left of
 * each of the two limits, in millionths of a US dollar, and the day of
 * UTC up to which the days' amounts are added.
 *
 * Both statements name the row by its key and change it in one step, so
 * two requests of one pod at the same moment neither add a day twice nor
 * lose what one of them takes off.
 */

/**
 * Adds to the pod's row what the days of UTC since `added_on` bring, up
 * to the most of each limit, and reads the row. A pod that has no row
 * gets one that holds the most of each limit. `limits` is
 * { toolsPerDay, toolsMost, totalPerDay, totalMost }, each in millionths
 * of a US dollar (env.costLimits). `db` is the pool, or the client of
 * the caller's transaction.
 *
 * The day is the database's own. A row whose `added_on` lies after it,
 * as it can for a moment when another database server has become the
 * leader, gets nothing added and nothing taken away, and keeps its day.
 *
 * Returns { tools, total, dayEnds }: whether the tools limit and the
 * total limit each have something left, which is an amount above 0; and
 * the moment at which the current day of UTC ends, a Date.
 */
export async function addDaysAndRead(anopodId, limits, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO cost_limits AS have (anopod_id, tools_left, total_left, added_on)
     VALUES ($1, $2, $4, (now() AT TIME ZONE 'UTC')::date)
     ON CONFLICT (anopod_id) DO UPDATE
       SET tools_left = LEAST($2::bigint, have.tools_left + GREATEST(0, (now() AT TIME ZONE 'UTC')::date - have.added_on) * $3::bigint),
           total_left = LEAST($4::bigint, have.total_left + GREATEST(0, (now() AT TIME ZONE 'UTC')::date - have.added_on) * $5::bigint),
           added_on = GREATEST(have.added_on, (now() AT TIME ZONE 'UTC')::date)
     RETURNING tools_left > 0 AS tools,
               total_left > 0 AS total,
               ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' AS day_ends`,
    [anopodId, limits.toolsMost, limits.toolsPerDay, limits.totalMost, limits.totalPerDay],
  );
  return { tools: rows[0].tools, total: rows[0].total, dayEnds: rows[0].day_ends };
}

/**
 * Takes `tools` millionths of a US dollar off what the pod has left of
 * the tools limit, and `total` off what it has left of the total limit.
 * Either can be 0. An amount can go below 0: the next days' amounts are
 * added to it.
 */
export async function takeOff(anopodId, tools, total) {
  await pool.query('UPDATE cost_limits SET tools_left = tools_left - $2, total_left = total_left - $3 WHERE anopod_id = $1', [anopodId, tools, total]);
}
