import { deleteDataRows } from '../anostore/anostore.queries.js';
import { pool } from '../db/pool.js';
import { randomId } from '../util/ids.js';
import { TOOL_CHANGED, TOOL_GONE, fieldsFor } from './anocloudtools.access.js';
import { ASKS, TITLE, deleteCloudRows, lastChangeFor } from './anocloudtools.queries.js';

/**
 * SQL for the fourteen tables that every anoTool lies in: anotools, one
 * row per tool; anotool_buttons, one row per button of a tool;
 * anotool_entries, one row per entry that a tool saved;
 * anotool_photo_saves, one row per photo that a pod saved into a tool
 * in the last 24 hours; anotool_timer, the one row of the timer;
 * anotool_usage, one row per pod and day, which counts the questions
 * that the pod's tools asked a model; anotool_layouts, one row per
 * layout of a tool's documents; anotool_documents, one row per document
 * that a tool made; anotool_pictures, one row per upload of a picture
 * of a tool's own; anotool_typed, one row per form and per list of a
 * tool in which a member has typed or ticked something that is not
 * saved yet, and in an anoCloudTool one for each person;
 * anotool_drafts, one row per tool that Joy made in the tool maker and
 * that its member has not kept yet; anotool_keeps, one row per tool
 * that a pod kept in the last 24 hours; and the two tables of the
 * readable copies (anotools.readable.js): anotool_readable_copies, one
 * row per tool that has one, and anotool_readable_entries, one row per
 * entry of those tools. Ids, an entry's content, the encrypted numbers
 * of its photo, a document's title and content and a row of typed words
 * are Buffers of raw bytes, matching the BYTEA columns. The three
 * tables that an anoCloudTool has beside them are in
 * anocloudtools.queries.js. Two more tables are written here, in which
 * no tool lies: tool_maker_usage, one row per pod and day, which counts
 * the messages that the pod sent in the tool maker, and
 * tool_maker_messages, one row per pod, which says where the pod's last
 * message in the tool maker stands.
 *
 * Whose tool it is. Two reads find a tool for everybody who may use it,
 * its owner and the people in an anoCloudTool: findToolForPress and
 * findToolToOpen. Both hand it out with the fields that the caller may
 * see. Two find a pod's own tool alone, findTool and ownsTool: the tool
 * maker and the delete of a tool are the owner's. What a read brings of a
 * tool's entries and documents can be held to the ones of one pod: such a
 * function takes `savedBy`, that pod's id, or null for all of them
 * (reachOf of anocloudtools.access.js says which).
 *
 * The row of a tool that Joy made and the rows of its buttons are
 * written by the tool maker alone, and the rows of its layouts with
 * them: at a hand-over of Joy's, into the pod's one draft (insertTool,
 * updateTool, writeButtons, writeLayouts), and when a member keeps a
 * change of a kept tool (updateTool, moveButtonsAndLayouts). Beside
 * that, "Make a layout" writes one layout (writeLayout). The row of a
 * tool that a member added from the anoStore is written by
 * /add-anostore-tool (insertAddedTool of
 * ../anostore/anostore.queries.js): it has no buttons and no layouts.
 * One function deletes a tool, with its buttons, its layouts, its
 * documents and its typed words, and an added tool with the rows of
 * its data store (deleteToolRows). Every read of a tool leaves out a
 * tool whose row has deleted_at set.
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
 * are deleted by the timer (deleteEndedWithoutPhoto, takeEnded and
 * deleteEntryRows).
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
 * A tool's readable copy changes with the tool. Every statement here
 * with which a press changes a tool's entries runs in a transaction that
 * holds the tool's row (lockToWrite) and is followed there by the one that
 * changes the copy: a new entry (writeReadable), new values
 * (changeReadable), deleted entries (deleteReadable). An entry whose year
 * is over stays in the copy until the copy is deleted, and no list reads
 * it: its readable row has its end too. And what changes the tool
 * itself, or deletes it, deletes its copy (deleteCopy). The locks come in
 * one order: the making of a copy (lockMaking), then the tool's row, then
 * its entries and its row of anotool_readable_copies. Without the tool's
 * row only a list takes the copy's row, for one statement, and the timer,
 * which waits for nobody.
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first, but for the two
 * of a question's count (countQuestion, addQuestionTokens), the
 * timer's delete of the ended documents (deleteEndedDocuments) and the
 * three of a message of the tool maker that is under way
 * (beatMakerMessage, noteMakerMessage, askMakerStop): each is
 * one statement and goes to the pool. The delete of one document
 * (deleteDocument), the delete of a row of typed words (deleteTyped) and
 * the use of a readable copy (useCopy) take either.
 */

/** True for an entry, and for a document, that has not ended, by the database's clock. */
const LIVE = `(ends_at IS NULL OR ends_at > now())`;

/** True for a picture of a tool's own that has not ended: no upload has taken its place, and its tool is not deleted. */
const STANDS = `ended_at IS NULL`;

/** What the row of an entry with no photo takes in the database beside its content, in bytes: its ids, its moments and its places in the indexes. The size of a tool's entries counts it for each entry (sizeOfEntries). The numbers of a photo and its file's name, some 4,900 bytes more, are not counted: they are not in the readable copy, whose making the size bounds. */
export const ROW_BYTES = 600;

/** How long a readable copy stands after its tool was last used. It stands here and is no setting, because no server needs another number. */
const COPY_STANDS = `interval '5 minutes'`;

/** The number that names the advisory locks of this file among all advisory locks of the database: src/sites/feedback.queries.js has 44, src/site-payments/site-payments.queries.js 45 and src/chat/chat.queries.js 46. */
const COPY_LOCKS = 47;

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
 * listens to. Thirteen transactions of the anoTools go through here,
 * because each can be the first statement that meets a database which
 * went away seconds before: the timer's six (anotools.timer.js); the
 * making of a readable copy, which can take seconds itself; and the row
 * of a save with a photo, the row of "Make it a keeper", the row of a
 * picture of a tool's own, the row of a new layout, the draft of a
 * hand-over in the tool maker and the end of a message in the tool
 * maker, which are written after the seconds, or the minutes, of
 * the slow work. With the listener, a connection that is lost there is
 * that tick's or that press's failure, one line in the log, and the
 * process lives.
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

/**
 * The kept tools that the pod uses, in the order in which they came to it,
 * the oldest first: its own by the moment at which they were made, and
 * the anoCloudTools of others by the moment at which the pod joined them.
 * Each { toolId, title, icon, colour, cloud }; `cloud` is null for an
 * ordinary anoTool, and for an anoCloudTool { mine, owner, people }:
 * whether it is the pod's own, its owner's username, and how many people
 * are in it. A draft is left out.
 */
