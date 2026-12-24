import { randomBytes } from 'node:crypto';
import { BLOB_PIECE_BYTES, beginBlobEncryption, blobKeyCheck, openBlobPiece } from '../crypto/store-blob.js';
import { env } from '../config/env.js';

/**
 * The data store of an added tool of the anoStore: everything that the
 * tool has saved. Its records are rows of anostore_records while the
 * data store is open, which is while the tool is in use and for
 * ANOSTORE_MINUTES_OPEN minutes after its last use. They are not
 * encrypted there, so that a tool reads and writes only the records that
 * it needs, and searches inside them, as a program works with a
 * database. When the tool has not been used for that long, the timer
 * closes the data store (anostore.timer.js): all records become one
 * blob, encrypted in pieces under a key that only a wallet can work out
 * again (src/crypto/store-blob.js), and the rows are deleted. The last
 * ANOSTORE_BLOBS_KEPT blobs are kept, and the tool's member can have one
 * of them restored. At the next opening the wallet hands the newest
 * blob's key over, and the records are rows again.
 *
 * Every function here takes a client of the database, and the ones that
 * write run inside the caller's transaction. The data store's own row,
 * anostore_data, is locked by every write, by the closing, by the
 * opening and by a restore, so those run one after the other for one
 * tool. A read takes no lock: the caller runs it in a transaction that
 * sees one moment (REPEATABLE READ), together with the look whether the
 * data store is open.
 *
 * The columns name and value have no statistics (db/schema.sql says
 * why), so no statement here lets the planner guess how many rows a list
 * of names meets: byNames() looks each name up by the primary key.
 */

/** The most bytes of one record's value, as JSON. */
export const RECORD_BYTES = 1_000_000;
/** The most bytes of records in one request and in one answer. */
export const REQUEST_BYTES = 10_000_000;
/** The most characters of a record's name. */
export const NAME_LENGTH = 200;
/** The most names in one read of records by their names. */
export const NAMES_AT_ONCE = 1_000;
/** The most records in one answer of find. */
export const FIND_RECORDS = 100;
/** The most comparisons in one find. */
export const COMPARISONS = 20;

/** A request that is refused: `code` is what the tool's page is told, `names` the records of a write that was refused as changed. */
export class Refusal extends Error {
  constructor(code, text, names) {
    super(text);
    this.code = code;
    this.names = names;
  }
}

const bytesOf = (text) => Buffer.byteLength(text, 'utf8');
const unfit = (text) => text.includes('\u0000') || !text.isWellFormed();

export function checkName(name) {
  if (typeof name !== 'string' || name.length < 1 || name.length > NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name) || unfit(name)) {
    throw new Refusal('wrong', `a record's name is a text of 1 to ${NAME_LENGTH} characters with no control character`);
  }
}

/** The JSON text of a value, as the database takes it, or a Refusal for a text that it cannot hold. */
function textOf(value) {
  let odd = false;
  const text = JSON.stringify(value, (key, inner) => {
    if (unfit(key) || (typeof inner === 'string' && unfit(inner))) odd = true;
    return inner;
  });
  if (typeof text !== 'string') throw new Refusal('wrong', 'JSON cannot say this value');
  if (odd) throw new Refusal('wrong', 'a text holds the character U+0000 or half of a surrogate pair');
  return text;
}

// --- the data store's own row -------------------------------------------------

/**
 * The rows of a list of names, each looked up by the primary key. The
 * column name has no statistics, so the planner takes a name for one of
 * few and, asked with `name = ANY(...)` or with a plain join, reads every
 * row of the tool to pick the names out: 90 ms for 100 names of a tool
 * with 275,000 records, where this form takes half a millisecond. `$1`
 * is the tool and `$2` the names, a text[]; `columns` are the columns of
 * anostore_records that the statement around it reads from `r`.
 */
const byNames = (columns) => `UNNEST($2::text[]) AS n(name) CROSS JOIN LATERAL (SELECT ${columns} FROM anostore_records WHERE tool_id = $1 AND name = n.name LIMIT 1) r`;

