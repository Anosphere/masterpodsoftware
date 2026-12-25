import { findRoom } from '../chat/chat.queries.js';
import { withTransaction } from '../db/transaction.js';
import { findListing } from '../marketplace/listings.queries.js';
import { ESCROW_TRANSFER, askValidators } from '../site-payments/confirm.client.js';
import { decodeId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { closeTrade, disputeCaseExists, findRecordedTrade, takeTrade, tradeIsDone, writeTradePoints } from './anoscore.queries.js';

/**
 * The anoScore: a trust score for every pod. A pod earns points when
 * other members like a post of its site, follow its site, are approved
 * into a public room that it made, or complete a marketplace transaction
 * with it, and for a day of UTC on which it wrote in a public room.
 * Points are added to a pod's anoScore 48 hours after they were earned,
 * at most 30 for one day, and the anoScore gives the pod a level
 * (anoscore.queries.js has the numbers). A pod's level is in the answer
 * to /get-anopod-profile (src/anopods/anopods.service.js), for every pod
 * with a session. The points and the anoScore are handed to nobody: no
 * route answers them, the pod's own included.
 *
 * Four of the five kinds of points are written by the request that
 * writes the thing itself (anoscore.queries.js names the files). This
 * file has the fifth, the marketplace transaction: the escrow and its
 * release happen on the validators, and nothing tells this server of a
 * release but the one route here. The timer that adds the points up is
 * anoscore.timer.js.
 */

const BAD_SHAPE = 'bad request shape';

/** The largest amount a transfer carries: what a BIGINT holds (anossoftware spec 9). */
const MAX_AMOUNT = 2n ** 63n - 1n;

/** An amount on the wire: millionths of an anos as a decimal string, above zero, at most 19 digits. */
const AMOUNT = /^[1-9][0-9]{0,18}$/;

/** A trade is taken for a question to the validators once in this many seconds at the most. */
const CONFIRM_EVERY_SECONDS = 3;

/** Once a trade was taken this many times, it is taken once in CONFIRM_LATER_MINUTES minutes at the most. A released trade is answered at its first or second taking: only a trade whose transfer the validators do not have comes here. */
const CONFIRM_QUICK_ASKS = 20;
const CONFIRM_LATER_MINUTES = 10;

/**
 * POST /confirm-chat-trade (setup). Body { transactionId, accountId,
 * accountIdTo, amount }: the id of a trade's transfer, its sending and
 * its receiving anos account, each 32 bytes, and its amount, millionths
 * of an anos as a decimal string. A wallet sends it when the card of a
 * marketplace chat first reads that the chat's trade is released: it has
 * just read the transfer from a validator and names what it read. Only
 * one of the chat's two traders, the pod that made the chat and the
 * owner of its listing: 404 trade not found for an id that no chat
 * holds (chat_room_trades), 403 not a trader of this chat for anybody
 * else, a guest of the chat among them.
 *
 * 200 { done }. `done` is true when this server is done with the trade,
 * and the wallet asks no more: the trade's points are written, or it
 * earns none. It is false when nothing is settled yet, and the wallet
 * asks again.
 *
 * In this order. A trade that this server is done with is answered from
 * its row of anoscore_trades. A trade earns nothing, and is done at
 * once, with no validator asked, when its row of chat_room_trades is
 * older than the anoScore (anoscore_start), and when a dispute case
 * stands or stood on it (escrow_disputes): the validators write a trade's
 * transfer when its seller releases it and when two attestors decide a
 * dispute for the release, and they say the same of both. In the wallet
 * an attestor gives a verdict only on a case, so a trade that was
 * disputed and then released has a case here.
 *
 * Every other trade is taken for one question to three validators
 * (takeTrade), which a trade is once in CONFIRM_EVERY_SECONDS seconds at
 * the most: a request that does not take it is answered { done: false }
 * with no validator asked. The question is confirm.client.js's: the
 * anos count as released only when all three validators say that an
 * escrow transfer with that id, those two accounts and that amount is
 * written, name the same position, and wrote it after the trade's row
 * of chat_room_trades, which the seller's wallet has this server write
 * before it sends the transfer. Then the points are written, one row for
 * each of the two traders, in one transaction with the mark on the
 * trade's row, and the answer is { done: true }. When all three have
 * the transfer and wrote it before that row, the id is a transfer of
 * before that somebody recorded as a trade afterwards: the trade is
 * done and earns nothing. Anything else, fewer than three answers among
 * it, leaves the trade as it is.
 *
 * The two accounts and the amount go into the question and are written
 * nowhere. Whether they are the two traders' own accounts is not looked
 * at: the points go to the chat's two traders.
 */
export async function confirmChatTrade(anopod, body) {
  if (!isObject(body) || ['transactionId', 'accountId', 'accountIdTo', 'amount'].some((field) => typeof body[field] !== 'string')) {
    return refuse(400, BAD_SHAPE);
  }
  const transactionId = decodeId(body.transactionId);
  if (transactionId === null) return refuse(400, 'invalid transactionId');
  const accountId = decodeId(body.accountId);
  if (accountId === null) return refuse(400, 'invalid accountId');
  const accountIdTo = decodeId(body.accountIdTo);
  if (accountIdTo === null) return refuse(400, 'invalid accountIdTo');
  if (!AMOUNT.test(body.amount) || BigInt(body.amount) > MAX_AMOUNT) return refuse(400, 'invalid amount');

  const trade = await findRecordedTrade(transactionId);
  if (trade === null) return refuse(404, 'trade not found');
  const room = await findRoom(trade.chatRoomId);
  const listing = room === null || room.listingId === null ? null : await findListing(room.listingId);
  if (listing === null) return refuse(404, 'trade not found');
  // The chat's two traders: the pod that made the chat, and the owner of its listing.
  const traders = [room.creatorAnopodId, listing.anopodId];
  const mine = traders.findIndex((id) => id.equals(anopod.anopodId));
  if (mine === -1) return refuse(403, 'not a trader of this chat');
  const other = traders[1 - mine];

  if (await tradeIsDone(transactionId)) return ok(200, { done: true });
  if (trade.beforeStart || (await disputeCaseExists(transactionId))) {
    await closeTrade(transactionId);
    return ok(200, { done: true });
  }
  if (!(await takeTrade(transactionId, CONFIRM_EVERY_SECONDS, CONFIRM_QUICK_ASKS, CONFIRM_LATER_MINUTES))) return ok(200, { done: false });

  const answer = await askValidators(
    { transactionId: toHex(transactionId), accountId: toHex(accountId), accountIdTo: toHex(accountIdTo), amount: body.amount },
    trade.createdAt,
    { type: ESCROW_TRANSFER, name: 'anoscore' },
  );
  if (!answer.asked) return ok(200, { done: false });
  if (answer.written === 'before') {
    await closeTrade(transactionId);
    console.error(`anoscore: THE TRANSFER ${toHex(transactionId)} WAS WRITTEN BEFORE ITS TRADE WAS RECORDED (${trade.createdAt.toISOString()}): ${answer.early}. The trade earns no points`);
    return ok(200, { done: true });
  }
  if (answer.written !== 'all') return ok(200, { done: false });

  const wrote = await withTransaction((client) => writeTradePoints(client, transactionId, anopod.anopodId, other));
  if (wrote) console.log(`anoscore: trade ${toHex(transactionId)} released, its transfer is at position ${answer.position}: the points of its two traders are written`);
  return ok(200, { done: true });
}
