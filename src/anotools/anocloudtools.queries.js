import { PROFILE_COLUMNS, profileFromRow } from '../anopods/anopods.queries.js';
import { pool } from '../db/pool.js';

/**
 * SQL for the three tables of the anoCloudTools: anocloudtools, one row
 * per such tool; anocloudtool_people, one row per person in one, its
 * owner among them; and anocloudtool_invites, one row per invitation that
 * waits for its answer. A tool's own tables are in anotools.queries.js,
 * and so is the look-up that finds a tool for everybody who is in it.
 * Ids, keys and the copies of a tool's secret are Buffers of raw bytes,
 * matching the BYTEA columns.
 *
 * Whoever writes one of these rows holds the tool's row of anotools
 * (lockTool), so two such writes of one tool come one after the other: the
 * places of a tool hold for invitations that are sent at the same moment,
 * a person is never put into a tool that is gone, and a press that
 * writes finds the list of people as it stands. One write holds only the
 * person's own row: their agreement to a script or to an AI company
 * (agree).
 *
 * Reads take an optional `db` (a client inside a transaction; the pool by
 * default). Writes take the transaction's client first, but for `agree`,
 * which is one statement and goes to the pool.
 */

/** Writes on `client` that the tool is an anoCloudTool: { toolId, photoKey, photoKeyPq, keySha256 }, the two public halves of the tool's own key and the SHA-256 of the key of its entries. */
export async function insertCloudTool(client, { toolId, photoKey, photoKeyPq, keySha256 }) {
  await client.query('INSERT INTO anocloudtools (tool_id, photo_key, photo_key_pq, key_sha256) VALUES ($1, $2, $3, $4)', [toolId, photoKey, photoKeyPq, keySha256]);
}

/**
 * Writes on `client` that the tool `toToolId`, a draft that is a change of
 * the anoCloudTool `fromToolId`, is an anoCloudTool with the same keys,
 * and puts the owner into it with the owner's own copy of the secret. So
 * the owner's wallet opens the draft as it opens the kept tool. Nobody
 * else is in a draft.
 */
export async function copyCloudTool(client, fromToolId, toToolId, ownerId) {
  await client.query(
    `INSERT INTO anocloudtools (tool_id, photo_key, photo_key_pq, key_sha256)
     SELECT $2, photo_key, photo_key_pq, key_sha256 FROM anocloudtools WHERE tool_id = $1`,
    [fromToolId, toToolId],
  );
  await client.query(
    `INSERT INTO anocloudtool_people (tool_id, anopod_id, secret)
     SELECT $2, anopod_id, secret FROM anocloudtool_people WHERE tool_id = $1 AND anopod_id = $3`,
    [fromToolId, toToolId, ownerId],
  );
}

/** Puts a person into the tool on `client`: { toolId, anopodId, secret, agreedScript, agreedAi }, the copy of the tool's secret that only this person's wallet opens, and what they have agreed to. */
export async function insertPerson(client, { toolId, anopodId, secret, agreedScript = false, agreedAi = false }) {
  await client.query('INSERT INTO anocloudtool_people (tool_id, anopod_id, secret, agreed_script, agreed_ai) VALUES ($1, $2, $3, $4, $5)', [toolId, anopodId, secret, agreedScript, agreedAi]);
}

/** Takes a person out of the tool on `client`, with what they had typed into it and not saved: true when they were in it. What they saved stays in the tool. */
export async function deletePerson(client, toolId, anopodId) {
  const { rowCount } = await client.query('DELETE FROM anocloudtool_people WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId]);
  await client.query('DELETE FROM anotool_typed WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId]);
  return rowCount === 1;
}

/** Whether the pod is in the tool. */
export async function isInTool(toolId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT 1 FROM anocloudtool_people WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId]);
  return rows.length === 1;
}

/** Locks the row of a person in the tool on `client` until the transaction ends, and says whether it is there. The typed words of an anoCloudTool are written at this lock and not at the tool's row, so that people who type into one tool do not wait for one another. */
export async function lockPerson(client, toolId, anopodId) {
  const { rows } = await client.query('SELECT 1 FROM anocloudtool_people WHERE tool_id = $1 AND anopod_id = $2 FOR UPDATE', [toolId, anopodId]);
  return rows.length === 1;
}