export async function listTools(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT t.tool_id, ${TITLE}, t.icon, t.colour, t.anopod_id = $1 AS mine, c.tool_id IS NOT NULL AS is_cloud, a.username AS owner,
            (SELECT count(*) FROM anocloudtool_people q WHERE q.tool_id = c.tool_id)::int AS people,
            (SELECT s.folder FROM anostore_tools s WHERE s.store_tool_id = t.shop_tool_id) AS store_folder
       FROM anotools t
       LEFT JOIN anocloudtools c ON c.tool_id = t.tool_id
       LEFT JOIN anocloudtool_people p ON p.tool_id = t.tool_id AND p.anopod_id = $1
       LEFT JOIN anopods a ON a.anopod_id = t.anopod_id
      WHERE t.tool_id IN (SELECT tool_id FROM anotools WHERE anopod_id = $1 UNION SELECT tool_id FROM anocloudtool_people WHERE anopod_id = $1)
        AND t.deleted_at IS NULL AND ${KEPT}
      ORDER BY CASE WHEN t.anopod_id = $1 THEN t.created_at ELSE p.joined_at END, t.tool_id`,
    [anopodId],
  );
  return rows.map((row) => ({
    toolId: row.tool_id,
    title: row.title,
    icon: row.icon,
    colour: row.colour,
    cloud: row.is_cloud ? { mine: row.mine, owner: row.owner, people: row.people } : null,
    // For a tool that was added from the anoStore: the name of its folder there. Its picture is the file icon.png of that folder.
    store: row.store_folder === null ? null : { folder: row.store_folder },
  }));
}

/** What an anoCloudTool has beside a tool's own columns, and whether the tool is the caller's own, in a statement in which `t` is the tool's row, `c` its row of anocloudtools, and $1 the caller's pod. */
const CLOUD = `t.anopod_id = $1 AS mine, c.photo_key, c.photo_key_pq, c.key_sha256, c.tool_changes, c.former_fields`;

/** What CLOUD read, in the form in which anocloudtools.access.js takes it: { mine, photoKey, photoKeyPq, keySha256, toolChanges, formerFields }; or null for an ordinary anoTool. */
function cloudOf(row) {
  return row.key_sha256 === null ? null : { mine: row.mine, photoKey: row.photo_key, photoKeyPq: row.photo_key_pq, keySha256: row.key_sha256, toolChanges: row.tool_changes, formerFields: row.former_fields };
}

/** The tables of a read that finds a tool for everybody who may use it: $1 is the caller's pod and $2 the tool. The one condition on which all that is not the owner's own hangs. Somebody else than the owner is let in only when the tool also has its row of anocloudtools: without it the tool would count as an ordinary one, in which nothing is kept from whoever uses it. */
const FOR_WHOEVER_USES_IT = `FROM anotools t
       LEFT JOIN anocloudtools c ON c.tool_id = t.tool_id
       LEFT JOIN anocloudtool_people p ON p.tool_id = t.tool_id AND p.anopod_id = $1
      WHERE t.tool_id = $2 AND t.deleted_at IS NULL AND (t.anopod_id = $1 OR (p.anopod_id IS NOT NULL AND c.tool_id IS NOT NULL))`;

/** One tool whole, out of a row that holds its eleven columns and CLOUD. */
function wholeTool(row) {
  const cloud = cloudOf(row);
  return {
    toolId: row.tool_id,
    title: row.title,
    icon: row.icon,
    colour: row.colour,
    keeps: row.keeps,
    fullPhoto: row.full_photo,
    fields: fieldsFor(row.fields, cloud),
    html: row.html,
    css: row.css,
    script: row.script,
    libraries: row.libraries,
    shopToolId: row.shop_tool_id ?? null,
    cloud,
  };
}

/**
 * One tool of the pod's own: { toolId, title, icon, colour, keeps,
 * fullPhoto, fields, html, css, script, libraries, cloud }, `fields` as
 * the list that the row holds, `script` as the tool's one script, an
 * empty text for a tool that has none, `libraries` as the names of the
 * libraries that the script uses, and `cloud` null for an ordinary anoTool
 * (cloudOf); or null when the pod has no such tool. A person in somebody
 * else's anoCloudTool does not find it here.
 */
export async function findTool(anopodId, toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT t.tool_id, ${TITLE}, t.icon, t.colour, t.keeps, t.full_photo, t.fields, t.html, t.css, t.script, t.libraries, t.shop_tool_id, ${CLOUD}
       FROM anotools t LEFT JOIN anocloudtools c ON c.tool_id = t.tool_id
      WHERE t.tool_id = $2 AND t.anopod_id = $1 AND t.deleted_at IS NULL`,
    [anopodId, toolId],
  );
  return rows.length === 0 ? null : wholeTool(rows[0]);
}

/** Whether the tool is the pod's own. A person in somebody else's anoCloudTool is no owner. */
export async function ownsTool(anopodId, toolId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM anotools WHERE tool_id = $2 AND anopod_id = $1 AND deleted_at IS NULL', [anopodId, toolId]);
  return rows.length === 1;
}

/** The rows of an anoCloudTool's buttons in their order, as one value of a statement in which `t` is the tool's row and `c` its row of anocloudtools; null for an ordinary anoTool. */
const BUTTONS = `CASE WHEN c.tool_id IS NOT NULL THEN
              (SELECT json_agg(json_build_object('name', b.name, 'skill', b.skill, 'settings', b.settings) ORDER BY b.position) FROM anotool_buttons b WHERE b.tool_id = t.tool_id) END AS buttons`;

/**
 * What a request needs of a tool that the pod uses: { toolId, fields,
 * keeps, fullPhoto, cloud, buttons }, with the fields that the pod may
 * see; or null when there is no such tool for this pod: the tool is
 * neither its own nor an anoCloudTool that it is in. The tool's page is
 * not read. `buttons` are the rows of an anoCloudTool's buttons as
 * listButtons returns them, and null for an ordinary anoTool.
 *
 * Of an anoCloudTool the fields and the buttons together say who gets
 * what, so they are read in one statement, at one moment: with two, a
 * change of the tool that is kept between them would bring the settings
 * of before together with those of after.
 */
export async function findToolForPress(anopodId, toolId, db = pool) {
  const { rows } = await db.query(`SELECT t.tool_id, t.fields, t.keeps, t.full_photo, ${CLOUD}, ${BUTTONS} ${FOR_WHOEVER_USES_IT}`, [anopodId, toolId]);
  if (rows.length === 0) return null;
  const cloud = cloudOf(rows[0]);
  return { toolId: rows[0].tool_id, fields: fieldsFor(rows[0].fields, cloud), keeps: rows[0].keeps, fullPhoto: rows[0].full_photo, cloud, buttons: cloud === null ? null : (rows[0].buttons ?? []) };
}

/**
 * A tool that the pod uses, whole, for its wallet to open: as findTool
 * hands one out, with the fields that the pod may see; or null as in
 * findToolForPress. For an anoCloudTool `cloud` also holds { owner,
 * secret, asks }: the owner's username; the pod's own copy of the tool's
 * secret; and what the person still has to agree to before the tool
 * opens, { script, ai }, two times true or false: both false for the
 * owner.
 */
