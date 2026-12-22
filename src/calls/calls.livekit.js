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
 * Two requests of LiveKit's room service are sent for the calls, each a
 * plain HTTP request with a JSON body: CreateRoom when a call starts, and
 * ListRooms when somebody joins a call and at each tick of the calls'
 * timer (calls.timer.js). No package is used for them or for the tokens:
 * a token is a JSON Web Token signed with HMAC-SHA-256, which node:crypto
 * makes.
 *
 * A live stream of a site (src/live/) is a room too, named by the live
 * stream's id, in which one person sends and everybody else only
 * receives. For it this server sends two requests more: GetParticipant,
 * which says whether the streamer is in the room and sends, and
 * DeleteRoom, which closes a room and so ends a live stream for
 * everybody in it. A live stream's room carries the mark LIVE_MARK, so
 * that the media server's own script can tell it from a call. The two
 * access tokens of a live stream are made here as well: the streamer's,
 * which sends and receives nothing, and a viewer's, which receives and
 * sends nothing.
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

/**
 * How many seconds LiveKit keeps the room of a live stream that nobody is
 * in: before its first person has come, and after its last person has
 * left. Both are longer than the two minutes for which this server waits
 * for a streamer who dropped out (src/live/live.timer.js), so LiveKit
 * does not close a live stream with no viewer while this server still
 * counts those minutes. LiveKit's own time after the last person is 20
 * seconds.
 */
const LIVE_EMPTY_SECONDS = 300;

/** The mark that the room of a live stream carries at LiveKit, as its metadata. A call's room carries none. */
export const LIVE_MARK = 'live';

/** What `ask` resolves with when LiveKit answered that the room, or the person in it, is not there. */
const NOT_THERE = Symbol('not there');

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

/**
 * The access token with which the streamer of the live stream
 * `liveStreamId` enters its room (two Buffers). The streamer is in the
 * room under the site's own pod id, `anopodId`. With the token the
 * streamer can send the camera's picture and the microphone's sound, and
 * receives nothing.
 */
export function streamerToken(liveStreamId, anopodId) {
  return sign(
    {
      sub: toHex(anopodId),
      video: {
        roomJoin: true,
        room: toHex(liveStreamId),
        canPublish: true,
        canSubscribe: false,
        canPublishData: false,
        canPublishSources: ['camera', 'microphone'],
      },
    },
    ACCESS_TOKEN_SECONDS,
  );
}

/**
 * The access token with which a viewer enters the room of the live
 * stream `liveStreamId`. It names the viewer by `viewerId`, the made-up
 * id of the viewer's row (two Buffers), and never by a pod's id. With it
 * the viewer receives the streamer's picture and sound and can send
 * nothing: no picture, no sound and no data.
 */
export function viewerToken(liveStreamId, viewerId) {
  return sign(
    {
      sub: toHex(viewerId),
      video: {
        roomJoin: true,
        room: toHex(liveStreamId),
        canPublish: false,
        canSubscribe: true,
        canPublishData: false,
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
 * token or an id. With `notThere`, LiveKit's answer that the room or the
 * person is not there (404 with the code not_found) is an answer and no
 * silence: the request resolves with NOT_THERE, and nothing is logged.
 */
async function ask(method, body, grant, notThere = false) {
  let why;
  try {
    const response = await fetch(`${serviceAddress()}/twirp/livekit.RoomService/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sign({ video: grant }, SERVICE_TOKEN_SECONDS)}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (response.status === 200) return await response.json();
    if (notThere && response.status === 404 && (await response.json().catch(() => null))?.code === 'not_found') return NOT_THERE;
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
 * Has LiveKit create the room of the live stream `liveStreamId` (a
 * Buffer), for at most `maxPeople` people, with the mark LIVE_MARK: true
 * when LiveKit has it. LiveKit keeps the room for LIVE_EMPTY_SECONDS
 * while nobody is in it, before the first person and after the last.
 */
export async function createLiveRoom(liveStreamId, maxPeople) {
  const made = await ask(
    'CreateRoom',
    { name: toHex(liveStreamId), empty_timeout: LIVE_EMPTY_SECONDS, departure_timeout: LIVE_EMPTY_SECONDS, max_participants: maxPeople, metadata: LIVE_MARK },
    { roomCreate: true },
  );
  return made !== null;
}

/**
 * Has LiveKit close the room `roomId` (a Buffer): everybody in it is put
 * out, and each of their wallets is told that the room was deleted. True
 * when LiveKit closed it, and when LiveKit did not have it. False when
 * LiveKit gave no answer: the room may still be there.
 */
export async function deleteRoom(roomId) {
  return (await ask('DeleteRoom', { room: toHex(roomId) }, { roomCreate: true }, true)) !== null;
}

/**
 * Asks LiveKit whether the person `identity` (a Buffer: a pod's id for a
 * streamer, a made-up id for a viewer) is in the room `roomId` at this
 * moment. Resolves with { there, sends }: `sends` is true when the person
 * has handed LiveKit a picture or a sound, also one that is switched off
 * now. { there: false, sends: false } for a person who is not in the
 * room and for a room that LiveKit does not have. Null when LiveKit gave
 * no answer. The token is good for that one room.
 */
export async function findPerson(roomId, identity) {
  const room = toHex(roomId);
  const found = await ask('GetParticipant', { room, identity: toHex(identity) }, { roomAdmin: true, room }, true);
  if (found === null) return null;
  if (found === NOT_THERE) return { there: false, sends: false };
  return { there: true, sends: Array.isArray(found.tracks) && found.tracks.length > 0 };
}

/**
 * Asks LiveKit which of the calls `callIds` (Buffers) it has. Resolves
 * with a Map from a call's id in hex to { people, maxPeople, senders },
 * how many people were in the call when LiveKit last counted, how many
 * it takes (0 for no limit) and how many of the people send; a call that
 * LiveKit does not have is not in the Map. Null when LiveKit gave no
 * answer, and when its answer holds no list of rooms: the log gets a
 * line then too. The rooms of the live streams are asked for in the same
 * way, by their ids.
 */
export async function findRooms(callIds) {
  const found = await ask('ListRooms', { names: callIds.map(toHex) }, { roomList: true });
  if (found === null) return null;
  if (!Array.isArray(found.rooms)) {
    // LiveKit names its list also when it is empty. An answer without one is not taken for "no call".
    console.error('calls: the media server gave no answer to ListRooms: no list of rooms in its answer');
    return null;
  }
  return new Map(found.rooms.map((room) => [room.name, { people: Number(room.num_participants ?? 0), maxPeople: Number(room.max_participants ?? 0), senders: Number(room.num_publishers ?? 0) }]));
}
