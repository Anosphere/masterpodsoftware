import { randomId } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { DESCRIPTION_MAX_CHARS, NewsFailure, askEditor, drawPicture } from './news.openai.js';
import { writeEdition } from './news.queries.js';
import { MOST, PAPERS, SECTIONS, editionOf, takes } from './news.rules.js';

/**
 * The making of one country's edition of the news, from the items that
 * the news program sent: OpenAI's model puts the edition together, the
 * pictures are drawn, and one transaction puts the edition in the place
 * of the country's edition before.
 *
 * It runs after the request that brought the items has been answered,
 * in the process that answered it, and hangs on no request: when that
 * process ends meanwhile, this edition is not made, and the edition
 * before stays. The items are held in this process's memory for that
 * time and are written nowhere.
 */

/** Whether `value` is the number of an item: a whole number from 1 to `count`. */
function isNumber(value, count) {
  return Number.isSafeInteger(value) && value >= 1 && value <= count;
}

/**
 * Lays an edition out from the model's answer: which item stands where
 * in which paper, in red or in black, and with which picture.
 *
 *   answer  the model's answer: { papers: [{ paper, main, supporting,
 *           politics, top_news, war, finance, mixed, red }], pictures:
 *           [{ description, items }] }, with every item named by its
 *           number, which is its place in `items` counted from 1
 *   items   the items that were sent, each with its `list`
 *
 * OpenAI holds the answer to that form. What the form cannot say is held
 * here, and the answer is taken as far as it is right:
 *
 *   - a paper holds an item once: where the answer names it again, the
 *     first place counts, in the order main, supporting, the five topics
 *   - an item whose list its paper does not take, or whose list is the
 *     mixed one outside the mixed topic, is left out (takes())
 *   - a paper has at most MOST.supporting supporting items and
 *     MOST.topic items in a topic; what the answer names beyond that is
 *     left out
 *   - an item is red when the answer's list of red items for its paper
 *     names it
 *   - a picture belongs to the items that the answer names for it, as
 *     far as a paper holds them. A paper shows at most
 *     MOST.picturesOfAPaper pictures, its main headline's first, and an
 *     item has one. A picture that no paper shows is not drawn, so an
 *     edition has at most three times that many
 *
 * Returns { rows, pictures }. A row is { paper, section, position,
 * item, red, picture }: `item` is the item's place in `items`, counted
 * from 0, and `picture` the place in `pictures` of the picture that it
 * shows, or null. A picture is { description }.
 *
 * Throws a NewsFailure for an answer that is not three papers, or in
 * which a paper has no main headline that it may hold: such an edition
 * is not written.
 */
export function layOut(answer, items) {
  if (!isObject(answer) || !Array.isArray(answer.papers) || !Array.isArray(answer.pictures)) throw new NewsFailure('the answer is not in the form: no papers or no pictures');
  const count = items.length;
  const rows = [];
  for (const paper of PAPERS) {
    const given = answer.papers.filter((one) => isObject(one) && one.paper === paper);
    if (given.length !== 1) throw new NewsFailure(`the answer is not in the form: the ${paper} paper stands in it ${given.length} times`);
    const held = new Set();
    const red = new Set(Array.isArray(given[0].red) ? given[0].red : []);
    for (const section of SECTIONS) {
      const most = section === 'main' ? 1 : section === 'supporting' ? MOST.supporting : MOST.topic;
      const named = section === 'main' ? [given[0].main] : Array.isArray(given[0][section]) ? given[0][section] : [];
      let position = 0;
      for (const number of named) {
        if (position === most) break;
        if (!isNumber(number, count) || held.has(number) || !takes(paper, section, items[number - 1].list)) continue;
        held.add(number);
        position += 1;
        rows.push({ paper, section, position, item: number - 1, red: red.has(number), picture: null });
      }
      if (section === 'main' && position === 0) throw new NewsFailure(`the answer names no main headline that the ${paper} paper may hold`);
    }
  }

  // The pictures: each paper's rows in their order, the main headline first, take the first picture that names their item.
  const drawn = [];
  const placeOf = new Map(); // a picture's place in the answer -> its place in `drawn`
  for (const paper of PAPERS) {
    let shown = 0;
    for (const row of rows.filter((one) => one.paper === paper)) {
      if (shown === MOST.picturesOfAPaper) break;
      const found = answer.pictures.findIndex((picture) => isObject(picture) && typeof picture.description === 'string' && picture.description.trim() !== '' && Array.isArray(picture.items) && picture.items.includes(row.item + 1));
      if (found === -1) continue;
      if (!placeOf.has(found)) {
        placeOf.set(found, drawn.length);
        drawn.push({ description: answer.pictures[found].description.trim().slice(0, DESCRIPTION_MAX_CHARS) });
      }
      row.picture = placeOf.get(found);
      shown += 1;
    }
  }
  return { rows, pictures: drawn };
}

