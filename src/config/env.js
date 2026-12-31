/**
 * Reads and validates environment variables once at startup.
 * Everything else imports `env` from here instead of touching process.env,
 * so a missing or malformed variable fails at boot rather than mid-request.
 */
function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * An optional variable that must be a positive integer when set; `fallback`
 * when it is not set.
 */
function optionalInteger(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return Number(value);
}

/**
 * An optional variable that must be a positive integer of at most `max`
 * when set; `fallback` when it is not set.
 */
function optionalIntegerAtMost(name, fallback, max) {
  const value = optionalInteger(name, fallback);
  if (value > max) throw new Error(`${name} must be at most ${max}, got "${value}"`);
  return value;
}

/**
 * The most days that HELP_CHAT_KEEP_DAYS takes. The SQL statements that
 * use the setting turn its days into hours, and PostgreSQL holds those
 * hours in a 4-byte integer: 89,478,485 days are the most whose hours fit
 * into it. With a larger number every /list-chat-rooms would be answered
 * with an error.
 */
const HELP_CHAT_KEEP_DAYS_MAX = 89_478_485;

/**
 * An optional variable that must be 0 or a positive integer when set;
 * `fallback` when it is not set.
 */
function optionalCount(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${name} must be 0 or a positive integer, got "${value}"`);
  }
  return Number(value);
}

/**
 * An optional percent: a positive integer of at most `max` when set;
 * `fallback` when it is not set.
 */
function optionalPercent(name, fallback, max) {
  const value = optionalInteger(name, fallback);
  if (value > max) throw new Error(`${name} must be at most ${max}, got "${value}"`);
  return value;
}

/**
 * An optional comma-separated list; `fallback` when it is not set. Items are
 * trimmed and empty ones dropped; a value with no item at all is an error.
 */
function optionalList(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const items = value.split(',').map((item) => item.trim()).filter((item) => item !== '');
  if (items.length === 0) throw new Error(`${name} must list at least one item, got "${value}"`);
  return Object.freeze(items);
}

/** The five local validators of a development machine, the default VALIDATOR_URLS. */
const LOCAL_VALIDATOR_URLS = Object.freeze([1, 2, 3, 4, 5].map((n) => `http://localhost:300${n}`));

/** An optional text: the value trimmed, or null when the variable is not set or empty. */
function optionalText(name) {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? null : value.trim();
}

/**
 * The settings of the security alerts (src/alerts/, spec section 25).
 * Each pair is all or nothing: with both lines the part is on, with
 * neither it is off, and one line without the other stops the boot. An
 * error names the variable and never its value.
 */
function readAlerts() {
  const resendApiKey = optionalText('RESEND_API_KEY');
  const emailFrom = optionalText('ALERT_EMAIL_FROM');
  if ((resendApiKey === null) !== (emailFrom === null)) {
    throw new Error('RESEND_API_KEY and ALERT_EMAIL_FROM go together: set both or neither');
  }
  const pushKeyText = optionalText('ALERT_PUSH_PRIVATE_KEY');
  const pushContact = optionalText('ALERT_PUSH_CONTACT');
  if ((pushKeyText === null) !== (pushContact === null)) {
    throw new Error('ALERT_PUSH_PRIVATE_KEY and ALERT_PUSH_CONTACT go together: set both or neither');
  }
  if (pushKeyText !== null && !/^[A-Za-z0-9_-]{43}$/.test(pushKeyText)) {
    throw new Error('ALERT_PUSH_PRIVATE_KEY must be 43 base64url characters (32 bytes)');
  }
  if (pushContact !== null && !/^(https:\/\/|mailto:)\S+$/.test(pushContact)) {
    throw new Error('ALERT_PUSH_CONTACT must be an https:// address or a mailto: address');
  }
  return Object.freeze({
    resendApiKey,
    emailFrom,
    pushPrivateKey: pushKeyText === null ? null : Buffer.from(pushKeyText, 'base64url'),
    pushContact,
    removeMinutes: optionalInteger('ALERT_REMOVE_MINUTES', 43_200),
    validatorKeysFile: optionalText('VALIDATOR_KEYS_FILE') ?? 'network/validators.json',
  });
}

/**
 * The settings of the image scanner (src/pictures/scanner.js, spec
 * section 38): where the redraw server and the AI server are called. The
 * two go together: with both lines the scanner is on, with neither it is
 * off, and one line without the other stops the boot. Each is http:// or
 * https://, a host and maybe a port, with no path; a trailing slash is
 * dropped. An error names the variable and never its value.
 */
function readScanner() {
  const redrawUrl = optionalText('PICTURE_REDRAW_URL');
  const checkUrl = optionalText('PICTURE_CHECK_URL');
  if ((redrawUrl === null) !== (checkUrl === null)) {
    throw new Error('PICTURE_REDRAW_URL and PICTURE_CHECK_URL go together: set both or neither');
  }
  const address = (name, value) => {
    if (value === null) return null;
    const trimmed = value.replace(/\/+$/, '');
    // The value is never printed: an address with a name and a password in it would land in the log.
    const wrong = new Error(`${name} must be http:// or https://, a host and maybe a port, with no path`);
    if (!/^https?:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$/.test(trimmed)) throw wrong;
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw wrong;
    }
    if (parsed.port === '0') throw wrong;
    return trimmed;
  };
  return Object.freeze({
    redrawUrl: address('PICTURE_REDRAW_URL', redrawUrl),
    checkUrl: address('PICTURE_CHECK_URL', checkUrl),
  });
}

/** An optional choice: the value when it is one of `choices`; `fallback` when the variable is not set. */
function optionalChoice(name, choices, fallback) {
  const value = optionalText(name);
  if (value === null) return fallback;
  if (!choices.includes(value)) throw new Error(`${name} must be one of ${choices.join(', ')}, got "${value}"`);
  return value;
}

/**
 * An optional picture size: a width and a height in pixels with an x
 * between them, such as 1024x1024, when set; `fallback` when the
 * variable is not set.
 */
function optionalSize(name, fallback) {
  const value = optionalText(name);
  if (value === null) return fallback;
  if (!/^[1-9][0-9]*x[1-9][0-9]*$/.test(value)) {
    throw new Error(`${name} must be a width and a height in pixels, such as 1024x1024, got "${value}"`);
  }
  return value;
}

