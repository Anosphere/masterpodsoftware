import { env } from '../config/env.js';
import { refuse } from '../util/result.js';
import { addDaysAndRead, takeOff } from './cost-limits.queries.js';

/**
 * The two limits by cost: how much an anoPod can have a company's AI
 * model do, counted as what the company charges for it.
 *
 *   the tools limit   every message in the tool maker counts toward it
 *   the total limit   everything counts toward it: a message in the tool
 *                     maker; a message to Joy in her own chat, with its
 *                     web searches and its picture; a question that a
 *                     button of an anoTool asks a model, a new layout
 *                     among them; and a sentence that a member writes
 *                     for an edit of anoCut
 *
 * Each limit gets an amount added on every day of UTC and holds an
 * amount at the most (src/config/env.js, readCostLimits): what a pod
 * does not use on one day stays for the next, up to the most. A pod's
 * row of the table cost_limits holds what it has left of each. A pod
 * with no row has the most of both, and gets its row with its first
 * request.
 *
 * Right before a request goes to a company, the three routes that ask a
 * model, /ask-joy, /ask-tool-maker and /press-anotool-button, ask here
 * whether the pod has something left (costLimitRefusal). A pod with nothing
 * left of a limit is refused with the status 429, a reason that names
 * the limit, and `nextAt`, the moment at which the day of UTC ends,
 * when the next day's amount is added. When the answer has ended, what
 * it cost is worked out from what the company counted for it, at the
 * prices of the settings, and taken off the pod's row (takeCostOff).
 *
 * A fourth route asks here and asks no model itself: /start-anocut-edit,
 * before it takes an edit with a sentence. The timer of anoCut sends the
 * sentence to Google later, when the editing server has read the videos,
 * and takes the cost of each of its requests off when Google has
 * answered it (src/anocut/anocut.ask.js).
 *
 * A request's cost is known only when its answer has ended. So a pod
 * that has anything left, however little, has its next request
 * answered, and so has every request of the pod that arrives while
 * that one is under way. Each can bring the amount below 0, by its own
 * cost. The days' amounts are then added to the amount below 0.
 *
 * A request that is stopped before the company has named its count
 * costs the pod nothing: a company names its count in an answer's last
 * event. That is a request whose wallet goes away during the answer
 * (/ask-joy and /press-anotool-button stop the request then), and a
 * request that a member's stop ends in the tool maker. A company can
 * still charge for what the model wrote until then, and nothing bounds
 * how often a pod does it.
 *
 * The amounts are plain numbers, in the clear. Nothing of a message or
 * of an answer is kept with them, and nobody is handed them: a pod
 * learns of a limit only when it is refused at it.
 */

/** The reasons of the two refusals. */
export const TOOLS_LIMIT_REACHED = 'tools limit reached';
export const TOTAL_LIMIT_REACHED = 'total limit reached';

/**
 * Looks whether the pod can have a model asked, right before a request
 * goes to a company: adds the days' amounts to the pod's row and reads
 * it. `tools` is true for a message in the tool maker, which counts
 * toward both limits. `db` is the pool, or the client of the caller's
 * transaction.
 *
 * Returns null for a pod that has something left of every limit that the
 * request counts toward, or the refusal: { ok: false, status: 429,
 * reason, nextAt }. The total limit is looked at first: a pod that has
 * nothing left of it can ask no model at all, and is told that.
 */
export async function costLimitRefusal(anopodId, { tools = false, db } = {}) {
  const left = await addDaysAndRead(anopodId, env.costLimits, db);
  if (!left.total) return { ...refuse(429, TOTAL_LIMIT_REACHED), nextAt: left.dayEnds.toISOString() };
  if (tools && !left.tools) return { ...refuse(429, TOOLS_LIMIT_REACHED), nextAt: left.dayEnds.toISOString() };
  return null;
}

/**
 * What a model's tokens cost, in millionths of a US dollar, rounded to
 * the nearest whole one. `prices` is the model's four prices, each in
 * millionths of a dollar for a million tokens, and `tokens` is
 * { input, output, cacheRead, cacheWrite }: the tokens in at the full
 * price, the tokens out, the tokens read from the company's cache and
 * the tokens written to it. A count that is not there is 0.
 */
