import { pool } from '../db/pool.js';
import { randomId } from '../util/ids.js';

/**
 * SQL for the twelve tables of the anoTools: anotools, one row per tool;
 * anotool_buttons, one row per button of a tool; anotool_entries, one
 * row per entry that a tool saved; anotool_photo_saves, one row per
 * photo that a pod saved into a tool in the last 24 hours;
 * anotool_timer, the one row of the timer; anotool_usage, one row per
 * pod and day, which counts the questions that the pod's tools asked a
 * model; anotool_layouts, one row per layout of a tool's documents;
 * anotool_documents, one row per document that a tool made;
 * anotool_pictures, one row per upload of a picture of a tool's own;
 * anotool_typed, one row per form and per list of a tool in which a
 * member has typed or ticked something that is not saved yet;
 * anotool_drafts, one row per tool that Joy made in the tool maker and
 * that its member has not kept yet; and anotool_keeps, one row per tool
 * that a pod kept in the last 24 hours. Ids, an entry's content, the
 * encrypted numbers of its photo, a document's title and content and a
 * row of typed words are Buffers of raw bytes, matching the BYTEA
 * columns.
 *
 * A tool's row and the rows of its buttons are written by the tool
 * maker alone, and the rows of its layouts with them: at a hand-over of
 * Joy's, into the pod's one draft (insertTool, updateTool,
 * writeButtons, writeLayouts), and when a member keeps a change of a
 * kept tool (updateTool, moveButtonsAndLayouts). Beside that, "Make a
 * layout" writes one layout (writeLayout). One function deletes a tool,
 * with its buttons, its layouts, its documents and its typed words
 * (deleteToolRows). Every read of a tool leaves out a tool whose row
 * has deleted_at set.
 *
 * A draft is a tool like any other in these tables, under an id of its
 * own, and its one row of anotool_drafts is what marks it. So every
 * read and every write of a tool works on a draft as it is, but for the
 * list of a pod's tools and the count of them, which leave a draft out
 * (listTools, countKeptTools).
 *
 * An entry has ended when the moment in its ends_at has passed. A
 * member's delete and the delete of a tool set that moment to now, and
 * an entry of a tool that keeps one year got it when it was saved, or
 * when a change set the tool to keep one year (moveEnds). Every
 * read of a tool's entries leaves an ended entry out (LIVE, below): the
 * read of a tool's entries, of a page by its ids, the lock of the
 * entries of a change, the count, and the reads for an entry's photo.
 * Only the look for who holds an id (findEntryHolder) sees an ended
 * entry, because its row still holds the id. The rows of ended entries
 * are deleted by the timer (takeEnded, deleteEntryRows).
 *
 * A document ends as an entry does, by the moment in its ends_at, and
 * every read of a tool's documents leaves an ended one out, but for the
 * look for who holds an id (findDocumentHolder); a member's delete
 * deletes a document's row at once, and the timer deletes the rows of
 * the ended ones (deleteEndedDocuments). A picture of a tool's own has
 * ended when its ended_at is set, which an upload under the same name
 * and the delete of its tool do: every read of a tool's pictures leaves
 * it out, and the timer deletes its file and then its row
 * (takeEndedPictures, deletePictureRows). Only the look for one
 * picture by its id, after a write that threw, sees an ended one
 * (findPictureHolder).
 *
 * An entry's moment of the save, saved_at, has six digits after the
 * second, and a JavaScript date has three. So where entries are read in
 * the order of their save or put in that order, the moment travels as
 * whole microseconds since 1970, a BigInt (savedUs): the place where a
 * read goes on is then exactly the row where the read before it ended.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first, but for the two
 * of a question's count (countQuestion, addQuestionTokens), the delete
 * of one document (deleteDocument) and the timer's delete of the ended
 * documents (deleteEndedDocuments): each is one statement and goes to
 * the pool. The delete of a row of typed words (deleteTyped) takes
 * either.
 */

/** An entry's moment of the save as whole microseconds since 1970. */
const SAVED_US = `(extract(epoch FROM saved_at) * 1000000)::bigint`;

/** True for an entry, and for a document, that has not ended, by the database's clock. */
const LIVE = `(ends_at IS NULL OR ends_at > now())`;

/** True for a picture of a tool's own that has not ended: no upload has taken its place, and its tool is not deleted. */
const STANDS = `ended_at IS NULL`;

/** The kind of the notification that tells a pod that entries of one of its tools come within 30 days of their end. */
const ENDING_KIND = 'anotoolEntriesEnding';

/** What a transaction of inTransaction does when its client loses its connection: nothing. The statement that was running fails by itself. */
function connectionLost() {}

/**
 * One transaction on a client that listens for the loss of its
 * connection: BEGIN, `fn(client)`, COMMIT; ROLLBACK when fn throws; and
 * the client always goes back to the pool. Returns what fn returns. It
 * does what withTransaction of src/db/transaction.js does, which listens
 * in the same way.
 * The pool takes its own listener off a client that it hands out, and
 * Node ends the whole process when a connection is lost that nobody
 * listens to. Nine transactions of the anoTools go through here,
 * because each can be the first statement that meets a database which
 * went away seconds before: the timer's four (anotools.timer.js), and
 * the row of a save with a photo, the row of "Make it a keeper", the
 * row of a picture of a tool's own, the row of a new layout and the
 * draft of a hand-over in the tool maker, which are written after the
 * seconds of the slow work. With the listener, a
 * connection that is lost there is that tick's or that press's failure,
 * one line in the log, and the process lives.
 */
