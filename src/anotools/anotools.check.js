import vm from 'node:vm';

/**
 * The check of an anoTool. Joy, the wallet's AI, hands a whole tool over
 * in the tool maker (anotools.maker.js), and this file reads it before
 * anything is written. It answers a list of sentences in English, one
 * for each thing that is wrong, 20 at the most. An empty list means that
 * the tool is taken. The sentences are written for the model that made
 * the tool: each says what is wrong and where, so that the model can
 * correct it in the same message. The member does not read them.
 *
 * A tool is one object with eleven keys: title, icon, colour, keeps,
 * full_photo, fields, buttons, html, css, script and libraries. The
 * check holds it to what a tool is: the eleven keys and their bounds; a
 * field's name, label, kind and choices; the elements and attributes
 * that a page may hold; the parts of a page that the wallet knows; the
 * plain CSS; a script that can be read as JavaScript; the libraries
 * that the script uses, by their names; a row for every button of the
 * page and a button for every row, with each of a row's settings in its
 * form; for each anoSkill the form, the list and the boxes that it
 * needs; and the names of the tool's layouts. It also refuses a page
 * that the rules allow and that breaks itself in the wallet, such as a
 * button whose answer has no place within its reach: each such rule
 * says at its place what happens otherwise.
 *
 * Joy hands a tool over as plain text (anotools.maker.js), so nothing
 * but this check holds a tool to its form: a key of a wrong kind, such
 * as a setting of a row that is "true" in quotes, gets its sentence
 * here and is never read as something else.
 *
 * What a page may hold is a list: its elements (ELEMENTS), their
 * attributes (ATTRIBUTES) and the types of an input (INPUT_TYPES). What
 * is not on it is refused. The list is not what keeps a tool from
 * reaching out: a tool's script can make any element while the tool
 * runs, and what holds a tool is the frame in which the wallet shows it
 * (web_app, server/app.js). The list is there so that Joy is told at
 * the hand-over what does nothing in a tool or breaks it: a link, which
 * would take the tool's page away at a tap, an address, from which the
 * frame loads nothing, a sound file. A page can hold a drawing that is
 * written into it, an <svg>. Inside an svg stand the parts of a drawing
 * alone (SVG_ELEMENTS). For the attributes of an svg and of what stands
 * in it there is a rule in the place of a list, because the attributes
 * that say how a shape is drawn are dozens: every attribute is taken
 * but a handler, a style attribute, an attribute that names an address,
 * and an href or a url( ) with anything but a part of the same page
 * (#name).
 *
 * It reads the page with a small reader of its own (parsePage) and no
 * package. The reader takes only a page that is written plainly: every
 * element closed, every attribute's value in double quotes, no comment.
 * Inside an svg a tag can end with a slash, as a browser reads it
 * there. Anything else is refused and never guessed at.
 *
 * What a layout holds is not read here: every layout goes to the AI
 * server's builder (checkLayout in anotools.layouts.js). The check
 * hands back the names that the tool's layouts may use, read from the
 * same page.
 *
 * A tool's one script is a text of its own, under the key script, and
 * a tool that has none carries an empty text there. It is the only
 * script that a tool has: the page still holds no script element and no
 * handler in an attribute, and the CSS no script, and the wallet has two
 * guards of its own against a script in a page, its page policy and its
 * removal of the elements that can carry one. The check reads the
 * script with Node's own reader of JavaScript (node:vm), which compiles
 * a text and never runs it. So the check says whether a script can be
 * read, and nothing about what it does: no check can judge that, and
 * nothing in this server leans on a script being friendly.
 *
 * In a tool that has a script, five rules are eased. A button of the
 * page may stand without data-button, because the script can handle it.
 * A row that no button of the page carries is taken, because the script
 * can press it: such a row needs no form, no list and no place for an
 * answer. One row keeps its form also then, a row that makes a
 * document: the form's boxes say which boxes a document has, and the
 * tool's layouts are held against them. Every row still holds what this
 * server reads from it at a press, such as a model's instruction, a
 * layout's name or a picture's name. And three things of the page are
 * the script's own there, which in a tool with no script are a mistake
 * and stay refused: a form without data-form, a box outside every form
 * that carries data-form, and a data- attribute that the wallet does
 * not know.
 *
 * Only a tool with a script names libraries: ready-made code that the
 * wallet runs before the script (LIBRARIES).
 *
 * An anoCloudTool, which its owner uses together with others, has a few
 * things more, and the check is told that it reads one. A field says who
 * sees it, a button's row who may press it and on whose entries it works,
 * and a field can hold a person. Its page can show who saved an entry and
 * who changed it last, can offer the people in the tool in a list, and can
 * mark parts for the owner alone, with the attribute data-owner: the
 * wallet takes such a part out of the page of everybody else. This server
 * holds a press to the settings, whatever a page shows, so the rules here
 * are not what keeps a value from somebody. They keep the page of the
 * others whole: a caption with no value behind it, a button that is
 * refused and a list that nothing fills are refused here. An ordinary
 * anoTool is held to the rules of before, and has none of this.
 *
 * The check's time is held by the bounds on a tool. A page of more than
 * 20,000 bytes gets its sentence and is not read, and no look at a page
 * or at a style sheet goes back over what it has read, but for two
 * things that those bounds keep small: an end tag that closes nothing
 * looks through the elements that are open, and each row of a button is
 * held against the page's buttons of its name. A script of more than
 * 40,000 bytes gets its sentence and is not read either, so the time of
 * Node's reader is held by that bound. A piece of the tool that a
 * sentence quotes is cut at 60 characters, a list or an object in such
 * a place is not looked into, and a sentence never holds half of a
 * character.
 *
 * The file imports Node's reader of JavaScript and nothing else: it
 * reads no setting and no table.
 */

/** The anoSkills, by their names in code: what a button's row can name. */
export const SKILLS = Object.freeze(['save_entry', 'find_entries', 'change_entries', 'make_keeper', 'ask_small_model', 'ask_large_model', 'make_document', 'list_documents', 'make_layout', 'save_picture']);

/** The kinds of a field. */
export const KINDS = Object.freeze(['text', 'number', 'day', 'choice', 'tags']);

/** The kinds of a field of an anoCloudTool: the same, and a person in the tool, by their username. */
export const CLOUD_KINDS = Object.freeze([...KINDS, 'person']);

/** What an anoCloudTool's field and button say of who they are for, and what its button says of the entries that it works on: all, or the ones that the person who presses saved. */
export const WHO = Object.freeze(['everybody', 'owner']);
export const ENTRIES = Object.freeze(['all', 'own']);

/** The anoSkills whose button can be made to work on one's own entries alone, or on one's own documents. */
const WORK_ON_ENTRIES = Object.freeze(['find_entries', 'change_entries', 'make_keeper', 'ask_small_model', 'ask_large_model', 'make_document', 'list_documents']);

/** The wallet's icons that a tool can have, by their names. */
export const ICONS = Object.freeze(['photo_camera', 'menu_book', 'receipt_long', 'pets', 'style', 'restaurant', 'local_florist', 'school', 'work', 'savings', 'directions_car', 'fitness_center', 'checklist', 'sell', 'group', 'construction', 'music_note', 'travel_explore', 'medical_services', 'star']);

