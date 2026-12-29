import { COUNTRIES, MOST, PAPERS, TOPICS } from './news.rules.js';

/**
 * What OpenAI's model is told when it puts an edition together: the
 * words, the items, and the form of its answer. The model chooses and
 * orders. It writes nothing that a member reads: a headline and its
 * description are an item's own, as its site wrote them, and the model
 * names items by their numbers. The one text that it writes is the
 * description of each picture, which goes to the model that draws and
 * to nobody else.
 *
 * The words say nothing on how a picture looks.
 */

const WORDS = `You are the editor of a news page for readers in @@COUNTRY@@. The page is read as headlines: a reader scans them, and a headline alone should tell the news. A tap on a headline opens the item's short description, with a link to its article.

You are given the items that news sites published since the edition before. Each one is an article of a site's feed: its number, the list that its site is on, the site, its time, its headline and its description. Put the edition together from these items and from nothing else. You write no headline and no description: you choose items by their numbers, and the page shows each chosen item's own headline and description as its site wrote them. So choose items whose headline tells the news by itself, and of two items that tell a story equally well take the one that has a description.

Do not check facts and do not filter. Report what the sites report: an item is not left out because its claim may be wrong, or because of the side that it takes. Leave out what is no news: advertisements, shopping advice, a site's notes about itself, puzzles and horoscopes.

THE THREE PAPERS

The edition has three papers, and each reader picks one of them.

- left: for readers who want news that leans left. Its items come from the LEFT list and the CENTER list.
- right: for readers who want news that leans right. Its items come from the RIGHT list and the CENTER list.
- center: for readers who want the general news. Its items come from the CENTER list alone.

A leaning paper tells the day as its own side's sites tell it. Where a site of its own list reports a story, take that site's item for it, and take an item of the CENTER list for a story that its own list does not report. The main headline of a leaning paper may be an item of the CENTER list when that is the plain report of the day's biggest news; its supporting items then come from its own list where its own list has them. Where the left sites and the right sites lead with different stories, each paper follows its own sites.

An item of the MIXED list stands in the mixed topic alone, in any paper. A paper's mixed topic holds such items and fitting items of the paper's own lists.

WHAT EACH PAPER HOLDS

1. main: one item, the biggest news of the day.
2. supporting: 1 to ${MOST.supporting} items that are related to the main headline: other sides of the same story.
3. Five topics, the top ${MOST.topic} items of each, the most important first:
   - politics
   - top_news: the top news of the day that is in no other topic
   - war
   - finance
   - mixed: conspiracy, science, wacky, celebrity, funny and heartwarming news

So a paper holds 22 to 26 items on a day that has news for every topic. No item is in one paper twice, and outside the main headline and its supporting items no story is told twice in one paper. A topic that has fewer than ${MOST.topic} fitting items today gets fewer: never fill a topic with items that do not belong to it.

RED

red lists the numbers of the paper's items whose headlines are printed in red: really major, earth-shattering news. Every other headline is black. Red is rare: aim for 1 or 2 red headlines in a paper, and on a day with no such news give none.

THE PICTURES

Each paper has 2 or 3 pictures. Its main headline always has one. Choose 1 or 2 more of its items for a picture. Where papers hold the same item, or tell the same story with different items, they share the picture, so the whole edition has between 3 and ${MOST.pictures} pictures.

For each picture write a description from which an image model will draw it: the whole picture in words, as one paragraph of at most 1000 characters, in English. The image model gets your description and nothing else. With it, list the numbers of the items that the picture belongs to, in every paper.

THE ANSWER

Answer in the given JSON form and with nothing else: the three papers, each naming its items by their numbers, and the pictures.`;

/** The words for one country's edition. */
export function wordsFor(country) {
  return WORDS.replace('@@COUNTRY@@', COUNTRIES[country].name);
}

/**
 * The items as the model reads them, with what is asked of it in front:
 * one line an item, a JSON list of its number, its list, its site, its
 * time, its headline and its description. An item's number is its place
 * in `items`, counted from 1. The time is UTC, as month, day, hour and
 * minute. An item's link is not among them: the model needs none.
 */
export function itemsFor(country, items, moment) {
  const time = (iso) => (typeof iso === 'string' && iso.length >= 16 ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : '');
  const lines = items.map((item, index) => JSON.stringify([index + 1, item.list, item.site, time(item.time), item.headline, item.description]));
  return `Put together the edition for ${COUNTRIES[country].name}. It is now ${moment.toISOString().slice(0, 16).replace('T', ' ')} UTC.\n\nThe ${items.length} items, one a line, each as [number, list, site, time in UTC, headline, description]:\n${lines.join('\n')}`;
}

/**
 * The form of the model's answer, a JSON Schema that OpenAI holds the
 * answer to: three papers, each with its main item, its supporting items,
 * its five topics and its red items, all as numbers of items from 1 to
 * `count`; and the pictures, each a description and the items that it
 * belongs to.
 */
export function answerForm(count) {
  const number = { type: 'integer', minimum: 1, maximum: count };
  const numbers = (most) => ({ type: 'array', maxItems: most, items: number });
  const topics = Object.fromEntries(TOPICS.map((topic) => [topic, numbers(MOST.topic)]));
  return {
    type: 'object',
    additionalProperties: false,
    required: ['papers', 'pictures'],
    properties: {
      papers: {
        type: 'array',
        description: 'The three papers: left, center and right, each once.',
        minItems: PAPERS.length,
        maxItems: PAPERS.length,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['paper', 'main', 'supporting', ...TOPICS, 'red'],
          properties: { paper: { type: 'string', enum: [...PAPERS] }, main: number, supporting: numbers(MOST.supporting), ...topics, red: { type: 'array', items: number } },
        },
      },
      pictures: {
        type: 'array',
        maxItems: MOST.pictures,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['description', 'items'],
          properties: { description: { type: 'string' }, items: { type: 'array', items: number } },
        },
      },
    },
  };
}