export async function inTransaction(fn) {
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

/** True for a tool that is no draft: a kept tool. `t` is the name that the statement gives the table anotools. */
const KEPT = `NOT EXISTS (SELECT 1 FROM anotool_drafts d WHERE d.tool_id = t.tool_id)`;

/** The pod's kept tools in the order in which they were made, the oldest first: each { toolId, title, icon, colour }. A draft is left out. */
export async function listTools(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT t.tool_id, t.title, t.icon, t.colour FROM anotools t
     WHERE t.anopod_id = $1 AND t.deleted_at IS NULL AND ${KEPT}
     ORDER BY t.created_at, t.tool_id`,
    [anopodId],
  );
  return rows.map((row) => ({ toolId: row.tool_id, title: row.title, icon: row.icon, colour: row.colour }));
}

/**
 * One tool of the pod: { toolId, title, icon, colour, keeps, fullPhoto,
 * fields, html, css, script }, `fields` as the list that the row holds
 * and `script` as the tool's one script, an empty text for a tool that
 * has none; or null when the pod has no such tool.
 */
export async function findTool(anopodId, toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT tool_id, title, icon, colour, keeps, full_photo, fields, html, css, script FROM anotools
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
    script: row.script,
  };
}

/**
 * What a press needs of one tool of the pod: { toolId, fields, keeps,
 * fullPhoto }; or null when the pod has no such tool. The tool's page
 * is not read.
 */
export async function findToolForPress(anopodId, toolId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, fields, keeps, full_photo FROM anotools WHERE tool_id = $2 AND anopod_id = $1 AND deleted_at IS NULL', [anopodId, toolId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, fields: rows[0].fields, keeps: rows[0].keeps, fullPhoto: rows[0].full_photo };
}

/** The title of a tool, or null when no such tool is there. "Make a layout" tells it to the large model. */
export async function findToolTitle(toolId, db = pool) {
  const { rows } = await db.query('SELECT title FROM anotools WHERE tool_id = $1 AND deleted_at IS NULL', [toolId]);
  return rows.length === 0 ? null : rows[0].title;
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

/**
 * Locks the tool's row on `client` until the transaction ends, and says
 * whether the row is there: false for a tool that was deleted since the
 * request found it. Two entries of one tool are written one after the
 * other at this lock, so the count of the tool's entries holds for saves
 * that come at the same moment; and a save and the delete of its tool
 * come one after the other, so no entry is written into a tool that is
 * gone. A document, a layout, a picture of the tool's own and a row of
 * typed words are written at this lock too, for the same two reasons.
 */
export async function lockTool(client, toolId) {
  const { rows } = await client.query('SELECT 1 FROM anotools WHERE tool_id = $1 FOR UPDATE', [toolId]);
  return rows.length === 1;
}

/**
 * Deletes a tool on `client`, whose transaction holds the tool's row
 * (lockTool): every entry of the tool that has not ended gets its end
 * now, and so does every picture of the tool's own; the tool's
 * layouts, its documents and its rows of typed words are deleted; and
 * the rows of the tool's buttons and the tool's own row are deleted.
 * From then on the tool's id names no tool, and no read finds an entry
 * of it. The entries' rows and the files of their photos, and the
 * pictures' files and rows, are deleted by the timer. Returns how many
 * entries were ended.
 */
export async function deleteToolRows(client, toolId) {
  const { rowCount } = await client.query(`UPDATE anotool_entries SET ends_at = now() WHERE tool_id = $1 AND ${LIVE}`, [toolId]);
  await client.query(`UPDATE anotool_pictures SET ended_at = now() WHERE tool_id = $1 AND ${STANDS}`, [toolId]);
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotool_documents WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotool_typed WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotool_buttons WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotools WHERE tool_id = $1', [toolId]);
  return rowCount;
}

/**
 * Which tool holds the entry `entryId`, whichever tool and pod it is, and
 * whether the entry has ended or not: { toolId, savedAt, fileName }, the
 * moment of its save as a Date and the name of its photo's file, null
 * for an entry without a photo; or null when no tool holds an entry with
 * that id.
 */
export async function findEntryHolder(entryId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, saved_at, file_name FROM anotool_entries WHERE entry_id = $1', [entryId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, savedAt: rows[0].saved_at, fileName: rows[0].file_name };
}

/** How many entries the tool has that have not ended. */
export async function countEntries(toolId, db = pool) {
  const { rows } = await db.query(`SELECT count(*)::int AS entries FROM anotool_entries WHERE tool_id = $1 AND ${LIVE}`, [toolId]);
  return rows[0].entries;
}

/**
 * Writes an entry on `client`: { entryId, toolId, anopodId, content,
 * endsAfterOneYear, numbers, fileName, sizeBytes }. The last three are
 * of the entry's photo, each null for an entry without one: SigLIP 2's
 * numbers, encrypted with the tool's key; the name of the photo's file;
 * and the lengths of the encrypted sizes, in the order in which they lie
 * in the file. The moment of the save is the database's clock at the
 * start of the transaction. The entry ends one year after it when the
 * tool keeps things for one year, and has no end otherwise. How long
 * the tool keeps things is read from the tool's own row in this
 * statement, and the caller holds that row: a change of the setting
 * that was written after the caller read the tool, by a hand-over of
 * the tool maker or by a kept change, is seen here. What the caller
 * read, `endsAfterOneYear`, stands in only for a row that is not there.
 * Returns the moment of the save, a Date. An id that is there already
 * throws a unique violation (db/transaction.js isUniqueViolation).
 */
export async function insertEntry(client, entry) {
  const { rows } = await client.query(
    `INSERT INTO anotool_entries (entry_id, tool_id, anopod_id, content, numbers, file_name, size_bytes, saved_at, ends_at)
     VALUES ($1, $2, $3, $4, $6, $7, $8::integer[], now(),
             CASE WHEN COALESCE((SELECT keeps = 'one_year' FROM anotools WHERE tool_id = $2), $5::boolean) THEN now() + interval '1 year' END)
     RETURNING saved_at`,
    [entry.entryId, entry.toolId, entry.anopodId, entry.content, entry.endsAfterOneYear, entry.numbers ?? null, entry.fileName ?? null, entry.sizeBytes ?? null],
  );
  return rows[0].saved_at;
}

/**
 * One page of a tool's entries that have not ended, in the order in
 * which they were saved, the oldest first: at most `limit` rows, each
 * { entryId, savedUs, content }. `after` is { savedUs, entryId } of the
 * last row of the page before, or null for the first page. A row's
 * content is up to some 10,000 bytes, so a caller reads a tool's entries
 * a page at a time and keeps of each row only what it worked out.
 */
export async function readEntries(toolId, after, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT entry_id, ${SAVED_US} AS saved_us, content FROM anotool_entries
     WHERE tool_id = $1 AND ${LIVE}
       AND (saved_at, entry_id) > ('epoch'::timestamptz + $2::bigint * interval '1 microsecond', $3::bytea)
     ORDER BY saved_at, entry_id
     LIMIT $4`,
    // The first page begins below every entry: at the start of 1970, and at an id of no bytes.
    [toolId, after === null ? '0' : after.savedUs.toString(), after === null ? Buffer.alloc(0) : after.entryId, limit],
  );
  return rows.map((row) => ({ entryId: row.entry_id, savedUs: BigInt(row.saved_us), content: row.content }));
}