export async function lockData(client, toolId) {
  await client.query('INSERT INTO anostore_data (tool_id, open) VALUES ($1, TRUE) ON CONFLICT (tool_id) DO NOTHING', [toolId]);
  const { rows } = await client.query('SELECT open, bytes, change_number, written, restores, used_at FROM anostore_data WHERE tool_id = $1 FOR UPDATE', [toolId]);
  return { open: rows[0].open, bytes: Number(rows[0].bytes), change: Number(rows[0].change_number), written: rows[0].written, restores: rows[0].restores, usedAt: rows[0].used_at };
}

// --- writing --------------------------------------------------------------------

/**
 * One write, inside the caller's transaction: `set` is a list of
 * [name, value], `remove` a list of names, `expect` a list of
 * [name, change number] or undefined. All of it or nothing. `data` is the
 * data store's row as lockData() gave it in this transaction: the data
 * store is open. Returns { changes, bytes, change }: each change
 * [name, change number], 0 for a removed record, and the data store's
 * bytes and its change number after the write. Throws a Refusal for a
 * write that is not taken.
 */
export async function write(client, toolId, by, { set = [], remove = [], expect }, limitBytes, data) {
  if (!Array.isArray(set) || !Array.isArray(remove) || (expect !== undefined && !Array.isArray(expect))) throw new Refusal('wrong', 'a write is a list of records and a list of names');
  const names = [];
  const texts = [];
  const sizes = [];
  let carried = 0;
  const seenNames = new Set();
  for (const pair of set) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Refusal('wrong', 'a record is a name and a value');
    checkName(pair[0]);
    if (seenNames.has(pair[0])) throw new Refusal('wrong', 'a name stands twice in one write');
    seenNames.add(pair[0]);
    const text = textOf(pair[1]);
    const size = bytesOf(text);
    if (size > RECORD_BYTES) throw new Refusal('too-large', `the record ${pair[0]} holds more than ${RECORD_BYTES} bytes as JSON`);
    carried += bytesOf(pair[0]) + size;
    names.push(pair[0]);
    texts.push(text);
    sizes.push(bytesOf(pair[0]) + size);
  }
  if (carried > REQUEST_BYTES) throw new Refusal('too-large', `one request carries at most ${REQUEST_BYTES} bytes of records`);
  const gone = [];
  for (const name of remove) {
    checkName(name);
    if (!seenNames.has(name) && !gone.includes(name)) gone.push(name);
  }
  const touched = [...names, ...gone];
  const before = new Map();
  if (touched.length > 0) {
    const { rows } = await client.query(`SELECT r.name, r.bytes, r.change_number FROM ${byNames('name, bytes, change_number')}`, [toolId, touched]);
    for (const row of rows) before.set(row.name, { bytes: row.bytes, change: Number(row.change_number) });
  }
  if (expect !== undefined) {
    if (!expect.every((pair) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string')) throw new Refusal('wrong', 'expect is a list of names with their change numbers');
    const changed = expect.filter(([name, change]) => (before.get(name)?.change ?? 0) !== change).map(([name]) => name);
    if (changed.length > 0) throw new Refusal('changed', `not written, because ${changed.join(', ')} is no longer as this page last saw it`, changed);
  }
  let after = data.bytes;
  names.forEach((name, i) => {
    after += sizes[i] - (before.get(name)?.bytes ?? 0);
  });
  for (const name of gone) after -= before.get(name)?.bytes ?? 0;
  if (after > data.bytes && after > limitBytes) throw new Refusal('full', 'the data store is full');
  let change = data.change;
  const numbers = names.map(() => (change += 1));
  if (names.length > 0) {
    await client.query(
      `INSERT INTO anostore_records (tool_id, name, value, bytes, change_number, changed_by)
       SELECT $1, n, v::jsonb, b, c, $6 FROM UNNEST($2::text[], $3::text[], $4::int[], $5::bigint[]) AS t(n, v, b, c)
       ON CONFLICT (tool_id, name) DO UPDATE SET value = EXCLUDED.value, bytes = EXCLUDED.bytes, change_number = EXCLUDED.change_number, changed_by = EXCLUDED.changed_by, changed_at = now()`,
      [toolId, names, texts, sizes, numbers, by],
    );
    await client.query('DELETE FROM anostore_removed WHERE ctid = ANY(ARRAY(SELECT r.ctid FROM UNNEST($2::text[]) AS n(name) CROSS JOIN LATERAL (SELECT ctid FROM anostore_removed WHERE tool_id = $1 AND name = n.name LIMIT 1) r))', [toolId, names]);
  }
  const changes = names.map((name, i) => [name, numbers[i]]);
  const really = gone.filter((name) => before.has(name));
  if (really.length > 0) {
    const removedNumbers = really.map(() => (change += 1));
    await client.query(`DELETE FROM anostore_records WHERE ctid = ANY(ARRAY(SELECT r.ctid FROM ${byNames('ctid')}))`, [toolId, really]);
    await client.query(
      `INSERT INTO anostore_removed (tool_id, name, change_number, changed_by)
       SELECT $1, n, c, $4 FROM UNNEST($2::text[], $3::bigint[]) AS t(n, c)
       ON CONFLICT (tool_id, name) DO UPDATE SET change_number = EXCLUDED.change_number, changed_by = EXCLUDED.changed_by`,
      [toolId, really, removedNumbers, by],
    );
  }
  for (const name of gone) changes.push([name, 0]);
  await client.query('UPDATE anostore_data SET bytes = $2, change_number = $3, written = TRUE, used_at = now() WHERE tool_id = $1', [toolId, after, change]);
  return { changes, bytes: after, change };
}

// --- reading --------------------------------------------------------------------

/** The records of `names` that are there, as [name, value text, change number], refused when they are more than one answer carries. */
export async function get(client, toolId, names) {
  if (!Array.isArray(names) || names.length > NAMES_AT_ONCE) throw new Refusal('wrong', `at most ${NAMES_AT_ONCE} names at once`);
  names.forEach(checkName);
  const sized = await client.query(`SELECT COALESCE(SUM(r.bytes), 0) AS bytes FROM ${byNames('bytes')}`, [toolId, names]);
  if (Number(sized.rows[0].bytes) > REQUEST_BYTES) throw new Refusal('too-large', `one answer carries at most ${REQUEST_BYTES} bytes of records: ask for fewer at a time`);
  const { rows } = await client.query(`SELECT r.name, r.value::text AS value, r.change_number FROM ${byNames('name, value, change_number')}`, [toolId, names]);
  return rows.map((row) => [row.name, row.value, Number(row.change_number)]);
}

/** The exclusive upper end of the names that begin with `prefix`, in the order of their bytes; null when there is none. */
function endOf(prefix) {
  const points = [...prefix];
  while (points.length > 0) {
    const last = points.pop().codePointAt(0);
    if (last < 0x10ffff) return points.join('') + String.fromCodePoint(last === 0xd7ff ? 0xe000 : last + 1);
  }
  return null;
}

function named(prefix, params) {
  if (prefix === '') return '';
  params.push(prefix);
  let sql = ` AND name >= $${params.length}`;
  const end = endOf(prefix);
  if (end !== null) {
    params.push(end);
    sql += ` AND name < $${params.length}`;
  }
  return sql;
}

export async function list(client, toolId, prefix) {
  if (typeof prefix !== 'string' || prefix.length > NAME_LENGTH) throw new Refusal('wrong', 'prefix is the beginning of a name');
  const params = [toolId];
  const where = named(prefix, params);
  const sized = await client.query(`SELECT COALESCE(SUM(octet_length(name)), 0) AS bytes FROM anostore_records WHERE tool_id = $1${where}`, params);
  if (Number(sized.rows[0].bytes) > REQUEST_BYTES) throw new Refusal('too-large', 'too many names for one answer: ask with a longer prefix');
  const { rows } = await client.query(`SELECT name FROM anostore_records WHERE tool_id = $1${where} ORDER BY name`, params);
  return rows.map((row) => row.name);
}

/** Every record in the order of the names from `after` on, as many as one answer carries: { records, next }. */
export async function loadPage(client, toolId, after) {
  if (after !== undefined) checkName(after);
  const { rows } = await client.query(
    `SELECT name, value::text AS value, change_number FROM (
       SELECT name, value, change_number, SUM(bytes) OVER (ORDER BY name) AS run, ROW_NUMBER() OVER (ORDER BY name) AS place
       FROM (SELECT name, value, change_number, bytes FROM anostore_records WHERE tool_id = $1 AND ($2::text IS NULL OR name > $2) ORDER BY name LIMIT 20000) page
     ) t WHERE run <= $3 OR place = 1 ORDER BY name`,
    [toolId, after ?? null, REQUEST_BYTES],
  );
  const records = rows.map((row) => [row.name, row.value, Number(row.change_number)]);
  if (records.length === 0) return { records };
  const more = await client.query('SELECT 1 FROM anostore_records WHERE tool_id = $1 AND name > $2 LIMIT 1', [toolId, records[records.length - 1][0]]);
  return more.rows.length > 0 ? { records, next: records[records.length - 1][0] } : { records };
}

// --- find and count -----------------------------------------------------------

const kindOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'list' : typeof value);
const plain = (value) => ['string', 'number', 'boolean', 'null'].includes(kindOf(value));