/**
 * The settings of Joy, the wallet's AI (src/joy/, spec section 30). With
 * ANTHROPIC_API_KEY set Joy is on. Without it Joy is off: /ask-joy says
 * so, and nothing is sent to Anthropic. No error ever prints the key.
 * The one after the first four is her web search's (spec section 32):
 * it may be 0, which switches web search off. The five after
 * it are her pictures' (spec section 33). With OPENAI_API_KEY set Joy
 * can have a picture made. Without it she cannot, nothing is sent to
 * OpenAI, and everything else is as it was. No error ever prints that
 * key either.
 *
 * The four after those are of spec section 36. JOY_PROVIDER picks the
 * company whose model writes Joy's answers: anthropic or openai, and
 * anthropic when it is not set. Any other word stops the boot. What the
 * first lines of this comment say holds for anthropic. With openai Joy
 * is on when OPENAI_API_KEY is set, which is the pictures' key too, and
 * the model, how hard it thinks and the most tokens of a request are the
 * three settings that begin JOY_OPENAI_. The first four settings are
 * Anthropic's and are then not used for Joy; the first of them, the
 * key, is used for other things too, whoever answers Joy (the end of
 * this comment). Her web search's number and her pictures' settings
 * are for both. The number
 * counts another thing with openai: JOY_MAX_SEARCHES is then the
 * most steps of OpenAI's search tool for one request (spec 36.5).
 *
 * No setting here is a number of a day. How much an anoPod can ask of
 * Joy is the total limit, one of the two limits by cost
 * (readCostLimits), and the prices of her models and of a picture
 * stand with those limits.
 *
 * The two keys are not Joy's alone: a key belongs to an account at a
 * company and not to one feature. With ANTHROPIC_API_KEY a search by a
 * sentence is translated, of keepers (src/keepers/) and of a tool's
 * photos, and a button of an anoTool asks the small model. With
 * OPENAI_API_KEY a button of an anoTool asks the large model
 * (src/anotools/). All of that holds whoever answers Joy.
 */
function readJoy() {
  return Object.freeze({
    apiKey: optionalText('ANTHROPIC_API_KEY'),
    model: optionalText('JOY_MODEL') ?? 'claude-haiku-5-5',
    effort: optionalChoice('JOY_EFFORT', ['low', 'medium', 'high'], 'medium'),
    maxTokens: optionalInteger('JOY_MAX_TOKENS', 16_000),
    maxSearches: optionalCount('JOY_MAX_SEARCHES', 3),
    openaiApiKey: optionalText('OPENAI_API_KEY'),
    pictureModel: optionalText('JOY_PICTURE_MODEL') ?? 'gpt-image-2.6-flare',
    pictureQuality: optionalChoice('JOY_PICTURE_QUALITY', ['low', 'medium', 'high'], 'low'),
    pictureSize: optionalSize('JOY_PICTURE_SIZE', '1024x1024'),
    pictureFormat: optionalChoice('JOY_PICTURE_FORMAT', ['jpeg', 'png', 'webp'], 'jpeg'),
    provider: optionalChoice('JOY_PROVIDER', ['anthropic', 'openai'], 'anthropic'),
    openaiModel: optionalText('JOY_OPENAI_MODEL') ?? 'gpt-6.2-sol',
    openaiEffort: optionalChoice('JOY_OPENAI_EFFORT', ['low', 'medium', 'high'], 'medium'),
    openaiMaxTokens: optionalInteger('JOY_OPENAI_MAX_TOKENS', 16_000),
  });
}

/**
 * The settings of the videos (src/videos/): a video that a member keeps
 * on their anoPod, a video in a post of a site, and a video in a chat.
 * One address and five numbers.
 *
 * VIDEO_CONVERT_URL is where the converting server is called, on the
 * private network: http:// or https://, a host and maybe a port, with no
 * path; a trailing slash is dropped. With it set, videos are on; video
 * keepers also need keepers on. Not set: videos are off, every route of
 * the videos but /delete-video answers so, and /list-keeper-tags,
 * /get-site and /list-chat-rooms tell the wallet that it shows no button
 * for a video. An error names the variable and never its value.
 *
 * The numbers, each with a default: how many video keepers an anoPod
 * saves in any 24 hours; how many videos an anoPod sends into posts and
 * chats in any 24 hours, beside its video keepers; the largest phone's
 * file that an upload takes,
 * in bytes, which is the converting server's own largest number (its
 * MAX_FILE_BYTES); how many bytes of the phone's file one part of an
 * upload holds, which the wallet is handed and holds, 8,388,608 at the
 * most, the converting server's largest part (its MAX_PART_BYTES); and
 * the longest video in seconds, which the wallet is handed for its own
 * look at a picked file: the converting server holds that rule (its
 * MAX_SECONDS).
 */
function readVideos() {
  const value = optionalText('VIDEO_CONVERT_URL');
  let convertUrl = null;
  if (value !== null) {
    convertUrl = value.replace(/\/+$/, '');
    // The value is never printed: an address with a name and a password in it would land in the log.
    const wrong = new Error('VIDEO_CONVERT_URL must be http:// or https://, a host and maybe a port, with no path');
    if (!/^https?:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$/.test(convertUrl)) throw wrong;
    try {
      if (new URL(convertUrl).port === '0') throw wrong;
    } catch {
      throw wrong;
    }
  }
  return Object.freeze({
    convertUrl,
    keepersPerDay: optionalInteger('VIDEO_KEEPERS_PER_DAY', 3),
    othersPerDay: optionalInteger('VIDEO_OTHERS_PER_DAY', 10),
    maxFileBytes: optionalIntegerAtMost('VIDEO_MAX_FILE_BYTES', 2_147_483_648, 8_589_934_592),
    partBytes: optionalIntegerAtMost('VIDEO_PART_BYTES', 4_194_304, 8_388_608),
    maxSeconds: optionalInteger('VIDEO_MAX_SECONDS', 300),
  });
}

/** The seven settings of the keepers' two buckets, in the order in which a missing one is named. */
const KEEPER_BUCKET_SETTINGS = Object.freeze([
  'KEEPERS_R2_ENDPOINT',
  'KEEPERS_R2_BUCKET',
  'KEEPERS_R2_ACCESS_KEY_ID',
  'KEEPERS_R2_SECRET_ACCESS_KEY',
  'KEEPERS_GOOGLE_BUCKET',
  'KEEPERS_GOOGLE_ACCESS_ID',
  'KEEPERS_GOOGLE_SECRET',
]);

