import { lockBusinessPod } from '../business/business-pods.queries.js';
import { callsAreOn, createLiveRoom, deleteRoom, findPerson, findRooms, streamerToken, viewerToken } from '../calls/calls.livekit.js';
import { env } from '../config/env.js';
import { withTransaction } from '../db/transaction.js';
import { isFollower, lockPersonalSite } from '../sites/personal.queries.js';
import { countPostsOfLastDay, insertPost } from '../sites/posts.queries.js';
import { BODY_MAX_CHARS, POSTS_PER_DAY, decodeSealed } from '../sites/posts.service.js';
import { BAD_SHAPE, isSiteText, ownBusiness, ownPersonalSite } from '../sites/sites.service.js';
import { decodeId, randomId, toHex } from '../util/ids.js';
import { isObject } from '../util/is-object.js';
import { ok, refuse } from '../util/result.js';
import { endLiveStream } from './live.ends.js';
import {
  findLiveStream,
  findRunningOf,
  findViewerId,
  findWatched,
  insertLiveStream,
  liveInAnoBox,
  liveOfSite,
  liveStreamsFor,
  lockLiveStream,
  lockRunning,
  putViewer,
  writeAnnounced,
  writeRoomClosed,
} from './live.queries.js';

/**
 * The live streams of the sites (the plan is
 * forclaude/live-streams-plan-1.md). A live stream is one session in
 * which the owner of a site sends their camera's picture and their
 * microphone's sound to members who only watch, from the request that
 * starts it until it ends. The streamer is that owner: the business pod
 * of a business site, while its license is paid, or the personal anoPod
 * whose personal site it is. A viewer is a member whose wallet shows the
 * live stream's post: every anoPod with a finished setup for a business
 * site, and a follower for a personal site.
 *
 * A live stream is a post on the site. Going live takes two requests, so
 * that the post is written only once the streamer's picture or sound is
 * at the media server: /start-live-stream has LiveKit create the room
 * and writes the live stream's row with no post, and
 * /announce-live-stream writes the post once LiveKit says that the
 * streamer is in the room and sends. From then on the live stream is
 * announced: the post is in the followers' anoBoxes, and
 * /watch-live-stream lets a viewer in.
 *
 * This server decides who may go live and who may watch, and writes the
 * post, the live stream's row and one row for each member who watches
 * (live.queries.js). No picture and no sound passes through it: the
 * wallets send and receive them at the media server, which runs LiveKit
 * (src/calls/calls.livekit.js). A viewer is in the room under a made-up
 * id, so that LiveKit and the other wallets are told nobody's pod id but
 * the site's. A viewer is checked when a live picture starts on their
 * device and not afterwards.
 *
 * How a live stream ends is live.ends.js. What the timer does for the
 * live streams at each of its runs is live.timer.js. Live streams are on
 * while the calls are: they use the calls' three settings for the media
 * server, and one of their own, LIVE_MAX_VIEWERS.
 */

/** What the routes answer while live streams are off, and when LiveKit gives no answer. */
const LIVE_OFF = 'live streams are off';
const NO_ANSWER = 'media server unavailable';

/**
 * How many people more than LIVE_MAX_VIEWERS LiveKit lets into the room
 * of a live stream. This server lets no viewer in once LiveKit counts
 * LIVE_MAX_VIEWERS viewers, but LiveKit's count can be some seconds old,
 * so a few more can be let in right after a live stream has filled up.
 * LiveKit itself refuses whoever comes beyond its own number, which is
 * LIVE_MAX_VIEWERS and this many more: 550 for 500 viewers.
 */
const ROOM_HEADROOM = 50;

/** A status request names at most this many live streams; more are left out. A page of posts holds 50 at the most. */
const STATUS_LIVE_STREAMS_MAX = 50;

/** One line for the log at boot: whether live streams are on, and how many viewers one takes. */
export function whetherLiveStreamsAreOn() {
  if (!callsAreOn()) return 'live streams: off (they use the settings of the calls, which are not set)';
  return `live streams: on, at most ${env.live.maxViewers} viewers in a live stream`;
}

/** The caller's own site, for a route that only a site's owner calls: null when the caller may go live, or the refusal. A business pod needs a paid license, a personal anoPod its personal site. */
async function mayGoLive(anopod) {
  const { result } = anopod.business ? await ownBusiness(anopod, true) : await ownPersonalSite(anopod);
  return result ?? null;
}