export async function findToolToOpen(anopodId, toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT t.tool_id, ${TITLE}, t.icon, t.colour, t.keeps, t.full_photo, t.fields, t.html, t.css, t.script, t.libraries, t.shop_tool_id, ${CLOUD},
            (SELECT username FROM anopods WHERE anopod_id = t.anopod_id) AS owner, p.secret, p.agreed_script, p.agreed_ai, ${ASKS}
       ${FOR_WHOEVER_USES_IT}`,
    [anopodId, toolId],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const tool = wholeTool(row);
  if (tool.cloud !== null) {
    Object.assign(tool.cloud, {
      owner: row.owner,
      secret: row.secret,
      asks: { script: !row.mine && row.has_script && !row.agreed_script, ai: !row.mine && row.asks_ai && !row.agreed_ai },
    });
  }
  return tool;
}

/** The title of a tool, or null when no such tool is there: for a tool that was added from the anoStore the title of the tool of the anoStore as it is now (TITLE). "Make a layout" tells it to the large model, and the page People and the notifications of an anoCloudTool name the tool by it. */
export async function findToolTitle(toolId, db = pool) {
  const { rows } = await db.query(`SELECT ${TITLE} FROM anotools t WHERE t.tool_id = $1 AND t.deleted_at IS NULL`, [toolId]);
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
 * other at this lock, so the size of the tool's entries holds for saves
 * that come at the same moment; and a save and the delete of its tool
 * come one after the other, so no entry is written into a tool that is
 * gone. A document, a layout, a picture of the tool's own and, in an
 * ordinary anoTool, a row of typed words are written at this lock too, for
 * the same two reasons.
 */
export async function lockTool(client, toolId) {
  const { rows } = await client.query('SELECT 1 FROM anotools WHERE tool_id = $1 FOR UPDATE', [toolId]);
  return rows.length === 1;
}

/** Thrown by lockToWrite() when another transaction holds the row of the anoCloudTool at that moment. The caller's transaction ends with it, and whenFree() of anotools.readable.js begins it anew. */
export class RowHeld extends Error {}

/**
 * Locks the tool's row as lockTool does, for a press that is about to
 * write, and asks again what can have changed since the press found the
 * tool: null when it may write, or the words of its refusal. `tool` is
 * the tool as the press found it. TOOL_GONE when the tool was deleted
 * meanwhile, or the pod is no longer in the anoCloudTool; TOOL_CHANGED
 * when a change of the anoCloudTool was kept meanwhile. A person is taken
 * out of a tool, and a change is kept, under the same lock, so one comes
 * after the other. The person's own row is held too: what they type is
 * saved at it (lockPerson of anocloudtools.queries.js).
 *
 * The row of an anoCloudTool is not waited for: when another transaction
 * holds it, RowHeld is thrown, and whenFree() of anotools.readable.js, in
 * which every such write runs, begins it anew. The statement passes a held
 * row over (SKIP LOCKED), and a second one tells it from a row that is
 * gone. With NOWAIT one statement would do, but PostgreSQL would write an
 * error into its log at each try that finds the row held.
 */
export async function lockToWrite(client, tool, anopodId) {
  if (tool.cloud === null) return (await lockTool(client, tool.toolId)) ? null : TOOL_GONE;
  const locked = await client.query('SELECT 1 FROM anotools WHERE tool_id = $1 FOR UPDATE SKIP LOCKED', [tool.toolId]);
  if (locked.rows.length === 0) {
    const there = await client.query('SELECT 1 FROM anotools WHERE tool_id = $1', [tool.toolId]);
    if (there.rows.length === 0) return TOOL_GONE;
    throw new RowHeld();
  }
  const { rows } = await client.query(
    'SELECT c.tool_changes FROM anocloudtool_people p JOIN anocloudtools c ON c.tool_id = p.tool_id WHERE p.tool_id = $1 AND p.anopod_id = $2 FOR UPDATE OF p',
    [tool.toolId, anopodId],
  );
  if (rows.length === 0) return TOOL_GONE;
  return rows[0].tool_changes === tool.cloud.toolChanges ? null : TOOL_CHANGED;
}

/**
 * Deletes a tool on `client`, whose transaction holds the tool's row
 * (lockTool): every entry of the tool that has not ended gets its end
 * now, and so does every picture of the tool's own; the tool's
 * layouts, its documents, its rows of typed words and its readable copy
 * are deleted; of an anoCloudTool the list of its people, its invitations
 * and its own row of anocloudtools are deleted too; and the rows of the
 * tool's buttons and the tool's own row are deleted. From then on the
 * tool's id names no tool, and no read finds an entry of it. The entries'
 * rows and the files of their photos, and the pictures' files and rows,
 * are deleted by the timer. Returns how many entries were ended.
 *
 * The people of an anoCloudTool go before the typed words: theirs are
 * saved at their own row (lockPerson of anocloudtools.queries.js), so from
 * then on none are saved any more.
 */
export async function deleteToolRows(client, toolId) {
  const { rowCount } = await client.query(`UPDATE anotool_entries SET ends_at = now() WHERE tool_id = $1 AND ${LIVE}`, [toolId]);
  await client.query(`UPDATE anotool_pictures SET ended_at = now() WHERE tool_id = $1 AND ${STANDS}`, [toolId]);
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotool_documents WHERE tool_id = $1', [toolId]);
  await deleteCloudRows(client, toolId);
  await client.query('DELETE FROM anotool_typed WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotool_buttons WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotools WHERE tool_id = $1', [toolId]);
  await deleteCopy(client, toolId);
  // What a tool that was added from the anoStore has saved: its records and its blobs. For any other tool there are none.
  await deleteDataRows(client, toolId);
  return rowCount;
}

/**
 * Which tool holds the entry `entryId`, whichever tool and pod it is, and
 * whether the entry has ended or not: { toolId, anopodId, savedAt,
 * fileName, changeNumber, changedBy }, the pod that saved it, the moment
 * of its save as a Date, the name of its photo's file, null for an entry
 * without a photo, and in an anoCloudTool the number of its last change
 * and the pod that made that change, null when nobody has changed it since
 * its save; or null when no tool holds an entry with that id.
 */
export async function findEntryHolder(entryId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, anopod_id, saved_at, file_name, change_number, changed_by FROM anotool_entries WHERE entry_id = $1', [entryId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, anopodId: rows[0].anopod_id, savedAt: rows[0].saved_at, fileName: rows[0].file_name, changeNumber: Number(rows[0].change_number), changedBy: rows[0].changed_by };
}

/** How many entries the tool has that have not ended. */
export async function countEntries(toolId, db = pool) {
  const { rows } = await db.query(`SELECT count(*)::int AS entries FROM anotool_entries WHERE tool_id = $1 AND ${LIVE}`, [toolId]);
  return rows[0].entries;
}

/** The size of the tool's entries that have not ended, in bytes: of each the length of its content, and ROW_BYTES for its row. Nothing of a row is opened for it. */
export async function sizeOfEntries(toolId, db = pool) {
  const { rows } = await db.query(`SELECT COALESCE(sum(octet_length(content) + ${ROW_BYTES}), 0)::bigint AS size FROM anotool_entries WHERE tool_id = $1 AND ${LIVE}`, [toolId]);
  return Number(rows[0].size);
}

/**
 * Writes an entry on `client`: { entryId, toolId, anopodId, content,
 * endsAfterOneYear, numbers, fileName, sizeBytes, changeNumber }.
 * `numbers`, `fileName` and `sizeBytes` are of the entry's photo, each
 * null for an entry without one: SigLIP 2's numbers, encrypted with the
 * tool's key; the name of the photo's file; and the lengths of the
 * encrypted sizes, in the order in which they lie in the file.
 * `changeNumber` is, in an anoCloudTool, the number that countChange()
 * of anocloudtools.queries.js gave the save, and 0 in an ordinary
 * anoTool. The moment of the save is the database's clock at the start
 * of the transaction. The entry ends one year after it when the tool
 * keeps things for one year, and has no end otherwise. How long the
 * tool keeps things is read from the tool's own row in this statement,
 * and the caller holds that row: a change of the setting that was
 * written after the caller read the tool, by a hand-over of the tool
 * maker or by a kept change, is seen here. What the caller read,
 * `endsAfterOneYear`, stands in only for a row that is not there.
 * Returns the moment of the save, a Date. An id that is there already
 * throws a unique violation (db/transaction.js isUniqueViolation).
 */
export async function insertEntry(client, entry) {
  const { rows } = await client.query(
    `INSERT INTO anotool_entries (entry_id, tool_id, anopod_id, content, numbers, file_name, size_bytes, saved_at, ends_at, change_number)
     VALUES ($1, $2, $3, $4, $6, $7, $8::integer[], now(),
             CASE WHEN COALESCE((SELECT keeps = 'one_year' FROM anotools WHERE tool_id = $2), $5::boolean) THEN now() + interval '1 year' END, $9)
     RETURNING saved_at`,
    [entry.entryId, entry.toolId, entry.anopodId, entry.content, entry.endsAfterOneYear, entry.numbers ?? null, entry.fileName ?? null, entry.sizeBytes ?? null, entry.changeNumber ?? 0],
  );
  return rows[0].saved_at;
}

/**
 * Begins one pass on `client` over the tool's entries that have not
 * ended, and returns the function that reads on: at each call the next
 * `limit` entries, fewer at the end, each { entryId, content }, in no
 * order. A content is up to some 13,000 bytes, and in an anoCloudTool up
 * to some 21,000, so a caller keeps of each entry only what it worked out.
 *
 * The pass is a cursor of PostgreSQL, which ends with the transaction,
 * and not a page that begins behind the last one. PostgreSQL plans a
 * statement by what it counted of the table some time ago. A tool that
 * was filled since then it takes for a small one, and for every page it
 * would read and sort all that is left of the tool. A pass reads each
 * entry once, whatever PostgreSQL takes the tool for.
 *
 * "Has not ended" is asked of the clock at that moment and not at the
 * start of the transaction, as in moveEnds: the transaction can have
 * waited at the tool's row for a press that deleted an entry.
 */
export async function passOver(client, toolId, limit) {
  await client.query('DECLARE entries_of_tool NO SCROLL CURSOR FOR SELECT entry_id, content FROM anotool_entries WHERE tool_id = $1 AND (ends_at IS NULL OR ends_at > clock_timestamp())', [toolId]);
  return async () => {
    const { rows } = await client.query(`FETCH ${limit} FROM entries_of_tool`);
    return rows.map((row) => ({ entryId: row.entry_id, content: row.content }));
  };
}

/**
 * SigLIP 2's encrypted numbers of the photos of the entries `entryIds`,
 * in no order: each { entryId, numbers }. An entry that is not there,
 * has ended or has no photo brings no row. The caller has the ids from
 * the tool's own readable copy. The tool is not named here, for the
 * reason that passOver gives: PostgreSQL could otherwise look through
 * all entries of the tool for these. And another tool's numbers would
 * not open with this tool's key.
 */
export async function findNumbers(entryIds, db = pool) {
  const { rows } = await db.query(`SELECT entry_id, numbers FROM anotool_entries WHERE entry_id = ANY($1::bytea[]) AND ${LIVE} AND numbers IS NOT NULL`, [entryIds]);
  return rows.map((row) => ({ entryId: row.entry_id, numbers: row.numbers }));
}

/** True for an entry, and for a document, that the pod at this place of the statement saved, and for every one when null stands there. */
const SAVED_BY = (place) => `(${place}::bytea IS NULL OR anopod_id = ${place}::bytea)`;

/** What stands at the place of SAVED_BY: `savedBy`, the id of a pod, or null for everybody's. A call that names neither is a mistake in this program, and PostgreSQL would take it for everybody's: it is stopped here. */
function whose(savedBy) {
  if (savedBy === undefined) throw new TypeError('savedBy is not named');
  return savedBy;
}

/**
 * Who saved an entry, who changed it last, when, and with which number,
 * as columns and joins of a statement in which `e` is the entry's row:
 * what a wallet shows of an entry of an anoCloudTool, and what a change of
 * it names.
 */
const HANDS = `s.username AS saved_by, h.username AS changed_by, e.changed_at, e.change_number`;
const HANDS_FROM = `LEFT JOIN anopods s ON s.anopod_id = e.anopod_id LEFT JOIN anopods h ON h.anopod_id = e.changed_by`;

/** What HANDS read of an entry, as it is handed out: { savedBy, changedBy, changedAt, change }, two usernames, the moment as text and the number; `changedBy` and `changedAt` are null for an entry that nobody has changed. */
function handsOf(row) {
  return { savedBy: row.saved_by, changedBy: row.changed_by, changedAt: row.changed_at === null ? null : row.changed_at.toISOString(), change: Number(row.change_number) };
}

/** The entries `entryIds` of the tool that have not ended and that the pod `savedBy` saved, or anybody when it is null, in no order: each { entryId, savedAt, content, hasPhoto, hands }, the moment of the save as a Date, whether the entry has a photo, and who saved and changed it (handsOf). An id that names no such entry brings no row. */
export async function findEntries(toolId, entryIds, savedBy, db = pool) {
  if (entryIds.length === 0) return [];
  const { rows } = await db.query(
    `SELECT e.entry_id, e.saved_at, e.content, e.file_name IS NOT NULL AS has_photo, ${HANDS}
       FROM (SELECT * FROM anotool_entries WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE} AND ${SAVED_BY('$3')}) e
       ${HANDS_FROM}`,
    [toolId, entryIds, whose(savedBy)],
  );
  return rows.map((row) => ({ entryId: row.entry_id, savedAt: row.saved_at, content: row.content, hasPhoto: row.has_photo, hands: handsOf(row) }));
}

/**
 * One entry of the tool that has not ended and that the pod `savedBy`
 * saved, or anybody when it is null, with what its row holds of its
 * photo: { entryId, anopodId, content, numbers, fileName, sizeBytes },
 * the pod that saved it, and the last three null for an entry without a
 * photo; or null when the tool has no such entry.
 */
export async function findEntry(toolId, entryId, savedBy, db = pool) {
  const { rows } = await db.query(`SELECT entry_id, anopod_id, content, numbers, file_name, size_bytes FROM anotool_entries WHERE tool_id = $1 AND entry_id = $2 AND ${LIVE} AND ${SAVED_BY('$3')}`, [toolId, entryId, whose(savedBy)]);
  return rows.length === 0 ? null : { entryId: rows[0].entry_id, anopodId: rows[0].anopod_id, content: rows[0].content, numbers: rows[0].numbers, fileName: rows[0].file_name, sizeBytes: rows[0].size_bytes };
}

/**
 * Where the photos of the entries `entryIds` of the tool lie: for each
 * of them that has not ended, has a photo and was saved by the pod
 * `savedBy`, or by anybody when it is null, { entryId, fileName,
 * sizeBytes }, the name of the photo's file and the lengths of its
 * sizes, in no order. An entry that is not there, has ended or has no
 * photo brings no row. Nothing of a row is opened for it.
 */
export async function findEntryFiles(toolId, entryIds, savedBy, db = pool) {
  const { rows } = await db.query(
    `SELECT entry_id, file_name, size_bytes FROM anotool_entries
     WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE} AND file_name IS NOT NULL AND ${SAVED_BY('$3')}`,
    [toolId, entryIds, whose(savedBy)],
  );
  return rows.map((row) => ({ entryId: row.entry_id, fileName: row.file_name, sizeBytes: row.size_bytes }));
}

/**
 * Where the photo of one entry of the tool lies, for a question to a
 * model about it: { fileName, sizeBytes }, the name of the photo's file
 * and the lengths of its sizes, both null for an entry without a photo;
 * or null when the tool has no such entry that has not ended and that
 * the pod `savedBy` saved, or anybody when it is null. Nothing of the
 * row is opened for it, and what the entry says is not read.
 */
export async function findEntryPhoto(toolId, entryId, savedBy, db = pool) {
  const { rows } = await db.query(`SELECT file_name, size_bytes FROM anotool_entries WHERE tool_id = $1 AND entry_id = $2 AND ${LIVE} AND ${SAVED_BY('$3')}`, [toolId, entryId, whose(savedBy)]);
  return rows.length === 0 ? null : { fileName: rows[0].file_name, sizeBytes: rows[0].size_bytes };
}

/**
 * The entries `entryIds` of the tool that have not ended and that the
 * pod `savedBy` saved, or anybody when it is null, locked on `client`
 * until the transaction ends: each { entryId, anopodId, content,
 * changeNumber, changeId }, with the pod that saved it and the number
 * and the id of its last change, the id null for an entry that nobody
 * has changed. They are locked in the order of their ids, so that two
 * changes of the same entries never wait for each other in a ring. An
 * id that names no such entry brings no row.
 */
export async function lockEntries(client, toolId, entryIds, savedBy) {
  const { rows } = await client.query(
    `SELECT entry_id, anopod_id, content, change_number, change_id FROM anotool_entries
     WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE} AND ${SAVED_BY('$3')}
     ORDER BY entry_id
     FOR UPDATE`,
    [toolId, entryIds, whose(savedBy)],
  );
  return rows.map((row) => ({ entryId: row.entry_id, anopodId: row.anopod_id, content: row.content, changeNumber: Number(row.change_number), changeId: row.change_id }));
}

/** Writes new content into entries on `client`: `entryIds` and `contents` are two lists of the same length, the content of each entry at its id's place. The moment of the save and the end stay as they are. `change` is, in an anoCloudTool, { number, changeId, anopodId }, the number and the id of this change and the pod that makes it, which each entry gets with its moment; null in an ordinary anoTool. */
export async function updateContents(client, entryIds, contents, change) {
  await client.query(
    `UPDATE anotool_entries e SET content = n.content${change === null ? '' : ', change_number = $3, change_id = $4, changed_by = $5, changed_at = now()'}
     FROM unnest($1::bytea[], $2::bytea[]) AS n(entry_id, content)
     WHERE e.entry_id = n.entry_id`,
    change === null ? [entryIds, contents] : [entryIds, contents, change.number, change.changeId, change.anopodId],
  );
}

/**
 * A member's delete, on `client`: those of `entryIds` that are entries
 * of the tool and have not ended get their end now. From then on no read
 * finds them; their rows and the files of their photos are deleted by
 * the timer. Returns how many entries were ended.
 */
export async function endEntries(client, toolId, entryIds) {
  const { rowCount } = await client.query(`UPDATE anotool_entries SET ends_at = now() WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE}`, [toolId, entryIds]);
  return rowCount;
}

/**
 * The tool's readable copy, when it has one, with the moment of its last
 * use set to now: { toolId, copyId, keySha256, fields, toolChanges,
 * inTool }, the copy's own id, the SHA-256 of the tool's key that it was
 * made with, and the tool's fields, through which the entries in it were
 * read; or null when the tool has none. What changes a tool's fields
 * deletes the tool's copy in the same transaction, so the fields and the
 * copy belong together. On a transaction's client, `db`, the copy's row is
 * held until the transaction ends: the timer does not delete the copy
 * meanwhile.
 *
 * Of an anoCloudTool `toolChanges` is how often the tool was changed at
 * the same moment, and `inTool` whether the pod `anopodId`, when it is
 * named, is in it then. Both are null and false for an ordinary one.
 */
export async function useCopy(toolId, { db = pool, anopodId = null } = {}) {
  const { rows } = await db.query(
    `UPDATE anotool_readable_copies c SET used_at = now()
       FROM anotools t LEFT JOIN anocloudtools k ON k.tool_id = t.tool_id
      WHERE c.tool_id = $1 AND t.tool_id = c.tool_id
      RETURNING c.copy_id, c.key_sha256, t.fields, k.tool_changes,
                EXISTS (SELECT 1 FROM anocloudtool_people p WHERE p.tool_id = t.tool_id AND p.anopod_id = $2) AS in_tool`,
    [toolId, anopodId],
  );
  return rows.length === 0 ? null : { toolId, copyId: rows[0].copy_id, keySha256: rows[0].key_sha256, fields: rows[0].fields, toolChanges: rows[0].tool_changes, inTool: rows[0].in_tool };
}

/**
 * Takes the making of the tool's readable copy for this transaction:
 * false when another press has it, which is never waited for. It is an
 * advisory lock of PostgreSQL, named by the first four bytes of the
 * tool's id and held until the transaction ends. With it one press alone
 * goes on to wait for the tool's row, at which saves can stand one
 * behind the other, and all others look again later and hold no
 * connection meanwhile. Two tools whose ids begin with the same four
 * bytes wait for each other's copy, which costs a moment and nothing
 * else.
 */
export async function lockMaking(client, toolId) {
  const { rows } = await client.query(`SELECT pg_try_advisory_xact_lock($1::int, ('x' || encode(substring($2::bytea from 1 for 4), 'hex'))::bit(32)::int) AS taken`, [COPY_LOCKS, toolId]);
  return rows[0].taken;
}

/** Locks the tool's row on `client` until the transaction ends, as lockTool does, and returns the tool's fields; null when no such tool is there. */
export async function lockFields(client, toolId) {
  const { rows } = await client.query('SELECT fields FROM anotools WHERE tool_id = $1 AND deleted_at IS NULL FOR UPDATE', [toolId]);
  return rows.length === 0 ? null : rows[0].fields;
}

/** Writes on `client` that the tool has a readable copy: { toolId, copyId, keySha256 }. The last statement of the transaction that wrote the copy's entries. The moment of its last use is the database's clock at that statement, because the making can have taken seconds. */
export async function insertCopy(client, copy) {
  await client.query('INSERT INTO anotool_readable_copies (tool_id, copy_id, key_sha256, used_at) VALUES ($1, $2, $3, clock_timestamp())', [copy.toolId, copy.copyId, copy.keySha256]);
}

/** Entries as the one JSON text that the two statements below take: for each the id in hex, the day and time of its photo, and the three objects that its readable row holds. One text is the fastest way to hand many rows over. */
function readableText(entries) {
  return JSON.stringify(entries.map((entry) => ({ i: entry.entryId.toString('hex'), t: entry.takenAt, s: entry.says, f: entry.folded, o: entry.sorted })));
}

/** Writes entries of the tool into its readable copy on `client`: each { entryId, takenAt, says, folded, sorted }, as readableOf() of anotools.readable.js makes it. The moments of the save and of the end, whether the entry has a photo and which pod saved it come from the entry's own row, which is there already. The rows are found by their ids alone, for the reason that passOver gives: the caller read or wrote them as entries of this tool in this transaction. */
export async function writeReadable(client, toolId, entries) {
  await client.query(
    `INSERT INTO anotool_readable_entries (tool_id, saved_at, entry_id, ends_at, photo, taken_at, says, folded, sorted, saved_by)
     SELECT $1, e.saved_at, e.entry_id, e.ends_at, e.file_name IS NOT NULL, n.t, n.s, n.f, n.o, e.anopod_id
       FROM jsonb_to_recordset($2::jsonb) AS n(i text, t text, s jsonb, f jsonb, o jsonb)
       JOIN anotool_entries e ON e.entry_id = decode(n.i, 'hex')`,
    [toolId, readableText(entries)],
  );
}

/** Writes new values of entries of the tool into its readable copy on `client`, each entry as writeReadable takes it. The moments and the photo stay as they are. */
export async function changeReadable(client, toolId, entries) {
  await client.query(
    `UPDATE anotool_readable_entries r SET says = n.s, folded = n.f, sorted = n.o
       FROM jsonb_to_recordset($2::jsonb) AS n(i text, t text, s jsonb, f jsonb, o jsonb)
       JOIN anotool_entries e ON e.entry_id = decode(n.i, 'hex')
      WHERE r.tool_id = $1 AND r.saved_at = e.saved_at AND r.entry_id = e.entry_id`,
    [toolId, readableText(entries)],
  );
}

/** Deletes the entries `entryIds` of the tool from its readable copy on `client`. */
export async function deleteReadable(client, toolId, entryIds) {
  await client.query(
    `DELETE FROM anotool_readable_entries r USING anotool_entries e
      WHERE e.entry_id = ANY($2::bytea[]) AND r.tool_id = $1 AND r.saved_at = e.saved_at AND r.entry_id = e.entry_id`,
    [toolId, entryIds],
  );
}

/** Deletes the tool's readable copy on `client`, whose transaction holds the tool's row, so that no press makes one at that moment. Both statements run always, so a readable entry that stands without its copy's row goes too: nothing here leaves one, but a delete by hand can. */
export async function deleteCopy(client, toolId) {
  await client.query('DELETE FROM anotool_readable_copies WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anotool_readable_entries WHERE tool_id = $1', [toolId]);
}

/**
 * Deletes on `client` up to `limit` readable copies whose tool was last
 * used longer ago than COPY_STANDS, the longest unused first, each with
 * its entries. Returns how many. A copy that a list or a press is using
 * at this moment is passed over and never waited for, and so is one that
 * another masterpod's timer holds.
 */
export async function deleteOldCopies(client, limit) {
  const { rows } = await client.query(
    `DELETE FROM anotool_readable_copies WHERE tool_id = ANY(ARRAY(
       SELECT tool_id FROM anotool_readable_copies WHERE used_at <= now() - ${COPY_STANDS}
       ORDER BY used_at LIMIT $1 FOR UPDATE SKIP LOCKED))
     RETURNING tool_id`,
    [limit],
  );
  if (rows.length > 0) await client.query('DELETE FROM anotool_readable_entries WHERE tool_id = ANY($1::bytea[])', [rows.map((row) => row.tool_id)]);
  return rows.length;
}

/**
 * The entries of one readable copy that have not ended, as the
 * statements on it read them: `c` is the copy's row, and `r` an entry's.
 * Conditions follow it, each with AND in front. Each statement reads
 * them in a LATERAL part that PostgreSQL runs for the copy's row alone,
 * so when that copy is no longer there, no entry of another one is read
 * through the fields of this one.
 */
export const OF_COPY = `FROM anotool_readable_entries r WHERE r.tool_id = c.tool_id AND (r.ends_at IS NULL OR r.ends_at > now())`;

/**
 * One list out of a readable copy, in one statement, so that the page,
 * the count and the sums are of one moment. `list` holds the parts of
 * the statement, which anotools.find.js put together:
 *
 *   values         the statement's parameters. The first two are the
 *                  tool's id and the copy's own id.
 *   where          the conditions that an entry has to meet, each with
 *                  AND in front, or an empty text
 *   totals         what is worked out over all entries that meet them,
 *                  each with a name of its own
 *   key            the value that the list is put in order by, or null
 *                  when it goes by the moment of the save alone
 *   turn           ASC or DESC
 *   limit, offset  how many entries the page holds, and how many stand
 *                  before it
 *   pod            for a list of an anoCloudTool, the place of the
 *                  caller's pod among the parameters; null for a list of
 *                  an ordinary anoTool
 *
 * An entry with no such value stands last in either direction, and
 * entries of one value stand in the order of their save, turned round
 * with the rest. Returns { totals, entries }: the totals by their names,
 * and the page, each entry as { entryId, savedAt, photo, says }. Null
 * when the copy is no longer there: it was deleted, or another one
 * stands in its place.
 *
 * In an anoCloudTool each entry also has `hands`, who saved and changed
 * it (handsOf), and the answer also has `lastChange`, the number of the
 * last change of an entry that the caller can see. Both are read in this
 * one statement and not in one of their own: a number that was read later
 * than the values would let the caller write over a change that they were
 * never shown.
 */
export async function readList({ values, where, totals, key, turn, limit, offset, pod }, db = pool) {
  const byMoment = (row) => `${row}.saved_at ${turn}, ${row}.entry_id ${turn}`;
  const byKey = (value) => (key === null ? '' : `${value} ${turn} NULLS LAST, `);
  const { rows } = await db.query(
    `SELECT t.*, p.entry_id, p.saved_at, p.photo, p.says${pod === null ? '' : `, ${HANDS}, ${lastChangeFor('entries', 'c.tool_id', pod)} AS last_change`}
       FROM anotool_readable_copies c
      CROSS JOIN LATERAL (SELECT ${totals.join(', ')} ${OF_COPY}${where}) t
       LEFT JOIN LATERAL (
         SELECT r.entry_id, r.saved_at, r.photo, r.says, ${key ?? 'NULL'} AS key ${OF_COPY}${where}
          ORDER BY ${byKey(key)}${byMoment('r')}
          LIMIT ${limit} OFFSET ${offset}) p ON true
      ${pod === null ? '' : `LEFT JOIN anotool_entries e ON e.entry_id = p.entry_id ${HANDS_FROM}`}
      WHERE c.tool_id = $1 AND c.copy_id = $2
      ORDER BY ${byKey('p.key')}${byMoment('p')}`,
    values,
  );
  if (rows.length === 0) return null;
  const entries = rows.filter((row) => row.entry_id !== null).map((row) => ({ entryId: row.entry_id, savedAt: row.saved_at, photo: row.photo, says: row.says, ...(pod === null ? {} : { hands: handsOf(row) }) }));
  return { totals: rows[0], entries, ...(pod === null ? {} : { lastChange: Number(rows[0].last_change) }) };
}

/**
 * The entries of a readable copy that have a photo and meet the
 * conditions, in no order: each { entryId, takenAt }, the day and time
 * of the photo as a camera writes them. `values` and `where` are as
 * readList takes them. Null when the copy is no longer there.
 */
export async function readPhotosOfCopy({ values, where }, db = pool) {
  const { rows } = await db.query(
    `SELECT p.entry_id, p.taken_at
       FROM anotool_readable_copies c
       LEFT JOIN LATERAL (SELECT r.entry_id, r.taken_at ${OF_COPY} AND r.taken_at IS NOT NULL${where} OFFSET 0) p ON true
      WHERE c.tool_id = $1 AND c.copy_id = $2`,
    values,
  );
  if (rows.length === 0) return null;
  return rows.filter((row) => row.entry_id !== null).map((row) => ({ entryId: row.entry_id, takenAt: row.taken_at }));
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
 * Deletes on `client` the rows of up to `limit` ended entries that have
 * no photo, the longest ended first. Returns how many. A row that
 * another transaction holds is passed over and never waited for, so
 * three masterpods that run the timer at the same moment each take
 * other entries.
 */
export async function deleteEndedWithoutPhoto(client, limit) {
  const { rowCount } = await client.query(
    `DELETE FROM anotool_entries WHERE entry_id = ANY(ARRAY(
       SELECT entry_id FROM anotool_entries WHERE ends_at <= now() AND file_name IS NULL
       ORDER BY ends_at, entry_id LIMIT $1 FOR UPDATE SKIP LOCKED))`,
    [limit],
  );
  return rowCount;
}

/**
 * Takes up to `limit` ended entries that have a photo on `client`, the
 * longest ended first, and holds their rows until the transaction ends:
 * each { entryId, fileName }, the name of its photo's file. A row that
 * another transaction holds is passed over, as above.
 */
export async function takeEnded(client, limit) {
  const { rows } = await client.query(
    `SELECT entry_id, file_name FROM anotool_entries
     WHERE ends_at <= now() AND file_name IS NOT NULL
     ORDER BY ends_at, entry_id
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [limit],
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
 * and no later than now plus 30 days. Each tool once with its pod, and an
 * anoCloudTool once with each person in it, its owner among them:
 * { anopodId, toolId }. An entry that was deleted has its end in the
 * past and is none of them, and an entry with no end is none of them.
 */
