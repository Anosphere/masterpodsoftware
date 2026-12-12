import { pool } from './pool.js';

/** What a transaction of withTransaction does when its client loses its connection: nothing. The statement that was running fails by itself. */
function connectionLost() {}

/**
 * Runs `fn(client)` inside one database transaction on a client from the
 * pool: BEGIN, fn, COMMIT; ROLLBACK when fn throws, and the client always
 * goes back to the pool. Returns what fn returns. Every multi-row write in
 * this server goes through here, so each lands whole or not at all.
 *
 * The client listens for the loss of its connection for as long as it is
 * out of the pool. The pool takes its own listener off a client that it
 * hands out, and Node ends the whole process when a connection is lost
 * that nobody listens to. With the listener, a connection that is lost in
 * the middle of a transaction is the failure of that one request, or of
 * that one run of a timer, and the process lives.
 */
export async function withTransaction(fn) {
  const client = await pool.connect();
  client.on('error', connectionLost);
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // On a lost connection the ROLLBACK fails too, and the database ends the transaction by itself.
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.removeListener('error', connectionLost);
    client.release();
  }
}

/** PostgreSQL's error code for a UNIQUE or PRIMARY KEY violation. */
export const UNIQUE_VIOLATION = '23505';

/** True when `err` is PostgreSQL refusing a duplicate key. */
export function isUniqueViolation(err) {
  return err?.code === UNIQUE_VIOLATION;
}