/** What the streamer's wallet gets for a live stream that it may send in: the live stream, its post and its start once it is announced, the media server's address and the streamer's access token. */
function entry(anopod, live) {
  return {
    liveStreamId: toHex(live.liveStreamId),
    postId: toHex(live.postId),
    startedAt: live.startedAt === null ? null : live.startedAt.toISOString(),
    url: env.calls.url,
    token: streamerToken(live.liveStreamId, anopod.anopodId),
  };
}

/** A live stream whose room LiveKit no longer has: its end is written, if it has none, and that the room is closed. */
async function roomGone(liveStreamId) {
  await endLiveStream(liveStreamId, 'room gone');
  await writeRoomClosed(liveStreamId);
}

/**
 * The streamer comes back into the site's running live stream: LiveKit
 * is asked whether it still has the room. LiveKit gave no answer: 503.
 * LiveKit no longer has the room, as after its restart: the end is
 * written, and 409 live stream ended. Otherwise 200 with the live
 * stream and a new access token.
 */
async function comeBack(anopod, live) {
  const rooms = await findRooms([live.liveStreamId]);
  if (rooms === null) return refuse(503, NO_ANSWER);
  if (!rooms.has(toHex(live.liveStreamId))) {
    await roomGone(live.liveStreamId);
    return refuse(409, 'live stream ended');
  }
  return ok(200, entry(anopod, live));
}

/**
 * POST /start-live-stream. Body { }. The owner of a site starts a live
 * stream on it: a business pod whose license is paid, or a personal
 * anoPod that has made its site. When the site has a live stream whose
 * end is not written, the request brings the streamer back into that
 * one (comeBack above).
 *
 * A new live stream: a site that has written POSTS_PER_DAY posts in the
 * last 24 hours starts none, since a live stream's post is one of them.
 * The live stream's id is made here, 32 random bytes, and LiveKit is
 * asked to create its room, for LIVE_MAX_VIEWERS people and
 * ROOM_HEADROOM more. LiveKit gave no answer: 503, and nothing is
 * written. Then the row is written, with no post. When another start of
 * the same site wrote its row in the same moment, this request's room is
 * closed again and the streamer comes back into that live stream. 201
 * with { liveStreamId, postId, startedAt, url, token }; `postId` and
 * `startedAt` are null until /announce-live-stream.
 */
export async function start(anopod, body) {
  if (!isObject(body)) return refuse(400, BAD_SHAPE);
  const refused = await mayGoLive(anopod);
  if (refused) return refused;
  if (!callsAreOn()) return refuse(503, LIVE_OFF);

  const running = await findRunningOf(anopod.anopodId);
  if (running !== null) return comeBack(anopod, running);

  if ((await countPostsOfLastDay(anopod.anopodId)) >= POSTS_PER_DAY) return refuse(429, 'too many posts today');
  const liveStreamId = randomId();
  if (!(await createLiveRoom(liveStreamId, env.live.maxViewers + ROOM_HEADROOM))) return refuse(503, NO_ANSWER);
  const createdAt = await withTransaction((client) => insertLiveStream(client, { liveStreamId, anopodId: anopod.anopodId }));
  if (createdAt === null) {
    // Another start of the same site wrote its row in the same moment.
    await deleteRoom(liveStreamId);
    const first = await findRunningOf(anopod.anopodId);
    return first === null ? refuse(409, 'live stream ended') : comeBack(anopod, first);
  }
  return ok(201, entry(anopod, { liveStreamId, postId: null, startedAt: null }));
}

/** What /announce-live-stream answers for an announced live stream: its post and its start. */
function announced(live) {
  return { postId: toHex(live.postId), startedAt: live.startedAt.toISOString() };
}

/**
 * POST /announce-live-stream. The streamer's wallet sends it once it is
 * connected to the media server and sends. From a business pod the body
 * is { liveStreamId, body }: the post's text, 0 to 5000 characters, in
 * the clear. From a personal anoPod it is { liveStreamId, sealed }: the
 * text's ciphertext as base64, which the owner's wallet made as it makes
 * the text of every post of a personal site, also for an empty text,
 * because the row in site_post_texts is how this server knows that a
 * post is a personal site's.
 *
 * LiveKit is asked whether the streamer is in the room and has handed it
 * the camera's picture or the microphone's sound; a camera that is
 * switched off afterwards still counts. LiveKit gave no answer: 503. The
 * streamer is not there yet: 409 streamer not connected, and the wallet
 * asks again. Otherwise the post is written, in one transaction that
 * locks the site's row first, as /create-site-post does, and then the
 * live stream's row: a live stream that has ended meanwhile gets no
 * post, and one that has a post gets no second one. The post's id and
 * the moment it was written go into the live stream's row, and that
 * moment is the start of the live stream. 201 with { postId, startedAt };
 * a second request for the same live stream gets that answer again and
 * writes nothing.
 */
