import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { insertCloudTool, insertPerson, listPeople } from '../anotools/anocloudtools.queries.js';
import { countKeptTools } from '../anotools/anotools.queries.js';
import { lockAnopod } from '../keepers/keepers.queries.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { ok, refuse } from '../util/result.js';
import { findAddedTool, findData, findNewestBlob, findStoreTool, insertAddedTool, listStoreTools, noteUse } from './anostore.queries.js';
import { Refusal, blobsOf, changes, find, get, list, loadPage, lockData, open, restore, write } from './anostore.records.js';

/**
 * The anoStore, for a member's wallet: the tools that approved makers
 * made, the adding of one, and the data store of an added tool. Each
 * function returns ok(status, body) or refuse(status, reason); a read of
 * records returns ok(status, undefined) with `json`, the body as text,
 * because the records' values go out as the database gives them and are
 * not read by this server.
 *
 * A tool of the anoStore is one folder of files, which scripts/anostore.js
 * writes into the database and GET /anostore-file hands out
 * (anostore.files.js). A member adds one: the added tool is a row of
 * anotools that names the tool of the anoStore, the pod's own like a tool
 * that Joy made, and it counts toward the pod's tools. A tool that is
 * cloud enabled can be added as an anoCloudTool: then it has a key pair
 * of its own, and its owner invites people into it by the anoCloudTools'
 * own requests (src/anotools/anocloudtools.service.js).
 *
 * What an added tool saves is its data store (anostore.records.js): rows
 * that are not encrypted while the tool is in use and for
 * ANOSTORE_MINUTES_OPEN minutes after, and then one encrypted blob, of
 * which the last ANOSTORE_BLOBS_KEPT are kept.
 */

const BUSINESS = 'not for a business pod';
const TOOL_GONE = 'tool not found';
const UNAVAILABLE = 'anostore unavailable';

/** A blob's key has 32 bytes. */
const KEY_BYTES = 32;