/**
 * As readEntries, but only the entries that have a photo, each with the
 * encrypted numbers of its photo beside its content: { entryId, savedUs,
 * content, numbers }. A search by a sentence reads a tool this way.
 */
export async function readPhotoEntries(toolId, after, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT entry_id, ${SAVED_US} AS saved_us, content, numbers FROM anotool_entries
     WHERE tool_id = $1 AND ${LIVE} AND numbers IS NOT NULL
       AND (saved_at, entry_id) > ('epoch'::timestamptz + $2::bigint * interval '1 microsecond', $3::bytea)
     ORDER BY saved_at, entry_id
     LIMIT $4`,
    [toolId, after === null ? '0' : after.savedUs.toString(), after === null ? Buffer.alloc(0) : after.entryId, limit],
  );
  return rows.map((row) => ({ entryId: row.entry_id, savedUs: BigInt(row.saved_us), content: row.content, numbers: row.numbers }));
}

/** The entries `entryIds` of the tool that have not ended, in no order: each { entryId, savedAt, content, hasPhoto }, the moment of the save as a Date, and whether the entry has a photo. An id that names no such entry brings no row. */
export async function findEntries(toolId, entryIds, db = pool) {
  if (entryIds.length === 0) return [];
  const { rows } = await db.query(
    `SELECT entry_id, saved_at, content, file_name IS NOT NULL AS has_photo FROM anotool_entries
     WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE}`,
    [toolId, entryIds],
  );
  return rows.map((row) => ({ entryId: row.entry_id, savedAt: row.saved_at, content: row.content, hasPhoto: row.has_photo }));
}

/**
 * One entry of the tool that has not ended, with what its row holds of
 * its photo: { entryId, content, numbers, fileName, sizeBytes }, the
 * last three null for an entry without a photo; or null when the tool
 * has no such entry.
 */
export async function findEntry(toolId, entryId, db = pool) {
  const { rows } = await db.query(`SELECT entry_id, content, numbers, file_name, size_bytes FROM anotool_entries WHERE tool_id = $1 AND entry_id = $2 AND ${LIVE}`, [toolId, entryId]);
  return rows.length === 0 ? null : { entryId: rows[0].entry_id, content: rows[0].content, numbers: rows[0].numbers, fileName: rows[0].file_name, sizeBytes: rows[0].size_bytes };
}

/**
 * Where the photos of the entries `entryIds` of the tool lie: for each
 * of them that has not ended and has a photo, { entryId, fileName,
 * sizeBytes }, the name of the photo's file and the lengths of its
 * sizes, in no order. An entry that is not there, has ended or has no
 * photo brings no row. Nothing of a row is opened for it.
 */
export async function findEntryFiles(toolId, entryIds, db = pool) {
  const { rows } = await db.query(
    `SELECT entry_id, file_name, size_bytes FROM anotool_entries
     WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE} AND file_name IS NOT NULL`,
    [toolId, entryIds],
  );
  return rows.map((row) => ({ entryId: row.entry_id, fileName: row.file_name, sizeBytes: row.size_bytes }));
}

/**
 * Where the photo of one entry of the tool lies, for a question to a
 * model about it: { fileName, sizeBytes }, the name of the photo's file
 * and the lengths of its sizes, both null for an entry without a photo;
 * or null when the tool has no such entry that has not ended. Nothing
 * of the row is opened for it, and what the entry says is not read.
 */
export async function findEntryPhoto(toolId, entryId, db = pool) {
  const { rows } = await db.query(`SELECT file_name, size_bytes FROM anotool_entries WHERE tool_id = $1 AND entry_id = $2 AND ${LIVE}`, [toolId, entryId]);
  return rows.length === 0 ? null : { fileName: rows[0].file_name, sizeBytes: rows[0].size_bytes };
}

/**
 * The entries `entryIds` of the tool that have not ended, locked on
 * `client` until the transaction ends: each { entryId, content }. They
 * are locked in the order of their ids, so that two changes of the same
 * entries never wait for each other in a ring. An id that names no such
 * entry brings no row.
 */
export async function lockEntries(client, toolId, entryIds) {
  const { rows } = await client.query(
    `SELECT entry_id, content FROM anotool_entries
     WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE}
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

/**
 * A member's delete: those of `entryIds` that are entries of the tool
 * and have not ended get their end now. From then on no read finds
 * them; their rows and the files of their photos are deleted by the
 * timer. Returns how many entries were ended.
 */
export async function endEntries(toolId, entryIds, db = pool) {
  const { rowCount } = await db.query(`UPDATE anotool_entries SET ends_at = now() WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE}`, [toolId, entryIds]);
  return rowCount;
}