export async function announce(anopod, body) {
  if (!isObject(body) || typeof body.liveStreamId !== 'string' || typeof (anopod.business ? body.body : body.sealed) !== 'string') return refuse(400, BAD_SHAPE);
  const liveStreamId = decodeId(body.liveStreamId);
  if (liveStreamId === null) return refuse(400, 'invalid liveStreamId');
  const refused = await mayGoLive(anopod);
  if (refused) return refused;
  let text;
  if (anopod.business) {
    if (!isSiteText(body.body, BODY_MAX_CHARS)) return refuse(400, 'invalid body');
    text = { body: body.body, sealed: null };
  } else {
    const sealed = decodeSealed(body.sealed);
    if (sealed === null) return refuse(400, 'invalid sealed');
    text = { body: '', sealed };
  }
  const live = await findLiveStream(liveStreamId);
  if (live === null || !live.anopodId.equals(anopod.anopodId)) return refuse(404, 'live stream not found');
  if (live.endedAt !== null) return refuse(409, 'live stream ended');
  if (live.postId !== null) return ok(201, announced(live));
  if (!callsAreOn()) return refuse(503, LIVE_OFF);

  const streamer = await findPerson(liveStreamId, anopod.anopodId);
  if (streamer === null) return refuse(503, NO_ANSWER);
  if (!streamer.sends) return refuse(409, 'streamer not connected');

  return withTransaction(async (client) => {
    if (anopod.business) {
      const row = await lockBusinessPod(client, anopod.anopodId);
      if (row === null) return refuse(403, 'not a business pod');
      if (!row.active) return refuse(403, 'license not paid');
    } else if ((await lockPersonalSite(client, anopod.anopodId)) === null) {
      return refuse(403, 'no personal site');
    }
    const now = await lockLiveStream(client, liveStreamId);
    if (now === null || now.endedAt !== null) return refuse(409, 'live stream ended');
    if (now.postId !== null) return ok(201, announced(now));
    if ((await countPostsOfLastDay(anopod.anopodId, client)) >= POSTS_PER_DAY) return refuse(429, 'too many posts today');
    const postId = randomId();
    const written = await insertPost(client, { postId, anopodId: anopod.anopodId, ...text, pictures: [] });
    await writeAnnounced(client, liveStreamId, postId);
    return ok(201, { postId: toHex(postId), startedAt: written.createdAt.toISOString() });
  });
}

/**
 * POST /watch-live-stream. Body { liveStreamId }. A viewer's wallet
 * sends it when the live picture is about to start on that device. The
 * checks, in this order: 404 live stream not found for a live stream
 * that is not announced, for one whose post was removed, and for the
 * site's own pod, which is the streamer; 403 not a follower for a
 * personal site's live stream that the caller does not follow; 409 live
 * stream ended.
 *
 * Then LiveKit is asked about that one room. LiveKit gave no answer:
 * 503, and nothing is written. LiveKit no longer has the room: the end
 * is written, and 409 live stream ended. The room has LIVE_MAX_VIEWERS
 * viewers or more: 409 live stream full; the number of viewers is
 * LiveKit's number of people, less the streamer while LiveKit counts
 * somebody who sends. A member who is in the room already, in another
 * window, takes no further place and is let in. Otherwise the member's
 * row is written, unless there is one, with a made-up id, under a lock
 * that an end waits for: 200 with { liveStreamId, startedAt, streamer,
 * url, token }. `streamer` is the id under which the streamer is in the
 * room, the site's pod id; the token names the viewer by the made-up id
 * of the row.
 */
