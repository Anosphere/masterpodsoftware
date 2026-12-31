/**
 * The words of the two requests that this server sends Google for an
 * edit of anoCut with a sentence, and the reading of Google's two
 * answers.
 *
 * The first request: Gemini reads the member's sentence, the heard lines
 * of the video and the video's pictures, and writes back lines for the
 * list of edits. The editing program on anocut1 makes the video from
 * that list: the model edits nothing. Where the member wants a picture
 * of the library, Gemini writes a few plain English words for it and
 * names no asset: it is handed no list of the library.
 *
 * The second request, only when the first answer asks for a picture by
 * words: for each such picture Gemini reads the lines of the thirty
 * assets that the search found, and writes back which of them fit.
 *
 * Nothing here sends anything. firstRequest and secondRequest hand out
 * { instruction, text, schema }, which src/anocut/anocut.google.js puts
 * into a request; readFirstAnswer and readSecondAnswer take the text
 * that Gemini wrote and hand out what is usable of it, or null. An
 * answer is held to its form here and no further: whether a line can be
 * made is checked by the editing program, which has the video.
 */

/** The kinds of a line of the list of edits. */
export const KINDS = ['cut', 'pauses', 'noise', 'music', 'captions', 'face', 'sticker', 'overlay', 'text', 'look', 'speed', 'fade', 'change'];

/** The kinds that can ask for a picture of the library by words, and what each is called in the second request. */
const FOUND_KINDS = { face: 'a picture that sits on a face', sticker: 'a small picture', overlay: 'something that moves over the whole picture' };

/** The most characters of a text that a line can hold, and the most lines of one answer. */
const TEXT_MAX_CHARS = 200;
const EDITS_MAX = 60;

/** A clock time of the video as it is written to Gemini and read from it: minutes and seconds, 01:09 or 01:09.50. */
const CLOCK = /^[0-9]{1,3}:[0-5][0-9](\.[0-9]{1,3})?$/;

/** Seconds as a clock time: 69.5 is 01:09.50. */
export function clock(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
}

const nullable = (type, more = {}) => ({ type: [type, 'null'], ...more });

/**
 * The first request. `sentence` is the member's sentence. `model` is
 * what anocut1 hands out for the edit (GET /for-the-model): { seconds,
 * heard: [{ line, from, to, text }], videos: [{ video, from, to }],
 * lists: { music, faceDoes, looks, changes, places } }.
 */
