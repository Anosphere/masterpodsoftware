import { createHash } from 'node:crypto';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { closePool, pool } from '../src/db/pool.js';
import { ABOUT_MAX_BYTES, FILE_PIECE_BYTES, isFilePath, isFolderName, newFolderNameFaults, piecesOf, topOfAbout } from '../src/anostore/anostore-rules.js';
import { deleteStoreFile, findStoreToolByFolder, insertStoreFile, insertStoreFilePiece, insertStoreTool, listStoreFiles, updateStoreTool } from '../src/anostore/anostore.queries.js';
import { randomId } from '../src/util/ids.js';

/**
 * Puts a tool up in the anoStore, and updates a tool that was put up: a
 * tool is one folder of files that an approved maker made. It is run by
 * hand, on a masterpod server:
 *
 *   npm run anostore -- look <folder>
 *   npm run anostore -- write <folder>
 *   npm run anostore -- update <folder>
 *
 * The folder's name is the tool's place in the anoStore: it is the first
 * part of the host name under which the tool's files are served, and it
 * says which tool a folder is. A folder whose name no tool has is a new
 * tool, and a folder whose name a tool has is an update of that tool. So
 * a tool keeps its folder's name for good.
 *
 * look reads the folder and the database, says which of the two the
 * folder is and what a run would write, and names every fault. It writes
 * nothing. write puts a new tool up: the tool's row and all its files,
 * in one transaction. It refuses a folder whose name a tool has. update
 * changes the tool that has the folder's name, in one transaction: it
 * writes the files whose bytes have changed and the files that are new,
 * deletes the files that the folder no longer holds, leaves every file
 * whose bytes are the same untouched, and writes the title, the one
 * sentence, the text of about.md and whether the tool is cloud enabled
 * into the tool's row. It refuses a folder whose name no tool has. A
 * file is told from another by the SHA-256 of its bytes, which stands
 * in the file's row. Every member who has added the tool has the updated
 * tool at its next opening, with what it saved before. No earlier
 * version is kept: to go back, run update with the folder of before.
 *
 * A fault stops a run before anything is written. The script reads no
 * file's code: what a tool does is its maker's. Exits 1 on a fault and
 * on an error, 2 on anything but look, write or update with one folder.
 * There is no route for this.
 */

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICON_PIXELS = 512;

const number = (count) => count.toLocaleString('en-US');
const filesOfCount = (count) => `${number(count)} ${count === 1 ? 'file' : 'files'}`;
const bytesOf = (files) => files.reduce((sum, file) => sum + file.bytes, 0);

/** Every file of a folder, each as { path, bytes }, the path from the folder's top with forward slashes. `faults` gets a sentence for each thing in the folder that is no ordinary file or folder. */
async function filesOf(dir, prefix, faults) {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const at = prefix + entry.name;
    if (entry.isDirectory()) out.push(...(await filesOf(path.join(dir, entry.name), `${at}/`, faults)));
    else if (entry.isFile()) out.push({ path: at, bytes: (await stat(path.join(dir, entry.name))).size });
    else faults.push(`Not an ordinary file: ${at}`);
  }
  return out;
}