/**
 * The settings of the keepers (src/keepers/): the photos that an anoPod
 * keeps. Two numbers, each with a default: how many photos one upload
 * takes, which the wallet holds and this server only hands out, and how
 * many keepers an anoPod saves in any 24 hours, which this server holds.
 *
 * And the two buckets that every keeper's file is written to: one at
 * Cloudflare (its address, the bucket's name, and this server's key for
 * it, an id and a secret) and one at Google (the bucket's name and this
 * server's key for it, an id and a secret; Google's address is a constant
 * of src/keepers/keepers.buckets.js). The seven go together: with all of
 * them the buckets are set, with none of them keepers are off, and with
 * only some of them the boot stops and names the ones that are missing.
 * An error names a variable and never its value.
 *
 * Cloudflare's address is https://, a host and maybe a port, with no
 * path; a trailing slash is dropped. A bucket's name is 3 to 63 small
 * letters, digits, dots, hyphens and underscores. An id and a secret are
 * taken as they stand when they hold no space and no character outside
 * the plain ones of a keyboard.
 */
function readKeepers() {
  const perUpload = optionalInteger('KEEPERS_PER_UPLOAD', 4);
  const perDay = optionalInteger('KEEPERS_PER_DAY', 40);
  const values = Object.fromEntries(KEEPER_BUCKET_SETTINGS.map((name) => [name, optionalText(name)]));
  const missing = KEEPER_BUCKET_SETTINGS.filter((name) => values[name] === null);
  if (missing.length === KEEPER_BUCKET_SETTINGS.length) return Object.freeze({ perUpload, perDay, r2: null, google: null });
  if (missing.length > 0) {
    throw new Error(`${missing.join(', ')}: missing. The seven settings of the keepers' buckets go together: set all of them or none`);
  }
  const endpoint = values.KEEPERS_R2_ENDPOINT.replace(/\/+$/, '');
  const wrongEndpoint = new Error('KEEPERS_R2_ENDPOINT must be https://, a host and maybe a port, with no path');
  if (!/^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$/.test(endpoint)) throw wrongEndpoint;
  try {
    if (new URL(endpoint).port === '0') throw wrongEndpoint;
  } catch {
    throw wrongEndpoint;
  }
  for (const name of ['KEEPERS_R2_BUCKET', 'KEEPERS_GOOGLE_BUCKET']) {
    if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(values[name])) {
      throw new Error(`${name} must be a bucket's name: 3 to 63 small letters, digits, dots, hyphens and underscores`);
    }
  }
  for (const name of ['KEEPERS_R2_ACCESS_KEY_ID', 'KEEPERS_R2_SECRET_ACCESS_KEY', 'KEEPERS_GOOGLE_ACCESS_ID', 'KEEPERS_GOOGLE_SECRET']) {
    if (!/^[\x21-\x7e]{1,512}$/.test(values[name])) throw new Error(`${name} must hold no space and only plain characters`);
  }
  return Object.freeze({
    perUpload,
    perDay,
    r2: Object.freeze({
      endpoint,
      bucket: values.KEEPERS_R2_BUCKET,
      accessKeyId: values.KEEPERS_R2_ACCESS_KEY_ID,
      secretAccessKey: values.KEEPERS_R2_SECRET_ACCESS_KEY,
    }),
    google: Object.freeze({
      bucket: values.KEEPERS_GOOGLE_BUCKET,
      accessKeyId: values.KEEPERS_GOOGLE_ACCESS_ID,
      secretAccessKey: values.KEEPERS_GOOGLE_SECRET,
    }),
  });
}

/** The seven settings of the two buckets of the anoTools' photos, in the order in which a missing one is named. */
const ANOTOOL_BUCKET_SETTINGS = Object.freeze([
  'ANOTOOLS_R2_ENDPOINT',
  'ANOTOOLS_R2_BUCKET',
  'ANOTOOLS_R2_ACCESS_KEY_ID',
  'ANOTOOLS_R2_SECRET_ACCESS_KEY',
  'ANOTOOLS_GOOGLE_BUCKET',
  'ANOTOOLS_GOOGLE_ACCESS_ID',
  'ANOTOOLS_GOOGLE_SECRET',
]);

/**
 * The settings of the anoTools (src/anotools/): the small apps that a
 * member has in their anoPod. Four numbers, each with a default: how
 * many megabytes of entries one tool holds at the most, how many
 * documents one tool holds at the most, how many photos an anoPod saves
 * into its tools in any 24 hours, and how many people one anoCloudTool
 * has at the most, its owner and the open invitations counted with
 * them. A picture of a tool's own counts among those photos. The
 * megabytes bound how long the first list of a tool takes, for which
 * this server opens all its entries
 * (src/anotools/anotools.readable.js).
 *
 * And the two buckets that the file of a tool's photo is written to: one
 * at Cloudflare (its address, the bucket's name, and this server's key
 * for it, an id and a secret) and one at Google (the bucket's name and
 * this server's key for it, an id and a secret; Google's address is a
 * constant of src/anotools/anotools.buckets.js). They are buckets of
 * their own, not the keepers', and Cloudflare's address is a setting of
 * its own too, so that no setting of the keepers has a second job. The
 * seven go together: with all of them the buckets are set, with none of
 * them a tool's photos are off, and with only some of them the boot
 * stops and names the ones that are missing. An error names a variable
 * and never its value.
 *
 * The forms are those of the keepers' seven: Cloudflare's address is
 * https://, a host and maybe a port, with no path, and a trailing slash
 * is dropped; a bucket's name is 3 to 63 small letters, digits, dots,
 * hyphens and underscores; an id and a secret are taken as they stand
 * when they hold no space and no character outside the plain ones of a
 * keyboard.
 *
 * And one for a button of a tool that asks a model, with a default:
 * the model of OpenAI that is the large model. Its default is the name
 * that JOY_OPENAI_MODEL has by default, so that a tool's button asks
 * the model that answers as Joy while neither setting is set, and no
 * setting of Joy's has a second job for a tool's buttons. The two keys
 * are ANTHROPIC_API_KEY and OPENAI_API_KEY, which stand among Joy's
 * settings: a model is on for the tools where its company's key is
 * set. The questions of an anoPod's tools have no number of a day: a
 * question counts toward the total limit, one of the two limits by
 * cost (readCostLimits).
 *
 * And four for the tool maker, in which a member has Joy make a tool,
 * each with a default: the model of OpenAI that makes the tools, and
 * how hard it thinks, which are the tool maker's own, so that no
 * setting of Joy's chat has a second job for the tool maker; how many
 * tools an anoPod keeps in any 24 hours; and how many
 * kept tools it has at the most. The tool maker has no switch of its
 * own: it is on where OPENAI_API_KEY is set, whoever answers as Joy.
 * A message in the tool maker counts toward both limits by cost.
 */
