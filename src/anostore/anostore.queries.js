import { query } from '../db/pool.js';

/**
 * SQL for the anoStore: the tools that approved makers made, and their
 * files. Parameterized queries only; no SQL is ever built from input.
 * The rows of a tool and of its files are written by scripts/anostore.js
 * alone: its write run puts a tool up, and its update run changes a tool
 * that was put up.
 */

/** The tools of the anoStore, the newest first: the folder's name, the title, the one sentence and whether the tool is cloud enabled. */
export async function listStoreTools() {
  const { rows } = await query('SELECT store_tool_id, folder, title, sentence, cloud_enabled FROM anostore_tools ORDER BY added_at DESC, store_tool_id');
  return rows;
}

/** One tool of the anoStore by its id, with the text of its about.md, or null. */
export async function findStoreTool(storeToolId, db = { query }) {
  const { rows } = await db.query('SELECT store_tool_id, folder, title, sentence, cloud_enabled, about, files, bytes, added_at FROM anostore_tools WHERE store_tool_id = $1', [storeToolId]);
  return rows[0] ?? null;
}

/**
 * The tool of the anoStore whose folder is `folder`, as the script reads
 * it before it writes: { storeToolId, title, sentence, cloudEnabled }, or
 * null when no tool has that folder name. With `hold`, inside the update
 * run's transaction, the tool's row is locked until that transaction
 * ends, so that two update runs of one tool go one after the other.
 */
export async function findStoreToolByFolder(client, folder, hold = false) {
  const { rows } = await client.query(`SELECT store_tool_id, title, sentence, cloud_enabled FROM anostore_tools WHERE folder = $1${hold ? ' FOR UPDATE' : ''}`, [folder]);
  return rows.length === 0 ? null : { storeToolId: rows[0].store_tool_id, title: rows[0].title, sentence: rows[0].sentence, cloudEnabled: rows[0].cloud_enabled };
}

/** Writes a tool's row. */
export async function insertStoreTool(client, tool) {
  await client.query(
    'INSERT INTO anostore_tools (store_tool_id, folder, title, sentence, cloud_enabled, about, files, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [tool.storeToolId, tool.folder, tool.title, tool.sentence, tool.cloudEnabled, tool.about, tool.files, tool.bytes],
  );
}

/** Writes a file's row, with the SHA-256 of the file's bytes, and gives the file's id. */
export async function insertStoreFile(client, storeToolId, path, bytes, pieces, sha256) {
  const { rows } = await client.query('INSERT INTO anostore_files (store_tool_id, path, bytes, pieces, sha256) VALUES ($1, $2, $3, $4, $5) RETURNING file_id', [storeToolId, path, bytes, pieces, sha256]);
  return rows[0].file_id;
}

/** Writes one piece of a file. */
export async function insertStoreFilePiece(client, fileId, number, piece) {
  await client.query('INSERT INTO anostore_file_pieces (file_id, number, piece) VALUES ($1, $2, $3)', [fileId, number, piece]);
}

/** The file `path` of the tool whose folder is `folder`: { fileId, bytes, sha256 }, `sha256` the SHA-256 of the file's bytes as a Buffer; or null. */
export async function findStoreFile(folder, path) {
  const { rows } = await query(
    'SELECT f.file_id, f.bytes, f.sha256 FROM anostore_tools t JOIN anostore_files f ON f.store_tool_id = t.store_tool_id AND f.path = $2 WHERE t.folder = $1',
    [folder, path],
  );
  return rows.length === 0 ? null : { fileId: rows[0].file_id, bytes: Number(rows[0].bytes), sha256: rows[0].sha256 };
}

/** Every file of a tool, for the update run: each { fileId, path, bytes, sha256 }. */
export async function listStoreFiles(client, storeToolId) {
  const { rows } = await client.query('SELECT file_id, path, bytes, sha256 FROM anostore_files WHERE store_tool_id = $1', [storeToolId]);
  return rows.map((row) => ({ fileId: row.file_id, path: row.path, bytes: Number(row.bytes), sha256: row.sha256 }));
}