/** The people of a tool, the owner first and then in the order in which they joined: each { ...profile, joinedAt, owner }, the profile as every list hands one out. */
export async function listPeople(toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT ${PROFILE_COLUMNS}, p.joined_at, t.anopod_id = p.anopod_id AS owner
       FROM anocloudtool_people p
       JOIN anotools t ON t.tool_id = p.tool_id
       JOIN anopods a ON a.anopod_id = p.anopod_id
      WHERE p.tool_id = $1
      ORDER BY t.anopod_id = p.anopod_id DESC, p.joined_at, a.username`,
    [toolId],
  );
  return rows.map((row) => ({ ...profileFromRow(row), joinedAt: row.joined_at.toISOString(), owner: row.owner }));
}

/** How many of a tool's places are taken: the people in it, the owner among them, and the open invitations. */
export async function countPlaces(toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT (SELECT count(*) FROM anocloudtool_people WHERE tool_id = $1)::int + (SELECT count(*) FROM anocloudtool_invites WHERE tool_id = $1)::int AS taken`,
    [toolId],
  );
  return rows[0].taken;
}

/** Writes an invitation on `client`: { toolId, anopodId, secret }, the person invited and the copy of the tool's secret for them. */
export async function insertInvite(client, { toolId, anopodId, secret }) {
  await client.query('INSERT INTO anocloudtool_invites (tool_id, anopod_id, secret) VALUES ($1, $2, $3)', [toolId, anopodId, secret]);
}