function readAnotools() {
  const megabytesPerTool = optionalInteger('ANOTOOLS_MEGABYTES_PER_TOOL', 100);
  const documentsPerTool = optionalInteger('ANOTOOLS_DOCUMENTS_PER_TOOL', 1_000);
  const photosPerDay = optionalInteger('ANOTOOLS_PHOTOS_PER_DAY', 100);
  const peoplePerTool = optionalInteger('ANOTOOLS_PEOPLE_PER_TOOL', 50);
  const asking = {
    largeModel: optionalText('ANOTOOLS_LARGE_MODEL') ?? 'gpt-6.2-sol',
    makerModel: optionalText('ANOTOOLS_MAKER_MODEL') ?? 'gpt-6.3-astra',
    makerEffort: optionalChoice('ANOTOOLS_MAKER_EFFORT', ['low', 'medium', 'high'], 'high'),
    toolsPerDay: optionalInteger('ANOTOOLS_TOOLS_PER_DAY', 4),
    toolsPerPod: optionalInteger('ANOTOOLS_TOOLS_PER_POD', 200),
  };
  const values = Object.fromEntries(ANOTOOL_BUCKET_SETTINGS.map((name) => [name, optionalText(name)]));
  const missing = ANOTOOL_BUCKET_SETTINGS.filter((name) => values[name] === null);
  if (missing.length === ANOTOOL_BUCKET_SETTINGS.length) return Object.freeze({ megabytesPerTool, documentsPerTool, photosPerDay, peoplePerTool, ...asking, r2: null, google: null });
  if (missing.length > 0) {
    throw new Error(`${missing.join(', ')}: missing. The seven settings of the buckets of the anoTools' photos go together: set all of them or none`);
  }
  const endpoint = values.ANOTOOLS_R2_ENDPOINT.replace(/\/+$/, '');
  const wrongEndpoint = new Error('ANOTOOLS_R2_ENDPOINT must be https://, a host and maybe a port, with no path');
  if (!/^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$/.test(endpoint)) throw wrongEndpoint;
  try {
    if (new URL(endpoint).port === '0') throw wrongEndpoint;
  } catch {
    throw wrongEndpoint;
  }
  for (const name of ['ANOTOOLS_R2_BUCKET', 'ANOTOOLS_GOOGLE_BUCKET']) {
    if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(values[name])) {
      throw new Error(`${name} must be a bucket's name: 3 to 63 small letters, digits, dots, hyphens and underscores`);
    }
  }
  for (const name of ['ANOTOOLS_R2_ACCESS_KEY_ID', 'ANOTOOLS_R2_SECRET_ACCESS_KEY', 'ANOTOOLS_GOOGLE_ACCESS_ID', 'ANOTOOLS_GOOGLE_SECRET']) {
    if (!/^[\x21-\x7e]{1,512}$/.test(values[name])) throw new Error(`${name} must hold no space and only plain characters`);
  }
  return Object.freeze({
    megabytesPerTool,
    documentsPerTool,
    photosPerDay,
    peoplePerTool,
    ...asking,
    r2: Object.freeze({
      endpoint,
      bucket: values.ANOTOOLS_R2_BUCKET,
      accessKeyId: values.ANOTOOLS_R2_ACCESS_KEY_ID,
      secretAccessKey: values.ANOTOOLS_R2_SECRET_ACCESS_KEY,
    }),
    google: Object.freeze({
      bucket: values.ANOTOOLS_GOOGLE_BUCKET,
      accessKeyId: values.ANOTOOLS_GOOGLE_ACCESS_ID,
      secretAccessKey: values.ANOTOOLS_GOOGLE_SECRET,
    }),
  });
}

/**
 * The settings of the calls (src/calls/): the video calls in chat rooms.
 * LIVEKIT_URL is the media server's address as a wallet connects to it:
 * ws:// or wss://, a host and maybe a port, with no path; a trailing slash
 * is dropped. This server sends its own requests to the same address, with
 * http in the place of ws. LIVEKIT_API_KEY and LIVEKIT_API_SECRET are the
 * pair that LiveKit on the media server has in its own settings: this
 * server signs every access token and every request of its own with the
 * secret. The three go together: with all three lines calls are on, with
 * none they are off, and one or two of them stop the boot. CALL_MAX_PEOPLE
 * is how many people one call takes. An error names the variable and
 * never its value. The live streams of the sites (src/live/) use the
 * same three settings and are on while the calls are.
 */
function readCalls() {
  const url = optionalText('LIVEKIT_URL');
  const apiKey = optionalText('LIVEKIT_API_KEY');
  const apiSecret = optionalText('LIVEKIT_API_SECRET');
  const set = [url, apiKey, apiSecret].filter((value) => value !== null).length;
  if (set !== 0 && set !== 3) {
    throw new Error('LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET go together: set all three or none');
  }
  let address = null;
  if (url !== null) {
    address = url.replace(/\/+$/, '');
    const wrong = new Error('LIVEKIT_URL must be ws:// or wss://, a host and maybe a port, with no path');
    if (!/^wss?:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$/.test(address)) throw wrong;
    let parsed;
    try {
      parsed = new URL(address);
    } catch {
      throw wrong;
    }
    if (parsed.port === '0') throw wrong;
  }
  return Object.freeze({
    url: address,
    apiKey,
    apiSecret,
    maxPeople: optionalInteger('CALL_MAX_PEOPLE', 50),
  });
}

/**
 * The three numbers of a data store of the anoStore (src/anostore/):
 * for how many minutes after its last use the records of an added tool
 * stay rows that are not encrypted (ANOSTORE_MINUTES_OPEN, 60), how many
 * of an added tool's blobs are kept (ANOSTORE_BLOBS_KEPT, 10), and how
 * many megabytes a data store holds for each person in the added tool
 * (ANOSTORE_MEGABYTES_PER_PERSON, 10; a megabyte is 1,000,000 bytes).
 */
function readAnostore() {
  return Object.freeze({
    minutesOpen: optionalInteger('ANOSTORE_MINUTES_OPEN', 60),
    blobsKept: optionalInteger('ANOSTORE_BLOBS_KEPT', 10),
    megabytesPerPerson: optionalInteger('ANOSTORE_MEGABYTES_PER_PERSON', 10),
  });
}

/**
 * The two numbers of anoShare (src/anoshare/), with which a member
 * shares keepers with their anoCircles: how many people one circle
 * takes, an invitation that waits for its answer counted
 * (ANOSHARE_PEOPLE_PER_CIRCLE, 5,000), and how many circles one anoPod has
 * at the most (ANOSHARE_CIRCLES, 20). anoShare has no switch of its own:
 * it is on while keepers are.
 */