/**
 * The photos that the pod saved into its tools in the last 24 hours, by
 * the database's clock: { saved, nextAt }. `saved` is how many there
 * are. `nextAt` is the moment at which the pod can save one more than it
 * can now, a Date: the moment at which the oldest of them turns 24 hours
 * old, or, when the pod has more than `perDay` of them, the moment at
 * which they are fewer than `perDay` again. Null when the pod saved none
 * in the last 24 hours. The count comes from anotool_photo_saves and not
 * from the entries' rows, so a photo still counts after its entry is
 * deleted.
 */
export async function photosOfLastDay(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT saved_at FROM anotool_photo_saves
       WHERE anopod_id = $1 AND saved_at > now() - interval '24 hours'
     )
     SELECT (SELECT count(*)::int FROM recent) AS saved,
            (SELECT saved_at + interval '24 hours' FROM recent
             ORDER BY saved_at
             OFFSET greatest((SELECT count(*) FROM recent) - $2::int, 0) LIMIT 1) AS next_at`,
    [anopodId, perDay],
  );
  return { saved: rows[0].saved, nextAt: rows[0].next_at };
}

/** Writes on `client` that the pod saved a photo into a tool, with the entry `entryId`: one row of anotool_photo_saves, its moment the database's clock at the start of the transaction, which is the moment of the entry's save. A picture of a tool's own is counted the same way, with the picture's id in the place of the entry's. */
export async function insertPhotoSave(client, anopodId, entryId) {
  await client.query('INSERT INTO anotool_photo_saves (anopod_id, saved_at, entry_id) VALUES ($1, now(), $2)', [anopodId, entryId]);
}

/** Deletes the rows of anotool_photo_saves that are older than 24 hours: no count reads them any more. Returns how many were deleted. */
export async function deleteOldPhotoSaves(db = pool) {
  const { rowCount } = await db.query(`DELETE FROM anotool_photo_saves WHERE saved_at < now() - interval '24 hours'`);
  return rowCount;
}

/**
 * Takes up to `limit` ended entries on `client`, the longest ended
 * first, and holds their rows until the transaction ends: each
 * { entryId, fileName }, the name of its photo's file or null. A row
 * that another transaction holds is passed over and never waited for,
 * so three masterpods that run the timer at the same moment each take
 * other entries. With `withFiles` false only the ended entries that
 * have no photo are taken.
 */
export async function takeEnded(client, limit, withFiles) {
  const { rows } = await client.query(
    `SELECT entry_id, file_name FROM anotool_entries
     WHERE ends_at <= now() AND ($2::boolean OR file_name IS NULL)
     ORDER BY ends_at, entry_id
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [limit, withFiles],
  );
  return rows.map((row) => ({ entryId: row.entry_id, fileName: row.file_name }));
}

/** Deletes the rows of the entries `entryIds` on `client`. Returns how many were deleted. */
export async function deleteEntryRows(client, entryIds) {
  if (entryIds.length === 0) return 0;
  const { rowCount } = await client.query('DELETE FROM anotool_entries WHERE entry_id = ANY($1::bytea[])', [entryIds]);
  return rowCount;
}

/**
 * Takes the timer's one row on `client` and holds it until the
 * transaction ends: the moment up to which the timer has looked for
 * entries that come within 30 days of their end, a Date. Null when
 * another transaction holds the row: that masterpod is looking.
 */
export async function lockTimer(client) {
  const { rows } = await client.query('SELECT told_until FROM anotool_timer FOR UPDATE SKIP LOCKED');
  return rows.length === 0 ? null : rows[0].told_until;
}

/**
 * The tools of which an entry has come within 30 days of its end since
 * `toldUntil`: the entries whose end lies after `toldUntil` plus 30 days
 * and no later than now plus 30 days. Each tool once, with its pod:
 * { anopodId, toolId }. An entry that was deleted has its end in the
 * past and is none of them, and an entry with no end is none of them.
 */
export async function toolsNearTheirEnd(client, toldUntil) {
  const { rows } = await client.query(
    `SELECT DISTINCT anopod_id, tool_id FROM anotool_entries
     WHERE ends_at > $1::timestamptz + interval '30 days' AND ends_at <= now() + interval '30 days'`,
    [toldUntil],
  );
  return rows.map((row) => ({ anopodId: row.anopod_id, toolId: row.tool_id }));
}

/**
 * Writes on `client` the notification that tells a pod that entries of
 * its tool `toolId` come within 30 days of their end, unless the pod has
 * such a notification about that tool already, read or unread: a pod is
 * told once for a tool. Returns true when one was written. The caller's
 * transaction holds the timer's row, so two such writes come one after
 * the other.
 */
export async function notifyEntriesEnding(client, anopodId, toolId) {
  const { rowCount } = await client.query(
    `INSERT INTO notifications (notification_number, anopod_id, kind, reference_id)
     SELECT $1::bytea, $2::bytea, $3::text, $4::bytea
     WHERE NOT EXISTS (SELECT 1 FROM notifications n
                        WHERE n.anopod_id = $2::bytea AND n.kind = $3::text AND n.reference_id = $4::bytea)`,
    [randomId(), anopodId, ENDING_KIND, toolId],
  );
  return rowCount === 1;
}

/** Sets the timer's one row on `client` to now, the database's clock at the start of the transaction: the timer has looked up to this moment. */
export async function setTimer(client) {
  await client.query('UPDATE anotool_timer SET told_until = now()');
}

/** The column of anotool_usage that counts the questions to each model. */
const QUESTIONS = Object.freeze({ small: 'small_questions', large: 'large_questions' });

/**
 * Counts one question to `model`, 'small' or 'large', for the pod on
 * today's row of anotool_usage (the day in UTC, by the database's
 * clock), unless the row already holds `perDay` questions to that
 * model. One statement, so two questions at the same instant cannot both
 * take the last place. Returns { day, dayEnds }: the row's day as text
 * (YYYY-MM-DD), or null when the pod has asked its number; and the
 * moment at which that day ends, a Date, which is when the pod can ask
 * again.
 */