export async function toolsNearTheirEnd(client, toldUntil) {
  const { rows } = await client.query(
    `SELECT COALESCE(p.anopod_id, t.anopod_id) AS anopod_id, t.tool_id
       FROM (SELECT DISTINCT tool_id FROM anotool_entries
              WHERE ends_at > $1::timestamptz + interval '30 days' AND ends_at <= now() + interval '30 days') n
       JOIN anotools t ON t.tool_id = n.tool_id
       LEFT JOIN anocloudtool_people p ON p.tool_id = t.tool_id`,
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

/**
 * Counts one message of the tool maker for the pod on today's row of
 * tool_maker_usage (the day in UTC, by the database's clock), unless
 * the row already holds `perDay` messages. One statement, so two
 * messages at the same instant cannot both take the last place. Returns
 * { day, dayEnds }: the row's day as text (YYYY-MM-DD), or null when
 * the pod has sent its number; and the moment at which that day ends, a
 * Date, which is when the pod can write in the tool maker again. A
 * message is counted in the transaction that takes it, on that
 * transaction's client (`db`).
 */
export async function countMakerMessage(anopodId, perDay, db = pool) {
  const { rows } = await db.query(
    `WITH counted AS (
       INSERT INTO tool_maker_usage (anopod_id, day, messages) VALUES ($1, (now() AT TIME ZONE 'UTC')::date, 1)
       ON CONFLICT (anopod_id, day) DO UPDATE SET messages = tool_maker_usage.messages + 1
         WHERE tool_maker_usage.messages < $2
       RETURNING day::text AS day
     )
     SELECT (SELECT day FROM counted) AS day,
            ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' AS day_ends`,
    [anopodId, perDay],
  );
  return { day: rows[0].day, dayEnds: rows[0].day_ends };
}

/**
 * Adds the tokens that OpenAI counted for one message of the tool
 * maker to the pod's row of `day` (the text that countMakerMessage
 * returned). `tokens` is { input, output, cacheRead, cacheWrite }, each
 * a number of 0 or more: the tokens in at the full price, the tokens
 * out, the model's thinking among them, the tokens read from OpenAI's
 * cache, and the tokens written to it.
 */
export async function addMakerTokens(anopodId, day, tokens) {
  await pool.query(
    `UPDATE tool_maker_usage
        SET input_tokens = input_tokens + $3,
            output_tokens = output_tokens + $4,
            cache_read_tokens = cache_read_tokens + $5,
            cache_write_tokens = cache_write_tokens + $6
      WHERE anopod_id = $1 AND day = $2::date`,
    [anopodId, day, tokens.input, tokens.output, tokens.cacheRead, tokens.cacheWrite],
  );
}

/** True for a row of tool_maker_messages whose message is under way: it says working, and the process that works on it wrote that it is at work less than 30 seconds ago. A row that says working with an older moment is one whose process has ended, as at a restart of this server. The 30 seconds stand here and are no setting: they are six of the 5 seconds at which a process writes that moment (anotools.maker.js). */
const AT_WORK = `(state = 'working' AND beat_at > now() - interval '30 seconds')`;

/** True when the pod's last message in the tool maker is under way (AT_WORK). The caller's transaction holds the pod's row of anopods, so no second message of the pod is taken between this read and the write of its row. */
export async function makerMessageAtWork(client, anopodId) {
  const { rows } = await client.query(`SELECT 1 FROM tool_maker_messages WHERE anopod_id = $1 AND ${AT_WORK}`, [anopodId]);
  return rows.length > 0;
}

/**
 * Writes on `client` the pod's row of tool_maker_messages for a message
 * that this server has just taken, in the place of the row of the pod's
 * message before: { anopodId, messageId, changes, cloud }, the message's
 * id of 16 bytes, the id of the kept tool that it is to change, or null
 * for a new tool, and whether it is about an anoCloudTool. The row says
 * working, with both of its moments the database's clock at the start of
 * the transaction, and holds no answer.
 */
export async function writeMakerMessage(client, message) {
  await client.query(
    `INSERT INTO tool_maker_messages (anopod_id, message_id, changes, cloud) VALUES ($1, $2, $3, $4)
     ON CONFLICT (anopod_id) DO UPDATE
       SET message_id = EXCLUDED.message_id, changes = EXCLUDED.changes, cloud = EXCLUDED.cloud,
           state = 'working', making = false, beat_at = now(), stop_asked = false, tool = false,
           answer = NULL, started_at = now(), ended_at = NULL`,
    [message.anopodId, message.messageId, message.changes, message.cloud],
  );
}

/**
 * Writes that the process which works on a message of the tool maker is
 * still at work, and reads whether its member asked for a stop, in one
 * statement: the moment in beat_at becomes the database's clock, on the
 * pod's row while it says working and carries this message's id.
 * Returns 'on', or 'stop' when the member asked for a stop, or 'lost'
 * when the pod has no such row any more: its end is written, another
 * message of the pod took its place, or the timer deleted it.
 */
export async function beatMakerMessage(anopodId, messageId) {
  const { rows } = await pool.query(`UPDATE tool_maker_messages SET beat_at = now() WHERE anopod_id = $1 AND message_id = $2 AND state = 'working' RETURNING stop_asked`, [anopodId, messageId]);
  return rows.length === 0 ? 'lost' : rows[0].stop_asked ? 'stop' : 'on';
}

/** The column of tool_maker_messages that says that Joy has begun to hand a tool over, and the one that says that a hand-over was taken and the draft is written. */
const NOTED = Object.freeze({ making: 'making', tool: 'tool' });

/** Sets `what`, 'making' or 'tool', to true on the row of a message of the tool maker that is under way. */
export async function noteMakerMessage(anopodId, messageId, what) {
  await pool.query(`UPDATE tool_maker_messages SET ${NOTED[what]} = true WHERE anopod_id = $1 AND message_id = $2 AND state = 'working'`, [anopodId, messageId]);
}

/**
 * Writes on `client` the end of a message of the tool maker, on the
 * pod's row while it says working and carries this message's id:
 * { anopodId, messageId, state, tool, answer }, how it ended, 'done',
 * 'failed' or 'stopped', whether a hand-over of it was taken, and Joy's
 * answer as the bytes that this server encrypted to the pod's own key,
 * or null. The moment of the end is the database's clock. Returns true
 * when the row was written, and false when the pod has no such row any
 * more.
 */
export async function endMakerMessage(client, message) {
  const { rowCount } = await client.query(
    `UPDATE tool_maker_messages SET state = $3, tool = $4, answer = $5, ended_at = now()
      WHERE anopod_id = $1 AND message_id = $2 AND state = 'working'`,
    [message.anopodId, message.messageId, message.state, message.tool, message.answer],
  );
  return rowCount === 1;
}

/**
 * The pod's row of tool_maker_messages as it is handed out, or null
 * when the pod has none: { messageId, changes, cloud, state, making,
 * tool, answer, startedAt, endedAt }, the ids and the answer as Buffers
 * and the two moments as Dates. A row that says working and is not
 * under way (AT_WORK) is handed out as failed: its process has ended.
 */
export async function findMakerMessage(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT message_id, changes, cloud, CASE WHEN state = 'working' AND NOT ${AT_WORK} THEN 'failed' ELSE state END AS state,
            making, tool, answer, started_at, ended_at
       FROM tool_maker_messages WHERE anopod_id = $1`,
    [anopodId],
  );
  if (rows.length === 0) return null;
  const [row] = rows;
  return { messageId: row.message_id, changes: row.changes, cloud: row.cloud, state: row.state, making: row.making, tool: row.tool, answer: row.answer, startedAt: row.started_at, endedAt: row.ended_at };
}

/** Writes that the member asked for a stop of a message of the tool maker: on the pod's row while it says working and carries this message's id. The process that works on the message reads it within 5 seconds (beatMakerMessage). */
export async function askMakerStop(anopodId, messageId) {
  await pool.query(`UPDATE tool_maker_messages SET stop_asked = true WHERE anopod_id = $1 AND message_id = $2 AND state = 'working'`, [anopodId, messageId]);
}

/** Deletes the rows of tool_maker_messages whose message came more than 24 hours ago, but for one whose message is under way (AT_WORK). Returns how many were deleted. */
export async function deleteOldMakerMessages(db = pool) {
  const { rowCount } = await db.query(`DELETE FROM tool_maker_messages WHERE started_at < now() - interval '24 hours' AND NOT ${AT_WORK}`);
  return rowCount;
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

/** How many of the entries `entryIds` are entries of the tool that have not ended and that the pod `savedBy` saved, or anybody when it is null. Nothing of a row is opened for it. */
export async function countLiveEntries(toolId, entryIds, savedBy, db = pool) {
  if (entryIds.length === 0) return 0;
  const { rows } = await db.query(`SELECT count(*)::int AS entries FROM anotool_entries WHERE tool_id = $1 AND entry_id = ANY($2::bytea[]) AND ${LIVE} AND ${SAVED_BY('$3')}`, [toolId, entryIds, whose(savedBy)]);
  return rows[0].entries;
}

/** Which tool holds the document `documentId`, whichever tool and pod it is, and whether the document has ended or not: { toolId, anopodId, savedAt }, the pod that made it and the moment of its save as a Date; or null when no tool holds a document with that id. */
export async function findDocumentHolder(documentId, db = pool) {
  const { rows } = await db.query('SELECT tool_id, anopod_id, saved_at FROM anotool_documents WHERE document_id = $1', [documentId]);
  return rows.length === 0 ? null : { toolId: rows[0].tool_id, anopodId: rows[0].anopod_id, savedAt: rows[0].saved_at };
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

/** A page of the tool's documents that have not ended and that the pod `savedBy` made, or anybody when it is null, the newest first: at most `limit` rows from the place `offset` on, each { documentId, savedAt, title, savedBy }, the title as its encrypted bytes and the username of whoever made it. */
export async function listDocuments(toolId, offset, limit, savedBy, db = pool) {
  const { rows } = await db.query(
    `SELECT d.document_id, d.saved_at, d.title, s.username AS saved_by
       FROM (SELECT * FROM anotool_documents
              WHERE tool_id = $1 AND ${LIVE} AND ${SAVED_BY('$4')}
              ORDER BY saved_at DESC, document_id DESC
              LIMIT $3 OFFSET $2) d
       LEFT JOIN anopods s ON s.anopod_id = d.anopod_id
      ORDER BY d.saved_at DESC, d.document_id DESC`,
    [toolId, offset, limit, whose(savedBy)],
  );
  return rows.map((row) => ({ documentId: row.document_id, savedAt: row.saved_at, title: row.title, savedBy: row.saved_by }));
}

/** One document of the tool that has not ended and that the pod `savedBy` made, or anybody when it is null: { documentId, anopodId, savedBy, title, content, savedAt, endsAt }, the pod that made it and its username, the title and the content as their encrypted bytes, the end null for a document that has none; or null when the tool has no such document. */
export async function findDocument(toolId, documentId, savedBy, db = pool) {
  const { rows } = await db.query(
    `SELECT d.document_id, d.anopod_id, d.title, d.content, d.saved_at, d.ends_at, s.username AS saved_by
       FROM (SELECT * FROM anotool_documents WHERE tool_id = $1 AND document_id = $2 AND ${LIVE} AND ${SAVED_BY('$3')}) d
       LEFT JOIN anopods s ON s.anopod_id = d.anopod_id`,
    [toolId, documentId, whose(savedBy)],
  );
  return rows.length === 0 ? null : { documentId: rows[0].document_id, anopodId: rows[0].anopod_id, savedBy: rows[0].saved_by, title: rows[0].title, content: rows[0].content, savedAt: rows[0].saved_at, endsAt: rows[0].ends_at };
}

/** A member's delete of one document: deletes its row, when it is a document of the tool that has not ended. True when a row was deleted. `db` is the pool, or the client of a transaction that holds the tool's row. */
export async function deleteDocument(toolId, documentId, db = pool) {
  const { rowCount } = await db.query(`DELETE FROM anotool_documents WHERE tool_id = $1 AND document_id = $2 AND ${LIVE}`, [toolId, documentId]);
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

/** What the pod has typed into the tool and not saved, in the order of its kind and name: each row { kind, name, bytes }, `kind` being form or list, and the bytes as the wallet encrypted them. */
export async function listTyped(toolId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT kind, name, bytes FROM anotool_typed WHERE tool_id = $1 AND anopod_id = $2 ORDER BY kind, name', [toolId, anopodId]);
  return rows.map((row) => ({ kind: row.kind, name: row.name, bytes: row.bytes }));
}

/** How many rows of typed words the pod has in the tool, and whether one of them is the row of this kind and name: { rows, named }. */
export async function countTyped(toolId, anopodId, kind, name, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS typed, (count(*) FILTER (WHERE kind = $3 AND name = $4))::int AS named FROM anotool_typed WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId, kind, name]);
  return { rows: rows[0].typed, named: rows[0].named > 0 };
}

/** Writes a row of typed words on `client`: { toolId, anopodId, kind, name, bytes }. A row of that tool, pod, kind and name that is there is written over, with the moment of this write. */
export async function writeTyped(client, typed) {
  await client.query(
    `INSERT INTO anotool_typed (tool_id, anopod_id, kind, name, bytes, written_at) VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (tool_id, anopod_id, kind, name) DO UPDATE SET bytes = EXCLUDED.bytes, written_at = now()`,
    [typed.toolId, typed.anopodId, typed.kind, typed.name, typed.bytes],
  );
}

/** Deletes the pod's row of typed words of this kind and name in the tool, when there is one. `db` is the pool, or the client of the transaction that saves the work which the words were typed for. */
export async function deleteTyped(toolId, anopodId, kind, name, db = pool) {
  await db.query('DELETE FROM anotool_typed WHERE tool_id = $1 AND anopod_id = $2 AND kind = $3 AND name = $4', [toolId, anopodId, kind, name]);
}

/** How long a draft waits for its member, counted from Joy's last change of it: the timer deletes a draft that is older. It stands here and is no setting: another number would change what the tool maker is. */
const DRAFT_WAITS = `interval '24 hours'`;

/** The columns of a draft's row, with the moment of its end, and with whether the draft is an anoCloudTool. */
const DRAFT = `tool_id, changes, changed_at, changed_at + ${DRAFT_WAITS} AS ends_at, EXISTS (SELECT 1 FROM anocloudtools c WHERE c.tool_id = anotool_drafts.tool_id) AS cloud`;

/** One row of anotool_drafts as it is handed on: { toolId, changes, changedAt, endsAt, cloud }. */
function draftOf(row) {
  return { toolId: row.tool_id, changes: row.changes, changedAt: row.changed_at, endsAt: row.ends_at, cloud: row.cloud };
}

/**
 * The pod's draft: the tool that Joy made for it in the tool maker and
 * that its member has not kept yet. { toolId, changes, changedAt,
 * endsAt, cloud }: the draft's id, which is a tool's id; the id of the
 * kept tool that it is a change of, or null for a new tool; the moment
 * of Joy's last change of it; the moment at which the timer deletes it,
 * 24 hours later, both Dates; and whether it is an anoCloudTool. Null
 * when the pod has no draft. A pod has one at the most.
 */
export async function findDraft(anopodId, db = pool) {
  const { rows } = await db.query(`SELECT ${DRAFT} FROM anotool_drafts WHERE anopod_id = $1`, [anopodId]);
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
  const { rows } = await client.query(`SELECT ${DRAFT} FROM anotool_drafts WHERE anopod_id = $1 FOR UPDATE`, [anopodId]);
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
 * colour, html, css, script, libraries, fields, keeps, fullPhoto },
 * `fields` as the list that the row holds, `script` as the tool's one
 * script, an empty text for a tool that has none, and `libraries` as the
 * names of the libraries that the script uses. The moment at which the tool was
 * made is the database's clock at the start of the transaction, and it
 * is never changed.
 */
export async function insertTool(client, tool) {
  await client.query(
    `INSERT INTO anotools (tool_id, anopod_id, title, icon, colour, html, css, script, fields, keeps, full_photo, libraries, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12::jsonb, now())`,
    [tool.toolId, tool.anopodId, tool.title, tool.icon, tool.colour, tool.html, tool.css, tool.script, JSON.stringify(tool.fields), tool.keeps, tool.fullPhoto, JSON.stringify(tool.libraries)],
  );
}

/** Writes a tool's title, icon, colour, page, script, libraries, fields and two settings anew on `client`, into the row of the tool `toolId`: { title, icon, colour, html, css, script, libraries, fields, keeps, fullPhoto }. The tool's id, its pod and the moment at which it was made stay. */
export async function updateTool(client, toolId, tool) {
  await client.query(
    `UPDATE anotools SET title = $2, icon = $3, colour = $4, html = $5, css = $6, script = $7, fields = $8::jsonb, keeps = $9, full_photo = $10, libraries = $11::jsonb
     WHERE tool_id = $1`,
    [toolId, tool.title, tool.icon, tool.colour, tool.html, tool.css, tool.script, JSON.stringify(tool.fields), tool.keeps, tool.fullPhoto, JSON.stringify(tool.libraries)],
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

/**
 * Writes on `client` the layouts that a draft has from now on: `layouts`,
 * each { name, html, css }. One that the draft has already and that reads
 * the same stays as it is, and one that is a copy of a layout of the kept
 * tool `keptId` gets the moment at which that one was written: so the
 * moment of each row says when its text was written, and not when it was
 * copied. `keptId` is null for a draft that changes no kept tool.
 */
export async function writeLayouts(client, toolId, layouts, keptId = null) {
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1 AND name <> ALL($2::text[])', [toolId, layouts.map((layout) => layout.name)]);
  for (const layout of layouts) {
    await client.query(
      `INSERT INTO anotool_layouts (tool_id, name, html, css, written_at)
       VALUES ($1, $2, $3, $4, coalesce((SELECT k.written_at FROM anotool_layouts k WHERE k.tool_id = $5 AND k.name = $2 AND k.html = $3 AND k.css = $4), now()))
       ON CONFLICT (tool_id, name) DO UPDATE SET html = EXCLUDED.html, css = EXCLUDED.css, written_at = EXCLUDED.written_at
             WHERE anotool_layouts.html <> EXCLUDED.html OR anotool_layouts.css <> EXCLUDED.css`,
      [toolId, layout.name, layout.html, layout.css, keptId],
    );
  }
}

/**
 * The layouts of the kept anoCloudTool `keptId` that go on counting when
 * the draft `draftId` is kept: the names of those that were written since
 * the draft was begun, because somebody in the tool had one made
 * meanwhile. Of a name that the draft has too, the layout that was written
 * later counts. A name that the draft does not have counts as long as the
 * tool has fewer than `layoutsMax` layouts with it, the first made first.
 */
async function layoutsMadeMeanwhile(client, draftId, keptId, layoutsMax) {
  const { rows } = await client.query(
    `SELECT k.name, d.name IS NULL AS is_new, (SELECT count(*) FROM anotool_layouts WHERE tool_id = $1)::int AS drafts
       FROM anotool_layouts k
       LEFT JOIN anotool_layouts d ON d.tool_id = $1 AND d.name = k.name
      WHERE k.tool_id = $2 AND k.written_at > (SELECT created_at FROM anotools WHERE tool_id = $1)
        AND (d.name IS NULL OR d.written_at < k.written_at)
      ORDER BY k.written_at, k.name`,
    [draftId, keptId],
  );
  let room = rows.length === 0 ? 0 : layoutsMax - rows[0].drafts;
  return rows.filter((row) => !row.is_new || (room -= 1) >= 0).map((row) => row.name);
}

/**
 * Puts the rows of the buttons and of the layouts of the draft `draftId` in
 * the place of those of the kept tool `keptId`, on `client`: the kept
 * tool's rows are deleted, and the draft's rows become its own. The draft
 * has none of either afterwards. In an anoCloudTool others go on using the
 * kept tool while the draft waits, so a layout that one of them had made
 * meanwhile stays (layoutsMadeMeanwhile): `layoutsMax` is how many layouts
 * such a tool holds, and null for an ordinary anoTool, whose one member
 * made both.
 */
export async function moveButtonsAndLayouts(client, draftId, keptId, layoutsMax) {
  await client.query('DELETE FROM anotool_buttons WHERE tool_id = $1', [keptId]);
  await client.query('UPDATE anotool_buttons SET tool_id = $2 WHERE tool_id = $1', [draftId, keptId]);
  const stay = layoutsMax === null ? [] : await layoutsMadeMeanwhile(client, draftId, keptId, layoutsMax);
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1 AND name <> ALL($2::text[])', [keptId, stay]);
  await client.query('DELETE FROM anotool_layouts WHERE tool_id = $1 AND name = ANY($2::text[])', [draftId, stay]);
  await client.query('UPDATE anotool_layouts SET tool_id = $2 WHERE tool_id = $1', [draftId, keptId]);
}

/** Deletes every row of typed words of a tool on `client`: its forms may have changed. */
export async function deleteTypedOf(client, toolId) {
  await client.query('DELETE FROM anotool_typed WHERE tool_id = $1', [toolId]);
}

/** Deletes on `client` the rows of typed words of an anoCloudTool, of everybody in it, whose form or list does not stand in the changed page `html` any more. The others stay, because somebody may be typing at that moment. In a tool's page every value of an attribute stands in double quotes (anotools.check.js), and a form's and a list's name holds small letters, digits and underscores alone. */
export async function deleteTypedOutside(client, toolId, html) {
  await client.query(`DELETE FROM anotool_typed WHERE tool_id = $1 AND $2::text !~ ('data-' || kind || '\\s*=\\s*"' || name || '"')`, [toolId, html]);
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
 * between the two, and must stay deleted. The caller deletes the tool's
 * readable copy, whose rows hold the ends too.
 */
export async function moveEnds(client, toolId, keeps) {
  for (const table of ['anotool_entries', 'anotool_documents']) {
    if (keeps === 'no_end') await client.query(`UPDATE ${table} SET ends_at = NULL WHERE tool_id = $1 AND ends_at > clock_timestamp()`, [toolId]);
    else await client.query(`UPDATE ${table} SET ends_at = now() + interval '1 year' WHERE tool_id = $1 AND ends_at IS NULL`, [toolId]);
  }
}