function readAnoshare() {
  return Object.freeze({
    peoplePerCircle: optionalInteger('ANOSHARE_PEOPLE_PER_CIRCLE', 5000),
    circles: optionalInteger('ANOSHARE_CIRCLES', 20),
  });
}

/**
 * The two settings of the analytics page (src/analytics/, and /unlock in
 * src/anopods/anopods.service.js). ANALYTICS_ORIGIN is the origin of the
 * analytics page as a browser writes an origin: http:// or https://, a
 * host in small letters and maybe a port, with no path and no slash at
 * its end, and without the port that belongs to the scheme. The library
 * holds a passkey's origin against it letter for letter.
 * ANALYTICS_ANOPODS names the anoPods that the page is for, by their
 * ids, 64 hex characters each, with commas between. The two go
 * together: with both lines a login is taken from that origin for those
 * pods, and they are answered the numbers; with neither, no login is
 * taken from such a page and nobody is answered the numbers; one line
 * without the other stops the boot. The active daily users are counted
 * either way. An error of this function names the variable and never
 * its value.
 */
function readAnalytics() {
  const origin = optionalText('ANALYTICS_ORIGIN');
  const ids = optionalList('ANALYTICS_ANOPODS', null);
  if ((origin === null) !== (ids === null)) {
    throw new Error('ANALYTICS_ORIGIN and ANALYTICS_ANOPODS go together: set both or neither');
  }
  if (origin === null) return Object.freeze({ origin: null, anopods: new Set() });
  let written = null;
  try {
    written = new URL(origin).origin;
  } catch {
    // No address at all: the check below refuses it.
  }
  if (!/^https?:\/\//.test(origin) || written !== origin) {
    throw new Error('ANALYTICS_ORIGIN must be an origin as a browser writes it: http:// or https://, a host in small letters and maybe a port, with no path');
  }
  if (!ids.every((id) => /^[0-9a-fA-F]{64}$/.test(id))) {
    throw new Error('ANALYTICS_ANOPODS must be ids of 64 hex characters each, with commas between');
  }
  return Object.freeze({ origin, anopods: new Set(ids.map((id) => id.toLowerCase())) });
}

/**
 * The settings of the news (src/news/). NEWS_SECRET_SHA256 is the
 * SHA-256, as 64 hex characters, of the secret that the news program
 * sends with a country's items. That program's own machine makes the
 * secret and prints this number, and the secret itself is on that
 * machine alone: nobody can make it from the number. With the line set,
 * and OPENAI_API_KEY set, this server makes editions. Without it POST
 * /make-news-edition is answered 503, and the two reads of the news
 * still hand out what the tables hold. NEWS_MODEL and NEWS_EFFORT are
 * OpenAI's model that puts an edition together and how hard it thinks.
 * NEWS_PICTURE_MODEL, NEWS_PICTURE_SIZE and NEWS_PICTURE_QUALITY are
 * the model that draws an edition's pictures, their width and height in
 * pixels, and their quality. An error names the variable and never its
 * value.
 */
function readNews() {
  const secret = optionalText('NEWS_SECRET_SHA256');
  if (secret !== null && !/^[0-9a-f]{64}$/.test(secret)) throw new Error('NEWS_SECRET_SHA256 must be 64 hex characters in small letters');
  return Object.freeze({
    secretSha256: secret === null ? null : Buffer.from(secret, 'hex'),
    model: optionalText('NEWS_MODEL') ?? 'gpt-6.3-astra',
    effort: optionalChoice('NEWS_EFFORT', ['low', 'medium', 'high'], 'high'),
    pictureModel: optionalText('NEWS_PICTURE_MODEL') ?? 'gpt-image-2.6-flare',
    pictureSize: optionalSize('NEWS_PICTURE_SIZE', '1536x1024'),
    pictureQuality: optionalChoice('NEWS_PICTURE_QUALITY', ['low', 'medium', 'high'], 'low'),
  });
}

/**
 * The settings of anoCut (src/anocut/), the wallet's video editor: one
 * address, Google's key, a model and a number of minutes.
 *
 * ANOCUT_URL is where the editing server is called, on the private
 * network: http:// or https://, a host and maybe a port, with no path; a
 * trailing slash is dropped. With it set, anoCut is on. Not set: anoCut
 * is off, and every route of anoCut answers so. An error names the
 * variable and never its value.
 *
 * GEMINI_API_KEY is Google's key for its model Gemini, which reads the
 * one sentence that a member may write for an edit. With it set, an edit
 * takes a sentence. Not set: sentences are off, the wallet is told to
 * show no box for one, and nothing is sent to Google. The key is taken
 * as it stands when it holds no space and no character outside the
 * plain ones of a keyboard. No error ever prints it.
 *
 * ANOCUT_MODEL is Google's model that reads a sentence. A request goes
 * out on Google's Flex tier, which costs half and which Google refuses
 * while it has no room for it. ANOCUT_FLEX_MINUTES is for how many
 * minutes this server asks again on that tier before it asks once on
 * the standard tier: a whole number from 1 to 1,440. The model's prices
 * stand with the limits by cost (readCostLimits): a sentence counts
 * toward the total limit.
 *
 * A video of an edit comes in parts, as every video does. The largest
 * phone's file and the bytes of one part are the videos' own two
 * settings, VIDEO_MAX_FILE_BYTES and VIDEO_PART_BYTES, with or without
 * VIDEO_CONVERT_URL.
 */
function readAnocut() {
  const value = optionalText('ANOCUT_URL');
  let url = null;
  if (value !== null) {
    url = value.replace(/\/+$/, '');
    // The value is never printed: an address with a name and a password in it would land in the log.
    const wrong = new Error('ANOCUT_URL must be http:// or https://, a host and maybe a port, with no path');
    if (!/^https?:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$/.test(url)) throw wrong;
    try {
      if (new URL(url).port === '0') throw wrong;
    } catch {
      throw wrong;
    }
  }
  const geminiApiKey = optionalText('GEMINI_API_KEY');
  if (geminiApiKey !== null && !/^[\x21-\x7e]{1,512}$/.test(geminiApiKey)) throw new Error('GEMINI_API_KEY must hold no space and only plain characters');
  return Object.freeze({
    url,
    geminiApiKey,
    model: optionalText('ANOCUT_MODEL') ?? 'gemini-3.5-flash-lite',
    flexMinutes: optionalIntegerAtMost('ANOCUT_FLEX_MINUTES', 10, 1440),
  });
}