/** The SHA-256 of a file's bytes, as a Buffer of 32 bytes. The file is read piece by piece. */
async function sha256Of(file) {
  const hash = createHash('sha256');
  const piece = Buffer.alloc(FILE_PIECE_BYTES);
  const handle = await open(file, 'r');
  try {
    for (;;) {
      const { bytesRead } = await handle.read(piece, 0, FILE_PIECE_BYTES, null);
      if (bytesRead === 0) break;
      hash.update(piece.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest();
}

/** Reads a tool's folder: { folder, files, bytes, top, about }, each file with the SHA-256 of its bytes. `faults` gets a sentence for each thing that is not in the form of a tool of the anoStore. */
async function readFolder(dir, faults) {
  const folder = path.basename(dir);
  if (!isFolderName(folder)) faults.push(`The folder's own name is not 1 to 40 small letters, digits and hyphens, with a letter or a digit first: ${folder}`);
  const files = await filesOf(dir, '', faults);
  for (const file of files) {
    if (file.path.split('/').some((part) => part.startsWith('.'))) faults.push(`A hidden file, take it out: ${file.path}`);
    else if (!isFilePath(file.path)) faults.push(`A name with a capital letter, a space or another sign, or a path of more than 200 characters: ${file.path}`);
    file.sha256 = await sha256Of(path.join(dir, file.path));
  }
  for (const name of ['index.html', 'about.md', 'icon.png']) {
    if (!files.some((file) => file.path === name)) faults.push(`Missing at the top of the folder: ${name}`);
  }
  let top = { title: null, sentence: null, cloudEnabled: null };
  let about = '';
  if (files.some((file) => file.path === 'about.md')) {
    const bytes = await readFile(path.join(dir, 'about.md'));
    about = bytes.toString('utf8');
    if (bytes.length > ABOUT_MAX_BYTES) faults.push(`about.md has more than ${ABOUT_MAX_BYTES} bytes`);
    else if (!Buffer.from(about, 'utf8').equals(bytes) || about.includes('\u0000')) faults.push('about.md is not a text in UTF-8');
    else top = topOfAbout(about, faults);
  }
  if (files.some((file) => file.path === 'icon.png')) {
    const head = Buffer.alloc(24);
    const handle = await open(path.join(dir, 'icon.png'), 'r');
    const { bytesRead } = await handle.read(head, 0, 24, 0);
    await handle.close();
    if (bytesRead !== 24 || !head.subarray(0, 8).equals(PNG_HEAD) || head.readUInt32BE(16) !== ICON_PIXELS || head.readUInt32BE(20) !== ICON_PIXELS) {
      faults.push(`icon.png is not a PNG picture of ${ICON_PIXELS} by ${ICON_PIXELS} pixels`);
    }
  }
  return { folder, files, bytes: bytesOf(files), top, about };
}

/** The faults of a folder that would be a new tool: its name ends with a hyphen or begins with xn--, which the name of a tool that is put up new cannot. */
function newToolFaults(found, faults) {
  faults.push(...newFolderNameFaults(found.folder));
}

/** The faults of a folder that would be an update of `tool`: it would turn "Cloud enabled" off. */
function updateFaults(found, tool, faults) {
  if (tool.cloudEnabled && found.top.cloudEnabled === false) faults.push('about.md, line 3, says "Cloud enabled: no", and the tool is cloud enabled. An update can turn that on and not off: members may have added the tool together with other people.');
}

/**
 * What an update changes: the folder's files, held against the files
 * that the tool has in the database (`stored`). { changed, added, gone,
 * same }: `changed` are the folder's files whose path the tool has with
 * other bytes, `added` those whose path the tool has not, `same` those
 * whose bytes are the same, and `gone` the tool's files that the folder
 * no longer holds. Each of `changed` and of `gone` carries the id of the
 * file's row, `fileId`.
 */
function changesOf(files, stored) {
  const have = new Map(stored.map((file) => [file.path, file]));
  const changes = { changed: [], added: [], gone: [], same: [] };
  for (const file of files) {
    const had = have.get(file.path);
    have.delete(file.path);
    if (had === undefined) changes.added.push(file);
    else if (had.bytes === file.bytes && had.sha256.equals(file.sha256)) changes.same.push(file);
    else changes.changed.push({ ...file, fileId: had.fileId });
  }
  changes.gone = [...have.values()];
  return changes;
}

/** Says what a new tool is. */
function reportNew(found) {
  console.log('A new tool.');
  console.log(`Title: ${found.top.title}`);
  console.log(`One sentence: ${found.top.sentence}`);
  console.log(`Cloud enabled: ${found.top.cloudEnabled ? 'yes' : 'no'}`);
  console.log(`${filesOfCount(found.files.length)}, ${number(found.bytes)} bytes`);
  console.log(`The first part of its host name: ${found.folder}`);
}

/** Says what an update of `tool` changes. */
function reportUpdate(found, tool, changes) {
  const line = (name, now, before) => console.log(`${name}: ${now} (${now === before ? 'the same' : `was: ${before}`})`);
  const count = (name, files, withBytes) => console.log(`${name}: ${filesOfCount(files.length)}${withBytes && files.length > 0 ? `, ${number(bytesOf(files))} bytes` : ''}`);
  console.log(`An update of the tool "${tool.title}".`);
  line('Title', found.top.title, tool.title);
  line('One sentence', found.top.sentence, tool.sentence);
  line('Cloud enabled', found.top.cloudEnabled ? 'yes' : 'no', tool.cloudEnabled ? 'yes' : 'no');
  count('Changed', changes.changed, true);
  count('New', changes.added, true);
  count('Gone', changes.gone, false);
  count('The same', changes.same, true);
}

function sayFaults(faults) {
  for (const fault of faults) console.error(`FAULT: ${fault}`);
  console.error('Nothing was written.');
}

/** Writes one file of the folder: its row, with the SHA-256 of its bytes, and its pieces. `piece` is a buffer of FILE_PIECE_BYTES that the caller lends. */
async function writeFile(client, dir, storeToolId, file, piece) {
  const handle = await open(path.join(dir, file.path), 'r');
  try {
    const fileId = await insertStoreFile(client, storeToolId, file.path, file.bytes, piecesOf(file.bytes), file.sha256);
    const hash = createHash('sha256');
    let sent = 0;
    for (let at = 0; at < piecesOf(file.bytes); at += 1) {
      const { bytesRead } = await handle.read(piece, 0, FILE_PIECE_BYTES, at * FILE_PIECE_BYTES);
      if (bytesRead === 0) break;
      hash.update(piece.subarray(0, bytesRead));
      await insertStoreFilePiece(client, fileId, at, piece.subarray(0, bytesRead));
      sent += bytesRead;
    }
    // The file was read once before, for its SHA-256: what is written has to be those bytes.
    if (sent !== file.bytes || !hash.digest().equals(file.sha256)) throw new Error(`${file.path} changed while it was read.`);
  } finally {
    await handle.close();
  }
}

/** Runs `work` in one transaction and answers its exit code: what `work` returns is committed when it is 0, and rolled back otherwise. */
async function inOneTransaction(work) {
  const client = await pool.connect();
  // A lost connection is the failure of this run and not the end of the process: the query that was waiting is rejected.
  client.on('error', () => {});
  try {
    await client.query('BEGIN');
    const exitCode = await work(client);
    if (exitCode !== 0) {
      await client.query('ROLLBACK');
      return exitCode;
    }
    await client.query('COMMIT');
    console.log('committed');
    return 0;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err.message);
    console.error('Nothing was written.');
    return 1;
  } finally {
    client.release();
  }
}

/** The write run: a new tool's row, each file's row and its pieces, in one transaction. Answers the exit code. */
function write(dir, found, faults) {
  return inOneTransaction(async (client) => {
    if (isFolderName(found.folder) && (await findStoreToolByFolder(client, found.folder)) !== null) {
      faults.push(`A tool of the anoStore already has the folder name ${found.folder}. To change that tool, run update.`);
    }
    newToolFaults(found, faults);
    if (faults.length > 0) {
      sayFaults(faults);
      return 1;
    }
    reportNew(found);
    const storeToolId = randomId();
    await insertStoreTool(client, { storeToolId, folder: found.folder, title: found.top.title, sentence: found.top.sentence, cloudEnabled: found.top.cloudEnabled, about: found.about, files: found.files.length, bytes: found.bytes });
    const piece = Buffer.alloc(FILE_PIECE_BYTES);
    for (const file of found.files) await writeFile(client, dir, storeToolId, file, piece);
    return 0;
  });
}

/**
 * The update run: in one transaction, the rows of each changed file and
 * of each new file are written, the rows of each changed file's bytes of
 * before and of each file that the folder no longer holds are deleted,
 * and the tool's row gets what the folder says. So at any moment this
 * server hands out either the tool's files of before the update or the
 * updated ones. Answers the exit code.
 */
function update(dir, found, faults) {
  return inOneTransaction(async (client) => {
    const tool = isFolderName(found.folder) ? await findStoreToolByFolder(client, found.folder, true) : null;
    if (tool === null && isFolderName(found.folder)) faults.push(`No tool of the anoStore has the folder name ${found.folder}. To put a new tool up, run write.`);
    if (tool !== null) updateFaults(found, tool, faults);
    if (faults.length > 0) {
      sayFaults(faults);
      return 1;
    }
    const changes = changesOf(found.files, await listStoreFiles(client, tool.storeToolId));
    reportUpdate(found, tool, changes);
    for (const file of [...changes.gone, ...changes.changed]) await deleteStoreFile(client, file.fileId);
    const piece = Buffer.alloc(FILE_PIECE_BYTES);
    for (const file of [...changes.changed, ...changes.added]) await writeFile(client, dir, tool.storeToolId, file, piece);
    await updateStoreTool(client, { storeToolId: tool.storeToolId, title: found.top.title, sentence: found.top.sentence, cloudEnabled: found.top.cloudEnabled, about: found.about, files: found.files.length, bytes: found.bytes });
    return 0;
  });
}

/** The look run: says whether the folder is a new tool or an update, the faults, and what a run would write. Writes nothing. Answers the exit code. */
async function look(dir, found, faults) {
  const tool = isFolderName(found.folder) ? await findStoreToolByFolder(pool, found.folder) : null;
  if (tool === null) newToolFaults(found, faults);
  else updateFaults(found, tool, faults);
  if (faults.length > 0) {
    sayFaults(faults);
    return 1;
  }
  if (tool === null) reportNew(found);
  else reportUpdate(found, tool, changesOf(found.files, await listStoreFiles(pool, tool.storeToolId)));
  console.log('Nothing was written.');
  return 0;
}

const RUNS = { look, write, update };
const run = process.argv[2];
if (!Object.hasOwn(RUNS, run) || process.argv.length !== 4) {
  console.error('usage: npm run anostore -- <look|write|update> <folder>');
  process.exit(2);
}
const dir = path.resolve(process.argv[3]);

let exitCode = 0;
try {
  console.log(run === 'look' ? 'anostore: look (nothing is written)' : `anostore: ${run}`);
  console.log(`folder: ${dir}`);
  const faults = [];
  const found = await readFolder(dir, faults);
  exitCode = await RUNS[run](dir, found, faults);
} catch (err) {
  console.error(err.message);
  console.error('Nothing was written.');
  exitCode = 1;
} finally {
  await closePool();
}
process.exit(exitCode);
