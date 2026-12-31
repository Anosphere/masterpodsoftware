import { env } from '../config/env.js';
import { isObject } from '../util/is-object.js';

/**
 * The one request that this server sends Google for an edit of anoCut
 * with a sentence: a question to the model Gemini, by Google's
 * Interactions API. No package: fetch, Node's own. What a request says
 * and how its answer is read is in anocut.words.js; this file sends it.
 *
 * A request names the tier that Google answers it on. On the Flex tier
 * Google charges half, and refuses a request while it has no room for
 * it, with the status 503 or 429. The standard tier costs the full
 * price. The answer names the tier that it was answered on, and Google's
 * own count of its tokens: the cost of a request is worked out from
 * those (src/cost-limits/cost-limits.service.js).
 *
 * What leaves for Google with a request: the member's sentence; what is
 * said in the joined video, as numbered lines with their times; the
 * editing server's own lists of names; and the small copy of the joined
 * video, without sound, of which Google looks at one frame out of every
 * two seconds. The second request of an edit carries no video: it holds
 * the sentence, a few words for each picture that is wanted, and one
 * line about each of the thirty assets that the search found for it.
 * Nothing that names the pod goes with either. Google keeps no request
 * for later reading: `store` is false.
 *
 * The log gets one line for a request that gave nothing usable: its
 * status, and Google's own code for the failure when that is a plain
 * word. Never the key, never Google's message, and never a word of a
 * request or of an answer.
 */

/** Where the model is asked, and the revision of that address's form that this file writes. */
const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';

/** The two tiers. */
export const FLEX = 'flex';
export const STANDARD = 'standard';

/** How hard the model thinks, and the most tokens that it writes. A list of edits is a few hundred tokens. */
const THINKING_LEVEL = 'minimal';
const MAX_OUTPUT_TOKENS = 4000;

/** The most bytes of an answer that are read: the text that the model wrote, as JSON inside JSON, and what Google puts around it. */
const ANSWER_MAX_BYTES = 1_048_576;

/** A count of tokens that is taken from an answer is at most this number. */
const TOKENS_MAX = 100_000_000;

/** A code of Google's for a failure, as it stands in the log: a plain word. */
const CODE = /^[A-Za-z_]{1,40}$/;

/** A count of tokens out of an answer: a whole number from 0 to TOKENS_MAX, and 0 for anything else. */
function countOf(value) {
  return Number.isInteger(value) && value >= 0 && value <= TOKENS_MAX ? value : 0;
}

/**
 * Asks the model once. `words` is { instruction, text, schema }, as
 * anocut.words.js hands it out; `video` is the small copy of the joined
 * video, an MP4 as a Buffer, or null for a request without one; `tier`
 * is FLEX or STANDARD.
 *
 * Returns { text, tier, tokens } for an answer that ended: the text that
 * the model wrote; the tier that the answer names, or null when it names
 * none; and Google's count, { input, output }, where `output` is the
 * tokens out with the tokens that the model thought, which Google
 * charges as tokens out.
 *
 * Returns { noRoom: true } when Google has no room for the request or
 * did not answer it: the status 503 or 429, any other status from 500
 * on, no answer within the time limit, and Google out of reach. Such a
 * request can be asked again.
 *
 * Returns { failed: true } for everything else, after one line in the
 * log: a request that Google turns down, and an answer that is not in
 * its form or did not end. With `tier` and `tokens` beside it when the
 * answer names a count: Google charges for such an answer too.
 */
export async function askGemini(words, video, tier, timeoutMs) {
  const input = [];
  if (video !== null) input.push({ type: 'video', data: video.toString('base64'), mime_type: 'video/mp4', resolution: 'low', processing: { type: 'static', fps: 0.5, content_layers: ['frames'] } });
  input.push({ type: 'text', text: words.text });
  const body = {
    model: env.anocut.model,
    system_instruction: words.instruction,
    input,
    generation_config: { thinking_level: THINKING_LEVEL, max_output_tokens: MAX_OUTPUT_TOKENS },
    response_format: { type: 'text', mime_type: 'application/json', schema: words.schema },
    service_tier: tier,
    store: false,
  };

  let status;
  let answer;
  try {
    const response = await fetch(INTERACTIONS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.anocut.geminiApiKey, 'api-revision': API_REVISION },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    const pieces = [];
    let size = 0;
    if (response.body !== null) {
      for await (const piece of response.body) {
        size += piece.length;
        // Leaving the loop ends the reading: the rest of the answer is not taken.
        if (size > ANSWER_MAX_BYTES) {
          console.log('anocut: Google did not read a sentence: an answer that is too long');
          return { failed: true };
        }
        pieces.push(piece);
      }
    }
    try {
      answer = JSON.parse(Buffer.concat(pieces).toString('utf8'));
    } catch {
      answer = undefined;
    }
  } catch (err) {
    console.log(`anocut: Google did not answer: ${err?.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : `out of reach (${typeof err?.cause?.code === 'string' && CODE.test(err.cause.code) ? err.cause.code : 'no answer'})`}`);
    return { noRoom: true };
  }

  if (status !== 200) {
    const error = isObject(answer) && isObject(answer.error) ? answer.error : {};
    const code = [error.code, error.status].find((word) => typeof word === 'string' && CODE.test(word));
    const told = `status ${status}${code === undefined ? '' : ` ${code}`}`;
    if (status === 429 || status >= 500) {
      console.log(`anocut: Google has no room on the ${tier} tier: ${told}`);
      return { noRoom: true };
    }
    console.log(`anocut: Google did not read a sentence: ${told}`);
    return { failed: true };
  }

  // What the answer cost is named in it, whatever else it holds.
  const usage = isObject(answer) && isObject(answer.usage) ? answer.usage : null;
  const counted = usage === null ? {} : { tier: answer.service_tier === FLEX || answer.service_tier === STANDARD ? answer.service_tier : null, tokens: { input: countOf(usage.total_input_tokens), output: countOf(usage.total_output_tokens) + countOf(usage.total_thought_tokens) } };
  if (!isObject(answer) || answer.status !== 'completed' || !Array.isArray(answer.steps)) {
    console.log(`anocut: Google did not read a sentence: status 200, ${isObject(answer) && typeof answer.status === 'string' && CODE.test(answer.status) ? `ended as ${answer.status}` : 'not in the form'}`);
    return { failed: true, ...counted };
  }
  // The text: the text parts of the model's output, put together.
  const text = answer.steps
    .filter((step) => isObject(step) && step.type === 'model_output' && Array.isArray(step.content))
    .flatMap((step) => step.content)
    .filter((part) => isObject(part) && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
  if (usage === null) {
    console.log('anocut: Google did not read a sentence: status 200, an answer with no count of its tokens');
    return { failed: true };
  }
  return { text, ...counted };
}
