import { pool } from '../db/pool.js';

/**
 * SQL for the three tables of the anoTools: anotools, one row per tool;
 * anotool_buttons, one row per button of a tool; and anotool_entries,
 * one row per entry that a tool saved. Ids and an entry's content are
 * Buffers of raw bytes, matching the BYTEA columns.
 *
 * Nothing here writes a tool or a button: no route does. Every read of a
 * tool leaves out a tool whose row has deleted_at set.
 *
 * An entry's moment of the save, saved_at, has six digits after the
 * second, and a JavaScript date has three. So where entries are read in
 * the order of their save or put in that order, the moment travels as
 * whole microseconds since 1970, a BigInt (savedUs): the place where a
 * read goes on is then exactly the row where the read before it ended.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first.
 */

/** An entry's moment of the save as whole microseconds since 1970. */
const SAVED_US = `(extract(epoch FROM saved_at) * 1000000)::bigint`;

/** The pod's tools in the order in which they were made, the oldest first: each { toolId, title, icon, colour }. */
export async function listTools(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT tool_id, title, icon, colour FROM anotools
     WHERE anopod_id = $1 AND deleted_at IS NULL
     ORDER BY created_at, tool_id`,
    [anopodId],
  );
  return rows.map((row) => ({ toolId: row.tool_id, title: row.title, icon: row.icon, colour: row.colour }));
}

/**
 * One tool of the pod: { toolId, title, icon, colour, keeps, fullPhoto,
 * fields, html, css }, `fields` as the list that the row holds; or null
 * when the pod has no such tool.
 */
export async function findTool(anopodId, toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT tool_id, title, icon, colour, keeps, full_photo, fields, html, css FROM anotools
     WHERE tool_id = $2 AND anopod_id = $1 AND deleted_at IS NULL`,
    [anopodId, toolId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    toolId: row.tool_id,
    title: row.title,
    icon: row.icon,
    colour: row.colour,
    keeps: row.keeps,
    fullPhoto: row.full_photo,
    fields: row.fields,
    html: row.html,
    css: row.css,
  };
}

/**
 * What a press needs of one tool of the pod: { toolId, fields, keeps };
 * or null when the pod has no such tool. The tool's page is not read.
 */
export async function findToolForPress(anopodId, toolId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, fields, keeps FROM anotools WHERE tool_id = $2 AND anopod_id = $1 AND deleted_at IS NULL', [anopodId, toolId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, fields: rows[0].fields, keeps: rows[0].keeps };
}

/** The rows of a tool's buttons in their order: each { name, skill, settings }, `settings` as the object that the row holds. */
export async function listButtons(toolId, db = pool) {
  const { rows } = await db.query('SELECT name, skill, settings FROM anotool_buttons WHERE tool_id = $1 ORDER BY position', [toolId]);
  return rows.map((row) => ({ name: row.name, skill: row.skill, settings: row.settings }));
}

/** The row of the tool's button of this name, { name, skill, settings }; or null when the tool has no button of that name. */
export async function findButton(toolId, name, db = pool) {
  const { rows } = await db.query('SELECT name, skill, settings FROM anotool_buttons WHERE tool_id = $1 AND name = $2', [toolId, name]);
  return rows.length === 0 ? null : { name: rows[0].name, skill: rows[0].skill, settings: rows[0].settings };
}

/** Locks the tool's row on `client` until the transaction ends: two entries of one tool are written one after the other, so the count of the tool's entries holds for saves that come at the same moment. */
export async function lockTool(client, toolId) {
  await client.query('SELECT 1 FROM anotools WHERE tool_id = $1 FOR UPDATE', [toolId]);
}

/** Which tool holds the entry `entryId`, whichever tool and pod it is: { toolId, savedAt }, the moment of its save as a Date; or null when no tool holds an entry with that id. */
export async function findEntryHolder(entryId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, saved_at FROM anotool_entries WHERE entry_id = $1', [entryId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, savedAt: rows[0].saved_at };
}

/** How many entries the tool has. */
export async function countEntries(toolId, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS entries FROM anotool_entries WHERE tool_id = $1', [toolId]);
  return rows[0].entries;
}