/** Runs one route's function and answers `503 anostore unavailable` when it throws. The log gets PostgreSQL's code for the error, or its name: never the error's own words, which can hold a value. */
export async function attempt(route, run) {
  try {
    return await run();
  } catch (err) {
    console.log(`anostore: ${route} failed: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
    return refuse(503, UNAVAILABLE);
  }
}

/** Bytes that came as hex, when they are exactly `length` bytes; or null. */
function bytesOf(hex, length) {
  return typeof hex === 'string' && hex.length === length * 2 && /^[0-9a-f]*$/.test(hex) ? Buffer.from(hex, 'hex') : null;
}

/** How many bytes the data store of an added tool holds at the most: ANOSTORE_MEGABYTES_PER_PERSON megabytes for each person in it. */
function limitOf(tool) {
  return env.anostore.megabytesPerPerson * 1_000_000 * tool.people;
}

/**
 * POST /list-anostore (setup). No body. 200 { tools }: the tools of the
 * anoStore, the newest first, each { storeToolId, folder, title,
 * sentence, cloudEnabled }. `folder` is the name of the tool's folder,
 * which is the first part of the host name under which the wallet's
 * servers serve the tool's files; its picture is the file icon.png
 * there. 403 not for a business pod.
 */
export async function listStore(anopod) {
  if (anopod.business) return refuse(403, BUSINESS);
  const tools = await listStoreTools();
  return ok(200, { tools: tools.map((tool) => ({ storeToolId: toHex(tool.store_tool_id), folder: tool.folder, title: tool.title, sentence: tool.sentence, cloudEnabled: tool.cloud_enabled })) });
}

/**
 * POST /get-anostore-tool (setup). Body { storeToolId }. 200
 * { storeToolId, folder, title, sentence, cloudEnabled, about }: one tool
 * of the anoStore with the text of its about.md, as its maker wrote it.
 * The refusals: 403 not for a business pod; 400 invalid storeToolId; 404
 * tool not found.
 */
export async function getStoreTool(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const storeToolId = decodeId(body.storeToolId);
  if (storeToolId === null) return refuse(400, 'invalid storeToolId');
  const tool = await findStoreTool(storeToolId);
  if (tool === null) return refuse(404, TOOL_GONE);
  return ok(200, { storeToolId: toHex(storeToolId), folder: tool.folder, title: tool.title, sentence: tool.sentence, cloudEnabled: tool.cloud_enabled, about: tool.about });
}

/**
 * POST /add-anostore-tool (setup). Body { storeToolId, cloud }: the
 * member adds a tool of the anoStore. `cloud` is null for a tool that the
 * member has alone. For a tool that the member will use with people whom
 * they invite it is { photoKey, photoKeyPq, keySha256, secret }, as the
 * tool maker takes them for an anoCloudTool that Joy makes: the two
 * public halves of a key pair that the wallet made for this added tool
 * (33 and 1,568 bytes), the SHA-256 of the key that the wallet works out
 * with them (32 bytes), and the owner's own copy of the tool's secret,
 * encrypted to the owner's anoPod (1,725 bytes); all as hex. This server
 * encrypts the added tool's blobs to that public key, and cannot open
 * the secret. Only a tool that is cloud enabled can be added so.
 *
 * 200 { toolId }: the added tool's id. The added tool is the pod's own
 * and counts toward its tools. Whether it is an anoCloudTool is settled
 * here and never changes. The refusals, in the order of the checks:
 *
 *   403 not for a business pod
 *   400 invalid storeToolId
 *   400 invalid cloud              the four parts are not bytes of
 *                                  their lengths
 *   404 tool not found
 *   400 tool is not cloud enabled  `cloud` for a tool whose maker did
 *                                  not say that it is
 *   409 too many tools             the pod has ANOTOOLS_TOOLS_PER_POD
 *                                  tools, with `perPod`
 */
export async function addTool(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const storeToolId = decodeId(body.storeToolId);
  if (storeToolId === null) return refuse(400, 'invalid storeToolId');
  let cloud = null;
  if (body.cloud !== null && body.cloud !== undefined) {
    const given = typeof body.cloud === 'object' ? body.cloud : {};
    cloud = { photoKey: bytesOf(given.photoKey, 33), photoKeyPq: bytesOf(given.photoKeyPq, 1568), keySha256: bytesOf(given.keySha256, 32), secret: bytesOf(given.secret, 1725) };
    if (Object.values(cloud).some((part) => part === null)) return refuse(400, 'invalid cloud');
  }
  const tool = await findStoreTool(storeToolId);
  if (tool === null) return refuse(404, TOOL_GONE);
  if (cloud !== null && !tool.cloud_enabled) return refuse(400, 'tool is not cloud enabled');
  return withTransaction(async (client) => {
    await lockAnopod(client, anopod.anopodId);
    const perPod = env.anotools.toolsPerPod;
    if ((await countKeptTools(anopod.anopodId, client)) >= perPod) return { ...refuse(409, 'too many tools'), perPod };
    const toolId = randomId();
    await insertAddedTool(client, { toolId, anopodId: anopod.anopodId, storeToolId, title: tool.title });
    if (cloud !== null) {
      await insertCloudTool(client, { toolId, photoKey: cloud.photoKey, photoKeyPq: cloud.photoKeyPq, keySha256: cloud.keySha256 });
      await insertPerson(client, { toolId, anopodId: anopod.anopodId, secret: cloud.secret });
    }
    return ok(200, { toolId: toHex(toolId) });
  });
}

/**
 * What /get-anotool answers for a tool that was added from the anoStore,
 * called by src/anotools/anotools.service.js with the tool as
 * findToolToOpen() read it. 200 { toolId, store, data, cloud }:
 *
 *   store  { storeToolId, folder, title }: the tool of the anoStore that
 *          was added, with its title as it is now. Its page is the file
 *          index.html under the tool's own host name, whose first part
 *          is `folder`.
 *   data   { open, change, restores, bytes, limit, blobId, head }: where
 *          the tool's data store stands. `open` is true while its records
 *          are rows, and for a tool that has saved nothing. For a closed
 *          one `blobId` and `head` are the newest blob's, from which the
 *          wallet works the blob's key out before it shows the tool
 *          (/open-anostore-data); else both are null. `change` is the
 *          number of the data store's last change, `restores` how often
 *          an earlier save was restored, `bytes` how much it holds, and
 *          `limit` how much it can hold.
 *   cloud  null for a tool of one member; for an anoCloudTool { mine,
 *          owner, people, secret }, as for a tool that Joy made.
 */
export async function openAdded(anopod, tool) {
  const added = await findAddedTool(anopod.anopodId, tool.toolId);
  if (added === null) return refuse(404, TOOL_GONE);
  const stands = await findData(tool.toolId);
  const blob = stands !== null && !stands.open ? await findNewestBlob(tool.toolId) : null;
  const people = tool.cloud === null ? [] : await listPeople(tool.toolId);
  return ok(200, {
    toolId: toHex(tool.toolId),
    store: { storeToolId: toHex(added.storeToolId), folder: added.folder, title: added.title },
    data: {
      open: stands === null || stands.open,
      change: stands?.change ?? 0,
      restores: stands?.restores ?? 0,
      bytes: stands?.bytes ?? 0,
      limit: limitOf(added),
      blobId: blob === null ? null : toHex(blob.blobId),
      head: blob === null ? null : blob.head.toString('hex'),
    },
    cloud: tool.cloud === null ? null : { mine: tool.cloud.mine, owner: tool.cloud.owner, people: people.map((one) => one.username), secret: toHex(tool.cloud.secret) },
  });
}

/** Runs `fn(client)` in a transaction that only reads and sees one moment: the look whether a data store is open and the read of its records see the same rows. */
async function atOneMoment(fn) {
  const client = await pool.connect();
  const lost = () => {};
  client.on('error', lost);
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.removeListener('error', lost);
    client.release();
  }
}

/** The refusal of a request that met a closed data store: 409 data store closed, with the id and the head of the newest blob, from which the wallet works the blob's key out. */
async function closed(toolId, db) {
  const blob = await findNewestBlob(toolId, db);
  return { ...refuse(409, 'data store closed'), blobId: toHex(blob.blobId), head: blob.head.toString('hex') };
}

/** The body of an answer that holds records, as text: each record's value goes in as the database gave it. */
function recordsJson(records, more = '') {
  return `{"records":[${records.map(([name, value, change]) => `[${JSON.stringify(name)},${value},${change}]`).join(',')}]${more}}`;
}

/** The refusal of a request of a tool's page that anostore.records.js refused: its code and its sentence, and for a write that was refused as changed the names. */
function refused(err) {
  const status = err.code === 'full' || err.code === 'changed' || err.code === 'gone' ? 409 : err.code === 'too-large' ? 413 : 400;
  return { ...refuse(status, err.message), code: err.code, names: err.names };
}

/**
 * POST /anostore-data (setup). Body { toolId, do, ... }: one request of
 * the page of an added tool that the caller uses, their own or an
 * anoCloudTool that they are in. `do` says what:
 *
 *   get     { names }            the records of those names
 *   list    { prefix }           the names that begin with that text
 *   find    { query }            the records that fit, in the asked order
 *   count   { query }            how many fit
 *   load    { after }            every record in the order of the names,
 *                                as many as one answer carries, from the
 *                                name `after` on; `next` when more follow
 *   write   { set, remove, expect }
 *                                `set` is a list of [name, value],
 *                                `remove` a list of names, `expect` a list
 *                                of [name, change number] or absent: all
 *                                of it is written, or nothing
 *   changes { since }            the names of the records that somebody
 *                                else has written or removed since the
 *                                change number `since`
 *
 * 200: get, find and load answer { records }, each [name, value, change
 * number]; list { names }; count { count }; write { changes, bytes,
 * change }, each change [name, change number], 0 for a removed record,
 * and the data store's bytes and its change number after the write;
 * changes { change, restores, names }.
 *
 * A tool that has saved nothing yet has an open, empty data store. A
 * data store that is closed, because the tool was not used for
 * ANOSTORE_MINUTES_OPEN minutes, is answered 409 data store closed with
 * { blobId, head }: the wallet works the key of that blob out, hands it
 * over with /open-anostore-data, and sends the request again.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 404 tool not found, for an id that names no added
 * tool that this pod uses; 400 invalid do; 409 data store closed; and
 * what the data store itself refuses, each with `code`: 400 wrong, 413
 * too-large, 409 full, 409 changed with `names`, 409 gone.
 */
export async function data(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const tool = await findAddedTool(anopod.anopodId, toolId);
  if (tool === null) return refuse(404, TOOL_GONE);
  const what = body.do;
  if (!['get', 'list', 'find', 'count', 'load', 'write', 'changes'].includes(what)) return refuse(400, 'invalid do');
  try {
    if (what === 'write') {
      return await withTransaction(async (client) => {
        const stands = await lockData(client, toolId);
        if (!stands.open) return closed(toolId, client);
        const done = await write(client, toolId, anopod.anopodId, { set: body.set, remove: body.remove, expect: body.expect }, limitOf(tool), stands);
        return ok(200, done);
      });
    }
    const result = await atOneMoment(async (client) => {
      const stands = await findData(toolId, client);
      if (stands !== null && !stands.open) return closed(toolId, client);
      if (what === 'get') return { ok: true, status: 200, json: recordsJson(await get(client, toolId, body.names)) };
      if (what === 'list') return ok(200, { names: await list(client, toolId, body.prefix) });
      if (what === 'count') return ok(200, await find(client, toolId, body.query, false));
      if (what === 'find') return { ok: true, status: 200, json: recordsJson((await find(client, toolId, body.query, true)).records) };
      if (what === 'load') {
        const page = await loadPage(client, toolId, body.after);
        return { ok: true, status: 200, json: recordsJson(page.records, page.next === undefined ? '' : `,"next":${JSON.stringify(page.next)}`) };
      }
      const since = Number.isSafeInteger(body.since) && body.since >= 0 ? body.since : 0;
      return ok(200, { change: stands?.change ?? 0, restores: stands?.restores ?? 0, names: stands === null ? [] : await changes(client, toolId, since, anopod.anopodId) });
    });
    // A read is a use of the tool: the data store stays open for another ANOSTORE_MINUTES_OPEN minutes.
    if (result.ok) await noteUse(toolId);
    return result;
  } catch (err) {
    if (err instanceof Refusal) return refused(err);
    throw err;
  }
}

/**
 * POST /open-anostore-data (setup). Body { toolId, blobId, key }: the
 * wallet hands over the key of the newest blob of an added tool that the
 * caller uses, 32 bytes as hex, which it worked out from the blob's head
 * with the private half of the key that the blob was encrypted to: the
 * anoPod's own, or an anoCloudTool's. This server holds the key against
 * the blob's check, decrypts the blob piece by piece and writes every
 * record as a row, in one transaction, and the data store is open. The
 * key is in this server's memory for this one request, is written
 * nowhere, and its bytes are written over with zeros when the request
 * has answered or thrown.
 *
 * 200 { open: true, records, bytes }; for a data store that somebody
 * else in the tool opened meanwhile { open: true } alone. The refusals,
 * in the order of the checks: 403 not for a business pod; 400 invalid
 * toolId; 400 invalid blobId; 400 invalid key; 404 tool not found; 409
 * not the newest blob, with { blobId, head } of the newest one, when the
 * data store was closed anew since the wallet asked; 409 wrong key.
 */
export async function openData(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const blobId = decodeId(body.blobId);
  if (blobId === null) return refuse(400, 'invalid blobId');
  const key = bytesOf(body.key, KEY_BYTES);
  if (key === null) return refuse(400, 'invalid key');
  try {
    const tool = await findAddedTool(anopod.anopodId, toolId);
    if (tool === null) return refuse(404, TOOL_GONE);
    return await withTransaction(async (client) => {
      const stands = await lockData(client, toolId);
      if (stands.open) return ok(200, { open: true });
      const newest = await findNewestBlob(toolId, client);
      if (newest === null || !newest.blobId.equals(blobId)) {
        return newest === null ? refuse(404, 'blob not found') : { ...refuse(409, 'not the newest blob'), blobId: toHex(newest.blobId), head: newest.head.toString('hex') };
      }
      const put = await open(client, toolId, blobId, key, stands);
      return ok(200, { open: true, records: put.records, bytes: put.bytes });
    });
  } catch (err) {
    if (err instanceof Refusal) return refuse(409, 'wrong key');
    throw err;
  } finally {
    key.fill(0);
  }
}

/**
 * POST /list-anostore-saves (setup). Body { toolId }. 200 { saves, kept,
 * minutesOpen }: `saves` are the blobs of an added tool, the newest
 * first, each { blobId, madeAt, head }: what the wallet shows as the
 * tool's earlier saves, and the head from which it works a blob's key
 * out. `kept` is how many blobs of a tool are kept, ANOSTORE_BLOBS_KEPT,
 * and `minutesOpen` after how many minutes without a use a data store is
 * closed, ANOSTORE_MINUTES_OPEN: the wallet's page says both to the
 * member. Only the tool's owner is answered: a restore replaces the data
 * for everybody in the tool. The refusals: 403 not for a business pod;
 * 400 invalid toolId; 404 tool not found, also for somebody else in an
 * anoCloudTool.
 */
export async function listSaves(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const tool = await findAddedTool(anopod.anopodId, toolId);
  if (tool === null || !tool.mine) return refuse(404, TOOL_GONE);
  const blobs = await blobsOf(pool, toolId);
  return ok(200, {
    saves: blobs.map((blob) => ({ blobId: toHex(blob.blob_id), madeAt: blob.made_at.toISOString(), head: blob.head.toString('hex') })),
    kept: env.anostore.blobsKept,
    minutesOpen: env.anostore.minutesOpen,
  });
}

/**
 * POST /restore-anostore-save (setup). Body { toolId, blobId, key }: the
 * owner of an added tool has one of its blobs restored, and hands over
 * that blob's key as /open-anostore-data takes one. In one transaction
 * the open records become a new blob, when something was written since
 * the newest one; then the chosen blob's records take their place, and
 * the data store is marked as written, so that the restored data becomes
 * a blob of its own when it next closes. So a restore loses nothing.
 * Everybody who has the tool open learns of it by the data store's
 * count of restores (/anostore-data, do changes).
 *
 * 200 { restored: true, records, bytes }. The refusals, in the order of
 * the checks: 403 not for a business pod; 400 invalid toolId; 400 invalid
 * blobId; 400 invalid key; 404 tool not found, also for somebody else in
 * an anoCloudTool; 404 blob not found; 409 wrong key.
 */
export async function restoreSave(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const blobId = decodeId(body.blobId);
  if (blobId === null) return refuse(400, 'invalid blobId');
  const key = bytesOf(body.key, KEY_BYTES);
  if (key === null) return refuse(400, 'invalid key');
  try {
    const tool = await findAddedTool(anopod.anopodId, toolId);
    if (tool === null || !tool.mine) return refuse(404, TOOL_GONE);
    return await withTransaction(async (client) => {
      const stands = await lockData(client, toolId);
      const put = await restore(client, toolId, blobId, key, tool.recipient, stands);
      return put === null ? refuse(404, 'blob not found') : ok(200, { restored: true, records: put.records, bytes: put.bytes });
    });
  } catch (err) {
    if (err instanceof Refusal) return refuse(409, 'wrong key');
    throw err;
  } finally {
    key.fill(0);
  }
}