export async function countQuestion(anopodId, model, perDay) {
  const column = QUESTIONS[model];
  const { rows } = await pool.query(
    `WITH counted AS (
       INSERT INTO anotool_usage (anopod_id, day, ${column}) VALUES ($1, (now() AT TIME ZONE 'UTC')::date, 1)
       ON CONFLICT (anopod_id, day) DO UPDATE SET ${column} = anotool_usage.${column} + 1
         WHERE anotool_usage.${column} < $2
       RETURNING day::text AS day
     )
     SELECT (SELECT day FROM counted) AS day,
            ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' AS day_ends`,
    [anopodId, perDay],
  );
  return { day: rows[0].day, dayEnds: rows[0].day_ends };
}

/**
 * Adds what a company counted for one question to the pod's row of
 * `day` (the text that countQuestion returned). `tokens` is { input,
 * cached, output, searches }, each a number of 0 or more: for the small
 * model the tokens in and out; for the large model the tokens in at the
 * full price, the tokens read from OpenAI's cache, the tokens out, and
 * the steps of its web search that were a search.
 */
export async function addQuestionTokens(anopodId, day, model, tokens) {
  if (model === 'small') {
    await pool.query(
      `UPDATE anotool_usage
          SET small_input_tokens = small_input_tokens + $3,
              small_output_tokens = small_output_tokens + $4
        WHERE anopod_id = $1 AND day = $2::date`,
      [anopodId, day, tokens.input, tokens.output],
    );
    return;
  }
  await pool.query(
    `UPDATE anotool_usage
        SET large_input_tokens = large_input_tokens + $3,
            large_cached_tokens = large_cached_tokens + $4,
            large_output_tokens = large_output_tokens + $5,
            large_searches = large_searches + $6
      WHERE anopod_id = $1 AND day = $2::date`,
    [anopodId, day, tokens.input, tokens.cached, tokens.output, tokens.searches],
  );
}

/** The names of the tool's layouts, in the order of the names. */
export async function listLayoutNames(toolId, db = pool) {
  const { rows } = await db.query('SELECT name FROM anotool_layouts WHERE tool_id = $1 ORDER BY name', [toolId]);
  return rows.map((row) => row.name);
}

/** The tool's layout of this name, { name, html, css }; or null when the tool has none of that name. */
export async function findLayout(toolId, name, db = pool) {
  const { rows } = await db.query('SELECT name, html, css FROM anotool_layouts WHERE tool_id = $1 AND name = $2', [toolId, name]);
  return rows.length === 0 ? null : { name: rows[0].name, html: rows[0].html, css: rows[0].css };
}

/** How many layouts the tool has, and whether one of them has this name: { layouts, named }. */
export async function countLayouts(toolId, name, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS layouts, (count(*) FILTER (WHERE name = $2))::int AS named FROM anotool_layouts WHERE tool_id = $1', [toolId, name]);
  return { layouts: rows[0].layouts, named: rows[0].named > 0 };
}

/** Writes a layout of the tool on `client`: a new row, or this HTML and this CSS in the place of the ones of that name. The moment of the write is the database's clock at the start of the transaction. */
export async function writeLayout(client, toolId, name, html, css) {
  await client.query(
    `INSERT INTO anotool_layouts (tool_id, name, html, css, written_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (tool_id, name) DO UPDATE SET html = EXCLUDED.html, css = EXCLUDED.css, written_at = now()`,
    [toolId, name, html, css],
  );
}

/** How many of the entries `entryIds` are entries of the tool that have not ended. Nothing of a row is opened for it. */
export async function countLiveEntries(toolId, entryIds, db = pool) {
  if (entryIds.length === 0) return 0;
  const { rows } = await db.query(`SELECT count(*)::int AS entries FROM anotool_entries WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE}`, [toolId, entryIds]);
  return rows[0].entries;
}

/** Which tool holds the document `documentId`, whichever tool and pod it is, and whether the document has ended or not: { toolId, savedAt }, the moment of its save as a Date; or null when no tool holds a document with that id. */
export async function findDocumentHolder(documentId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, saved_at FROM anotool_documents WHERE document_id = $1', [documentId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, savedAt: rows[0].saved_at };
}

/** How many documents the tool has that have not ended. */
export async function countDocuments(toolId, db = pool) {
  const { rows } = await db.query(`SELECT count(*)::int AS documents FROM anotool_documents WHERE tool_id = $1 AND ${LIVE}`, [toolId]);
  return rows[0].documents;
}

/**
 * Writes a document on `client`: { documentId, toolId, anopodId, title,
 * content, endsAfterOneYear }, the title and the content as the bytes
 * that the tool's key made of them. The moment of the save is the
 * database's clock at the start of the transaction. The document ends
 * one year after it when the tool keeps things for one year, and has no
 * end otherwise. As for an entry (insertEntry), how long the tool keeps
 * things is read from the tool's own row in this statement, which the
 * caller holds, and `endsAfterOneYear` stands in only for a row that is
 * not there. Returns the moment of the save, a Date. An id that is there
 * already throws a unique violation (db/transaction.js
 * isUniqueViolation).
 */
export async function insertDocument(client, document) {
  const { rows } = await client.query(
    `INSERT INTO anotool_documents (document_id, tool_id, anopod_id, title, content, saved_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, now(),
             CASE WHEN COALESCE((SELECT keeps = 'one_year' FROM anotools WHERE tool_id = $2), $6::boolean) THEN now() + interval '1 year' END)
     RETURNING saved_at`,
    [document.documentId, document.toolId, document.anopodId, document.title, document.content, document.endsAfterOneYear],
  );
  return rows[0].saved_at;
}

