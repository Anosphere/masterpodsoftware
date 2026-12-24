import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { closePool, pool } from '../src/db/pool.js';
import { ABOUT_MAX_BYTES, FILE_PIECE_BYTES, isFilePath, isFolderName, piecesOf, topOfAbout } from '../src/anostore/anostore-rules.js';
import { folderIsTaken, insertStoreFile, insertStoreFilePiece, insertStoreTool } from '../src/anostore/anostore.queries.js';
import { randomId } from '../src/util/ids.js';

/**
 * Adds a tool to the anoStore: one folder of files that an approved
 * maker made. It is run by hand, on a masterpod server:
 *
 *   npm run anostore -- look <folder>
 *   npm run anostore -- write <folder>
 *
 * look reads the folder and the database, says what it would write and
 * names every fault. It writes nothing. write does the same and then
 * writes the tool and all its files in one transaction: all of it or
 * nothing. A fault stops the run before anything is written. The folder's
 * name is the tool's place in the anoStore: it stands in the address of
 * each of its files, and a folder whose name a tool already has is
 * refused, because no tool of the anoStore is replaced, updated or
 * deleted. The script reads no file's code: what a tool does is its
 * maker's. Exits 1 on a fault and on an error, 2 on anything but look or
 * write with one folder. There is no route for this.
 */

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICON_PIXELS = 512;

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

/** Reads a tool's folder: { folder, files, bytes, top, about }. `faults` gets a sentence for each thing that is not in the form of a tool of the anoStore. */
async function readFolder(dir, faults) {
  const folder = path.basename(dir);
  if (!isFolderName(folder)) faults.push(`The folder's own name is not 1 to 40 small letters, digits and hyphens, with a letter or a digit first: ${folder}`);
  const files = await filesOf(dir, '', faults);
  for (const file of files) {
    if (file.path.split('/').some((part) => part.startsWith('.'))) faults.push(`A hidden file, take it out: ${file.path}`);
    else if (!isFilePath(file.path)) faults.push(`A name with a capital letter, a space or another sign, or a path of more than 200 characters: ${file.path}`);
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
  return { folder, files, bytes: files.reduce((sum, file) => sum + file.bytes, 0), top, about };
}

function report(found) {
  console.log(`Title: ${found.top.title}`);
  console.log(`One sentence: ${found.top.sentence}`);
  console.log(`Cloud enabled: ${found.top.cloudEnabled ? 'yes' : 'no'}`);
  console.log(`${found.files.length.toLocaleString('en-US')} files, ${found.bytes.toLocaleString('en-US')} bytes`);
  console.log(`Its address in the wallet: /anostore/${found.folder}/index.html`);
}

function sayFaults(faults) {
  for (const fault of faults) console.error(`FAULT: ${fault}`);
  console.error('Nothing was written.');
}

/** The write run: the tool's row, each file's row and its pieces, in one transaction. Answers the exit code. */
async function write(dir, found, faults) {
  const client = await pool.connect();
  // A lost connection is the failure of this run and not the end of the process: the query that was waiting is rejected.
  client.on('error', () => {});
  try {
    await client.query('BEGIN');
    if (isFolderName(found.folder) && (await folderIsTaken(client, found.folder))) faults.push(`A tool of the anoStore already has the folder name ${found.folder}`);
    if (faults.length > 0) {
      await client.query('ROLLBACK');
      sayFaults(faults);
      return 1;
    }
    report(found);
    const storeToolId = randomId();
    await insertStoreTool(client, { storeToolId, folder: found.folder, title: found.top.title, sentence: found.top.sentence, cloudEnabled: found.top.cloudEnabled, about: found.about, files: found.files.length, bytes: found.bytes });
    const piece = Buffer.alloc(FILE_PIECE_BYTES);
    for (const file of found.files) {
      const handle = await open(path.join(dir, file.path), 'r');
      try {
        const fileId = await insertStoreFile(client, storeToolId, file.path, file.bytes, piecesOf(file.bytes));
        let sent = 0;
        for (let number = 0; number < piecesOf(file.bytes); number += 1) {
          const { bytesRead } = await handle.read(piece, 0, FILE_PIECE_BYTES, number * FILE_PIECE_BYTES);
          if (bytesRead === 0) break;
          await insertStoreFilePiece(client, fileId, number, piece.subarray(0, bytesRead));
          sent += bytesRead;
        }
        if (sent !== file.bytes) throw new Error(`${file.path} changed while it was read.`);
      } finally {
        await handle.close();
      }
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

/** The look run: the faults and the report. Writes nothing. Answers the exit code. */
async function look(dir, found, faults) {
  if (isFolderName(found.folder) && (await folderIsTaken(pool, found.folder))) faults.push(`A tool of the anoStore already has the folder name ${found.folder}`);
  if (faults.length > 0) {
    sayFaults(faults);
    return 1;
  }
  report(found);
  console.log('Nothing was written.');
  return 0;
}

const run = process.argv[2];
if ((run !== 'look' && run !== 'write') || process.argv.length !== 4) {
  console.error('usage: npm run anostore -- <look|write> <folder>');
  process.exit(2);
}
const dir = path.resolve(process.argv[3]);

let exitCode = 0;
try {
  console.log(run === 'look' ? 'anostore: look (nothing is written)' : 'anostore: write');
  console.log(`folder: ${dir}`);
  const faults = [];
  const found = await readFolder(dir, faults);
  exitCode = await (run === 'look' ? look : write)(dir, found, faults);
} catch (err) {
  console.error(err.message);
  console.error('Nothing was written.');
  exitCode = 1;
} finally {
  await closePool();
}
process.exit(exitCode);