/** Deletes one file of a tool: its pieces and its row. Called by the update run alone, in its transaction, for a file that the folder no longer holds and for one whose bytes have changed. */
export async function deleteStoreFile(client, fileId) {
  await client.query('DELETE FROM anostore_file_pieces WHERE file_id = $1', [fileId]);
  await client.query('DELETE FROM anostore_files WHERE file_id = $1', [fileId]);
}

/** Writes into a tool's row what an update brings: the title, the one sentence, whether the tool is cloud enabled, the text of about.md, and how many files and bytes the folder has. The folder's name, the tool's id and the moment at which the tool was put up stay. */
export async function updateStoreTool(client, tool) {
  await client.query(
    'UPDATE anostore_tools SET title = $2, sentence = $3, cloud_enabled = $4, about = $5, files = $6, bytes = $7 WHERE store_tool_id = $1',
    [tool.storeToolId, tool.title, tool.sentence, tool.cloudEnabled, tool.about, tool.files, tool.bytes],
  );
}

/** The pieces `first` to `last` of a file, in their order, each a Buffer. */
export async function readStoreFilePieces(fileId, first, last) {
  const { rows } = await query('SELECT piece FROM anostore_file_pieces WHERE file_id = $1 AND number BETWEEN $2 AND $3 ORDER BY number', [fileId, first, last]);
  return rows.map((row) => row.piece);
}

/**
 * An added tool that the pod uses: a tool of the anoStore that a member
 * has added, which is the pod's own or an anoCloudTool that the pod is
 * in. { toolId, mine, ownerId, storeToolId, folder, title, cloudEnabled,
 * cloud, people, recipient }: `cloud` is true for an added tool that is
 * an anoCloudTool, `people` how many people are in it, 1 for a tool of
 * one member, and `recipient` the public key that the tool's blobs are
 * encrypted to, { p256, mlkem }: the tool's own for an anoCloudTool and
 * the owner's anoPod's for any other. Null when the pod uses no such
 * tool, also for a tool that Joy made.
 */