function costOfTokens(prices, { input = 0, output = 0, cacheRead = 0, cacheWrite = 0 }) {
  const sum = input * prices.input + output * prices.output + cacheRead * prices.cacheRead + cacheWrite * prices.cacheWrite + 500_000;
  return (sum - (sum % 1_000_000)) / 1_000_000;
}

/**
 * What one message to Joy in her own chat cost, in millionths of a US
 * dollar. `tokens` is what the handler of /ask-joy holds when the
 * answer has ended: { input, output, cacheRead, cacheWrite, searches,
 * pictures }. The tokens and a web search are priced at the company
 * that answers as Joy (JOY_PROVIDER). A picture is OpenAI's, whoever
 * answers.
 */
export function costOfJoyMessage(tokens) {
  const { prices } = env.costLimits;
  const anthropic = env.joy.provider === 'anthropic';
  return costOfTokens(anthropic ? prices.joy : prices.joyOpenai, tokens) + tokens.searches * (anthropic ? prices.anthropicSearch : prices.openaiSearch) + tokens.pictures * prices.picture;
}

/** What one message in the tool maker cost, in millionths of a US dollar. `tokens` is { input, output, cacheRead, cacheWrite }, as OpenAI counted them for the message's requests. */
export function costOfMakerMessage(tokens) {
  return costOfTokens(env.costLimits.prices.maker, tokens);
}

/**
 * What one question of an anoTool to a model cost, in millionths of a US
 * dollar. `model` is 'small' or 'large', and `tokens` is what the
 * question holds when its answer has ended (askModel in
 * src/anotools/anotools.models.js): for the small model the tokens in
 * and out; for the large model { input, cached, written, output,
 * searches }, where `input` is OpenAI's count of the tokens in without
 * the ones read from its cache, the written ones among them.
 */
export function costOfQuestion(model, tokens) {
  const { prices } = env.costLimits;
  if (model === 'small') return costOfTokens(prices.small, { input: tokens.input, output: tokens.output });
  return costOfTokens(prices.large, { input: tokens.input - tokens.written, output: tokens.output, cacheRead: tokens.cached, cacheWrite: tokens.written }) + tokens.searches * prices.openaiSearch;
}

/**
 * What one request to Google for an edit of anoCut cost, in millionths
 * of a US dollar. `tier` is the tier that Google's answer names: the
 * prices of the Flex tier for `flex`, and those of the standard tier
 * for every other word, so that an answer which names no tier is not
 * counted at the lower prices. `tokens` is { input, output }: Google's
 * count of the tokens in, and of the tokens out with the tokens that
 * the model thought, which Google charges as tokens out.
 */
export function costOfSentenceRequest(tier, tokens) {
  const prices = env.costLimits.prices.anocut[tier === 'flex' ? 'flex' : 'standard'];
  return costOfTokens({ input: prices.input, output: prices.output, cacheRead: 0, cacheWrite: 0 }, { input: tokens.input, output: tokens.output });
}

/**
 * Takes what a request cost off what the pod has left: off the total
 * limit, and with `tools` off the tools limit too. `cost` is in
 * millionths of a US dollar. Called when an answer has ended, however
 * it ended. Nothing is written for a cost of 0. A write that fails
 * leaves one line in the log, and the answer stands. Never throws.
 */
export async function takeCostOff(anopodId, cost, { tools = false } = {}) {
  if (cost === 0) return;
  try {
    await takeOff(anopodId, tools ? cost : 0, cost);
  } catch (err) {
    console.log(`cost limits: the cost of a request was not taken off: ${typeof err?.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? `the database said ${err.code}` : (err?.name ?? 'Error')}`);
  }
}

/** One line for the log when this server starts: what each of the two limits gets added on a day and holds at the most, in US dollars. */
export function whatTheCostLimitsAre() {
  const dollars = (millionths) => millionths / 1_000_000;
  const { toolsPerDay, toolsMost, totalPerDay, totalMost } = env.costLimits;
  return `cost limits: the tools limit gets ${dollars(toolsPerDay)} US dollars a day and holds ${dollars(toolsMost)} at the most; the total limit gets ${dollars(totalPerDay)} a day and holds ${dollars(totalMost)} at the most`;
}