export function firstRequest({ sentence, model }) {
  const { lists } = model;
  const instruction = [
    'You turn a member\'s wish for a video edit into lines of a list of edits. A program of ours makes the video from the list. You never write a command, and you edit nothing yourself.',
    'You get: the video as pictures (one frame out of every two seconds, without sound); what is said in the video, as numbered lines with their start and end as clock times; the videos that it was joined from; our lists of what the program knows; and the member\'s wish, which may be in Thai or in English.',
    'Every time, in what you get and in what you write, is a clock time of the video in minutes and seconds, written MM:SS or MM:SS.ss: 01:09 is one minute and nine seconds after the start. The pictures of the video carry the same clock.',
    'Answer with JSON only. Each entry of "edits" is one edit.',
    'A stretch of the video is named in one of three ways.',
    'Way 1, a stretch of what is SAID: "line" is the number of the heard line in which the stretch begins and "to_line" the number of the line in which it ends. "from_words" is the first two or three words of the stretch and "to_words" its last two or three words, each copied exactly as it stands in its line. The stretch then begins at the first of those words and ends with the last of them. "from", "to" and "when" stay null.',
    'Way 2, a stretch that is only SEEN in the pictures: "from" and "to" are clock times. "line", "to_line", "from_words", "to_words" and "when" stay null.',
    'Way 3, every moment at which the person\'s face does one thing: "when" is one of our list "What a face does". Every other field of a stretch stays null. Our program finds those moments itself, in every frame of the video. You do not look for them and you give no times for them.',
    'The kinds:',
    '- "cut": take out a stretch, named by way 1 or way 2. Cut the least that does what the wish asks: begin at the first word that belongs to it and end with the last one, and leave what comes before and after it in the video.',
    '- "pauses": cut out the pauses in the speech. No other field.',
    '- "noise": remove the background noise. No other field.',
    '- "captions": show what is said as captions. No other field.',
    '- "music": put a track under the voice. "categories": one to three of our music categories that fit the wish best.',
    '- "face": put a picture on the person\'s face that moves with the face, such as glasses, a hat, ears or a moustache. "find": a few plain English words that say what the picture shows, for example "round sunglasses" or "pointy wizard hat". We search our library with those words. A stretch, by any of the three ways, only when the wish names one. Otherwise every field of a stretch is null and the picture stays for the whole video.',
    '- "sticker": show a small picture on the video for a moment. Either "emoji": exactly one emoji, when an emoji shows what is wanted, and "find" is null. Or "find": a few plain English words for a small picture such as sparkles, hearts or an arrow, and "emoji" is null. Its moment is given in one of three ways: "line" and "said" as for a text; or "from" as a clock time; or "when", for every moment at which the face does that thing. "seconds": how long it stays, or null to let our program decide. "where": "top", "middle" or "bottom", or "face" to put it beside the person\'s face.',
    '- "overlay": something that moves over the whole picture, such as falling confetti or snow. "find": a few plain English words for it. A stretch by any of the three ways, or none for the whole video.',
    '- "text": show words on the picture. "text": the words to show, written exactly as the member wants them, translated when the wish asks for another language. When the text belongs to the moment at which certain words are said, give "line" (the number of the heard line that holds those words) and "said" (those words exactly as they stand in that line) and leave "from" null. When the wish names a time or a thing that is seen in the pictures, give "from" as the clock time at which it is seen. "seconds": how long it stays, as a number of seconds, 2.5 when the wish does not say. "where": "top", "middle" or "bottom".',
    '- "look": give the picture a colour look. "name": one of our looks. A stretch by any of the three ways, or none for the whole video.',
    '- "speed": play a stretch, named by way 1 or way 2, faster or slower. "factor": 2 is twice as fast, 0.5 is half as fast.',
    '- "fade": "name": "in" to begin the video from black, "out" to end it into black.',
    '- "change": how one video changes into the next, at a place where two videos were joined. "name": one of our changes. "video": the number of the video that the change leads into (2 is the change from video 1 to video 2), or null for every join.',
    'Every field that a kind does not use is null. Never invent a line number, words that do not stand in a line, a time outside the video, or a name that is not in our lists.',
    'If a part of the wish cannot be done with these kinds, make no entry for it, and say in "could_not", in one short sentence in the language of the wish, what could not be done. Otherwise "could_not" is null.',
    '"did": one short sentence, in the language of the wish, that says what the list does.',
  ].join('\n');

  const heard = model.heard.length === 0 ? '(nobody speaks in it)' : model.heard.map((l) => `${l.line}. [${clock(l.from)}-${clock(l.to)}] ${l.text}`).join('\n');
  const videos = model.videos.map((v) => `Video ${v.video}: ${clock(v.from)}-${clock(v.to)}`).join('\n');
  const text = [
    `The video is ${clock(model.seconds)} long (minutes:seconds).`,
    '',
    'The videos that it was joined from, in their order:',
    videos,
    '',
    'What is said in it:',
    heard,
    '',
    'Our lists:',
    `Music categories: ${lists.music.join(', ')}`,
    `What a face does: ${lists.faceDoes.join(', ')}`,
    `Looks: ${lists.looks.join(', ')}`,
    `Changes between two videos: ${lists.changes.join(', ')}`,
    '',
    'The member\'s wish:',
    sentence,
  ].join('\n');

  const schema = {
    type: 'object',
    properties: {
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: KINDS },
            line: nullable('integer'),
            to_line: nullable('integer'),
            from_words: nullable('string'),
            to_words: nullable('string'),
            from: nullable('string'),
            to: nullable('string'),
            when: nullable('string', { enum: [...lists.faceDoes, null] }),
            find: nullable('string'),
            emoji: nullable('string'),
            categories: { type: ['array', 'null'], items: { type: 'string' } },
            text: nullable('string'),
            said: nullable('string'),
            where: nullable('string', { enum: [...lists.places, null] }),
            seconds: nullable('number'),
            factor: nullable('number'),
            name: nullable('string'),
            video: nullable('integer'),
          },
          required: ['kind', 'line', 'to_line', 'from_words', 'to_words', 'from', 'to', 'when', 'find', 'emoji', 'categories', 'text', 'said', 'where', 'seconds', 'factor', 'name', 'video'],
        },
      },
      did: { type: 'string' },
      could_not: nullable('string'),
    },
    required: ['edits', 'did', 'could_not'],
  };
  return { instruction, text, schema };
}

/** A text cut to TEXT_MAX_CHARS units of a JavaScript text, by whole characters: where the cut would leave the first half of a character of two units, such as an emoji, that half is left out too. */
function cut(text) {
  const kept = text.slice(0, TEXT_MAX_CHARS);
  const last = kept.charCodeAt(kept.length - 1);
  return text.length > TEXT_MAX_CHARS && last >= 0xd800 && last <= 0xdbff ? kept.slice(0, -1) : kept;
}
const textOrNull = (value) => (typeof value === 'string' && value.trim() !== '' ? cut(value.trim()) : null);
const wholeOrNull = (value) => (Number.isInteger(value) && value >= 0 && value <= 100_000 ? value : null);
const numberOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const clockOrNull = (value) => (typeof value === 'string' && CLOCK.test(value.trim()) ? value.trim() : null);

/**
 * Reads the text of Gemini's first answer. Returns { edits, did,
 * couldNot }: the lines whose kind is one of KINDS, each with every
 * field in its form or null, and the two sentences; or null for an
 * answer that is no JSON of the asked form. A line of another kind is
 * left out. Nothing more is checked here.
 */