export async function findAddedTool(anopodId, toolId, db = { query }) {
  const { rows } = await db.query(
    `SELECT t.tool_id, t.anopod_id = $1 AS mine, t.anopod_id AS owner_id, t.shop_tool_id, s.folder, s.title, s.cloud_enabled,
            c.tool_id IS NOT NULL AS is_cloud, c.photo_key, c.photo_key_pq, a.chat_public_key, a.chat_public_key_pq,
            (SELECT count(*) FROM anocloudtool_people q WHERE q.tool_id = t.tool_id)::int AS people
       FROM anotools t
       JOIN anostore_tools s ON s.store_tool_id = t.shop_tool_id
       JOIN anopods a ON a.anopod_id = t.anopod_id
       LEFT JOIN anocloudtools c ON c.tool_id = t.tool_id
       LEFT JOIN anocloudtool_people p ON p.tool_id = t.tool_id AND p.anopod_id = $1
      WHERE t.tool_id = $2 AND t.deleted_at IS NULL AND (t.anopod_id = $1 OR (p.anopod_id IS NOT NULL AND c.tool_id IS NOT NULL))`,
    [anopodId, toolId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    toolId: row.tool_id,
    mine: row.mine,
    ownerId: row.owner_id,
    storeToolId: row.shop_tool_id,
    folder: row.folder,
    title: row.title,
    cloudEnabled: row.cloud_enabled,
    cloud: row.is_cloud,
    people: row.is_cloud ? row.people : 1,
    recipient: row.is_cloud ? { p256: row.photo_key, mlkem: row.photo_key_pq } : { p256: row.chat_public_key, mlkem: row.chat_public_key_pq },
  };
}

/**
 * Writes the row of an added tool: a tool of the pod that is one of the
 * anoStore, named in shop_tool_id. Such a tool has no page, no fields, no
 * buttons and no script of its own in this table: its page is the files
 * of the tool of the anoStore. The columns that every tool's row has to
 * hold get what says so: a page of one space, no fields, an icon and a
 * colour that the wallet shows only when the tool's own picture does not
 * load.
 */
export async function insertAddedTool(client, { toolId, anopodId, storeToolId, title }) {
  await client.query(
    `INSERT INTO anotools (tool_id, anopod_id, title, icon, colour, html, css, script, fields, keeps, full_photo, libraries, shop_tool_id)
     VALUES ($1, $2, $3, 'extension', 'grey', ' ', '', '', '[]'::jsonb, 'no_end', FALSE, '[]'::jsonb, $4)`,
    [toolId, anopodId, title, storeToolId],
  );
}

/** The data stores that are open and were last used more than `minutes` minutes ago, the longest unused first, at most `count`: each { toolId }. */
export async function listIdleData(minutes, count) {
  const { rows } = await query(`SELECT tool_id FROM anostore_data WHERE open AND used_at < now() - make_interval(mins => $1) ORDER BY used_at LIMIT $2`, [minutes, count]);
  return rows.map((row) => ({ toolId: row.tool_id }));
}

/** Locks the data store's row for the timer and says whether it is still open and unused for `minutes` minutes. False for a row that another transaction holds, which is passed over and not waited for. */
export async function lockIdleData(client, toolId, minutes) {
  const { rows } = await client.query('SELECT 1 FROM anostore_data WHERE tool_id = $1 AND open AND used_at < now() - make_interval(mins => $2) FOR UPDATE SKIP LOCKED', [toolId, minutes]);
  return rows.length === 1;
}

/**
 * Notes that the data store was used now, when the noted moment is more
 * than a minute old: so a tool's reads write at most one row a minute. A
 * row that a write or the timer holds at this moment is passed over and
 * not waited for, so the answer of a read never waits for the closing of
 * a large data store.
 */
export async function noteUse(toolId) {
  await query(
    `UPDATE anostore_data SET used_at = now()
      WHERE tool_id = (SELECT tool_id FROM anostore_data WHERE tool_id = $1 AND used_at < now() - interval '1 minute' FOR UPDATE SKIP LOCKED)`,
    [toolId],
  );
}

/** Where a data store stands, with no lock: { open, bytes, change, restores, written }; or null for a tool that has saved nothing yet. */
export async function findData(toolId, db = { query }) {
  const { rows } = await db.query('SELECT open, bytes, change_number, restores, written FROM anostore_data WHERE tool_id = $1', [toolId]);
  return rows.length === 0 ? null : { open: rows[0].open, bytes: Number(rows[0].bytes), change: Number(rows[0].change_number), restores: rows[0].restores, written: rows[0].written };
}

/** The newest blob of a tool: { blobId, head, madeAt }, or null. */
export async function findNewestBlob(toolId, db = { query }) {
  const { rows } = await db.query('SELECT blob_id, head, made_at FROM anostore_blobs WHERE tool_id = $1 ORDER BY made_at DESC, blob_id LIMIT 1', [toolId]);
  return rows.length === 0 ? null : { blobId: rows[0].blob_id, head: rows[0].head, madeAt: rows[0].made_at };
}

/** Deletes everything that an added tool has saved: its records, its blobs with their pieces, and its data store's row. Called with the delete of the tool, in its transaction. */
export async function deleteDataRows(client, toolId) {
  await client.query('DELETE FROM anostore_records WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anostore_removed WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anostore_blob_pieces WHERE blob_id IN (SELECT blob_id FROM anostore_blobs WHERE tool_id = $1)', [toolId]);
  await client.query('DELETE FROM anostore_blobs WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anostore_data WHERE tool_id = $1', [toolId]);
}

/** For the timer: the public key that the blobs of the added tool `toolId` are encrypted to, { recipient }, the tool's own for an anoCloudTool and the owner's anoPod's for any other; or null when there is no such tool. */
export async function findAddedToolForTimer(toolId, db = { query }) {
  const { rows } = await db.query(
    `SELECT c.tool_id IS NOT NULL AS is_cloud, c.photo_key, c.photo_key_pq, a.chat_public_key, a.chat_public_key_pq
       FROM anotools t JOIN anopods a ON a.anopod_id = t.anopod_id LEFT JOIN anocloudtools c ON c.tool_id = t.tool_id
      WHERE t.tool_id = $1 AND t.deleted_at IS NULL AND t.shop_tool_id IS NOT NULL`,
    [toolId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return { recipient: row.is_cloud ? { p256: row.photo_key, mlkem: row.photo_key_pq } : { p256: row.chat_public_key, mlkem: row.chat_public_key_pq } };
}
