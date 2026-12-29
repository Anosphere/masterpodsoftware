import { query } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { SECTIONS } from './news.rules.js';

/**
 * The statements of the news, on three tables: news_editions, one row a
 * country for the edition that it has; news, one row for each headline
 * that a member can see; and news_pictures, one row a picture.
 */

/**
 * Writes one country's edition in the place of the one before, in one
 * transaction: the country's headlines and pictures are deleted, its row
 * of news_editions gets the new date and part of the day, and the new
 * pictures and headlines are written. A reader gets the edition of
 * before until the transaction has ended, and the new one from then on.
 *
 *   country   'US' or 'TH'
 *   day       the edition's date, as 2026-12-28
 *   edition   'morning' or 'evening'
 *   pictures  [{ id, image }]: a picture's id, 32 random bytes, and its
 *             bytes, a JPEG
 *   rows      [{ paper, section, position, headline, description, link,
 *             site, red, pictureId }]
 */
export async function writeEdition({ country, day, edition, pictures, rows }) {
  await withTransaction(async (client) => {
    await client.query('DELETE FROM news WHERE country = $1', [country]);
    await client.query('DELETE FROM news_pictures WHERE country = $1', [country]);
    await client.query(
      `INSERT INTO news_editions (country, day, edition, made_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (country) DO UPDATE SET day = EXCLUDED.day, edition = EXCLUDED.edition, made_at = EXCLUDED.made_at`,
      [country, day, edition],
    );
    for (const picture of pictures) {
      await client.query('INSERT INTO news_pictures (picture_id, country, image) VALUES ($1, $2, $3)', [picture.id, country, picture.image]);
    }
    await client.query(
      `INSERT INTO news (country, paper, section, position, headline, description, link, site, red, picture_id)
       SELECT $1, r.paper, r.section, r.position, r.headline, r.description, r.link, r.site, r.red, r.picture_id
         FROM unnest($2::text[], $3::text[], $4::smallint[], $5::text[], $6::text[], $7::text[], $8::text[], $9::boolean[], $10::bytea[])
              AS r (paper, section, position, headline, description, link, site, red, picture_id)`,
      [country, rows.map((row) => row.paper), rows.map((row) => row.section), rows.map((row) => row.position), rows.map((row) => row.headline), rows.map((row) => row.description), rows.map((row) => row.link), rows.map((row) => row.site), rows.map((row) => row.red), rows.map((row) => row.pictureId)],
    );
  });
}

/**
 * One paper of a country's edition, read in one statement, so that it is
 * one edition's also while a new one is being written. Returns null when
 * the country has no edition yet. Otherwise { day, edition, madeAt,
 * headlines }: the edition's date as 2026-12-28, its part of the day,
 * when it was made, and the paper's headlines in the order in which a
 * paper shows them, each { section, headline, description, link, site,
 * red, pictureId }.
 */
export async function findPaper(country, paper) {
  const { rows } = await query(
    `SELECT to_char(e.day, 'YYYY-MM-DD') AS day, e.edition, e.made_at, n.section, n.headline, n.description, n.link, n.site, n.red, n.picture_id
       FROM news_editions e
       LEFT JOIN news n ON n.country = e.country AND n.paper = $2
      WHERE e.country = $1
      ORDER BY array_position($3::text[], n.section), n.position`,
    [country, paper, SECTIONS],
  );
  if (rows.length === 0) return null;
  return {
    day: rows[0].day,
    edition: rows[0].edition,
    madeAt: rows[0].made_at,
    headlines: rows.filter((row) => row.section !== null).map((row) => ({ section: row.section, headline: row.headline, description: row.description, link: row.link, site: row.site, red: row.red, pictureId: row.picture_id })),
  };
}

/** One picture's bytes, a Buffer, or null when no picture has that id. */
export async function findPicture(pictureId) {
  const { rows } = await query('SELECT image FROM news_pictures WHERE picture_id = $1', [pictureId]);
  return rows.length === 0 ? null : rows[0].image;
}