/** The open invitation of the pod to the tool: { secret }; or null when there is none. */
export async function findInvite(toolId, anopodId, db = pool) {
  const { rows } = await db.query('SELECT secret FROM anocloudtool_invites WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId]);
  return rows.length === 0 ? null : { secret: rows[0].secret };
}

/** Deletes the open invitation of the pod to the tool on `client`: true when there was one. */
export async function deleteInvite(client, toolId, anopodId) {
  const { rowCount } = await client.query('DELETE FROM anocloudtool_invites WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId]);
  return rowCount === 1;
}

/** The open invitations of a tool, for its owner, in the order in which they were sent: each { ...profile, invitedAt }, the person invited. */
export async function listInvitesOf(toolId, db = pool) {
  const { rows } = await db.query(
    `SELECT ${PROFILE_COLUMNS}, i.invited_at
       FROM anocloudtool_invites i
       JOIN anopods a ON a.anopod_id = i.anopod_id
      WHERE i.tool_id = $1
      ORDER BY i.invited_at, a.username`,
    [toolId],
  );
  return rows.map((row) => ({ ...profileFromRow(row), invitedAt: row.invited_at.toISOString() }));
}

/**
 * Whether a tool asks somebody who joins it for an agreement, as two
 * columns of a statement in which `t` is the tool's row: `has_script`,
 * whether it has a script; and `asks_ai`, whether a button of it sends
 * texts or photos to an AI company. A button that has a layout made sends
 * what its form's description says, so it counts where everybody may
 * press it. So does a button that finds entries, in a tool whose page has
 * the box for a search by a sentence, or whose script names that box: the
 * sentence goes to an AI company (anotools.search.js).
 */
export const ASKS = `t.script <> '' AS has_script,
       EXISTS (SELECT 1 FROM anotool_buttons b WHERE b.tool_id = t.tool_id
                  AND (b.skill IN ('ask_small_model', 'ask_large_model')
                       OR (b.settings->>'who' = 'everybody'
                           AND (b.skill = 'make_layout' OR (b.skill = 'find_entries' AND (t.html ~* 'name\\s*=\\s*"sentence"' OR t.script ~ '\\msentence\\M')))))) AS asks_ai`;

/**
 * A tool's title, in a statement in which `t` is the tool's row. For a
 * tool that was added from the anoStore it is the title of the tool of
 * the anoStore as it is now (anostore_tools.title), and not the copy that
 * the added tool's own row got when it was added: an update of a tool of
 * the anoStore can change its title, and every added tool then shows the
 * updated one. For every other tool it is the row's own title.
 */
export const TITLE = `COALESCE((SELECT s.title FROM anostore_tools s WHERE s.store_tool_id = t.shop_tool_id), t.title) AS title`;

/** The open invitations to a pod, the oldest first: each { toolId, title, icon, colour, owner, invitedAt, script, ai, store }, with the owner's profile, with whether the tool has a script and whether a button of it asks an AI company, which the wallet says before the person accepts, and with `store`: null, or { folder } for a tool that was added from the anoStore. */
export async function listInvitesTo(anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT t.tool_id, ${TITLE}, t.icon, t.colour, i.invited_at, ${ASKS}, ${PROFILE_COLUMNS},
            (SELECT s.folder FROM anostore_tools s WHERE s.store_tool_id = t.shop_tool_id) AS store_folder
       FROM anocloudtool_invites i
       JOIN anotools t ON t.tool_id = i.tool_id AND t.deleted_at IS NULL
       JOIN anopods a ON a.anopod_id = t.anopod_id
      WHERE i.anopod_id = $1
      ORDER BY i.invited_at, t.tool_id`,
    [anopodId],
  );
  // For a tool that was added from the anoStore: the name of its folder there, as /list-anotools tells it of a tool.
  return rows.map((row) => ({ toolId: row.tool_id, title: row.title, icon: row.icon, colour: row.colour, owner: profileFromRow(row), invitedAt: row.invited_at.toISOString(), script: row.has_script, ai: row.asks_ai, store: row.store_folder === null ? null : { folder: row.store_folder } }));
}

/** Writes that a person in the tool has agreed to its script, to an AI company, or to both. An agreement that is there stays. */
export async function agree(toolId, anopodId, { script, ai }) {
  await pool.query('UPDATE anocloudtool_people SET agreed_script = agreed_script OR $3, agreed_ai = agreed_ai OR $4 WHERE tool_id = $1 AND anopod_id = $2', [toolId, anopodId, script, ai]);
}

/** Deletes on `client` everything in the three tables that is of the tool. The caller deletes the tool. For an ordinary anoTool it finds nothing. */
export async function deleteCloudRows(client, toolId) {
  await client.query('DELETE FROM anocloudtool_invites WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anocloudtool_people WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anocloudtools WHERE tool_id = $1', [toolId]);
}

/**
 * Counts on `client`, whose transaction holds the tool's row, that the
 * anoCloudTool itself was changed. A press of a wallet that opened it
 * before is refused from then on. `formerFields` are the names of the
 * fields that were once the owner's alone and that the tool does not have
 * any more (formerOwnersFields of anotools.drafts.js).
 */
export async function countToolChange(client, toolId, formerFields) {
  await client.query('UPDATE anocloudtools SET tool_changes = tool_changes + 1, former_fields = $2 WHERE tool_id = $1', [toolId, formerFields]);
}

/** The column of anocloudtools that holds the number of the last change of entries, and of documents. A person's row in anocloudtool_people has the same two for what they saved and made themselves. */
const LAST_CHANGE_OF = Object.freeze({ entries: 'entries_change', documents: 'documents_change' });

/** The anoSkill whose buttons list a tool's entries, and its documents. */
const LISTED_BY = Object.freeze({ entries: 'find_entries', documents: 'list_documents' });

/** The number of the next change: its moment, in milliseconds since the beginning of 1970, or one more than the last number where that is higher. */
const NEXT_NUMBER = `greatest(changes + 1, floor(extract(epoch FROM now()) * 1000)::bigint)`;

/**
 * Gives one change of what an anoCloudTool holds its number, on `client`,
 * whose transaction holds the tool's row: entries saved, changed or
 * deleted at one press, or one document made or deleted. `what` is
 * 'entries' or 'documents', and `ownerIds` are the pods that saved those
 * entries or made that document, each once or more often. Returns {
 * change, before }, as the answer to the press names them: the number,
 * which the changed entries carry from then on, and the number of the last
 * change of that kind before it that the caller `anopodId` can see. A
 * wallet whose page shows that one knows from the two that nobody else
 * has changed anything in between.
 *
 * The numbers of a tool grow from change to change, and that is all that
 * anything here asks of them. A number is a moment and no count: in a tool
 * that shows each person only what they saved themselves, a count would
 * tell them with each save of their own how much all others have done
 * since their last one.
 */
export async function countChange(client, toolId, what, ownerIds, anopodId) {
  const column = LAST_CHANGE_OF[what];
  // `before` is read by a statement inside this one, which sees the rows as they stood before it.
  const { rows } = await client.query(
    `UPDATE anocloudtools SET changes = ${NEXT_NUMBER}, ${column} = ${NEXT_NUMBER} WHERE tool_id = $1
     RETURNING changes, ${lastChangeFor(what, '$1', '$2')} AS before`,
    [toolId, anopodId],
  );
  const change = Number(rows[0].changes);
  await client.query(`UPDATE anocloudtool_people SET ${column} = $2 WHERE tool_id = $1 AND anopod_id = ANY($3::bytea[])`, [toolId, change, ownerIds]);
  return { change, before: Number(rows[0].before) };
}

/**
 * The number of the last change of an entry in an anoCloudTool that one
 * person can see, or of a document (`what` as in countChange), as a part
 * of a statement: the last of any, when the tool's lists show this person
 * all of them, and else the last of one that they saved or made. The owner
 * sees all. `tool` and `pod` are the places of the two ids among the
 * statement's parameters, or columns of it. What a list shows is decided
 * as seenThrough() of anocloudtools.access.js decides it.
 */
export function lastChangeFor(what, tool, pod) {
  const column = LAST_CHANGE_OF[what];
  return `(SELECT CASE WHEN w.anopod_id = x.anopod_id
                            OR EXISTS (SELECT 1 FROM anotool_buttons b WHERE b.tool_id = x.tool_id AND b.skill = '${LISTED_BY[what]}' AND b.settings->>'who' = 'everybody' AND b.settings->>'entries' = 'all')
                       THEN k.${column} ELSE x.${column} END
             FROM anocloudtool_people x
             JOIN anocloudtools k ON k.tool_id = x.tool_id
             JOIN anotools w ON w.tool_id = x.tool_id
            WHERE x.tool_id = ${tool} AND x.anopod_id = ${pod})`;
}

/**
 * What a wallet that shows an anoCloudTool asks every few seconds: {
 * toolChanges, entriesChange, documentsChange, people }, how often the tool
 * itself was changed, the numbers of the last change of an entry and of a
 * document that this person can see, and how many people are in the tool;
 * or null when the person is not in it, or no longer, or there is no such
 * tool. For a tool that was added from the anoStore it has dataChange and
 * dataRestores too: the number of the last change of the tool's data
 * store, and how often an earlier save of it was restored.
 */
export async function findNews(toolId, anopodId, db = pool) {
  const { rows } = await db.query(
    `SELECT c.tool_changes, ${lastChangeFor('entries', '$1', '$2')} AS entries_change, ${lastChangeFor('documents', '$1', '$2')} AS documents_change,
            (SELECT count(*) FROM anocloudtool_people q WHERE q.tool_id = c.tool_id)::int AS people,
            t.shop_tool_id IS NOT NULL AS added,
            (SELECT d.change_number FROM anostore_data d WHERE d.tool_id = c.tool_id) AS data_change,
            (SELECT d.restores FROM anostore_data d WHERE d.tool_id = c.tool_id) AS data_restores
       FROM anocloudtools c
       JOIN anocloudtool_people p ON p.tool_id = c.tool_id AND p.anopod_id = $2
       JOIN anotools t ON t.tool_id = c.tool_id AND t.deleted_at IS NULL
      WHERE c.tool_id = $1`,
    [toolId, anopodId],
  );
  if (rows.length === 0) return null;
  const news = { toolChanges: rows[0].tool_changes, entriesChange: Number(rows[0].entries_change), documentsChange: Number(rows[0].documents_change), people: rows[0].people };
  // For a tool that was added from the anoStore: the number of the last change of its data store, and how often an earlier save was restored. 0 for a tool that has saved nothing.
  return rows[0].added ? { ...news, dataChange: Number(rows[0].data_change ?? 0), dataRestores: rows[0].data_restores ?? 0 } : news;
}