function pathOf(field) {
  if (typeof field !== 'string' || field.length < 1 || field.length > NAME_LENGTH || unfit(field)) throw new Refusal('wrong', 'a field is a text, such as "minutes" or "author.name"');
  // A strict path of PostgreSQL's own language for paths in JSON: through objects alone, and nothing when a part is not there.
  return `strict $${field.split('.').map((part) => `.${JSON.stringify(part)}`).join('')}`;
}

/** Checks a query of find() or count(). */
export function queryOf(query, finding) {
  if (query === null || typeof query !== 'object' || Array.isArray(query)) throw new Refusal('wrong', 'the query is an object');
  const allowed = finding ? ['prefix', 'where', 'sort', 'limit', 'after'] : ['prefix', 'where'];
  for (const key of Object.keys(query)) {
    if (!allowed.includes(key)) throw new Refusal('wrong', `the query has no part ${key}`);
  }
  const prefix = query.prefix ?? '';
  if (typeof prefix !== 'string' || prefix.length > NAME_LENGTH || unfit(prefix)) throw new Refusal('wrong', 'prefix is the beginning of a name');
  const where = query.where ?? [];
  if (!Array.isArray(where) || where.length > COMPARISONS) throw new Refusal('wrong', `where is a list of at most ${COMPARISONS} comparisons`);
  const comparisons = where.map((comparison) => {
    if (!Array.isArray(comparison) || comparison.length !== 3) throw new Refusal('wrong', 'a comparison is a field, a sign and a value, such as ["minutes", "<=", 30]');
    const [field, sign, value] = comparison;
    if (['==', '!='].includes(sign)) {
      if (!plain(value)) throw new Refusal('wrong', `${sign} takes a text, a number, true, false or null`);
    } else if (['<', '<=', '>', '>='].includes(sign)) {
      if (typeof value !== 'string' && typeof value !== 'number') throw new Refusal('wrong', `${sign} takes a text or a number`);
    } else if (sign === 'in') {
      if (!Array.isArray(value) || value.length > 100 || !value.every(plain)) throw new Refusal('wrong', 'in takes a list of at most 100 texts, numbers, true, false or null');
    } else {
      throw new Refusal('wrong', 'the signs are ==, !=, <, <=, >, >= and in');
    }
    if (typeof value === 'string' && unfit(value)) throw new Refusal('wrong', 'a text holds the character U+0000 or half of a surrogate pair');
    return { path: pathOf(field), sign, value };
  });
  let sort = null;
  if (query.sort !== undefined) {
    if (!Array.isArray(query.sort) || query.sort.length !== 2 || !['asc', 'desc'].includes(query.sort[1])) throw new Refusal('wrong', 'sort is a field and "asc" or "desc", such as ["minutes", "asc"]');
    sort = { path: pathOf(query.sort[0]), down: query.sort[1] === 'desc' };
  }
  const limit = query.limit ?? FIND_RECORDS;
  if (!Number.isInteger(limit) || limit < 1 || limit > FIND_RECORDS) throw new Refusal('wrong', `limit is a whole number from 1 to ${FIND_RECORDS}`);
  if (query.after !== undefined) checkName(query.after);
  return { prefix, comparisons, sort, limit, after: query.after };
}