export async function watch(anopod, body) {
  if (!isObject(body) || typeof body.liveStreamId !== 'string') return refuse(400, BAD_SHAPE);
  const liveStreamId = decodeId(body.liveStreamId);
  if (liveStreamId === null) return refuse(400, 'invalid liveStreamId');
  const live = await findWatched(liveStreamId);
  if (live === null || live.postId === null || live.removed || live.anopodId.equals(anopod.anopodId)) return refuse(404, 'live stream not found');
  if (live.personal && !(await isFollower(live.anopodId, anopod.anopodId))) return refuse(403, 'not a follower');
  if (live.endedAt !== null) return refuse(409, 'live stream ended');
  if (!callsAreOn()) return refuse(503, LIVE_OFF);

  const rooms = await findRooms([liveStreamId]);
  if (rooms === null) return refuse(503, NO_ANSWER);
  const room = rooms.get(toHex(liveStreamId));
  if (room === undefined) {
    await roomGone(liveStreamId);
    return refuse(409, 'live stream ended');
  }
  if (room.people - (room.senders > 0 ? 1 : 0) >= env.live.maxViewers) {
    const mine = await findViewerId(liveStreamId, anopod.anopodId);
    const inRoom = mine === null ? { there: false } : await findPerson(liveStreamId, mine);
    if (inRoom === null) return refuse(503, NO_ANSWER);
    if (!inRoom.there) return refuse(409, 'live stream full');
  }

  const viewerId = await withTransaction(async (client) => ((await lockRunning(client, liveStreamId)) ? putViewer(client, liveStreamId, anopod.anopodId, randomId()) : null));
  if (viewerId === null) return refuse(409, 'live stream ended');
  return ok(200, {
    liveStreamId: toHex(liveStreamId),
    startedAt: live.startedAt.toISOString(),
    streamer: toHex(live.anopodId),
    url: env.calls.url,
    token: viewerToken(liveStreamId, viewerId),
  });
}

/**
 * POST /end-live-stream. Body { liveStreamId }: a live stream of the
 * caller's own site. Its end is written, with the number of different
 * members who watched, and LiveKit is asked to close the room, on which
 * every viewer's wallet is told that the room was deleted. A business
 * pod whose license is not paid can still end its live stream. 200 with
 * { liveStreamId, endedAt, watched }; a second request gets that answer
 * again. A live stream that was never announced is ended the same way,
 * and has no post.
 */
export async function end(anopod, body) {
  if (!isObject(body) || typeof body.liveStreamId !== 'string') return refuse(400, BAD_SHAPE);
  const liveStreamId = decodeId(body.liveStreamId);
  if (liveStreamId === null) return refuse(400, 'invalid liveStreamId');
  let live = await findLiveStream(liveStreamId);
  if (live === null || !live.anopodId.equals(anopod.anopodId)) return refuse(404, 'live stream not found');
  if (live.endedAt === null) {
    await endLiveStream(liveStreamId, 'streamer');
    live = await findLiveStream(liveStreamId);
  }
  return ok(200, { liveStreamId: toHex(liveStreamId), endedAt: live.endedAt.toISOString(), watched: live.watched });
}

/**
 * What /check-anopod-status says of the live streams, for a pod that has
 * finished its setup; { } for one that has not, which follows no site.
 *
 * `live` is always there: the running live streams whose posts are in
 * the caller's anoBox, each as { liveStreamId, anopodId }, the site's
 * id. A wallet plays its sound once for one that is new in it, and the
 * anoBox page reads its newest posts by itself.
 *
 * `siteLive` is there when the request's body names `site`, the id of
 * the site whose page the wallet shows: { liveStreamId } for that site's
 * running live stream that the caller is handed, or null. The page of
 * that site reads its newest posts by itself when one appears.
 *
 * `liveStreams` is there when the request's body names `liveStreams`, a
 * list of the ids of the live streams whose posts the page on the screen
 * shows: for each of them that the caller is handed, { liveStreamId,
 * endedAt, watching, watched, comments, newestComment, full }
 * (live.queries.js, liveStreamsFor). A post takes its number of viewers
 * and its end from it, and reads its comments again when one of the two
 * values of the comments has changed. `full` is true while the live
 * stream runs and that number of viewers is LIVE_MAX_VIEWERS or more: a
 * wallet that was refused a place asks again once it is false. A value
 * of the body that is not what it should be is passed over, as an
 * `anocloudtool` that is no id is.
 */
export async function statusOfLive(anopod, body) {
  if (!anopod.setupComplete) return {};
  const asked = isObject(body) ? body : {};
  const site = typeof asked.site === 'string' ? decodeId(asked.site) : null;
  const ids = Array.isArray(asked.liveStreams)
    ? asked.liveStreams
        .slice(0, STATUS_LIVE_STREAMS_MAX)
        .map((id) => (typeof id === 'string' ? decodeId(id) : null))
        .filter((id) => id !== null)
    : null;
  const [live, siteLive, found] = await Promise.all([
    liveInAnoBox(anopod.anopodId),
    site === null ? undefined : liveOfSite(site, anopod.anopodId),
    ids === null ? undefined : liveStreamsFor(anopod.anopodId, ids),
  ]);
  const liveStreams = found?.map((one) => ({ ...one, full: one.endedAt === null && one.watching >= env.live.maxViewers }));
  return { live, ...(siteLive === undefined ? {} : { siteLive }), ...(liveStreams === undefined ? {} : { liveStreams }) };
}