/** A page of the tool's documents that have not ended, the newest first: at most `limit` rows from the place `offset` on, each { documentId, savedAt, title }, the title as its encrypted bytes. */
export async function listDocuments(toolId, offset, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT document_id, saved_at, title FROM anotool_documents
     WHERE tool_id = $1 AND ${LIVE}
     ORDER BY saved_at DESC, document_id DESC
     LIMIT $3 OFFSET $2`,
    [toolId, offset, limit],
  );
  return rows.map((row) => ({ documentId: row.document_id, savedAt: row.saved_at, title: row.title }));
}

/** One document of the tool that has not ended: { documentId, title, content, savedAt, endsAt }, the title and the content as their encrypted bytes, the end null for a document that has none; or null when the tool has no such document. */
export async function findDocument(toolId, documentId, db = pool) {
  const { rows } = await db.query(`SELECT document_id, title, content, saved_at, ends_at FROM anotool_documents WHERE tool_id = $1 AND document_id = $2 AND ${LIVE}`, [toolId, documentId]);
  return rows.length === 0 ? null : { documentId: rows[0].document_id, title: rows[0].title, content: rows[0].content, savedAt: rows[0].saved_at, endsAt: rows[0].ends_at };
}

/** A member's delete of one document: deletes its row, when it is a document of the tool that has not ended. True when a row was deleted. */
export async function deleteDocument(toolId, documentId) {
  const { rowCount } = await pool.query(`DELETE FROM anotool_documents WHERE tool_id = $1 AND document_id = $2 AND ${LIVE}`, [toolId, documentId]);
  return rowCount === 1;
}

/** Deletes the rows of the documents that have ended: no read finds them any more. Returns how many were deleted. */
export async function deleteEndedDocuments() {
  const { rowCount } = await pool.query('DELETE FROM anotool_documents WHERE ends_at <= now()');
  return rowCount;
}

/** The tool's pictures of its own that have not ended, in the order of their names: each { pictureId, name, fileName, sizeBytes, savedAt }, the lengths of the two encrypted sizes in the order in which they lie in the file. */
export async function listPictures(toolId, db = pool) {
  const { rows } = await db.query(`SELECT picture_id, name, file_name, size_bytes, saved_at FROM anotool_pictures WHERE tool_id = $1 AND ${STANDS} ORDER BY name`, [toolId]);
  return rows.map((row) => ({ pictureId: row.picture_id, name: row.name, fileName: row.file_name, sizeBytes: row.size_bytes, savedAt: row.saved_at }));
}

/** How many pictures of its own the tool has that have not ended, and whether one of them has this name: { pictures, named }. */
export async function countPictures(toolId, name, db = pool) {
  const { rows } = await db.query(`SELECT count(*)::int AS pictures, (count(*) FILTER (WHERE name = $2))::int AS named FROM anotool_pictures WHERE tool_id = $1 AND ${STANDS}`, [toolId, name]);
  return { pictures: rows[0].pictures, named: rows[0].named > 0 };
}

/** The picture with this id, ended or not: { fileName, savedAt }; or null when no row has that id. */
export async function findPictureHolder(pictureId, db = pool) {
  const { rows } = await db.query('SELECT file_name, saved_at FROM anotool_pictures WHERE picture_id = $1', [pictureId]);
  return rows.length === 0 ? null : { fileName: rows[0].file_name, savedAt: rows[0].saved_at };
}

/**
 * Writes a picture of a tool's own on `client`, whose transaction holds
 * the tool's row: { pictureId, toolId, anopodId, name, fileName,
 * sizeBytes }. The tool's picture of that name that has not ended, when
 * there is one, gets its end at this moment, and the new picture's row
 * is written. Returns the moment of the save, a Date: the database's
 * clock at the start of the transaction.
 */
export async function insertPicture(client, picture) {
  await client.query(`UPDATE anotool_pictures SET ended_at = now() WHERE tool_id = $1 AND name = $2 AND ${STANDS}`, [picture.toolId, picture.name]);
  const { rows } = await client.query(
    `INSERT INTO anotool_pictures (picture_id, tool_id, anopod_id, name, file_name, size_bytes, saved_at)
     VALUES ($1, $2, $3, $4, $5, $6::integer[], now())
     RETURNING saved_at`,
    [picture.pictureId, picture.toolId, picture.anopodId, picture.name, picture.fileName, picture.sizeBytes],
  );
  return rows[0].saved_at;
}

/**
 * Takes up to `limit` ended pictures on `client`, the longest ended
 * first, and holds their rows until the transaction ends: each
 * { pictureId, fileName }. A row that another transaction holds is
 * passed over and never waited for, as with the ended entries
 * (takeEnded).
 */
export async function takeEndedPictures(client, limit) {
  const { rows } = await client.query(
    `SELECT picture_id, file_name FROM anotool_pictures
     WHERE ended_at <= now()
     ORDER BY ended_at, picture_id
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [limit],
  );
  return rows.map((row) => ({ pictureId: row.picture_id, fileName: row.file_name }));
}

/** Deletes the rows of the pictures `pictureIds` on `client`. Returns how many were deleted. */
export async function deletePictureRows(client, pictureIds) {
  if (pictureIds.length === 0) return 0;
  const { rowCount } = await client.query('DELETE FROM anotool_pictures WHERE picture_id = ANY($1::bytea[])', [pictureIds]);
  return rowCount;
}

/** The tool's rows of typed words, in the order of their kind and name: each { kind, name, bytes }, `kind` being form or list, and the bytes as the wallet encrypted them. */
export async function listTyped(toolId, db = pool) {
  const { rows } = await db.query('SELECT kind, name, bytes FROM anotool_typed WHERE tool_id = $1 ORDER BY kind, name', [toolId]);
  return rows.map((row) => ({ kind: row.kind, name: row.name, bytes: row.bytes }));
}

/** How many rows of typed words the tool has, and whether one of them is the row of this kind and name: { rows, named }. */
export async function countTyped(toolId, kind, name, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS typed, (count(*) FILTER (WHERE kind = $2 AND name = $3))::int AS named FROM anotool_typed WHERE tool_id = $1', [toolId, kind, name]);
  return { rows: rows[0].typed, named: rows[0].named > 0 };
}