const FIELD = (place) => `jsonb_path_query_first(value, $${place}::jsonpath, silent => true)`;

/** The SQL of one comparison on the field `f`, a jsonb or NULL. */
function comparisonSql(f, { sign, value }, params) {
  if (sign === '==' || sign === '!=') {
    params.push(JSON.stringify(value));
    return sign === '==' ? `${f} = $${params.length}::jsonb` : `(${f} IS NOT NULL AND ${f} <> $${params.length}::jsonb)`;
  }
  if (sign === 'in') {
    params.push(value.map((one) => JSON.stringify(one)));
    return `${f} = ANY($${params.length}::jsonb[])`;
  }
  if (typeof value === 'number') {
    params.push(String(value));
    return `(jsonb_typeof(${f}) = 'number' AND (${f} #>> '{}')::numeric ${sign} $${params.length}::numeric)`;
  }
  params.push(value);
  return `(jsonb_typeof(${f}) = 'string' AND (${f} #>> '{}') COLLATE anotool_text ${sign} $${params.length})`;
}

/**
 * find() and count(), in the database. With finding: { records: [[name,
 * value text, change number]] }, in the asked order, at most `limit`;
 * without: { count }.
 */
export async function find(client, toolId, query, finding) {
  const { prefix, comparisons, sort, limit, after } = queryOf(query, finding);
  const params = [toolId];
  const range = named(prefix, params);
  const fields = new Map();
  const fieldOf = (path) => {
    if (!fields.has(path)) {
      params.push(path);
      fields.set(path, { name: `f${fields.size}`, sql: FIELD(params.length) });
    }
    return fields.get(path).name;
  };
  const conditions = comparisons.map((comparison) => comparisonSql(fieldOf(comparison.path), comparison, params));
  const sorted = sort === null ? null : fieldOf(sort.path);
  const columns = [...fields.values()].map((field) => `, ${field.sql} AS ${field.name}`).join('');
  const inner = `SELECT name, bytes${columns} FROM anostore_records WHERE tool_id = $1${range}`;
  const rank = sorted === null ? null : `CASE jsonb_typeof(${sorted}) WHEN 'number' THEN 0 WHEN 'string' THEN 1 ELSE 2 END`;
  const num = sorted === null ? null : `CASE WHEN jsonb_typeof(${sorted}) = 'number' THEN (${sorted} #>> '{}')::numeric END`;
  const txt = sorted === null ? null : `CASE WHEN jsonb_typeof(${sorted}) = 'string' THEN ${sorted} #>> '{}' END`;
  if (!finding) {
    const { rows } = await client.query(`SELECT count(*) AS count FROM (${inner}) r${conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''}`, params);
    return { count: Number(rows[0].count) };
  }
  // Where the answer begins: after the record that `after` names, in the asked order.
  if (after !== undefined) {
    const place = [toolId, after];
    let from;
    if (sort === null) {
      from = await client.query('SELECT 1 FROM anostore_records WHERE tool_id = $1 AND name = $2', place);
    } else {
      place.push(sort.path);
      const f = FIELD(3);
      from = await client.query(
        `SELECT CASE jsonb_typeof(f) WHEN 'number' THEN 0 WHEN 'string' THEN 1 ELSE 2 END AS rank, CASE WHEN jsonb_typeof(f) = 'number' THEN (f #>> '{}') END AS num, CASE WHEN jsonb_typeof(f) = 'string' THEN f #>> '{}' END AS txt
         FROM (SELECT ${f} AS f FROM anostore_records WHERE tool_id = $1 AND name = $2) r`,
        place,
      );
    }
    if (from.rows.length === 0) throw new Refusal('gone', `the record ${after}, which "after" names, is no longer there: start from the beginning`);
    params.push(after);
    const name = `$${params.length}`;
    if (sort === null) {
      conditions.push(`name > ${name}`);
    } else {
      const { rank: fromRank, num: fromNum, txt: fromTxt } = from.rows[0];
      const beyond = sort.down ? '<' : '>';
      if (fromRank === 2) {
        conditions.push(`(${rank} = 2 AND name > ${name})`);
      } else if (fromRank === 0) {
        params.push(fromNum);
        const value = `$${params.length}::numeric`;
        conditions.push(`(${rank} = 2${sort.down ? '' : ` OR ${rank} = 1`} OR (${rank} = 0 AND (${num} ${beyond} ${value} OR (${num} = ${value} AND name > ${name}))))`);
      } else {
        params.push(fromTxt);
        const value = `$${params.length}`;
        conditions.push(`(${rank} = 2${sort.down ? ` OR ${rank} = 0` : ''} OR (${rank} = 1 AND ((${txt}) COLLATE anotool_text ${beyond} ${value} OR ((${txt}) COLLATE anotool_text = ${value} AND name > ${name}))))`);
      }
    }
  }
  const way = sort !== null && sort.down ? 'DESC' : 'ASC';
  const order = sort === null ? 'name' : `(${rank} = 2), ${rank} ${way}, ${num} ${way}, (${txt}) COLLATE anotool_text ${way}, name`;
  params.push(limit);
  const found = await client.query(
    `SELECT name, bytes FROM (${inner}) r${conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''} ORDER BY ${order} LIMIT $${params.length}`,
    params,
  );
  const names = found.rows.map((row) => row.name);
  if (found.rows.reduce((sum, row) => sum + row.bytes, 0) > REQUEST_BYTES) throw new Refusal('too-large', `one answer carries at most ${REQUEST_BYTES} bytes of records: ask for fewer at a time`);
  if (names.length === 0) return { records: [] };
  const { rows } = await client.query(`SELECT r.name, r.value::text AS value, r.change_number FROM ${byNames('name, value, change_number')}`, [toolId, names]);
  const byName = new Map(rows.map((row) => [row.name, row]));
  return { records: names.filter((name) => byName.has(name)).map((name) => [name, byName.get(name).value, Number(byName.get(name).change_number)]) };
}