/**
 * A price in US dollars as a whole number of millionths of a dollar:
 * 0.125 is 125,000. A price is written in digits, at most four of them
 * before a point and at most six after it. Null for any other text. It
 * is worked out from the digits as they stand, so no price is rounded.
 */
function millionthsOf(text) {
  if (!/^(0|[1-9][0-9]{0,3})(\.[0-9]{1,6})?$/.test(text)) return null;
  const [dollars, part = ''] = text.split('.');
  return Number(dollars) * 1_000_000 + Number(part.padEnd(6, '0'));
}

/** An optional price in US dollars, in millionths of a dollar; `fallback`, a price as text, when the variable is not set. */
function optionalPrice(name, fallback) {
  const value = optionalText(name);
  const price = millionthsOf(value ?? fallback);
  if (price === null) throw new Error(`${name} must be a price in US dollars, such as 0.01 or 2.5, got "${value}"`);
  return price;
}

/**
 * The optional prices of one model: four prices in US dollars for a
 * million tokens, with a comma between two of them, in this order: the
 * tokens in, the tokens out, the tokens read from the company's cache,
 * and the tokens written to it. `fallback`, the four as text, when the
 * variable is not set. Returns { input, output, cacheRead, cacheWrite },
 * each in millionths of a dollar for a million tokens.
 */
function optionalPrices(name, fallback) {
  const value = optionalText(name);
  const prices = (value ?? fallback).split(',').map((price) => millionthsOf(price.trim()));
  if (prices.length !== 4 || prices.includes(null)) {
    throw new Error(`${name} must be four prices in US dollars with a comma between two of them, such as 2,10,0.1,2.5, got "${value}"`);
  }
  const [input, output, cacheRead, cacheWrite] = prices;
  return Object.freeze({ input, output, cacheRead, cacheWrite });
}

/**
 * The optional prices of a model that its company answers on two tiers:
 * four prices in US dollars for a million tokens, with a comma between
 * two of them, in this order: the tokens in and the tokens out on the
 * Flex tier, then the tokens in and the tokens out on the standard
 * tier. `fallback`, the four as text, when the variable is not set.
 * Returns { flex: { input, output }, standard: { input, output } }, each
 * in millionths of a dollar for a million tokens.
 */
function optionalTierPrices(name, fallback) {
  const value = optionalText(name);
  const prices = (value ?? fallback).split(',').map((price) => millionthsOf(price.trim()));
  if (prices.length !== 4 || prices.includes(null)) {
    throw new Error(`${name} must be four prices in US dollars with a comma between two of them, such as 0.15,1.25,0.30,2.50, got "${value}"`);
  }
  const [flexIn, flexOut, standardIn, standardOut] = prices;
  return Object.freeze({ flex: Object.freeze({ input: flexIn, output: flexOut }), standard: Object.freeze({ input: standardIn, output: standardOut }) });
}

/**
 * The settings of the two limits by cost (src/cost-limits/): how much an
 * anoPod can have a company's AI model do, counted as what the company
 * charges for it. Four numbers of whole US dollars, each with a
 * default: what the tools limit gets added on each day of UTC and what
 * it holds at the most, and the same two for the total limit. A message
 * in the tool maker counts toward both limits. A message to Joy in her
 * own chat, with its web searches and its picture, and a question that
 * a button of an anoTool asks a model, a new layout among them, count
 * toward the total limit alone, and so does a sentence that a member
 * writes for an edit of anoCut. What a day adds and a pod does not use
 * stays, up to the most.
 *
 * And the prices by which a request's cost is worked out, each with a
 * default: what the company's own price page names for the model that
 * the setting beside it has by default. Five are the four prices of a
 * model (optionalPrices): of the model that answers as Joy at Anthropic
 * (JOY_MODEL) and of the one at OpenAI (JOY_OPENAI_MODEL), of the small
 * model of the anoTools, of their large model (ANOTOOLS_LARGE_MODEL)
 * and of the tool maker's model (ANOTOOLS_MAKER_MODEL). A settings file
 * that names another model gets that model's prices with it: nothing
 * here holds the two together. Three are the price of one thing: of one
 * web search at Anthropic, of one web search at OpenAI, and of one
 * picture that Joy has made, which is what OpenAI charges for a picture
 * of JOY_PICTURE_MODEL in the size and the quality of JOY_PICTURE_SIZE
 * and JOY_PICTURE_QUALITY. And one is the prices of the model that reads
 * a sentence of anoCut at Google (ANOCUT_MODEL), which has two tiers:
 * the tokens in and the tokens out on the Flex tier, and the same two on
 * the standard tier (optionalTierPrices).
 *
 * Everything is handed on in millionths of a US dollar, as whole
 * numbers.
 */
function readCostLimits() {
  const dollars = (name, fallback) => optionalIntegerAtMost(name, fallback, 1_000_000) * 1_000_000;
  return Object.freeze({
    toolsPerDay: dollars('TOOLS_LIMIT_USD_PER_DAY', 10),
    toolsMost: dollars('TOOLS_LIMIT_USD_MOST', 40),
    totalPerDay: dollars('TOTAL_LIMIT_USD_PER_DAY', 20),
    totalMost: dollars('TOTAL_LIMIT_USD_MOST', 80),
    prices: Object.freeze({
      joy: optionalPrices('JOY_PRICES', '0.1,0.5,0.01,0.125'),
      joyOpenai: optionalPrices('JOY_OPENAI_PRICES', '2,10,0.1,2.5'),
      small: optionalPrices('ANOTOOLS_SMALL_PRICES', '0.1,0.5,0.01,0.125'),
      large: optionalPrices('ANOTOOLS_LARGE_PRICES', '2,10,0.1,2.5'),
      maker: optionalPrices('ANOTOOLS_MAKER_PRICES', '8,40,0.4,10'),
      anthropicSearch: optionalPrice('ANTHROPIC_SEARCH_PRICE', '0.01'),
      openaiSearch: optionalPrice('OPENAI_SEARCH_PRICE', '0.01'),
      picture: optionalPrice('JOY_PICTURE_PRICE', '0.025'),
      anocut: optionalTierPrices('ANOCUT_PRICES', '0.15,1.25,0.30,2.50'),
    }),
  });
}