/** Writes a row of typed words on `client`: { toolId, anopodId, kind, name, bytes }. A row of that tool, kind and name that is there is written over, with the moment of this write. */
export async function writeTyped(client, typed) {
  await client.query(
    `INSERT INTO anotool_typed (tool_id, anopod_id, kind, name, bytes, written_at) VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (tool_id, kind, name) DO UPDATE SET anopod_id = EXCLUDED.anopod_id, bytes = EXCLUDED.bytes, written_at = now()`,
    [typed.toolId, typed.anopodId, typed.kind, typed.name, typed.bytes],
  );
}

/** Deletes the tool's row of typed words of this kind and name, when there is one. `db` is the pool, or the client of the transaction that saves the work which the words were typed for. */
export async function deleteTyped(toolId, kind, name, db = pool) {
  await db.query('DELETE FROM anotool_typed WHERE tool_id = $1 AND kind = $2 AND name = $3', [toolId, kind, name]);
}

/** How long a draft waits for its member, counted from Joy's last change of it: the timer deletes a draft that is older. It stands here and is no setting: another number would change what the tool maker is. */
const DRAFT_WAITS = `interval '24 hours'`;

/** One row of anotool_drafts as it is handed on: { toolId, changes, changedAt, endsAt }. */
function draftOf(row) {
  return { toolId: row.tool_id, changes: row.changes, changedAt: row.changed_at, endsAt: row.ends_at };
}

/**
 * The pod's draft: the tool that Joy made for it in the tool maker and
 * that its member has not kept yet. { toolId, changes, changedAt,
 * endsAt }: the draft's id, which is a tool's id; the id of the kept
 * tool that it is a change of, or null for a new tool; the moment of
 * Joy's last change of it; and the moment at which the timer deletes
 * it, 24 hours later, both Dates. Null when the pod has no draft. A pod
 * has one at the most.
 */
export async function findDraft(anopodId, db = pool) {
  const { rows } = await db.query(`SELECT tool_id, changes, changed_at, changed_at + ${DRAFT_WAITS} AS ends_at FROM anotool_drafts WHERE anopod_id = $1`, [anopodId]);
  return rows.length === 0 ? null : draftOf(rows[0]);
}

/**
 * As findDraft, and the draft's row is held on `client` until the
 * transaction ends. The transaction holds the pod's row already
 * (lockAnopod of src/keepers/keepers.queries.js), so two writes of one
 * pod's draft come one after the other; the row's own lock is what the
 * timer passes over (takeOldDrafts).
 */
export async function lockDraft(client, anopodId) {
  const { rows } = await client.query(`SELECT tool_id, changes, changed_at, changed_at + ${DRAFT_WAITS} AS ends_at FROM anotool_drafts WHERE anopod_id = $1 FOR UPDATE`, [anopodId]);
  return rows.length === 0 ? null : draftOf(rows[0]);
}

/** Writes on `client` that the tool `toolId` is the pod's draft: a new tool when `changes` is null, or a change of the kept tool with that id. The moment of its last change is the database's clock at the start of the transaction. */
export async function insertDraft(client, draft) {
  await client.query('INSERT INTO anotool_drafts (tool_id, anopod_id, changes, changed_at) VALUES ($1, $2, $3, now())', [draft.toolId, draft.anopodId, draft.changes]);
}

/** Sets the moment of a draft's last change to now on `client`: its 24 hours begin anew. */
export async function touchDraft(client, toolId) {
  await client.query('UPDATE anotool_drafts SET changed_at = now() WHERE tool_id = $1', [toolId]);
}

/** Deletes a draft's row of anotool_drafts on `client`. The tool's own rows are not touched: with them the tool is a kept tool from then on, and without them it is gone. */
export async function deleteDraft(client, toolId) {
  await client.query('DELETE FROM anotool_drafts WHERE tool_id = $1', [toolId]);
}

/**
 * Takes up to `limit` drafts on `client` whose last change is 24 hours
 * old or older, the oldest first, and holds their rows until the
 * transaction ends: each { toolId }. A row that another transaction
 * holds is passed over and never waited for, so three masterpods that
 * run the timer at the same moment each take other drafts, and a draft
 * that its member keeps or that Joy changes at that moment is left to
 * them.
 */
export async function takeOldDrafts(client, limit) {
  const { rows } = await client.query(
    `SELECT tool_id FROM anotool_drafts
     WHERE changed_at <= now() - ${DRAFT_WAITS}
     ORDER BY changed_at, tool_id
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [limit],
  );
  return rows.map((row) => ({ toolId: row.tool_id }));
}

/** How many kept tools the pod has: its tools that are no draft. */
export async function countKeptTools(anopodId, db = pool) {
  const { rows } = await db.query(`SELECT count(*)::int AS tools FROM anotools t WHERE t.anopod_id = $1 AND t.deleted_at IS NULL AND ${KEPT}`, [anopodId]);
  return rows[0].tools;
}

/**
 * The tools that the pod kept in the last 24 hours, by the database's
 * clock: { kept, nextAt }. `kept` is how many there are. `nextAt` is
 * the moment at which the pod can keep one more than it can now, a
 * Date: the moment at which the oldest of them turns 24 hours old, or,
 * when the pod has more than `perDay` of them, the moment at which they
 * are fewer than `perDay` again. Null when the pod kept none in the
 * last 24 hours. The count comes from anotool_keeps and not from the
 * tools' own rows, so a tool still counts after it is deleted.
 */
export async function keptOfLastDay(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT kept_at FROM anotool_keeps
       WHERE anopod_id = $1 AND kept_at > now() - interval '24 hours'
     )
     SELECT (SELECT count(*)::int FROM recent) AS kept,
            (SELECT kept_at + interval '24 hours' FROM recent
             ORDER BY kept_at
             OFFSET greatest((SELECT count(*) FROM recent) - $2::int, 0) LIMIT 1) AS next_at`,
    [anopodId, perDay],
  );
  return { kept: rows[0].kept, nextAt: rows[0].next_at };
}