/** The names of the records that somebody other than `me` has written or removed since the change number `since`. */
export async function changes(client, toolId, since, me) {
  const { rows } = await client.query(
    `SELECT name FROM anostore_records WHERE tool_id = $1 AND change_number > $2 AND changed_by <> $3
     UNION SELECT name FROM anostore_removed WHERE tool_id = $1 AND change_number > $2 AND changed_by <> $3`,
    [toolId, since, me],
  );
  return rows.map((row) => row.name);
}

// --- the blobs ------------------------------------------------------------------

/** One record as it lies in a blob: the lengths of its name and of its value's text, its bytes, its change number, who changed it and when, then the name and the text. */
function packed(row) {
  const name = Buffer.from(row.name, 'utf8');
  const value = Buffer.from(row.value, 'utf8');
  const head = Buffer.alloc(4 + 4 + 4 + 8 + 32 + 8);
  head.writeUInt32BE(name.length, 0);
  head.writeUInt32BE(value.length, 4);
  head.writeUInt32BE(row.bytes, 8);
  head.writeBigUInt64BE(BigInt(row.change_number), 12);
  row.changed_by.copy(head, 20);
  head.writeBigInt64BE(BigInt(row.changed_at.getTime()), 52);
  return [head, name, value];
}

const PACKED_HEAD = 60;