/** OpenAI's count of a request's tokens as four numbers: at the full price, read from its cache, written to its cache, and out. Its input_tokens holds the two of the cache, so the first is what is left without them. */
function tokensOf(usage) {
  const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const read = count(usage?.input_tokens_details?.cached_tokens);
  const written = count(usage?.input_tokens_details?.cache_write_tokens);
  return { input: Math.max(0, count(usage?.input_tokens) - read - written), cacheRead: read, cacheWrite: written, output: count(usage?.output_tokens) };
}

/**
 * Makes one country's edition and writes it.
 *
 *   country  'US' or 'TH'
 *   items    the items that the news program sent, as the service took
 *            them: each { site, list, headline, link, time, description }
 *   moment   when they arrived, a Date: the edition's date and its part
 *            of the day are worked out from it (editionOf)
 *
 * A picture that OpenAI refuses to draw, or fails to draw, is left out:
 * its headlines stand without one. When the model's answer does not
 * come, or cannot be laid out, nothing is written, and the edition
 * before stays.
 *
 * Never throws. It writes one line into the log either way: the edition
 * with what it holds and OpenAI's count of the request's tokens, or why
 * it was not made. No item's text and no description of a picture.
 */
export async function makeEdition(country, items, moment) {
  const { day, edition } = editionOf(country, moment);
  const name = `${country} ${edition} edition of ${day}`;
  try {
    const { answer, usage, seconds } = await askEditor(country, items, moment);
    const { rows, pictures } = layOut(answer, items);
    const made = await Promise.all(pictures.map((picture) => drawPicture(picture.description)));
    const kept = made.map((one) => (isObject(one) ? { id: randomId(), image: one.image } : null));
    await writeEdition({
      country,
      day,
      edition,
      pictures: kept.filter((one) => one !== null),
      rows: rows.map((row) => {
        const item = items[row.item];
        return { paper: row.paper, section: row.section, position: row.position, headline: item.headline, description: item.description, link: item.link, site: item.site, red: row.red, pictureId: row.picture === null || kept[row.picture] === null ? null : kept[row.picture].id };
      }),
    });
    const tokens = tokensOf(usage);
    const perPaper = PAPERS.map((paper) => rows.filter((row) => row.paper === paper).length).join(', ');
    const refused = made.filter((one) => one === 'refused').length;
    const failed = made.filter((one) => one === 'failed').length;
    console.log(`news: ${name} made from ${items.length} items: ${perPaper} headlines in the ${PAPERS.join(', ')} paper; pictures: ${kept.filter((one) => one !== null).length} drawn, ${refused} refused, ${failed} failed; tokens: ${tokens.input} in, ${tokens.cacheRead} read from the cache, ${tokens.cacheWrite} written to it, ${tokens.output} out; ${seconds} seconds for the answer`);
  } catch (err) {
    console.log(`news: ${name} NOT made, the edition before stays: ${err instanceof NewsFailure ? err.message : `${err?.name ?? 'Error'}${typeof err?.code === 'string' ? ` ${err.code}` : ''}`}`);
  }
}