export function readFirstAnswer(text) {
  let told;
  try {
    told = JSON.parse(text);
  } catch {
    return null;
  }
  if (told === null || typeof told !== 'object' || !Array.isArray(told.edits)) return null;
  const edits = [];
  for (const line of told.edits.slice(0, EDITS_MAX)) {
    if (line === null || typeof line !== 'object' || !KINDS.includes(line.kind)) continue;
    edits.push({
      kind: line.kind,
      line: wholeOrNull(line.line),
      to_line: wholeOrNull(line.to_line),
      from_words: textOrNull(line.from_words),
      to_words: textOrNull(line.to_words),
      from: clockOrNull(line.from),
      to: clockOrNull(line.to),
      when: textOrNull(line.when),
      find: textOrNull(line.find),
      emoji: textOrNull(line.emoji),
      categories: Array.isArray(line.categories) ? line.categories.filter((c) => typeof c === 'string' && /^[a-z0-9-]{1,40}$/.test(c)).slice(0, 3) : null,
      text: textOrNull(line.text),
      said: textOrNull(line.said),
      where: textOrNull(line.where),
      seconds: numberOrNull(line.seconds),
      factor: numberOrNull(line.factor),
      name: textOrNull(line.name),
      video: wholeOrNull(line.video),
    });
  }
  return { edits, did: textOrNull(told.did), couldNot: textOrNull(told.could_not) };
}

/**
 * The pictures that an answer's lines ask for by words: [{ place, kind,
 * find }], where `place` is the line's place in `edits`, from 0. A
 * sticker that names an emoji asks for none.
 */
export function wantedOf(edits) {
  const wanted = [];
  edits.forEach((line, place) => {
    if (FOUND_KINDS[line.kind] !== undefined && line.find !== null && !(line.kind === 'sticker' && line.emoji !== null)) wanted.push({ place, kind: line.kind, find: line.find });
  });
  return wanted;
}

/**
 * The second request. `sentence` is the member's sentence, and `wants`
 * is [{ place, kind, find, assets: [{ id, what }] }]: each wanted
 * picture with the assets that the search found for it, the closest
 * first.
 */
export function secondRequest({ sentence, wants }) {
  const instruction = [
    'A member of ours asked for pictures in a video edit. For each wanted picture, our search has found candidates in our library. You get, for each wanted picture, the words that describe it and a numbered list of candidates, each with one line that says what the candidate shows.',
    'For each wanted picture, write back the numbers of the candidates that really are what the words ask for: the same thing, with nothing that goes against the words. Where the words name a colour, a shape or a style, the candidate has to have it. Leave out a candidate that is only similar. Several candidates can fit. If none fits, give an empty list.',
    'Answer with JSON only. "picks" has one entry for each wanted picture: "wanted" is its number and "fits" the numbers of the candidates that fit.',
    '"could_not": when no candidate fits for one or more of the wanted pictures, one short sentence, in the language of the member\'s wish, that says that our library has nothing like it and names what was wanted. Otherwise null.',
  ].join('\n');
  const blocks = wants.map((want, n) => [`Wanted ${n + 1}, ${FOUND_KINDS[want.kind]}: ${want.find}`, ...want.assets.map((asset, k) => `${k + 1}. ${asset.what}`)].join('\n'));
  const text = ['The member\'s wish:', sentence, '', ...blocks.flatMap((block) => [block, ''])].join('\n').trimEnd();
  const schema = {
    type: 'object',
    properties: {
      picks: {
        type: 'array',
        items: {
          type: 'object',
          properties: { wanted: { type: 'integer' }, fits: { type: 'array', items: { type: 'integer' } } },
          required: ['wanted', 'fits'],
        },
      },
      could_not: nullable('string'),
    },
    required: ['picks', 'could_not'],
  };
  return { instruction, text, schema };
}

/**
 * Reads the text of Gemini's second answer against the `wants` of its
 * request. Returns { fits, couldNot }: `fits` has, under each wanted
 * picture's `place`, the ids of the assets that fit, in the search's
 * order, and an empty list for a picture that the answer does not name;
 * or null for an answer that is no JSON of the asked form.
 */
export function readSecondAnswer(text, wants) {
  let told;
  try {
    told = JSON.parse(text);
  } catch {
    return null;
  }
  if (told === null || typeof told !== 'object' || !Array.isArray(told.picks)) return null;
  const fits = {};
  for (const want of wants) fits[want.place] = [];
  for (const pick of told.picks) {
    const want = Number.isInteger(pick?.wanted) ? wants[pick.wanted - 1] : undefined;
    if (want === undefined || !Array.isArray(pick.fits)) continue;
    const numbers = [...new Set(pick.fits.filter((n) => Number.isInteger(n) && n >= 1 && n <= want.assets.length))].sort((a, b) => a - b);
    fits[want.place] = numbers.map((n) => want.assets[n - 1].id);
  }
  return { fits, couldNot: textOrNull(told.could_not) };
}