/** The colours of the square behind a tool's icon. */
export const COLOURS = Object.freeze(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey']);

/** The eleven keys of a tool. */
const TOOL_KEYS = Object.freeze(['title', 'icon', 'colour', 'keeps', 'full_photo', 'fields', 'buttons', 'html', 'css', 'script', 'libraries']);

/**
 * The ready-made libraries that a tool's script can use, by the names
 * under which a tool names them: three.js, Chart.js, Matter.js, Tone.js,
 * Lucide and canvas-confetti. This server keeps the names with the tool
 * and never holds a library's file: the wallet has each one's file and
 * runs it before the tool's script (web_app: public/anotool-libraries/,
 * and LIBRARY_FILES in src/app/anotool-frame.ts), and Joy's guide tells
 * her what each one is (web_app, joy/anotools.md). A name that is added
 * here is added in those two places as well.
 */
export const LIBRARIES = Object.freeze(['three', 'chart', 'matter', 'tone', 'lucide', 'confetti']);

/** The sixteen keys of a button's row. */
export const ROW_KEYS = Object.freeze(['name', 'skill', 'form', 'list', 'instruction', 'fills', 'answer', 'web_search', 'with_photo', 'sort_by', 'newest_first', 'delete', 'layout', 'stays', 'picture', 'keeps_form']);

/** The eighteen keys of a button's row of an anoCloudTool. */
const CLOUD_ROW_KEYS = Object.freeze([...ROW_KEYS, 'who', 'entries']);

/** The bounds of a tool. They stand here and are no settings: another number would change what a tool is. */
export const LIMITS = Object.freeze({ fields: 12, buttons: 20, htmlBytes: 20_000, cssBytes: 20_000, scriptBytes: 40_000, title: 40, label: 40, instruction: 2000, choices: 30, choice: 40, layouts: 20, layoutName: 40, pictures: 5, askBoxes: 20, documentBoxes: 20 });

/** The most sentences that one check answers, and the most of them that the reader of the page says. */
const SENTENCES_MAX = 20;
const PAGE_SENTENCES_MAX = 12;

/** A piece of the tool that a sentence quotes is cut at this many characters, and a list of names at this many names. */
const SHOWN_MAX_CHARS = 60;
const LISTED_MAX = 20;

/** The elements that a tool's page can hold. */
const ELEMENTS = new Set(['div', 'section', 'header', 'footer', 'main', 'article', 'nav', 'h1', 'h2', 'h3', 'h4', 'p', 'span', 'strong', 'em', 'b', 'i', 'small', 'br', 'hr', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'form', 'label', 'input', 'textarea', 'select', 'option', 'button', 'template', 'img', 'details', 'summary', 'fieldset', 'legend', 'canvas', 'svg']);
const VOID = new Set(['br', 'hr', 'input', 'img']);
/** The elements that an svg in a tool's page can hold, the parts of a drawing: each by its name as the reader has it, in small letters, with the name as it is written. A browser makes a tag's name small as well, and gives an svg's elements their capitals back. */
const SVG_ELEMENTS = new Map(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'g', 'defs', 'use', 'symbol', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'marker'].map((name) => [name.toLowerCase(), name]));
/** The attributes that an element of a tool's page can have, beside every name that begins with aria- and the data- attributes below. Inside an svg there is a rule in the place of this list (the check of the attributes). */
const ATTRIBUTES = new Set(['class', 'id', 'for', 'name', 'type', 'value', 'placeholder', 'checked', 'selected', 'disabled', 'required', 'min', 'max', 'step', 'rows', 'cols', 'maxlength', 'accept', 'hidden', 'open', 'colspan', 'rowspan', 'alt', 'title', 'lang', 'dir', 'role', 'inputmode', 'autocomplete', 'autocapitalize', 'enterkeyhint', 'pattern', 'tabindex', 'width', 'height']);
/** The attributes that name an address, beside href: inside an svg none of them is taken. Outside an svg none of them is on the list of attributes. */
const ADDRESS_ATTRIBUTES = new Set(['src', 'srcset', 'action', 'formaction', 'poster', 'background', 'ping', 'cite', 'data', 'manifest', 'codebase', 'longdesc', 'usemap', 'srcdoc']);
const DATA = new Set(['data-form', 'data-button', 'data-answer', 'data-list', 'data-field', 'data-photo', 'data-day', 'data-tick', 'data-count', 'data-sum', 'data-kinds', 'data-of', 'data-title', 'data-layouts', 'data-picture']);
/** The data- attributes of an anoCloudTool's page: the same, a part for the owner alone, a list of the people, and who saved and changed an entry. */
const CLOUD_DATA = new Set([...DATA, 'data-owner', 'data-people', 'data-saved-by', 'data-changed', 'data-changed-by', 'data-changed-day']);
/** The types of an input in a tool's page. The wallet reads every one of them but file as a box of a form (web_app, src/anotool-kit.js). password is not among them: a tool has no login of its own, and a box that hides what is typed invites a member to type a secret into a tool. */
const INPUT_TYPES = new Set(['text', 'number', 'date', 'file', 'checkbox', 'radio', 'search', 'hidden', 'tel', 'email', 'url', 'time', 'datetime-local', 'month', 'week', 'range', 'color']);

/** Why an element is not allowed, for the kinds of element that have a reason of their own. */
const NO_SCRIPT_ELEMENT = 'A tool\'s page holds no script element: the tool\'s one script goes into "script".';
const CSS_PLACE = 'The CSS goes into the tool\'s "css", not into the page.';
const NO_LINK = "A tool's page holds no link: a tap on a link would take the tool's page away. For parts of a page use tabs made with radio inputs and labels, or let the tool's script show and hide them.";
const NO_PAGE_INSIDE = "A tool's page holds no page and no program of another kind inside it.";
const NO_SOUND_FILE = "A tool loads no sound file and no video file. The tool's script makes sound with the Web Audio API.";

/** Names that a box can have and that are no field: the photo, a search by a sentence, a document's title and words, the day, and a tab. */
const RESERVED = new Set(['photo', 'sentence', 'title', 'words', 'day', 'day_from', 'day_to', 'tab']);

/** The filter box of an anoCloudTool that asks who saved an entry. No field of such a tool has this name. */
const SAVED_BY = 'saved_by';

/** The name of a field, of a button and of a picture of the tool's own: 1 to 20 small letters, digits or underscores, the first a letter. */
const NAME = /^[a-z][a-z0-9_]{0,19}$/;

/** The name of a box whose text goes to a model or into a document: the form that a press holds such a name to (anotools.ask.js, anotools.documents.js). */
const BOX_NAME = /^[a-z][a-z0-9_]{0,23}$/;

/** The name of a form and of a list. Typed words are saved under such a name and under no other (anotools.typed.js), and a button that makes a layout is told the lists' names in this form (anotools.layouts.js). */
const PAGE_NAME = /^[a-z][a-z0-9_]{0,23}$/;

/** A control character or a line break of any kind: no layout's name holds one (isLayoutName in anotools.layouts.js, whose rule this is). */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The character with the number 0. The database keeps no text that holds one. */
const NULL_CHARACTER = String.fromCharCode(0);

/**
 * A piece of the tool as a sentence quotes it: a text as it is, or its
 * first 60 characters and a mark that it goes on; a number, true, false
 * or nothing as JavaScript writes it; and a list or an object, which no
 * place that a sentence quotes may hold, as "(a list)" or "(an object)",
 * with no look into it, however much it holds.
 */
export function shown(value) {
  const text = typeof value === 'string' ? value
    : Array.isArray(value) ? '(a list)'
    : value !== null && (typeof value === 'object' || typeof value === 'function') ? '(an object)'
    : String(value);
  if (text.length <= SHOWN_MAX_CHARS) return text;
  // A character can take two places of a text, so the first 120 places hold at least 60 characters.
  const letters = Array.from(text.slice(0, SHOWN_MAX_CHARS * 2));
  if (text.length <= SHOWN_MAX_CHARS * 2 && letters.length <= SHOWN_MAX_CHARS) return text;
  return `${letters.slice(0, SHOWN_MAX_CHARS).join('')}…`;
}

/** The first `most` characters of a text, counted as characters, so that the cut never leaves half of one. */
function firstCharacters(text, most) {
  return Array.from(text.slice(0, most * 2)).slice(0, most).join('');
}

/** Names as a sentence lists them: with a comma between them, the first 20 of them, and a mark when there are more. */
function listed(names) {
  const all = [...names];
  return all.length <= LISTED_MAX ? all.map(shown).join(', ') : `${all.slice(0, LISTED_MAX).map(shown).join(', ')}, …`;
}

/**
 * What a value holds that the database cannot keep, anywhere in it, in a
 * text or in a key of an object: { nul, half }. `nul` is the character
 * with the number 0, which PostgreSQL takes in no text. `half` is half
 * of a character that is written as two halves (a lone surrogate), which
 * PostgreSQL takes in no JSON value, and a tool's fields and its
 * buttons' settings are kept as JSON.
 */
function cannotBeKept(value) {
  const found = { nul: false, half: false };
  const look = (text) => {
    if (text.includes(NULL_CHARACTER)) found.nul = true;
    if (!text.isWellFormed()) found.half = true;
  };
  const open = [value];
  while (open.length > 0) {
    const one = open.pop();
    if (typeof one === 'string') look(one);
    else if (Array.isArray(one)) {
      for (const item of one) open.push(item);
    } else if (one !== null && typeof one === 'object') {
      for (const [key, item] of Object.entries(one)) {
        look(key);
        open.push(item);
      }
    }
  }
  return found;
}

/**
 * The page's HTML as a tree, or the sentences that say why it is none.
 * The page is held to a plain form: elements with their end tags (a
 * slash at the end of a tag is no end tag, but inside an svg, where a
 * browser reads it as one), every attribute's value in double quotes,
 * no comment. Returns { nodes,
 * problems }. `nodes` are the page's elements in the order of the page,
 * each { tag, name, attributes, children, hasText, parent, template,
 * inTemplate, inOwner, inSvg, form, lists }: `tag` is the element's name
 * in small letters, and `name` the name as a sentence shows it, which
 * for a part of a drawing has its capitals; `attributes` is a Map;
 * `hasText` says
 * whether words stand right inside the element; `template` is the
 * nearest <template>
 * that the element stands in, or null; `inOwner` says whether it, or an
 * element around it, carries data-owner; `inSvg` says whether it stands
 * inside an <svg>; `form` is the nearest <form> that
 * it stands in, or null; and `lists` are the elements around it that
 * carry data-list, the outermost first. `problems` holds 12 sentences at
 * the most.
 */
