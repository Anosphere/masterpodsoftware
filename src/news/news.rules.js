/**
 * The rules of the news: the countries, the lists, the papers and the
 * sections of an edition, and the bounds of what the news program sends.
 *
 * anoNews is the news as headlines, made twice a day for each country.
 * A country's edition has three papers, of which a reader picks one:
 * left, center and right. A paper is put together from lists of sites.
 * The news program, which runs on a machine of its own, reads the sites'
 * feeds and sends their items, each with the list that its site is on.
 */

/**
 * The countries that have an edition. `name` is the country as OpenAI's
 * model is told it. `timeZone` is the time zone by which an edition's
 * date and its part of the day are worked out: for the United States
 * California's, because the two times of the day at which an edition is
 * made are California's.
 */
export const COUNTRIES = Object.freeze({
  US: Object.freeze({ name: 'the United States', timeZone: 'America/Los_Angeles' }),
  TH: Object.freeze({ name: 'Thailand', timeZone: 'Asia/Bangkok' }),
});

/** The lists that a site can be on. */
export const LISTS = Object.freeze(['left', 'center', 'right', 'mixed']);

/** The three papers of an edition. */
export const PAPERS = Object.freeze(['left', 'center', 'right']);

/** The five topics of a paper, in the order in which a paper shows them. */
export const TOPICS = Object.freeze(['politics', 'top_news', 'war', 'finance', 'mixed']);

/** The sections of a paper, in the order in which a paper shows them: the main headline, its supporting headlines, and the five topics. */
export const SECTIONS = Object.freeze(['main', 'supporting', ...TOPICS]);

/** The most supporting headlines of a paper, the most headlines of one topic, the most pictures of a paper, and the most pictures of an edition, which is the three papers' pictures. How many headlines of a paper are red has no number here: the model is told to aim for 1 or 2. */
export const MOST = Object.freeze({ supporting: 5, topic: 4, picturesOfAPaper: 3, pictures: 9 });

/** The lists that each paper's items come from. */
const LISTS_OF = Object.freeze({ left: Object.freeze(['left', 'center']), center: Object.freeze(['center']), right: Object.freeze(['right', 'center']) });

/**
 * Whether an item of `list` may stand in `section` of `paper`. The left
 * paper takes the left and the center list, the right paper the right
 * and the center list, the center paper the center list alone. An item
 * of the mixed list stands in the mixed topic alone, in any paper.
 */
export function takes(paper, section, list) {
  if (list === 'mixed') return section === 'mixed';
  return LISTS_OF[paper].includes(list);
}

/**
 * The bounds of a send. `items` is the most items of one request, far
 * above what a country's feeds list in a day. The others are the most
 * characters of an item's texts, each above what the news program
 * sends.
 */
export const BOUNDS = Object.freeze({ items: 5000, site: 200, headline: 2000, description: 5000, link: 2000 });

/**
 * The edition that is made at `moment` for `country`: its date and its
 * part of the day, by the country's own clock. Before noon it is the
 * morning edition, from noon on the evening edition. Returns
 * { day: '2026-12-28', edition: 'morning' | 'evening' }.
 */
export function editionOf(country, moment) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: COUNTRIES[country].timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(moment);
  const part = (type) => parts.find((one) => one.type === type).value;
  return { day: `${part('year')}-${part('month')}-${part('day')}`, edition: Number(part('hour')) < 12 ? 'morning' : 'evening' };
}