/** Writes on `client` that the pod kept the tool `toolId`: one row of anotool_keeps, its moment the database's clock at the start of the transaction. */
export async function insertKeep(client, anopodId, toolId) {
  await client.query('INSERT INTO anotool_keeps (anopod_id, kept_at, tool_id) VALUES ($1, now(), $2)', [anopodId, toolId]);
}

/** Deletes the rows of anotool_keeps that are older than 24 hours: no count reads them any more. Returns how many were deleted. */
export async function deleteOldKeeps(db = pool) {
  const { rowCount } = await db.query(`DELETE FROM anotool_keeps WHERE kept_at < now() - interval '24 hours'`);
  return rowCount;
}

/**
 * Writes a new tool's row on `client`: { toolId, anopodId, title, icon,
 * colour, html, css, script, fields, keeps, fullPhoto }, `fields` as the
 * list that the row holds, and `script` as the tool's one script, an
 * empty text for a tool that has none. The moment at which the tool was
 * made is the database's clock at the start of the transaction, and it
 * is never changed.
 */
export async function insertTool(client, tool) {
  await client.query(
    `INSERT INTO anotools (tool_id, anopod_id, title, icon, colour, html, css, script, fields, keeps, full_photo, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, now())`,
    [tool.toolId, tool.anopodId, tool.title, tool.icon, tool.colour, tool.html, tool.css, tool.script, JSON.stringify(tool.fields), tool.keeps, tool.fullPhoto],
  );
}

/** Writes a tool's title, icon, colour, page, script, fields and two settings anew on `client`, into the row of the tool `toolId`: { title, icon, colour, html, css, script, fields, keeps, fullPhoto }. The tool's id, its pod and the moment at which it was made stay. */
export async function updateTool(client, toolId, tool) {
  await client.query(
    `UPDATE anotools SET title = $2, icon = $3, colour = $4, html = $5, css = $6, script = $7, fields = $8::jsonb, keeps = $9, full_photo = $10
     WHERE tool_id = $1`,
    [toolId, tool.title, tool.icon, tool.colour, tool.html, tool.css, tool.script, JSON.stringify(tool.fields), tool.keeps, tool.fullPhoto],
  );
}

/** Writes the rows of a tool's buttons anew on `client`: the rows that are there are deleted, and `rows`, each { name, skill, settings }, are written in their order, the first at the place 1. */
export async function writeButtons(client, toolId, rows) {
  await client.query('DELETE FROM anotool_buttons WHERE tool_id = $1', [toolId]);
  for (const [index, row] of rows.entries()) {
    await client.query('INSERT INTO anotool_buttons (tool_id, position, name, skill, settings) VALUES ($1, $2, $3, $4, $5::jsonb)', [toolId, index + 1, row.name, row.skill, JSON.stringify(row.settings)]);
  }
}

/** A tool's layouts whole, in the order of their names: each { name, html, css }. */
export async function listLayouts(toolId, db = pool) {
  const { rows } = await db.query('SELECT name, html, css FROM anotool_layouts WHERE tool_id = $1 ORDER BY name', [toolId]);
  return rows.map((row) => ({ name: row.name, html: row.html, css: row.css }));
}

/** Writes the rows of a tool's layouts anew on `client`: the rows that are there are deleted, and `layouts`, each { name, html, css }, are written. */
export async function writeLayouts(client, toolId, layouts) {
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1', [toolId]);
  for (const layout of layouts) {
    await client.query('INSERT INTO anotool_layouts (tool_id, name, html, css, written_at) VALUES ($1, $2, $3, $4, now())', [toolId, layout.name, layout.html, layout.css]);
  }
}

/** Puts the rows of the buttons and of the layouts of the tool `fromToolId` in the place of those of the tool `toToolId`, on `client`: the second tool's rows are deleted, and the first tool's rows become its own. The first tool has none of either afterwards. */
export async function moveButtonsAndLayouts(client, fromToolId, toToolId) {
  await client.query('DELETE FROM anotool_buttons WHERE tool_id = $1', [toToolId]);
  await client.query('UPDATE anotool_buttons SET tool_id = $2 WHERE tool_id = $1', [fromToolId, toToolId]);
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1', [toToolId]);
  await client.query('UPDATE anotool_layouts SET tool_id = $2 WHERE tool_id = $1', [fromToolId, toToolId]);
}

/** Deletes every row of typed words of a tool on `client`: its forms may have changed. */
export async function deleteTypedOf(client, toolId) {
  await client.query('DELETE FROM anotool_typed WHERE tool_id = $1', [toolId]);
}

/**
 * Moves the ends of what a tool holds on `client`, after its `keeps`
 * changed to `keeps`. To no_end: every entry and every document of the
 * tool that has not ended loses its end. To one_year: every entry and
 * every document that has no end gets one, one year from now, so the
 * change itself deletes nothing; what is saved later ends one year
 * after its own save. An entry or a document that has ended stays as it
 * is, for the timer. "Has not ended" is asked of the clock at the
 * statement itself and not at the start of the transaction: an entry
 * that a member deleted after this transaction began has its end
 * between the two, and must stay deleted.
 */
export async function moveEnds(client, toolId, keeps) {
  for (const table of ['anotool_entries', 'anotool_documents']) {
    if (keeps === 'no_end') await client.query(`UPDATE ${table} SET ends_at = NULL WHERE tool_id = $1 AND ends_at > clock_timestamp()`, [toolId]);
    else await client.query(`UPDATE ${table} SET ends_at = now() + interval '1 year' WHERE tool_id = $1 AND ends_at IS NULL`, [toolId]);
  }
}