/**
 * Closes a data store, inside the caller's transaction: its records
 * become one blob, when something was written since the newest one, the
 * rows are deleted, and the oldest blob goes when the tool then has more
 * than ANOSTORE_BLOBS_KEPT. `recipient` is the public key that the blob's key is
 * made to. `spared` is the id of a blob that stays whatever its age, or
 * undefined: a restore names the blob that it is about to put back, which
 * can be the oldest one. Returns what it did.
 */
export async function close(client, toolId, recipient, held, spared) {
  const data = held ?? (await lockData(client, toolId));
  if (!data.open) return { closed: false };
  let made = null;
  if (data.written) {
    const blobId = randomBytes(32);
    const blob = beginBlobEncryption(recipient, blobId);
    let waiting = [];
    let held = 0;
    let number = 0;
    let records = 0;
    let bytes = 0;
    const put = async (last) => {
      while (held >= BLOB_PIECE_BYTES || (last && held > 0)) {
        const all = Buffer.concat(waiting);
        const piece = all.subarray(0, BLOB_PIECE_BYTES);
        waiting = all.length > BLOB_PIECE_BYTES ? [all.subarray(BLOB_PIECE_BYTES)] : [];
        held = all.length - piece.length;
        await client.query('INSERT INTO anostore_blob_pieces (blob_id, number, piece) VALUES ($1, $2, $3)', [blobId, number, blob.seal(number, piece)]);
        number += 1;
        bytes += piece.length;
      }
    };
    let after = null;
    for (;;) {
      // As many records as about 8 MB, in the order of their names, from the last one on.
      const { rows } = await client.query(
        `SELECT name, value::text AS value, bytes, change_number, changed_by, changed_at FROM (
           SELECT name, value, bytes, change_number, changed_by, changed_at, SUM(bytes) OVER (ORDER BY name) AS run, ROW_NUMBER() OVER (ORDER BY name) AS place
           FROM (SELECT * FROM anostore_records WHERE tool_id = $1 AND ($2::text IS NULL OR name > $2) ORDER BY name LIMIT 5000) page
         ) t WHERE run <= 8000000 OR place = 1 ORDER BY name`,
        [toolId, after],
      );
      if (rows.length === 0) break;
      for (const row of rows) {
        for (const part of packed(row)) {
          waiting.push(part);
          held += part.length;
        }
        records += 1;
      }
      after = rows[rows.length - 1].name;
      await put(false);
    }
    await put(true);
    await client.query('INSERT INTO anostore_blobs (blob_id, tool_id, head, key_check, records, bytes, pieces) VALUES ($1, $2, $3, $4, $5, $6, $7)', [blobId, toolId, blob.head, blob.check, records, bytes, number]);
    blob.end();
    made = { blobId, records, bytes, pieces: number };
    // The newest ANOSTORE_BLOBS_KEPT stay. One that is older goes, but for the one that a restore spares: the tool then holds one more until its next closing.
    const old = await client.query(
      `SELECT blob_id FROM (SELECT blob_id FROM anostore_blobs WHERE tool_id = $1 ORDER BY made_at DESC, blob_id OFFSET $2) older
        WHERE $3::bytea IS NULL OR blob_id <> $3`,
      [toolId, env.anostore.blobsKept, spared ?? null],
    );
    for (const row of old.rows) {
      await client.query('DELETE FROM anostore_blob_pieces WHERE blob_id = $1', [row.blob_id]);
      await client.query('DELETE FROM anostore_blobs WHERE blob_id = $1', [row.blob_id]);
    }
  }
  await client.query('DELETE FROM anostore_records WHERE tool_id = $1', [toolId]);
  await client.query('DELETE FROM anostore_removed WHERE tool_id = $1', [toolId]);
  // A tool that has no blob has saved nothing: its data store's row goes, and the tool is as at its very first opening.
  const { rows } = await client.query('SELECT 1 FROM anostore_blobs WHERE tool_id = $1 LIMIT 1', [toolId]);
  if (rows.length === 0) await client.query('DELETE FROM anostore_data WHERE tool_id = $1', [toolId]);
  else await client.query('UPDATE anostore_data SET open = FALSE, written = FALSE WHERE tool_id = $1', [toolId]);
  return { closed: true, made };
}

