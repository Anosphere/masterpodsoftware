import { withTransaction } from '../db/transaction.js';
import { decodeId } from '../util/ids.js';
import { decodeBase64 } from '../util/images.js';
import { ok, refuse } from '../util/result.js';
import { BUSINESS } from './anotools.photos.js';
import { countTyped, deleteTyped, findToolForPress, lockTool, writeTyped } from './anotools.queries.js';

/**
 * Typed words: what stands in the boxes of a form of a tool's page, and
 * which entries of a list are ticked, before the member has pressed a
 * button. The pod's wallet sends them while the member types, so that
 * they are there again after a dead phone, a closed wallet, and on
 * another device.
 *
 * This server cannot read them. The wallet encrypts a form or a list's
 * ticks with a key of its own for that tool, which it works out from
 * the anoPod encryption key and never hands over: it is not the tool's
 * key, which travels with a press. So what arrives here is bytes, and
 * this server writes them over the row of that tool and form, or of
 * that tool and list, in anotool_typed, and hands a tool's rows back
 * with the tool (/get-anotool). Readable in a row are the tool, the
 * pod, whether it is a form or a list, the name, the moment of the
 * write and how many bytes there are.
 *
 * A row is at most 100,000 bytes, and a tool has at most 40 rows. A row
 * is deleted when the wallet sends nothing for its form or list; inside
 * the transaction of a save or of a new document whose button does not
 * keep its form (anotools.save.js, anotools.documents.js), so that old
 * words cannot come back after the work is saved; and with its tool
 * (/delete-anotool). The tool maker deletes a tool's rows too: a draft's
 * when a hand-over changes the draft, and a kept tool's when a change of
 * it is kept (anotools.drafts.js). Typed words have no end date of their
 * own.
 */

/** A row of typed words has at most this many bytes, and a tool at most this many rows. They stand here and are no settings: another number would change what a tool is. */
const TYPED_MAX_BYTES = 100_000;
const ROWS_MAX = 40;

/** The name of a form and of a list of a tool's page, as a save of typed words names one: 1 to 24 small letters, digits or underscores, the first a letter. */
const NAME = /^[a-z][a-z0-9_]{0,23}$/;

/** What a row can be of: the boxes of a form, or the ticks of a list. */
const KINDS = Object.freeze(['form', 'list']);

/**
 * POST /save-anotool-typed (setup). Body { toolId, kind, name, bytes }:
 *
 *   toolId  a tool of the caller's own
 *   kind    `form`, for the boxes of a form, or `list`, for the ticks of
 *           a list
 *   name    the name of that form or list in the tool's page
 *   bytes   what the wallet encrypted, 1 to 100,000 bytes, as base64;
 *           absent or null for a form whose boxes give nothing and for a
 *           list with no tick
 *
 * 200 { kind, name } when it is done: the bytes are written over the
 * row of that tool, kind and name, or, with no bytes, the row is
 * deleted. Deleting a row that is not there is done too. The request
 * carries no tool's key.
 *
 * The refusals, in the order of the checks: 403 not for a business pod;
 * 400 invalid toolId; 400 invalid typed for a kind, a name or bytes that
 * are not in their form, or more than 100,000 bytes; 404 tool not
 * found; 409 too many typed when the tool has its 40 rows and none of
 * that kind and name.
 *
 * A row is written in one transaction, with the tool's row locked: two
 * saves of one tool come one after the other there, so the bound holds
 * for saves that are sent at the same moment, and a save and the delete
 * of its tool come one after the other, so no row is written for a tool
 * that is gone.
 */
export async function saveTyped(anopod, body) {
  if (anopod.business) return refuse(403, BUSINESS);
  const toolId = decodeId(body.toolId);
  if (toolId === null) return refuse(400, 'invalid toolId');
  const { kind, name } = body;
  if (!KINDS.includes(kind) || typeof name !== 'string' || !NAME.test(name)) return refuse(400, 'invalid typed');
  const nothing = body.bytes === undefined || body.bytes === null;
  const bytes = nothing ? null : decodeBase64(body.bytes, TYPED_MAX_BYTES);
  if (!nothing && bytes === null) return refuse(400, 'invalid typed');
  if ((await findToolForPress(anopod.anopodId, toolId)) === null) return refuse(404, 'tool not found');

  if (nothing) {
    await deleteTyped(toolId, kind, name);
    return ok(200, { kind, name });
  }
  return withTransaction(async (client) => {
    if (!(await lockTool(client, toolId))) return refuse(404, 'tool not found');
    const held = await countTyped(toolId, kind, name, client);
    if (held.rows >= ROWS_MAX && !held.named) return refuse(409, 'too many typed');
    await writeTyped(client, { toolId, anopodId: anopod.anopodId, kind, name, bytes });
    return ok(200, { kind, name });
  });
}