function parsePage(html) {
  const problems = [];
  const nodes = [];
  const root = { tag: '#root', attributes: new Map(), children: [], template: null, inOwner: false, form: null, lists: [] };
  const stack = [root];
  let at = 0;
  const fail = (sentence) => {
    if (problems.length < PAGE_SENTENCES_MAX) problems.push(sentence);
  };
  while (at < html.length) {
    const open = html.indexOf('<', at);
    // Words between two tags stand in the element that is open there.
    const within = stack.at(-1);
    if (within !== root && !within.hasText && html.slice(at, open === -1 ? html.length : open).trim() !== '') within.hasText = true;
    if (open === -1) break;
    if (html.startsWith('<!--', open)) {
      fail("The page holds a comment (<!-- ... -->). A tool's page holds no comment: take it out.");
      const end = html.indexOf('-->', open);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', open)) {
      fail("The page holds a <!doctype> or another <! ... > line. Write only the elements that stand inside the page's body.");
      const end = html.indexOf('>', open);
      at = end === -1 ? html.length : end + 1;
      continue;
    }
    const close = html.indexOf('>', open);
    if (close === -1) {
      fail(`A "<" near "${firstCharacters(html.slice(open, open + 60), 30)}" has no ">" after it. In a text, write &lt; for the sign "<".`);
      break;
    }
    const inside = html.slice(open + 1, close);
    at = close + 1;
    if (inside.startsWith('/')) {
      const tag = inside.slice(1).trim().toLowerCase();
      const top = stack.at(-1);
      if (top === root || top.tag !== tag) {
        fail(`The end tag </${shown(tag)}> does not close the element that is open there${top === root ? ' (no element is open)' : `, which is <${shown(top.name)}>`}. Close every element in the order in which they were opened.`);
        // The innermost open element of that name is closed, with what stands open inside it.
        let index = stack.length - 1;
        while (index > 0 && stack[index].tag !== tag) index -= 1;
        if (index > 0) stack.length = index;
      } else stack.pop();
      continue;
    }
    const match = /^([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'=<>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)$/.exec(inside);
    if (match === null) {
      fail(`"<${firstCharacters(inside, 60)}>" is not a tag that can be read. Write a tag as <name attribute="value">, and write &lt; for a "<" in a text.`);
      continue;
    }
    const tag = match[1].toLowerCase();
    // What stands inside an <svg>, and the svg element itself, a browser reads by an svg's own rules: there a slash at the end of a tag ends the element.
    const inSvg = stack.at(-1).tag === 'svg' || stack.at(-1).inSvg === true;
    // Everywhere else a browser reads a slash at the end of a tag as nothing, so such an element would stay open and take in what follows it. An element that a page may not hold gets its own sentence further down, and no advice here.
    if (match[3] === '/' && !VOID.has(tag) && ELEMENTS.has(tag) && tag !== 'svg' && !inSvg) fail(`<${shown(tag)} ... /> ends with a slash, and a slash closes no element. Only <br>, <hr>, <input> and <img> stand alone: write <${shown(tag)}></${shown(tag)}>. (Inside an <svg> a tag can end with a slash.)`);
    const attributes = new Map();
    for (const part of match[2].matchAll(/\s+([^\s"'=<>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g)) {
      const name = part[1].toLowerCase();
      let value = part[2] ?? '';
      if (part[2] !== undefined && !value.startsWith('"')) fail(`In <${shown(tag)}>, the value of ${shown(name)} is not in double quotes. Write ${shown(name)}="..." .`);
      if (value.startsWith('"') || value.startsWith("'")) value = value.slice(1, -1);
      if (attributes.has(name)) fail(`In <${shown(tag)}>, the attribute ${shown(name)} stands twice.`);
      attributes.set(name, value);
    }
    const parent = stack.at(-1);
    const template = parent.tag === 'template' ? parent : parent.template;
    const node = {
      tag,
      name: inSvg ? (SVG_ELEMENTS.get(tag) ?? tag) : tag,
      attributes,
      children: [],
      hasText: false,
      template,
      inTemplate: template !== null,
      inOwner: parent.inOwner || attributes.has('data-owner'),
      inSvg,
      parent,
      form: parent.tag === 'form' ? parent : parent.form,
      lists: parent.attributes.has('data-list') ? [...parent.lists, parent] : parent.lists,
    };
    parent.children.push(node);
    nodes.push(node);
    if (!VOID.has(tag) && match[3] !== '/') stack.push(node);
  }
  if (stack.length > 1) fail(`The element <${shown(stack.at(-1).name)}> is never closed. Every element but <br>, <hr>, <input> and <img> needs its end tag, or inside an <svg> a slash at the end of its tag.`);
  return { nodes, problems };
}

/**
 * The CSS without its comments: a space stands in the place of each. A
 * comment that is never closed runs to the end, as a browser reads it,
 * and the two signs that open a comment open none inside a string, which
 * ends at its quote or at the end of its line.
 */
function withoutComments(css) {
  const kept = [];
  let from = 0;
  let quote = null;
  for (let at = 0; at < css.length; at += 1) {
    const letter = css[at];
    if (quote !== null) {
      if (letter === quote || letter === '\n') quote = null;
    } else if (letter === '"' || letter === "'") quote = letter;
    else if (letter === '/' && css[at + 1] === '*') {
      kept.push(css.slice(from, at));
      const close = css.indexOf('*/', at + 2);
      if (close === -1) return kept.join(' ');
      at = close + 1;
      from = close + 2;
    }
  }
  kept.push(css.slice(from));
  return kept.join(' ');
}

/**
 * What is wrong with a tool's one script as JavaScript, as one sentence,
 * or null. The script is compiled and never run: Node's own reader takes
 * the text as the body of the function in which the wallet runs it,
 * `(async (anotool) => { ... })`, so `await` and `return` may stand at
 * its top. A fault is told in the reader's own words, with the number
 * of the script's line and the line itself, cut short. A fault that the
 * reader meets only where the script ends, such as a bracket that is
 * never closed, is told with the line after the script's last one,
 * which reads `})`: the end of the function around the script. A fault
 * that the reader places in the line before the script's first, the
 * head of that function, is told without a place. A text that the
 * reader gives up on with another error than a fault of the text, such
 * as brackets nested thousands deep, gets the sentence with no words of
 * the reader.
 */
function scriptProblem(script) {
  try {
    new vm.Script(`(async (anotool) => {\n${script}\n})`, { filename: 'script' });
    return null;
  } catch (err) {
    if (!(err instanceof SyntaxError)) return 'The script cannot be read as JavaScript.';
    // Node writes the place in front of the error: "script:LINE", the line itself, and a mark under it. The script begins on the second line of what was compiled.
    const place = /^script:(\d+)\n([^\n]*)/.exec(typeof err.stack === 'string' ? err.stack : '');
    const line = place === null ? 0 : Number(place[1]) - 1;
    const where = line < 1 ? '' : ` Line ${line}: "${shown(place[2].trim())}".`;
    // Some of the reader's sentences end with a full stop of their own.
    return `The script cannot be read as JavaScript: ${shown(String(err.message).replace(/\.$/, ''))}.${where} Correct it and hand the whole tool over again.`;
  }
}

/** True when the value of an attribute holds url( ... ) with anything but a part of the same page, url(#name). Every url( of the value is looked at. */
function namesAddress(value) {
  return [...value.matchAll(/url\(/gi)].some((found) => !/^url\(\s*(["']?)#[^\s"'()]+\1\s*\)/i.test(value.slice(found.index)));
}

/** The sentences that say what is wrong with the CSS, or none. */
function cssProblems(css) {
  const problems = [];
  const bytes = Buffer.byteLength(css, 'utf8');
  if (bytes > LIMITS.cssBytes) problems.push(`The CSS has ${bytes} bytes. It may have ${LIMITS.cssBytes} at the most: make it shorter.`);
  const low = css.toLowerCase();
  if (low.includes('url(')) problems.push('The CSS holds url( ... ). A tool loads nothing from any address: no picture, no font. Take every url( out.');
  if (low.includes('@import')) problems.push('The CSS holds @import. A tool loads no other style sheet: take it out.');
  if (low.includes('@font-face')) problems.push('The CSS holds @font-face. A tool loads no font: use system-ui or sans-serif.');
  if (css.includes('\\')) problems.push('The CSS holds a backslash. Write the CSS without backslash escapes.');
  if (css.includes('<')) problems.push('The CSS holds the sign "<". The CSS is CSS alone, with no tag in it.');
  if (low.includes('expression(') || low.includes('javascript:')) problems.push('The CSS holds a script (expression( or javascript:). CSS holds no script: take it out.');
  // image-set( names an address without url(. It is looked for as a browser reads the CSS, without its comments.
  if (withoutComments(low).includes('image-set(')) problems.push('The CSS holds image-set( ... ). A tool loads nothing from any address: take it out.');
  return problems;
}

/**
 * The check. `tool` is what a hand-over brings, an object with the eleven
 * keys. `layoutNames` is the names of the layouts that the tool has once
 * this hand-over is written, and `cloud` says whether the tool is an
 * anoCloudTool. Returns { problems, names }.
 *
 * `problems` is the list of sentences, empty when the tool is taken.
 *
 * `names` is the names that the tool's layouts may use, read from the
 * tool as it was handed over: { boxes, lists, fields, pictures }. The
 * boxes are those of the forms of the tool's buttons that make
 * documents, without the list of layouts and without a photo box; the
 * lists are those buttons' lists; the fields are the tool's, each
 * { name, kind }; and the pictures are the names under which its
 * buttons save a picture of the tool's own. It is null when the page was
 * not read, because it is longer than a page may be.
 *
 * Never throws, whatever JSON can carry in the eleven keys, in the place
 * of a tool or in the place of the layouts' names.
 */
export function checkTool(given, givenNames = [], cloud = false) {
  const problems = [];
  // A sentence can quote a piece of the tool that holds half of a character: it goes out with a mark in that place, so that every sentence is a text that can be sent on.
  const say = (sentence) => {
    if (problems.length < SENTENCES_MAX) problems.push(sentence.isWellFormed() ? sentence : sentence.toWellFormed());
  };
  if (given === null || typeof given !== 'object' || Array.isArray(given)) return { problems: ['What was handed over is no tool: a tool is an object with the eleven keys.'], names: null };
  const tool = given;
  const layoutNames = Array.isArray(givenNames) ? givenNames : [];
  const isText = (v) => typeof v === 'string';
  const filled = (v) => isText(v) && v !== '';
  const isRow = (row) => row !== null && typeof row === 'object';
  const kinds = cloud ? CLOUD_KINDS : KINDS;
  const rowKeys = cloud ? CLOUD_ROW_KEYS : ROW_KEYS;
  const dataNames = cloud ? CLOUD_DATA : DATA;

  // What the database cannot keep. A layout's name that holds half of a character gets its own sentence below.
  const inTool = cannotBeKept(tool);
  if (inTool.nul || cannotBeKept(layoutNames).nul) say('A text of the tool holds the character with the number 0 (a null character), which cannot be saved. Take it out.');
  if (inTool.half) say('A text of the tool holds half of a character that is written as two halves (a lone surrogate), which cannot be saved. Write the character whole, or take it out.');

  // The tool's own lines.
  const strange = Object.keys(tool).filter((key) => !TOOL_KEYS.includes(key));
  if (strange.length > 0) say(`The tool has ${strange.length === 1 ? 'the key' : 'the keys'} ${listed(strange)}, which a tool does not have. The keys are: ${TOOL_KEYS.join(', ')}.`);
  if (!isText(tool.title) || tool.title.trim() === '' || Array.from(tool.title).length > LIMITS.title) say(`The title has to be 1 to ${LIMITS.title} characters.`);
  if (!ICONS.includes(tool.icon)) say(`The icon "${shown(tool.icon)}" is not one of the wallet's icons. Take one of: ${ICONS.join(', ')}.`);
  if (!COLOURS.includes(tool.colour)) say(`The colour "${shown(tool.colour)}" is not on the list. Take one of: ${COLOURS.join(', ')}.`);
  if (!['one_year', 'no_end'].includes(tool.keeps)) say('"keeps" is one_year or no_end.');
  if (typeof tool.full_photo !== 'boolean') say('"full_photo" is true or false.');

  // The fields.
  if (!Array.isArray(tool.fields)) say('"fields" is a list: the tool\'s fields, each with name, label, kind and choices, or an empty list.');
  const fields = Array.isArray(tool.fields) ? tool.fields : [];
  if (fields.length > LIMITS.fields) say(`The tool has ${fields.length} fields. A tool has ${LIMITS.fields} at the most.`);
  const fieldByName = new Map();
  for (const field of fields) {
    if (field === null || typeof field !== 'object') {
      say('A field is an object with name, label, kind and choices.');
      continue;
    }
    if (!isText(field.name) || !NAME.test(field.name)) say(`The field name "${shown(field.name)}" is not allowed: a name is 1 to 20 small letters, digits or underscores and starts with a letter.`);
    else if (RESERVED.has(field.name) || (cloud && field.name === SAVED_BY)) say(`"${field.name}" cannot be a field's name: the page uses that name for something else. Take another name.`);
    else if (/_(min|max)$/.test(field.name)) say(`The field name "${field.name}" ends in _min or _max. A filter box of that name asks for a least or a most of another field: take a name that does not end that way.`);
    else if (fieldByName.has(field.name)) say(`The field "${field.name}" stands twice in the fields.`);
    else fieldByName.set(field.name, field);
    if (!kinds.includes(field.kind)) say(`The field "${shown(field.name)}" has the kind "${shown(field.kind)}". A kind is one of: ${kinds.join(', ')}.`);
    if (cloud && !WHO.includes(field.who)) say(`The field "${shown(field.name)}" needs "who": everybody, when everybody in the tool sees it, or owner, when the owner alone does.`);
    if (!isText(field.label) || field.label.trim() === '' || Array.from(field.label).length > LIMITS.label) say(`The field "${shown(field.name)}" needs a label of 1 to ${LIMITS.label} characters.`);
    const choices = Array.isArray(field.choices) ? field.choices : [];
    if (field.kind !== 'choice' && !Array.isArray(field.choices)) say(`The field "${shown(field.name)}" needs "choices": a list, which is empty for a field that is no choice.`);
    if (field.kind === 'choice' && (choices.length < 2 || choices.length > LIMITS.choices)) say(`The field "${shown(field.name)}" is of the kind choice and needs 2 to ${LIMITS.choices} choices.`);
    if (field.kind !== 'choice' && choices.length > 0) say(`The field "${shown(field.name)}" is of the kind ${shown(field.kind)} and has choices. Only a field of the kind choice has choices: give it an empty list.`);
    if (field.kind === 'choice' && choices.some((choice) => !isText(choice) || choice.trim() === '' || choice !== choice.trim() || Array.from(choice).length > LIMITS.choice)) say(`A choice of the field "${shown(field.name)}" is empty, has a space around it or is longer than ${LIMITS.choice} characters.`);
    if (field.kind === 'choice' && new Set(choices).size !== choices.length) say(`A choice of the field "${shown(field.name)}" stands twice in its choices.`);
  }

  // The layouts' names. What a layout holds is checked elsewhere.
  if (layoutNames.length > LIMITS.layouts) say(`The tool would have ${layoutNames.length} layouts. A tool has ${LIMITS.layouts} at the most: take some away with remove_layouts.`);
  for (const name of layoutNames) {
    if (!isText(name) || name === '' || name !== name.trim() || !name.isWellFormed() || CONTROL.test(name) || Array.from(name).length > LIMITS.layoutName) say(`The layout name "${shown(name)}" is not allowed: a name is 1 to ${LIMITS.layoutName} characters in one line, with no space around it.`);
  }
  if (new Set(layoutNames).size !== layoutNames.length) say('Two layouts have one name. Each layout has a name of its own.');

  // The page.
  const html = isText(tool.html) ? tool.html : '';
  const css = isText(tool.css) ? tool.css : '';
  if (!isText(tool.css)) say('"css" is a text: the tool\'s CSS.');
  if (html.trim() === '') say('The tool has no page: "html" is empty.');
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  if (htmlBytes > LIMITS.htmlBytes) say(`The page has ${htmlBytes} bytes of HTML. It may have ${LIMITS.htmlBytes} at the most: make it shorter.`);
  for (const sentence of cssProblems(css)) say(sentence);
  // The tool's one script. A tool that has none carries an empty text.
  const script = isText(tool.script) ? tool.script : '';
  if (!isText(tool.script)) say('"script" is a text: the tool\'s one script, or an empty text for a tool that has none.');
  const scriptBytes = Buffer.byteLength(script, 'utf8');
  if (scriptBytes > LIMITS.scriptBytes) say(`The script has ${scriptBytes} bytes. It may have ${LIMITS.scriptBytes} at the most: make it shorter.`);
  else if (script.trim() !== '') {
    const wrong = scriptProblem(script);
    if (wrong !== null) say(wrong);
  }
  // In a tool with a script, a button, a form, a box and a data- attribute of the page can be the script's own, and a row can be one that only the script presses.
  const scripted = script.trim() !== '';
  // The libraries that the tool's script uses, by their names.
  if (!Array.isArray(tool.libraries)) say('"libraries" is a list: the names of the libraries that the tool\'s script uses, or an empty list.');
  const libraries = Array.isArray(tool.libraries) ? tool.libraries : [];
  for (const name of new Set(libraries)) if (!LIBRARIES.includes(name)) say(`The library "${shown(name)}" is not on the list. The libraries are: ${LIBRARIES.join(', ')}.`);
  if (new Set(libraries).size !== libraries.length) say('A library stands twice in "libraries". Name each library once.');
  if (libraries.length > 0 && !scripted) say('The tool names a library and has no script. Only a script uses a library: give "libraries" an empty list.');
  // A page that is too long is not read: its length is its problem.
  if (htmlBytes > LIMITS.htmlBytes) return { problems, names: null };
  const { nodes, problems: pageProblems } = parsePage(html);
  for (const sentence of pageProblems) say(sentence);

  // What every element of the page says about the lists around it and about the places for an answer, also an element that a page may not hold.
  const answersIn = new Map(); // a list's <template> -> the names of the places for an answer in it
  const answersAnywhere = new Set();
  for (const node of nodes) {
    if (node.attributes.has('data-title')) for (const list of node.lists) list.holdsTitle = true;
    if (node.attributes.has('data-tick')) for (const list of node.lists) list.holdsTick = true;
    if (['data-field', 'data-photo', 'data-tick', 'data-changed', 'data-changed-by', 'data-changed-day'].some((mark) => node.attributes.has(mark))) for (const list of node.lists) list.holdsEntryPart = true;
    if (node.attributes.has('data-answer')) {
      answersAnywhere.add(node.attributes.get('data-answer'));
      if (node.template !== null) {
        if (!answersIn.has(node.template)) answersIn.set(node.template, new Set());
        answersIn.get(node.template).add(node.attributes.get('data-answer'));
      }
    }
  }

  const forms = new Map(); // name -> node
  const lists = new Map();
  const answersOutside = new Map(); // a place outside every template: name -> how many
  const usedButtons = new Set();
  const buttonNodes = new Map(); // a button's name -> the page's buttons that carry it
  const once = new Set();
  const sayOnce = (key, sentence) => {
    if (once.has(key)) return;
    once.add(key);
    say(sentence);
  };
  for (const node of nodes) {
    // What stands inside an svg is a part of a drawing, by its own list.
    if (node.inSvg && !SVG_ELEMENTS.has(node.tag)) {
      const why = node.tag === 'script' ? NO_SCRIPT_ELEMENT : node.tag === 'style' ? CSS_PLACE : node.tag === 'a' ? NO_LINK : `An svg in a tool's page holds the parts of a drawing and nothing else: ${[...SVG_ELEMENTS.values()].join(', ')}.`;
      sayOnce(`element ${node.tag} in an svg`, `The element <${shown(node.name)}> inside an <svg> is not allowed. ${why}`);
      continue;
    }
    if (!node.inSvg && !ELEMENTS.has(node.tag)) {
      const why =
        node.tag === 'script' ? NO_SCRIPT_ELEMENT
        : node.tag === 'style' ? CSS_PLACE
        : node.tag === 'a' ? NO_LINK
        : ['html', 'head', 'body', 'title', 'meta', 'link', 'base'].includes(node.tag) ? "Write only what stands inside the page's body."
        : ['iframe', 'frame', 'object', 'embed'].includes(node.tag) ? NO_PAGE_INSIDE
        : ['video', 'audio'].includes(node.tag) ? NO_SOUND_FILE
        : SVG_ELEMENTS.has(node.tag) ? `It is a part of a drawing: it stands inside an <svg>.`
        : "It is not on the list of elements that a tool's page can hold.";
      sayOnce(`element ${node.tag}`, `The element <${shown(node.tag)}> is not allowed. ${why}`);
      continue;
    }
    // The svg element and what stands inside it have a rule for their attributes in the place of the list.
    const drawn = node.tag === 'svg' || node.inSvg;
    for (const [name, value] of node.attributes) {
      if (name.startsWith('on')) say(`<${node.name}> has the attribute ${shown(name)}. No handler is written into an attribute: take it out. A button works through data-button, or the tool's script listens to it with addEventListener.`);
      else if (name === 'style') sayOnce('style attribute', `<${node.name}> has a style attribute. Write the CSS into the tool's "css" and give the element a class.`);
      else if (drawn) {
        if (name === 'href' || name === 'xlink:href') {
          if (!/^#\S+$/.test(value)) say(`<${node.name}> has ${name}="${shown(value)}". Inside an svg, ${name} names a part of the same page and nothing else: write ${name}="#name", with the id of that part.`);
        } else if (ADDRESS_ATTRIBUTES.has(name)) say(`<${node.name}> has the attribute ${shown(name)}, which names an address. A tool's page names no address.`);
        else if (namesAddress(value)) say(`In <${node.name}>, ${shown(name)} holds url( ... ) with an address. Inside an svg, url( ) names a part of the same page and nothing else: write url(#name), with the id of that part.`);
      } else if (name.startsWith('aria-')) continue;
      else if (name.startsWith('data-')) {
        // In a tool with a script, a data- attribute that the wallet does not know is the script's own.
        if (!dataNames.has(name) && !scripted) say(`<${node.tag}> has the attribute ${shown(name)}, which the wallet does not know. The data- attributes are: ${[...dataNames].join(', ')}. (Only a tool with a script has data- attributes of its own: the script reads those.)`);
      } else if (!ATTRIBUTES.has(name)) say(`<${node.tag}> has the attribute ${shown(name)}, which is not allowed${name === 'href' || name === 'xlink:href' || ADDRESS_ATTRIBUTES.has(name) ? ": a tool's page names no address" : ''}.`);
      else if ((name === 'value' || name === 'placeholder' || name === 'title' || name === 'alt') && value.length > 400) say(`In <${node.tag}>, ${name} is longer than 400 characters.`);
    }
    const a = (name) => node.attributes.get(name);
    // The wallet repeats a template once for each entry, so an id would stand in the page once a row, and a label's "for" would find the first row's box.
    if (node.inTemplate && (node.attributes.has('id') || node.attributes.has('for'))) sayOnce('id in template', `<${node.tag}> inside a list's <template> has an id or a for attribute. The wallet repeats the template once for each entry, so an id would stand in the page many times: take id and for out there, and write a <label> around its box.`);
    if (node.tag === 'input') {
      const type = a('type') ?? 'text';
      if (!INPUT_TYPES.has(type)) say(`<input type="${shown(type)}"> is not allowed. The types are: ${[...INPUT_TYPES].join(', ')}.`);
      if (type === 'file') {
        if (a('name') !== 'photo') say('The box that picks a photo is <input type="file" name="photo" accept="image/*">: its name has to be photo.');
        if (a('accept') !== 'image/*') say('The box that picks a photo needs accept="image/*".');
      }
    }
    if (node.tag === 'img') {
      const photo = node.attributes.has('data-photo');
      const picture = node.attributes.has('data-picture');
      if (photo === picture) say('An <img> in a tool\'s page is an entry\'s photo, <img data-photo alt=""> inside a list\'s <template>, or a picture of the tool\'s own, <img data-picture="name" alt="">. It carries one of the two and nothing that names an address.');
      else if (photo && !node.inTemplate) say("<img data-photo> stands outside a <template>. An entry's photo is shown inside the <template> of a list.");
    }
    if (node.tag === 'button' && a('type') !== undefined && a('type') !== 'button') say('A button is <button type="button" data-button="...">.');
    if (node.tag === 'button' && !node.attributes.has('data-button') && !scripted) say('A <button> has no data-button. Every button names its row: <button type="button" data-button="name">. (Only a tool with a script has buttons without it: the script handles those.)');
    if (node.attributes.has('data-button')) {
      if (node.tag !== 'button') say(`data-button stands on a <${node.tag}>. It belongs on a <button>.`);
      usedButtons.add(a('data-button'));
      if (!buttonNodes.has(a('data-button'))) buttonNodes.set(a('data-button'), []);
      buttonNodes.get(a('data-button')).push(node);
    }
    if (node.attributes.has('data-form')) {
      if (node.tag !== 'form') say(`data-form stands on a <${node.tag}>. It belongs on a <form>.`);
      else {
        // Typed words are saved under a form's name, and under a name of another form they are refused, with nothing said to the member.
        if (!PAGE_NAME.test(a('data-form'))) say(`The form name "${shown(a('data-form'))}" is not allowed: a form's name is 1 to 24 small letters, digits or underscores and starts with a letter.`);
        if (forms.has(a('data-form'))) say(`Two forms are named "${shown(a('data-form'))}". Each form has a name of its own.`);
        else forms.set(a('data-form'), node);
      }
    }
    // In a tool with a script, a form without data-form is the script's own: the wallet reads no box of it.
    if (node.tag === 'form' && !node.attributes.has('data-form') && !scripted) say('A <form> has no data-form. Every form has a name: <form data-form="name">. (Only a tool with a script has forms without it: the script reads those.)');
    // The wallet never reads a form inside a row of a list, and a list that is itself a form breaks the way the wallet fills its rows.
    if (node.tag === 'form' && node.inTemplate) sayOnce('form in template', "A <form> stands inside a list's <template>. The wallet never reads a form inside a row: put the form outside the list. A button inside the template still works on its row's entry.");
    if (node.attributes.has('data-list')) {
      // A list's ticks are saved under its name, and a button that makes a layout is told it.
      if (!PAGE_NAME.test(a('data-list'))) say(`The list name "${shown(a('data-list'))}" is not allowed: a list's name is 1 to 24 small letters, digits or underscores and starts with a letter.`);
      if (node.tag === 'form') say(`The list "${shown(a('data-list'))}" is a <form>. A list is a <div>, <ul>, <table> or <tbody>, never a form.`);
      if (node.inTemplate) say(`The list "${shown(a('data-list'))}" stands inside another list's <template>. A list stands outside every template.`);
      if (lists.has(a('data-list'))) say(`Two lists are named "${shown(a('data-list'))}". Each list has a name of its own.`);
      else lists.set(a('data-list'), node);
      if (node.children.filter((child) => child.tag === 'template').length !== 1) say(`The list "${shown(a('data-list'))}" needs exactly one <template> directly inside it: the wallet repeats what stands in it once for each entry.`);
    }
    if (node.attributes.has('data-answer')) {
      // The wallet empties the place at each press, with everything that stands in it.
      if (node.children.length > 0) say(`The place data-answer="${shown(a('data-answer'))}" holds other elements. The wallet empties the place at each press: make it an empty <p> or <div> of its own.`);
      if (!node.inTemplate) answersOutside.set(a('data-answer'), (answersOutside.get(a('data-answer')) ?? 0) + 1);
    }
    if (node.attributes.has('data-field')) {
      if (!node.inTemplate) say(`data-field="${shown(a('data-field'))}" stands outside a <template>. A field's value is shown inside the <template> of a list.`);
      if (!fieldByName.has(a('data-field'))) say(`data-field="${shown(a('data-field'))}" names no field of the tool. The fields are: ${listed(fieldByName.keys()) || '(none)'}.`);
    }
    for (const mark of ['data-day', 'data-tick', 'data-title']) if (node.attributes.has(mark) && !node.inTemplate) say(`${mark} stands outside a <template>. It belongs inside the <template> of a list.`);
    if (node.attributes.has('data-tick') && !(node.tag === 'input' && a('type') === 'checkbox')) say('data-tick belongs on <input type="checkbox" data-tick>.');
    for (const mark of ['data-sum', 'data-kinds']) {
      if (!node.attributes.has(mark)) continue;
      if (!fieldByName.has(a(mark))) say(`${mark}="${shown(a(mark))}" names no field of the tool.`);
      else if (mark === 'data-sum' && fieldByName.get(a(mark)).kind !== 'number') say(`data-sum="${a(mark)}" adds up a field that is no number. Only a field of the kind number can be added up.`);
      if (!node.attributes.has('data-of')) say(`${mark} needs data-of="the list's name" beside it.`);
    }
    if (node.attributes.has('data-layouts') && !(node.tag === 'select' && a('name') === 'layout')) say('The list of layouts is <select name="layout" data-layouts></select>, inside the form of a make_document button.');
  }
  // In an anoCloudTool: the parts that say who saved and changed an entry, the list of the people, and the fields that are the owner's alone.
  const ownersField = (name) => cloud && fieldByName.get(name)?.who === 'owner';
  if (cloud) {
    const byId = new Map(nodes.filter((node) => node.attributes.has('id')).map((node) => [node.attributes.get('id'), node]));
    for (const node of nodes) {
      const a = (name) => node.attributes.get(name);
      for (const mark of ['data-saved-by', 'data-changed', 'data-changed-by', 'data-changed-day']) if (node.attributes.has(mark) && !node.inTemplate) say(`${mark} stands outside a <template>. It belongs inside the <template> of a list.`);
      if (node.attributes.has('data-people')) {
        if (node.tag !== 'select') say(`data-people stands on a <${node.tag}>. The list of the people in the tool is <select name="..." data-people></select>.`);
        else if (node.children.length > 0) say('A <select data-people> holds an <option>. The wallet fills it with the people in the tool: leave it empty.');
        else if (a('name') !== SAVED_BY && fieldByName.get(a('name'))?.kind !== 'person') say(`The <select data-people> is named "${shown(a('name'))}". It is named after a field of the kind person, or saved_by in the filter form of a list of entries.`);
      }
      if (['input', 'textarea', 'select'].includes(node.tag) && (a('name') === SAVED_BY || fieldByName.get(a('name'))?.kind === 'person') && !node.attributes.has('data-people')) say(`The box "${shown(a('name'))}" takes a person in the tool. Make it <select name="${shown(a('name'))}" data-people></select>, which the wallet fills.`);
      if (node.inOwner) continue;
      for (const mark of ['data-field', 'data-sum', 'data-kinds']) if (ownersField(a(mark))) say(`${mark}="${a(mark)}" shows a field that is the owner's alone, outside a part for the owner. Put it, with its caption, into an element with the attribute data-owner: the wallet takes that element out for everybody else.`);
      if (['input', 'textarea', 'select'].includes(node.tag) && ownersField((a('name') ?? '').replace(/_(min|max)$/, ''))) say(`The box "${a('name')}" is of a field that is the owner's alone and stands outside a part for the owner. Put it, with its label, into an element with the attribute data-owner.`);
      if (node.tag === 'label' && node.attributes.has('for') && byId.get(a('for'))?.inOwner === true) say(`The <label for="${shown(a('for'))}"> stands outside a part for the owner, and what it is for stands inside one. Give the label the attribute data-owner too.`);
    }
  }
  for (const [name, count] of answersOutside) if (count > 1) say(`Two places outside the lists carry data-answer="${shown(name)}". Each place has a name of its own.`);
  for (const node of nodes) {
    const list = node.attributes.get('data-count') ?? node.attributes.get('data-of');
    if (list !== undefined && !lists.has(list)) say(`"${shown(list)}" is named by data-count or data-of, and the page has no list of that name (data-list="${shown(list)}").`);
  }

  // What stands in a form: its boxes, each { name, node }. A form is read once.
  const boxesByForm = new Map();
  const boxesOf = (formNode) => {
    if (boxesByForm.has(formNode)) return boxesByForm.get(formNode);
    const found = [];
    // The form's elements in the order of the page, from a list of its own and not by a call that calls itself: a page can hold thousands of elements inside each other.
    const open = [...formNode.children].reverse();
    while (open.length > 0) {
      const node = open.pop();
      if (['input', 'textarea', 'select'].includes(node.tag) && node.attributes.has('name')) found.push({ name: node.attributes.get('name'), node });
      for (let index = node.children.length - 1; index >= 0; index -= 1) open.push(node.children[index]);
    }
    boxesByForm.set(formNode, found);
    return found;
  };
  for (const node of nodes) {
    if (!['input', 'textarea', 'select'].includes(node.tag)) continue;
    const type = node.attributes.get('type') ?? 'text';
    if (node.attributes.has('data-tick')) continue;
    // A box inside a row of a list is read by nothing.
    if (node.inTemplate) {
      sayOnce('box in template', `A <${node.tag}> stands inside a list's <template>. The only box of a row is the tick box, <input type="checkbox" data-tick>: put every other box into a form outside the list.`);
      continue;
    }
    const { form } = node;
    // In a tool with a script, a box outside every form that carries data-form is the script's own, as a button without data-button is: the wallet reads it nowhere, so it needs no name and no form.
    if (scripted && (form === null || !form.attributes.has('data-form'))) continue;
    // The radio input of a tab inside a form would go to a model as a box named tab.
    if (node.attributes.get('name') === 'tab' && form !== null) sayOnce('tab in form', 'A radio input named "tab" stands inside a form. The radio inputs of tabs stand outside every form, before the parts that they show.');
    if (type === 'radio' && form === null) continue;
    if (!node.attributes.has('name')) say(`A <${node.tag}> has no name. Every box has a name: a field's name, or photo.`);
    else if (form === null) say(`The box "${shown(node.attributes.get('name'))}" stands outside a form. Put every box inside a <form data-form="...">. (Only a tool with a script has boxes outside such a form: the script reads those.)`);
    // A box named sentence that carries a value would make the tool search by a sentence at every opening, with no tap.
    if (node.attributes.get('name') === 'sentence') {
      // What a box holds when the page opens: its value; the words inside a <textarea>; in a <select>, the choice that is marked as selected, or else the first one.
      const options = node.tag === 'select' ? node.children.filter((child) => child.tag === 'option') : [];
      const chosen = options.find((option) => option.attributes.has('selected')) ?? options[0] ?? null;
      const byChoice = chosen !== null && (chosen.attributes.has('value') ? chosen.attributes.get('value') !== '' : chosen.hasText);
      if (filled(node.attributes.get('value')) || (node.tag === 'textarea' && (node.hasText || node.children.length > 0))) say('The box "sentence" carries a value. Leave it empty: the member types the sentence to search by.');
      else if (byChoice) say('The box "sentence" is a <select> whose first choice carries a value, so the tool would search by it at every opening. Give its first <option> an empty value (value=""), or make the box <input type="search" name="sentence">.');
    }
  }

  // The buttons' rows.
  if (!Array.isArray(tool.buttons)) say('"buttons" is a list: one row for each button of the page.');
  const buttons = Array.isArray(tool.buttons) ? tool.buttons : [];
  if (buttons.length > LIMITS.buttons) say(`The tool has ${buttons.length} buttons. A tool has ${LIMITS.buttons} at the most.`);
  const rowByName = new Map();
  // Whether a form of the tool saves an entry with a photo: without one, no entry of the tool has a photo.
  const savesPhoto = buttons.some((row) => isRow(row) && row.skill === 'save_entry' && filled(row.form) && forms.has(row.form) && boxesOf(forms.get(row.form)).some((box) => box.name === 'photo'));
  const documentRows = buttons.filter((row) => isRow(row) && row.skill === 'make_document');
  const documentForms = new Set(documentRows.map((row) => row.form));
  const filledLists = new Set(buttons.filter((row) => isRow(row) && ['find_entries', 'list_documents'].includes(row.skill)).map((row) => row.list));
  const pictureNames = new Set();
  for (const row of buttons) {
    if (!isRow(row)) {
      say(`A button's row is an object with the ${cloud ? 'eighteen' : 'sixteen'} keys.`);
      continue;
    }
    if (!isText(row.name) || !NAME.test(row.name)) {
      say(`The button name "${shown(row.name)}" is not allowed: a name is 1 to 20 small letters, digits or underscores and starts with a letter.`);
      continue;
    }
    if (rowByName.has(row.name)) say(`The button "${row.name}" stands twice in the buttons.`);
    rowByName.set(row.name, row);
    for (const key of Object.keys(row)) if (!rowKeys.includes(key)) say(`The button "${row.name}" has the key "${shown(key)}", which a row does not have. The keys are: ${rowKeys.join(', ')}.`);
    const lacking = rowKeys.filter((key) => !Object.hasOwn(row, key));
    if (lacking.length > 0) say(`The button "${row.name}" lacks ${lacking.length === 1 ? 'the key' : 'the keys'} ${lacking.join(', ')}. A row has all ${cloud ? 'eighteen' : 'sixteen'} keys, each null, false or an empty list when the button does not use it.`);
    // The form of a row's settings: a name or null, a list of names, true or false. A setting of another kind would be written as if it were not set.
    for (const key of ['form', 'list', 'instruction', 'answer', 'sort_by', 'layout', 'picture']) if (Object.hasOwn(row, key) && row[key] !== null && !isText(row[key])) say(`In the button "${row.name}", "${key}" is ${shown(row[key])}. It is a text in quotes, or null.`);
    if (Object.hasOwn(row, 'fills') && !(Array.isArray(row.fills) && row.fills.every(isText))) say(`In the button "${row.name}", "fills" is a list of the names of boxes, each in quotes, or an empty list.`);
    // A make_document row's "stays" has its own sentence further down.
    for (const key of ['web_search', 'with_photo', 'newest_first', 'delete', 'stays', 'keeps_form']) if (Object.hasOwn(row, key) && typeof row[key] !== 'boolean' && !(key === 'stays' && row.skill === 'make_document')) say(`In the button "${row.name}", "${key}" is ${shown(row[key])}. It is true or false, without quotes.`);
    if (cloud && Object.hasOwn(row, 'who') && !WHO.includes(row.who)) say(`The button "${row.name}" needs "who": everybody, when everybody in the tool may press it, or owner, when the owner alone may.`);
    if (cloud && Object.hasOwn(row, 'entries') && !ENTRIES.includes(row.entries)) say(`The button "${row.name}" needs "entries": all, when it works on every entry, or own, when it works only on what the person who presses it saved.`);
    if (!SKILLS.includes(row.skill)) {
      say(`The button "${row.name}" names the anoSkill "${shown(row.skill)}", which is not on the list. The anoSkills are: ${SKILLS.join(', ')}.`);
      continue;
    }
    const needsForm = (why) => {
      if (!filled(row.form)) say(`The button "${row.name}" (${row.skill}) names no form. ${why}`);
      else if (!forms.has(row.form)) say(`The button "${row.name}" names the form "${shown(row.form)}", and the page has no <form data-form="${shown(row.form)}">.`);
      else return forms.get(row.form);
      return null;
    };
    const needsList = (why) => {
      if (!filled(row.list)) say(`The button "${row.name}" (${row.skill}) names no list. ${why}`);
      else if (!lists.has(row.list)) say(`The button "${row.name}" names the list "${shown(row.list)}", and the page has no data-list="${shown(row.list)}".`);
      else return lists.get(row.list);
      return null;
    };
    if (cloud && row.entries === 'own' && !WORK_ON_ENTRIES.includes(row.skill)) say(`The button "${row.name}" (${row.skill}) has "entries" own, and it works on no entry that is saved already. Set it to all.`);
    if (cloud && row.who === 'owner' && row.entries === 'own') say(`The button "${row.name}" is the owner's alone and has "entries" own. The owner's buttons work on every entry: set it to all.`);
    const used = buttonNodes.get(row.name) ?? [];
    if (cloud && row.who === 'owner' && used.some((node) => !node.inOwner)) say(`The button "${row.name}" is the owner's alone and stands outside a part for the owner. Give the <button>, or an element around it, the attribute data-owner: the wallet takes it out for everybody else.`);
    // The reverse: a button for everybody works on what stands in a part for the owner. The others do not have it in their page, and this server lets them press all the same.
    if (cloud && row.who === 'everybody') {
      const [where, what] = isText(row.form) && forms.get(row.form)?.inOwner === true ? [`its form "${row.form}" stands`, 'the form'] : isText(row.list) && lists.get(row.list)?.inOwner === true ? [`its list "${row.list}" stands`, 'the list'] : [null, null];
      if (where !== null) say(`The button "${row.name}" is for everybody, and ${where} in a part for the owner, which the wallet takes out for everybody else. Set "who" of the button to owner, or take ${what} out of that part.`);
    }
    // A row that no button of the page carries is the script's own in a tool with a script: the script hands over what a form and a list would give.
    const own = scripted && used.length === 0;
    const usedInside = used.filter((n) => n.inTemplate);
    const usedOutside = used.filter((n) => !n.inTemplate);
    if (row.keeps_form === true && !['save_entry', 'make_document'].includes(row.skill)) say(`The button "${row.name}" has keeps_form true. Only a button that saves an entry or makes a document keeps its form: set it to false.`);
    if (row.skill === 'save_entry') {
      const form = own && !filled(row.form) ? null : needsForm('It saves the boxes of a form: set "form" to that form\'s name.');
      if (form !== null) {
        const boxes = boxesOf(form);
        if (boxes.length === 0) say(`The form "${shown(row.form)}" of the button "${row.name}" has no box to save.`);
        for (const box of boxes) if (box.name !== 'photo' && !fieldByName.has(box.name)) say(`In the form "${shown(row.form)}", the box "${shown(box.name)}" is no field of the tool. "Save an entry" saves fields: name each box after a field, or add the field "${shown(box.name)}" to the fields.`);
      }
      if (usedInside.length > 0) say(`The button "${row.name}" (save_entry) stands inside a list's <template>. A button that saves stands outside the lists, with its form.`);
    } else if (row.skill === 'find_entries') {
      const list = own && !filled(row.list) ? null : needsList('It fills a list: set "list" to that list\'s name.');
      if (filled(row.form)) {
        const form = needsForm('');
        if (form !== null) {
          for (const box of boxesOf(form)) {
            const base = box.name.replace(/_(min|max)$/, '');
            if (box.name === 'sentence') {
              if (!savesPhoto) say(`The filter form "${shown(row.form)}" has the box "sentence", which searches the tool's photos, and no form of the tool saves a photo. Take the box out, or give a save form the photo box.`);
              continue;
            }
            if (['day_from', 'day_to'].includes(box.name) || (cloud && box.name === SAVED_BY)) continue;
            if (!fieldByName.has(base)) say(`In the filter form "${shown(row.form)}", the box "${shown(box.name)}" filters by no field of the tool. A filter box is named after a field (for a number or a day also field_min and field_max), or sentence, day_from, day_to${cloud ? ', saved_by' : ''}.`);
            else if (/_(min|max)$/.test(box.name) && !['number', 'day'].includes(fieldByName.get(base).kind)) say(`The filter box "${box.name}" asks for a least or a most of the field "${base}", which is no number and no day.`);
          }
        }
      }
      if (filled(row.sort_by) && row.sort_by !== 'day' && !fieldByName.has(row.sort_by)) say(`The button "${row.name}" sorts by "${shown(row.sort_by)}", which is no field of the tool. Sort by a field's name or by day.`);
      if (row.who === 'everybody' && ownersField(row.sort_by)) say(`The button "${row.name}" is for everybody and sorts by "${row.sort_by}", a field that is the owner's alone. Sort by another field or by day, or make a button of the owner's for that order.`);
      if (list !== null && usedInside.length > 0) say(`The button "${row.name}" (find_entries) stands inside a list's <template>. A button that fills a list stands outside it.`);
      if (list !== null && list.holdsTitle === true) say(`The list "${shown(row.list)}" is filled with entries by the button "${row.name}", and its <template> holds data-title, which shows a document's title. A list holds entries or documents, not both.`);
    } else if (row.skill === 'change_entries') {
      const list = own && !filled(row.list) ? null : needsList('It changes or deletes the ticked entries of a list: set "list" to that list\'s name.');
      if (row.delete === true) {
        if (filled(row.form)) say(`The button "${row.name}" deletes entries and names a form. A button that deletes names no form: set "form" to null.`);
      } else {
        const form = own && !filled(row.form) ? null : needsForm('It writes the values of a form\'s boxes into the ticked entries: set "form" to that form\'s name, or set "delete" to true for a button that deletes.');
        if (form !== null) for (const box of boxesOf(form)) if (!fieldByName.has(box.name)) say(`In the form "${shown(row.form)}" of the button "${row.name}", the box "${shown(box.name)}" is no field of the tool.`);
      }
      if (list !== null && usedOutside.length > 0 && list.holdsTick !== true) say(`The button "${row.name}" works on the ticked entries of the list "${shown(row.list)}", and that list's <template> has no tick box. Add <input type="checkbox" data-tick> to the template, or put the button inside the template to work on that one entry.`);
      if (list !== null && usedInside.some((n) => !n.lists.includes(list))) say(`The button "${row.name}" stands in the <template> of another list than "${shown(row.list)}", the list that its row names.`);
    } else if (row.skill === 'make_keeper') {
      if (usedOutside.length > 0) say(`The button "${row.name}" (make_keeper) stands outside a list's <template>. It makes one entry's photo a keeper, so it stands inside the <template>.`);
      if (!savesPhoto) say(`The button "${row.name}" makes an entry's photo a keeper, and no form of the tool saves a photo.`);
    } else if (row.skill === 'ask_small_model' || row.skill === 'ask_large_model') {
      const form = own && !filled(row.form) ? null : needsForm('It sends a form\'s boxes to the model: set "form" to that form\'s name.');
      if (!isText(row.instruction) || row.instruction.trim() === '') say(`The button "${row.name}" asks a model and has no instruction. Write into "instruction" what the model is to do with what the member typed or picked.`);
      else if (Array.from(row.instruction).length > LIMITS.instruction) say(`The instruction of the button "${row.name}" is longer than ${LIMITS.instruction} characters.`);
      const fills = Array.isArray(row.fills) ? row.fills : [];
      const hasAnswer = filled(row.answer);
      if (fills.length === 0 && !hasAnswer && !own) say(`The button "${row.name}" asks a model, and its answer goes nowhere. Either list in "fills" the boxes of the form that the answer fills, or set "answer" to the name of a place in the page (data-answer="...").`);
      // A place that is not within the button's reach takes no answer, and the question would be sent and counted all the same.
      if (hasAnswer && fills.length === 0) {
        if (usedOutside.length > 0 && !answersOutside.has(row.answer)) say(`The button "${row.name}" stands outside the lists and writes its answer to "${shown(row.answer)}", and the page has no data-answer="${shown(row.answer)}" outside the lists. A button outside the lists writes to a place outside the lists.`);
        for (const button of usedInside) if (answersIn.get(button.template)?.has(row.answer) !== true) say(`The button "${row.name}" stands inside a list's <template> and writes its answer to "${shown(row.answer)}", and that template has no data-answer="${shown(row.answer)}". A button in a row writes to a place in the same row.`);
        if (used.length === 0 && !answersOutside.has(row.answer) && !answersAnywhere.has(row.answer)) say(`The button "${row.name}" writes its answer to "${shown(row.answer)}", and the page has no data-answer="${shown(row.answer)}".`);
      }
      if (form !== null) {
        const boxes = boxesOf(form);
        const names = new Set(boxes.map((b) => b.name));
        // This server refuses a question whose boxes have other names or are more than 20.
        for (const name of names) if (name !== 'photo' && !BOX_NAME.test(name)) say(`In the form "${shown(row.form)}" of the button "${row.name}", the box "${shown(name)}" has a name that cannot go to a model: a box's name is 1 to 24 small letters, digits or underscores and starts with a letter.`);
        if ([...names].filter((name) => name !== 'photo').length > LIMITS.askBoxes) say(`The form "${shown(row.form)}" of the button "${row.name}" has more than ${LIMITS.askBoxes} boxes. A question takes ${LIMITS.askBoxes} at the most.`);
        if (new Set(fills).size !== fills.length) say(`The button "${row.name}" names a box twice in "fills".`);
        for (const name of fills) {
          if (name === 'photo') say(`The button "${row.name}" fills the box "photo". No answer fills the photo box.`);
          else if (!names.has(name)) say(`The button "${row.name}" fills the box "${shown(name)}", and the form "${shown(row.form)}" has no box of that name.`);
          else if (row.who === 'everybody' && ownersField(name)) say(`The button "${row.name}" is for everybody and fills the box "${name}", whose field is the owner's alone. Take it out of "fills", or make the button the owner's.`);
          else if (cloud && (name === SAVED_BY || fieldByName.get(name)?.kind === 'person')) say(`The button "${row.name}" fills the box "${name}", which takes a person in the tool. A model does not know who is in it: take the box out of "fills".`);
        }
        // A button inside a list's <template> sends the photo of its row's entry, which is saved already. Only a button outside every template sends a picked photo, and only that needs the photo box.
        if (row.with_photo === true && !names.has('photo') && (used.length === 0 || usedOutside.length > 0)) say(`The button "${row.name}" sends the picked photo, and the form "${shown(row.form)}" has no <input type="file" name="photo" accept="image/*">. (A button inside a list's <template> sends the photo of its row's entry and needs no photo box.)`);
      }
      if (row.with_photo === true && usedInside.length > 0 && !savesPhoto) say(`The button "${row.name}" stands in a row and sends that row's saved photo, and no form of the tool saves a photo.`);
      if (row.skill === 'ask_small_model' && row.web_search === true) say(`The button "${row.name}" asks the small model with the web search on. Only the large model can search the web: set "web_search" to false, or make it ask_large_model.`);
    } else if (row.skill === 'make_document') {
      const form = needsForm('It takes a document\'s title and texts from a form: set "form" to that form\'s name.');
      let hasChoice = false;
      if (form !== null) {
        const boxes = boxesOf(form);
        const names = new Set(boxes.map((b) => b.name));
        hasChoice = boxes.some((box) => box.node.attributes.has('data-layouts'));
        if (!names.has('title')) say(`The form "${shown(row.form)}" of the button "${row.name}" (make_document) has no box named "title". A document's form has a box named title, and any other boxes that its layouts show.`);
        const texts = [...names].filter((name) => name !== 'layout');
        for (const name of texts) if (!BOX_NAME.test(name) || name === 'photo') say(`In the form "${shown(row.form)}" of the button "${row.name}", the box "${shown(name)}" cannot be a box of a document: a box's name is 1 to 24 small letters, digits or underscores, and a document's form has no photo box.`);
        if (texts.length > LIMITS.documentBoxes) say(`The form "${shown(row.form)}" of the button "${row.name}" has more than ${LIMITS.documentBoxes} boxes. A document takes ${LIMITS.documentBoxes} at the most.`);
      }
      if (filled(row.list)) {
        const list = needsList('');
        if (list !== null && list.holdsTick !== true && !own) say(`The button "${row.name}" puts the ticked entries of the list "${shown(row.list)}" into a document, and that list's <template> has no tick box. Add <input type="checkbox" data-tick> to the template.`);
      }
      if (filled(row.layout)) {
        if (!layoutNames.includes(row.layout)) say(`The button "${row.name}" names the layout "${shown(row.layout)}", and the tool has no layout of that name. Its layouts are: ${listed(layoutNames) || '(none)'}. Hand the layout over in "layouts".`);
      } else if (!hasChoice) say(`The button "${row.name}" (make_document) names no layout, and its form has no list of layouts. Set "layout" to a layout's name, or put <select name="layout" data-layouts></select> into its form so that the member picks one.`);
      if (typeof row.stays !== 'boolean') say(`The button "${row.name}" (make_document) needs "stays": true when a finished document stays as it was made, false when it follows later changes.`);
      if (usedInside.length > 0) say(`The button "${row.name}" (make_document) stands inside a list's <template>. It stands outside the lists, with its form.`);
    } else if (row.skill === 'list_documents') {
      const list = own && !filled(row.list) ? null : needsList('It fills a list with the tool\'s documents: set "list" to that list\'s name.');
      if (list !== null && list.holdsTitle !== true) say(`The list "${shown(row.list)}" is filled with documents by the button "${row.name}", and its <template> has no data-title. A list of documents shows <span data-title></span> and <span data-day></span>.`);
      if (list !== null && list.holdsEntryPart === true) say(`The list "${shown(row.list)}" is a list of documents, and its <template> holds data-field, data-photo${cloud ? ', data-changed, data-changed-by, data-changed-day' : ''} or data-tick, which belong to a list of entries.`);
      if (list !== null && usedInside.length > 0) say(`The button "${row.name}" (list_documents) stands inside a list's <template>. A button that fills a list stands outside it.`);
    } else if (row.skill === 'make_layout') {
      const form = own && !filled(row.form) ? null : needsForm('It takes a layout\'s description and name from a form: set "form" to that form\'s name.');
      if (form !== null) {
        const names = new Set(boxesOf(form).map((b) => b.name));
        for (const name of ['description', 'name']) if (!names.has(name)) say(`The form "${shown(row.form)}" of the button "${row.name}" (make_layout) has no box named "${name}". Its form has the boxes description and name.`);
      }
      if (documentRows.length === 0) say(`The button "${row.name}" makes a layout, and the tool has no button that makes a document.`);
    } else if (row.skill === 'save_picture') {
      const form = own && !filled(row.form) ? null : needsForm('It takes the picture from a form with the photo box: set "form" to that form\'s name.');
      if (form !== null && !boxesOf(form).some((box) => box.name === 'photo')) say(`The form "${shown(row.form)}" of the button "${row.name}" (save_picture) has no <input type="file" name="photo" accept="image/*">.`);
      if (!isText(row.picture) || !NAME.test(row.picture)) say(`The button "${row.name}" (save_picture) needs "picture": the picture's name, 1 to 20 small letters, digits or underscores, the first a letter, such as logo.`);
      else if (pictureNames.has(row.picture)) say(`Two buttons save the picture "${row.picture}". Each picture has one button.`);
      else pictureNames.add(row.picture);
    }
    if (row.skill !== 'make_document' && (filled(row.layout) || row.stays === true)) say(`The button "${row.name}" (${row.skill}) has "layout" or "stays" set. Only a make_document button has them: set layout to null and stays to false.`);
    if (row.skill !== 'save_picture' && filled(row.picture)) say(`The button "${row.name}" (${row.skill}) has "picture" set. Only a save_picture button names a picture: set it to null.`);
    // A row that the page never uses. A list is also filled by its button when the tool opens, so a button of the page is not needed for it.
    if (used.length === 0 && !scripted && !['find_entries', 'list_documents'].includes(row.skill)) say(`The button "${row.name}" has a row, and the page has no <button data-button="${row.name}">.`);
  }
  if (pictureNames.size > LIMITS.pictures) say(`The tool has ${pictureNames.size} pictures of its own. A tool has ${LIMITS.pictures} at the most.`);
  for (const name of usedButtons) if (!rowByName.has(name)) say(`The page has <button data-button="${shown(name)}">, and the buttons have no row named "${shown(name)}". Every button of the page needs a row that says which anoSkill it calls.`);
  // A list that nothing fills.
  for (const [name] of lists) if (!filledLists.has(name)) say(`Nothing fills the list "${shown(name)}": no button of the kind find_entries or list_documents names it.`);
  // In an anoCloudTool: a list that only the owner's buttons fill, and a form that only the owner's buttons use, are nothing to the others.
  if (cloud) {
    const rowsOf = (key, name, skills) => buttons.filter((row) => isRow(row) && row[key] === name && (skills === null || skills.includes(row.skill)));
    const ownersAlone = (rows) => rows.length > 0 && rows.every((row) => row.who === 'owner');
    for (const [name, node] of lists) if (!node.inOwner && ownersAlone(rowsOf('list', name, ['find_entries', 'list_documents']))) say(`The list "${shown(name)}" is filled by the owner's buttons alone and stands outside a part for the owner. Give it, or an element around it, the attribute data-owner, or let everybody press a button that fills it.`);
    for (const [name, node] of forms) if (!node.inOwner && ownersAlone(rowsOf('form', name, null))) say(`The form "${shown(name)}" is used by the owner's buttons alone and stands outside a part for the owner. Give it, or an element around it, the attribute data-owner.`);
  }
  // The parts that belong to documents and to the tool's own pictures.
  for (const node of nodes) {
    if (node.attributes.has('data-photo') && node.inTemplate && !savesPhoto) sayOnce('photo without save', "<img data-photo> shows an entry's photo, and no form of the tool saves a photo. Give a save form the photo box, or take the picture out.");
    if (node.attributes.has('data-picture') && !pictureNames.has(node.attributes.get('data-picture'))) say(`<img data-picture="${shown(node.attributes.get('data-picture'))}"> names a picture that no button saves. A picture of the tool's own needs a save_picture button whose "picture" is that name.`);
    if (node.attributes.has('data-layouts')) {
      const { form } = node;
      if (form === null || !documentForms.has(form.attributes.get('data-form'))) say('The list of layouts, <select name="layout" data-layouts>, stands outside the form of a make_document button.');
    }
  }
  if (documentRows.length > 0 && layoutNames.length === 0) say('The tool has a button that makes a document and no layout. Hand at least one layout over in "layouts".');
  if (documentRows.length === 0 && layoutNames.length > 0) say('The tool has layouts and no button that makes a document. Take the layouts away with remove_layouts, or add the button.');

  // The names that the tool's layouts may use.
  const boxNames = new Set();
  const listNames = new Set();
  for (const row of documentRows) {
    if (isText(row.form) && forms.has(row.form)) {
      for (const box of boxesOf(forms.get(row.form))) if (!box.node.attributes.has('data-layouts') && box.node.attributes.get('type') !== 'file') boxNames.add(box.name);
    }
    if (filled(row.list)) listNames.add(row.list);
  }
  const names = {
    boxes: [...boxNames],
    lists: [...listNames],
    fields: fields.filter((field) => field !== null && typeof field === 'object' && isText(field.name) && isText(field.kind)).map((field) => ({ name: field.name, kind: field.kind })),
    pictures: buttons.filter((row) => isRow(row) && row.skill === 'save_picture' && isText(row.picture)).map((row) => row.picture),
  };
  return { problems, names };
}