/** Puts the records of the blob `blobId` into the table, with the key `key`, inside the caller's transaction: { records, bytes }, or null when the tool has no such blob. The rows of before have to be gone. Throws a Refusal for a key that is not the blob's. */
async function unpack(client, toolId, blobId, key) {
  const { rows: [blob] } = await client.query('SELECT key_check, pieces FROM anostore_blobs WHERE blob_id = $1 AND tool_id = $2', [blobId, toolId]);
  if (!blob) return null;
  if (!blobKeyCheck(key, blobId).equals(blob.key_check)) throw new Refusal('wrong', 'the key is not this blob\'s');
  let rest = Buffer.alloc(0);
  let batch = { names: [], values: [], bytes: [], changes: [], by: [], at: [], held: 0 };
  let records = 0;
  let total = 0;
  const flush = async () => {
    if (batch.names.length === 0) return;
    await client.query(
      `INSERT INTO anostore_records (tool_id, name, value, bytes, change_number, changed_by, changed_at)
       SELECT $1, n, v::jsonb, b, c, decode(w, 'hex'), to_timestamp(a / 1000.0)
       FROM UNNEST($2::text[], $3::text[], $4::int[], $5::bigint[], $6::text[], $7::bigint[]) AS t(n, v, b, c, w, a)`,
      [toolId, batch.names, batch.values, batch.bytes, batch.changes, batch.by, batch.at],
    );
    batch = { names: [], values: [], bytes: [], changes: [], by: [], at: [], held: 0 };
  };
  for (let number = 0; number < blob.pieces; number += 1) {
    const { rows } = await client.query('SELECT piece FROM anostore_blob_pieces WHERE blob_id = $1 AND number = $2', [blobId, number]);
    const plainPiece = rows.length === 1 ? openBlobPiece(rows[0].piece, key, blobId, number) : null;
    if (plainPiece === null) throw new Refusal('wrong', 'a piece of the blob does not decrypt');
    rest = rest.length === 0 ? plainPiece : Buffer.concat([rest, plainPiece]);
    let at = 0;
    while (rest.length - at >= PACKED_HEAD) {
      const nameLength = rest.readUInt32BE(at);
      const valueLength = rest.readUInt32BE(at + 4);
      const whole = PACKED_HEAD + nameLength + valueLength;
      if (rest.length - at < whole) break;
      batch.names.push(rest.toString('utf8', at + PACKED_HEAD, at + PACKED_HEAD + nameLength));
      batch.values.push(rest.toString('utf8', at + PACKED_HEAD + nameLength, at + whole));
      const size = rest.readUInt32BE(at + 8);
      batch.bytes.push(size);
      batch.changes.push(rest.readBigUInt64BE(at + 12).toString());
      batch.by.push(rest.toString('hex', at + 20, at + 52));
      batch.at.push(rest.readBigInt64BE(at + 52).toString());
      batch.held += whole;
      records += 1;
      total += size;
      at += whole;
      if (batch.held >= 4_000_000 || batch.names.length >= 2000) await flush();
    }
    rest = rest.subarray(at);
  }
  await flush();
  if (rest.length !== 0) throw new Refusal('wrong', 'the blob does not end with a whole record');
  return { records, bytes: total };
}

