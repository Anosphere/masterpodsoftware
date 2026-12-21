import { createHmac } from 'node:crypto';
import { env } from '../config/env.js';
import { toHex } from '../util/ids.js';

/**
 * What this server asks of LiveKit, and the access tokens it signs.
 * LiveKit is the program on the media server that passes picture and
 * sound on between the people in a call. Its own word for a call is "a
 * room", which has nothing to do with a chat room: this server names a
 * LiveKit room by the call's id and never by the chat.
 *
 * Two requests of LiveKit's room service are sent, each a plain HTTP
 * request with a JSON body: CreateRoom when a call starts, and ListRooms
 * when somebody joins a call and at each tick of the calls' timer
 * (calls.timer.js). No package is used for them or for the tokens: a
 * token is a JSON Web Token signed with HMAC-SHA-256, which node:crypto
 * makes.
 *
 * LIVEKIT_API_SECRET signs every token. It is never logged, and neither
 * is a token.
 */

/** How long LiveKit has to answer one request, in milliseconds. */
const ANSWER_MS = 5_000;

/** How long a person's access token is valid, in seconds: the time in which the wallet has to connect. LiveKit takes a token for about a minute past its end, and it renews the token of a wallet that is connected. */
const ACCESS_TOKEN_SECONDS = 60;

/** How long the token of one request to the room service is valid, in seconds. */
const SERVICE_TOKEN_SECONDS = 60;

/** How many seconds an empty call waits for its first person before LiveKit closes it. */
const EMPTY_SECONDS = 60;

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A JSON Web Token over `claims`, valid for `seconds` from now, signed with LIVEKIT_API_SECRET. LIVEKIT_API_KEY is its issuer. */
function sign(claims, seconds) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({ iss: env.calls.apiKey, nbf: now, exp: now + seconds, ...claims })}`;
  return `${head}.${createHmac('sha256', env.calls.apiSecret).update(head).digest('base64url')}`;
}

/** True when calls are on: LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are set. */
export function callsAreOn() {
  return env.calls.url !== null;
}

/** One line for the log at boot: whether calls are on, where the media server is and how many people a call takes. */
export function whetherCallsAreOn() {
  if (!callsAreOn()) return 'calls: off (LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are not set)';
  return `calls: on, the media server is ${env.calls.url}, at most ${env.calls.maxPeople} people in a call`;
}

/**
 * The access token with which the pod `anopodId` joins the call `callId`
 * (two Buffers). It names the call by the call's own id and the person by
 * the pod's id, and nothing else of either: no chat, no username. With it
 * the person can join that one call, send their camera's picture and their
 * microphone's sound, and receive the others'.
 */
export function accessToken(callId, anopodId) {
  return sign(
    {
      sub: toHex(anopodId),
      video: {
        roomJoin: true,
        room: toHex(callId),
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canPublishSources: ['camera', 'microphone'],
      },
    },
    ACCESS_TOKEN_SECONDS,
  );
}

/** The media server's address for a plain request: LIVEKIT_URL with http in the place of ws. */
function serviceAddress() {
  return env.calls.url.replace(/^ws/, 'http');
}

/**
 * One request to LiveKit's room service, with a token that carries
 * `grant`. Resolves with the answer's body, or with null when LiveKit
 * gave no answer in ANSWER_MS or one that is not 200: the log then gets
 * one line with the request's name and what went wrong, and never a
 * token or an id.
 */
async function ask(method, body, grant) {
  let why;
  try {
    const response = await fetch(`${serviceAddress()}/twirp/livekit.RoomService/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign({ video: grant }, SERVICE_TOKEN_SECONDS)}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (response.status === 200) return await response.json();
    why = `HTTP ${response.status}`;
  } catch (err) {
    why = err?.cause?.code ?? err?.name ?? 'Error';
  }
  console.error(`calls: the media server gave no answer to ${method}: ${why}`);
  return null;
}

/**
 * Has LiveKit create the call `callId` (a Buffer), for at most
 * `maxPeople` people: true when LiveKit has it. An empty call waits
 * EMPTY_SECONDS for its first person, then LiveKit closes it.
 */
export async function createRoom(callId, maxPeople) {
  const made = await ask('CreateRoom', { name: toHex(callId), empty_timeout: EMPTY_SECONDS, max_participants: maxPeople }, { roomCreate: true });
  return made !== null;
}

/**
 * Asks LiveKit which of the calls `callIds` (Buffers) it has. Resolves
 * with a Map from a call's id in hex to { people, maxPeople }, how many
 * people were in the call when LiveKit last counted and how many it
 * takes (0 for no limit); a call that LiveKit does not have is not in the
 * Map. Null when LiveKit gave no answer, and when its answer holds no
 * list of rooms: the log gets a line then too.
 */
export async function findRooms(callIds) {
  const found = await ask('ListRooms', { names: callIds.map(toHex) }, { roomList: true });
  if (found === null) return null;
  if (!Array.isArray(found.rooms)) {
    // LiveKit names its list also when it is empty. An answer without one is not taken for "no call".
    console.error('calls: the media server gave no answer to ListRooms: no list of rooms in its answer');
    return null;
  }
  return new Map(found.rooms.map((room) => [room.name, { people: Number(room.num_participants ?? 0), maxPeople: Number(room.max_participants ?? 0) }]));
}