/**
 * Writes an entry on `client`: { entryId, toolId, anopodId, content,
 * endsAfterOneYear }. The moment of the save is the database's clock at
 * the start of the transaction. The entry ends one year after it when
 * `endsAfterOneYear` is true, and never otherwise. Returns the moment of
 * the save, a Date. An id that is there already throws a unique
 * violation (db/transaction.js isUniqueViolation).
 */
export async function insertEntry(client, entry) {
  const { rows } = await client.query(
    `INSERT INTO anotool_entries (entry_id, tool_id, anopod_id, content, saved_at, ends_at)
     VALUES ($1, $2, $3, $4, now(), CASE WHEN $5::boolean THEN now() + interval '1 year' END)
     RETURNING saved_at`,
    [entry.entryId, entry.toolId, entry.anopodId, entry.content, entry.endsAfterOneYear],
  );
  return rows[0].saved_at;
}

/**
 * One page of a tool's entries in the order in which they were saved, the
 * oldest first: at most `limit` rows, each { entryId, savedUs, content }.
 * `after` is { savedUs, entryId } of the last row of the page before, or
 * null for the first page. A row's content is up to some 8,000 bytes, so
 * a caller reads a tool's entries a page at a time and keeps of each row
 * only what it worked out.
 */
export async function readEntries(toolId, after, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT entry_id, ${SAVED_US} AS saved_us, content FROM anotool_entries
     WHERE tool_id = $1
       AND (saved_at, entry_id) > ('epoch'::timestamptz + $2::bigint * interval '1 microsecond', $3::bytea)
     ORDER BY saved_at, entry_id
     LIMIT $4`,
    // The first page begins below every entry: at the start of 1970, and at an id of no bytes.
    [toolId, after === null ? '0' : after.savedUs.toString(), after === null ? Buffer.alloc(0) : after.entryId, limit],
  );
  return rows.map((row) => ({ entryId: row.entry_id, savedUs: BigInt(row.saved_us), content: row.content }));
}

/** The entries `entryIds` of the tool, in no order: each { entryId, savedAt, content }, the moment of the save as a Date. An id that names no entry of the tool brings no row. */
export async function findEntries(toolId, entryIds, db = pool) {
  if (entryIds.length === 0) return [];
  const { rows } = await db.query('SELECT entry_id, saved_at, content FROM anotool_entries WHERE tool_id = $1 AND entry_id = ANY($2::bytea[])', [toolId, entryIds]);
  return rows.map((row) => ({ entryId: row.entry_id, savedAt: row.saved_at, content: row.content }));
}

/**
 * The entries `entryIds` of the tool, locked on `client` until the
 * transaction ends: each { entryId, content }. They are locked in the
 * order of their ids, so that two changes of the same entries never wait
 * for each other in a ring. An id that names no entry of the tool brings
 * no row.
 */
export async function lockEntries(client, toolId, entryIds) {
  const { rows } = await client.query(
    `SELECT entry_id, content FROM anotool_entries
     WHERE tool_id = $1 AND entry_id = ANY($2::bytea[])
     ORDER BY entry_id
     FOR UPDATE`,
    [toolId, entryIds],
  );
  return rows.map((row) => ({ entryId: row.entry_id, content: row.content }));
}

/** Writes new content into entries on `client`: `entryIds` and `contents` are two lists of the same length, the content of each entry at its id's place. The moment of the save and the end stay as they are. */
export async function updateContents(client, entryIds, contents) {
  await client.query(
    `UPDATE anotool_entries e SET content = n.content
     FROM unnest($1::bytea[], $2::bytea[]) AS n(entry_id, content)
     WHERE e.entry_id = n.entry_id`,
    [entryIds, contents],
  );
}

/** Deletes the rows of those of `entryIds` that are entries of the tool. Returns how many were deleted. */
export async function deleteEntries(toolId, entryIds, db = pool) {
  const { rowCount } = await db.query('DELETE FROM anotool_entries WHERE tool_id = $1 AND entry_id = ANY($2::bytea[])', [toolId, entryIds]);
  return rowCount;
}