/** Opens a closed data store from the blob `blobId`, inside the caller's transaction, which holds the data store's row: { records, bytes }, or null when the tool has no such blob. Throws a Refusal for a key that is not the blob's. */
export async function open(client, toolId, blobId, key) {
  const put = await unpack(client, toolId, blobId, key);
  if (put === null) return null;
  await client.query('UPDATE anostore_data SET open = TRUE, bytes = $2, used_at = now() WHERE tool_id = $1', [toolId, put.bytes]);
  return put;
}

/** The tool's blobs, the newest first. */
export async function blobsOf(client, toolId) {
  const { rows } = await client.query('SELECT blob_id, made_at, head, records, bytes, pieces FROM anostore_blobs WHERE tool_id = $1 ORDER BY made_at DESC, blob_id', [toolId]);
  return rows;
}

/**
 * Restores an earlier blob, inside the caller's transaction: the open
 * records become a blob first, when something was written since the
 * newest one; then the chosen blob's records take their place. The
 * chosen blob is spared when that new blob makes the tool hold more than
 * ANOSTORE_BLOBS_KEPT: it can be the oldest, and it is still to be read.
 */
export async function restore(client, toolId, blobId, key, recipient, data) {
  const { rows } = await client.query('SELECT 1 FROM anostore_blobs WHERE blob_id = $1 AND tool_id = $2', [blobId, toolId]);
  if (rows.length === 0) return null;
  if (data.open) await close(client, toolId, recipient, data, blobId);
  const put = await unpack(client, toolId, blobId, key);
  if (put === null) return null;
  await client.query('UPDATE anostore_data SET open = TRUE, bytes = $2, written = TRUE, restores = restores + 1, change_number = change_number + 1, used_at = now() WHERE tool_id = $1', [toolId, put.bytes]);
  return put;
}