export const env = Object.freeze({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT) || 3100,

  // How many workers answer the requests (src/server.js). Not set, or 0:
  // one process does everything, as on a development machine. A number:
  // the process that is started is the primary process, which answers no
  // request itself. It starts that many workers with Node.js's cluster
  // module, hands them the connections that come in on PORT, and runs the
  // eleven timers. A worker has the settings of the primary process. Every
  // one of those processes has a pool of its own (src/db/pool.js), so a
  // server holds up to ten database connections for each of them.
  workers: optionalCount('WORKERS', 0),

  // Variable names follow libpq (PGHOST, PGUSER, ...), so psql and other
  // PostgreSQL tools read the same env file without any translation.
  db: Object.freeze({
    host: process.env.PGHOST ?? '127.0.0.1',
    port: Number(process.env.PGPORT) || 5432,
    database: required('PGDATABASE'),
    user: required('PGUSER'),
    password: required('PGPASSWORD'),
  }),

  // The web app's origins, a comma-separated list (one locally; in
  // production the wallet's four addresses, the business address among
  // them since spec section 39): the CORS allow-list (src/app.js) and
  // the origins WebAuthn registrations and assertions may come from
  // (src/auth/webauthn.js). The analytics page's origin is not one of
  // them: it has a setting of its own, below.
  webOrigins: optionalList('WEB_ORIGIN', Object.freeze(['http://localhost:4200'])),

  // This server as the keyholders reach it. The banker packet's URL,
  // RECOVERY_POD_URL_BASE + /receive-recovery-share/<caseId>, is built from
  // it (spec 12.4.4); a trailing slash is dropped.
  recoveryPodUrlBase: (process.env.RECOVERY_POD_URL_BASE ?? 'http://localhost:3100').replace(/\/+$/, ''),

  // The WebAuthn relying party id the passkeys of a personal anoPod are
  // bound to.
  rpId: process.env.RP_ID ?? 'localhost',

  // The relying party id the passkeys of a business pod are bound to (spec
  // section 39): the name of the wallet's business address. Not set, it is
  // RP_ID, as on a development machine, where both are localhost.
  businessRpId: optionalText('BUSINESS_RP_ID') ?? process.env.RP_ID ?? 'localhost',

  // The analytics page (src/analytics/): `origin` is its origin, or null,
  // and `anopods` the ids, as lowercase hex, of the pods that it is for.
  // /unlock alone takes a passkey that was used at that origin, and only
  // for those pods; every other route that checks a passkey refuses it,
  // as it refuses every origin that WEB_ORIGIN does not name.
  analytics: readAnalytics(),

  // How long a session's ephemeral keys verify after /create-anopod or
  // /unlock registered them.
  ephemeralKeyHours: optionalInteger('EPHEMERAL_KEY_HOURS', 12),

  // How long a challenge from /challenge may be used.
  challengeSeconds: optionalInteger('CHALLENGE_SECONDS', 120),

  // How long a challenge for /add-passkey may be used. An add takes three
  // taps and maybe a new PIN on a security key, so it lives longer.
  addPasskeyChallengeSeconds: optionalInteger('ADD_PASSKEY_CHALLENGE_SECONDS', 600),

  // How far a signed request's timestamp may be from the server clock,
  // each way. Nonces are kept twice this long.
  timestampWindowSeconds: optionalInteger('TIMESTAMP_WINDOW_SECONDS', 120),

  // Images (src/util/images.js): the largest decoded image, and how many a
  // security bucket request may carry. Together they size the JSON body
  // limit in src/app.js.
  maxImageBytes: optionalInteger('MAX_IMAGE_BYTES', 10_485_760),
  maxImagesPerRequest: optionalInteger('MAX_IMAGES_PER_REQUEST', 5),

  // The largest photo's file that a form upload brings, in bytes
  // (src/auth/photo-upload.js): a keeper's photo and a photo of an
  // anoTool, as the phone has it. A chat's photo comes as a form upload
  // too and is read under this number, and its route then takes 600,000
  // bytes at the most (src/chat/chat-photos.service.js). It is a number of its own, apart from
  // MAX_IMAGE_BYTES, which is the largest picture inside a body as JSON
  // and sizes that body's limit. MAX_IMAGE_BYTES also stays the most
  // bytes of a kept picture that the redraw server hands back for a
  // photo's file (the picture of 720 pixels has a smaller limit of its
  // own), and of a question's picture in a form upload.
  maxPhotoBytes: optionalInteger('MAX_PHOTO_BYTES', 20_971_520),

  // The validators that this server asks, a comma-separated list: the five
  // local validators by default, the doormen's URLs on the servers (the
  // wallet's list). A trailing slash is dropped. For the DAO stake list
  // (src/dao/validators.client.js) the list is tried in order, and for
  // what a business pod paid into the fund
  // (src/license/fund-payments.client.js) its first three are. For
  // whether the transfer of a payment on a business site is
  // written (src/site-payments/confirm.client.js) three of the list are
  // asked, picked by chance at each ask, and all three have to agree. So
  // the list names three or more: with fewer, all of them are asked and
  // all have to agree, and a line in the log at the start says so.
  validatorUrls: Object.freeze(
    optionalList('VALIDATOR_URLS', LOCAL_VALIDATOR_URLS).map((url) => url.replace(/\/+$/, '')),
  ),

  // The DAO's dials (spec 15.7), answered to the wallet as `settings` by
  // /list-dao-proposals: the least DAO votes (whole staked anos) a pod needs
  // in the snapshot to post; the percent of all DAO votes a pending proposal
  // needs in support to go to a vote; the percent of the votes cast that for
  // must exceed (at most 99, so a tie fails); how long a proposal may collect
  // support (a week); how long an open proposal takes votes (two weeks).
  dao: Object.freeze({
    proposeMinVotes: optionalInteger('DAO_PROPOSE_MIN_VOTES', 1),
    proposalPercent: optionalPercent('DAO_PROPOSAL_PERCENT', 15, 100),
    passPercent: optionalPercent('DAO_PASS_PERCENT', 50, 99),
    pendingMinutes: optionalInteger('DAO_PENDING_MINUTES', 10_080),
    voteMinutes: optionalInteger('DAO_VOTE_MINUTES', 20_160),
  }),

  // Security alerts (src/alerts/, spec section 25): the email company's
  // key and the sender's name and address; the private half of this
  // server's key for the phones' delivery services and the contact they
  // are given; how long an email or a phone that was taken off still
  // gets every alert, in minutes (a month); and the file with the
  // validators' public keys.
  alerts: readAlerts(),

  // Joy, the wallet's AI (src/joy/, spec section 30): Anthropic's API key
  // (without it Joy is off); the model that writes her answers; how hard
  // the model thinks before it answers (low, medium or high); and the
  // most tokens one request to Anthropic may write, thinking included.
  // Her web search (spec section 32): the most web searches for one
  // message. 0 switches
  // web search off. Her
  // pictures (spec section 33): OpenAI's API key (without it Joy makes
  // no picture); OpenAI's image model; and the quality of a picture
  // (low, medium or high), its width and height in pixels and its file
  // format (jpeg, png or webp). Who answers (spec section 36): the
  // company whose model
  // writes her answers, anthropic or openai (anthropic when not set);
  // and for openai, whose key is the pictures' key, its model, how hard
  // that model thinks (low, medium or high) and the most tokens one
  // request to OpenAI may write, thinking included. With openai the
  // number of her web search is the most steps of OpenAI's search
  // tool for one request. A picture that a member sends her (spec
  // section 37) has no setting. How much a pod can ask of her is the
  // total limit (costLimits, below). The two keys are not Joy's alone: with Anthropic's a
  // search by a sentence is translated and a tool's button asks the
  // small model, and with OpenAI's a tool's button asks the large model
  // (the comment of readJoy).
  joy: readJoy(),

  // The image scanner (src/pictures/scanner.js, spec section 38): the
  // address of the redraw server and the address of the AI server, on the
  // private network. Both set: a public room's picture and the pictures of
  // a site's post (spec section 41) are drawn again and judged before they
  // are stored. Neither set: the scanner is off.
  scanner: readScanner(),

  // The keepers (src/keepers/): how many photos one upload takes and how
  // many keepers an anoPod saves in any 24 hours; and the two buckets that
  // a keeper's file is written to, at Cloudflare and at Google, each with
  // this server's key for it. All seven bucket settings set, and the image
  // scanner on: keepers are on. None of the seven set: keepers are off.
  keepers: readKeepers(),

  // The videos (src/videos/): where the converting server is called, how
  // many video keepers an anoPod saves in any 24 hours and how many
  // videos it sends into posts and chats, the largest phone's file, the bytes of one
  // part of an upload and the longest video. The address set: videos are
  // on, and with keepers on video keepers too. Not set: videos are off.
  videos: readVideos(),

  // The anoTools (src/anotools/): how many megabytes of entries and how
  // many documents one tool holds at the most, and how many photos an anoPod
  // saves into its tools in any 24 hours: a save past one of them is
  // refused. And the two buckets that the file of a tool's photo, and of
  // a picture of a tool's own, is written to, at Cloudflare and at
  // Google, each with this server's key for it. All seven bucket
  // settings set, and the image scanner on: a tool's photos are on. None
  // of the seven set: they are off, and with them a picture of a tool's
  // own and the Word file of a document that has a photo; everything
  // else of the anoTools works. And for a button that asks a model:
  // OpenAI's model that is the large one. A document's Word file and
  // the check of a new layout are made by the AI server, at the image
  // scanner's address for it, and have no setting of their own. And for
  // the tool maker: OpenAI's model that makes the tools and how hard it
  // thinks,
  // how many tools an anoPod keeps in any 24 hours, and how many kept
  // tools it has at the most. The tool maker is on where OPENAI_API_KEY
  // is set.
  anotools: readAnotools(),
  anostore: readAnostore(),

  // anoShare (src/anoshare/): how many people one anoCircle takes and
  // how many anoCircles one anoPod has at the most. It is on while
  // keepers are.
  anoshare: readAnoshare(),

  // The help chats (src/help/): for how many days, of 24 hours each, a
  // help chat can still be read after a moderator has ended it. The
  // timer of the help chats deletes it after that
  // (src/help/help.timer.js), and /list-chat-rooms tells the wallets of
  // the people in it the moment. A whole number from 1 to
  // HELP_CHAT_KEEP_DAYS_MAX.
  helpChatKeepDays: optionalIntegerAtMost('HELP_CHAT_KEEP_DAYS', 30, HELP_CHAT_KEEP_DAYS_MAX),

  // The photos of the chats (src/chat/chat-photos.service.js): how many
  // photos an anoPod sends into chats in any 24 hours. A photo is kept in
  // the database until its sender deletes its message, so the number
  // bounds what one pod can have kept in a day. A photo whose message was
  // deleted is not counted.
  chatPhotosPerDay: optionalInteger('CHAT_PHOTOS_PER_DAY', 50),

  // The calls (src/calls/): the video calls in chat rooms. With
  // LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET set, calls are
  // on: the media server's address, and the pair with which this server
  // signs access tokens. None of the three set: calls are off, and the
  // routes of the calls answer 503. CALL_MAX_PEOPLE is how many people
  // one call takes, 50 unless it names another number.
  calls: readCalls(),

  // The live streams of the sites (src/live/). They have no address and
  // no key of their own: they use the calls' three settings for the
  // media server, and are on while the calls are. LIVE_MAX_VIEWERS is
  // how many viewers one live stream takes, 500 unless it names another
  // number. This server lets no viewer in once LiveKit counts that many,
  // and has LiveKit create a live stream's room for 50 people more.
  live: Object.freeze({ maxViewers: optionalInteger('LIVE_MAX_VIEWERS', 500) }),

  // The news (src/news/): the SHA-256 of the secret that the news
  // program sends with a country's items, OpenAI's model that puts an
  // edition together and how hard it thinks, and the model, the size
  // and the quality of an edition's pictures. This server makes
  // editions where NEWS_SECRET_SHA256 and OPENAI_API_KEY are set.
  news: readNews(),

  // anoCut (src/anocut/): where the editing server is called, Google's
  // key for the model that reads a member's sentence, that model, and
  // for how many minutes a request is asked again on Google's Flex tier
  // before it is asked once on the standard tier. The address set:
  // anoCut is on. Not set: it is off. Without the key an edit takes no
  // sentence, and everything else of anoCut works.
  anocut: readAnocut(),

  // The two limits by cost (src/cost-limits/): what the tools limit and
  // the total limit each get added on a day of UTC and hold at the
  // most, in whole US dollars; and the prices by which a request's cost
  // is worked out: the four prices of each of the five models, the
  // price of a web search at each of the two companies, the price of a
  // picture that Joy has made, and the prices of the two tiers of the
  // model that reads a sentence of anoCut. All are handed on in
  // millionths of a US dollar.
  costLimits: readCostLimits(),
});

// WEB_ORIGIN is the list for every route that checks a passkey. With the
// analytics page's origin in it, an anoPod could be made at that page.
if (env.analytics.origin !== null && env.webOrigins.includes(env.analytics.origin)) {
  throw new Error('ANALYTICS_ORIGIN must not be one of the addresses of WEB_ORIGIN');
}
