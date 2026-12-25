import { answer } from '../util/result.js';
import { cancelEvent, createEvent, getEvent, getEventRoomKey, joinEvent, listEvents, updateEvent } from './events.service.js';

/**
 * Route handlers for the events. HTTP in and out only: the caller is
 * req.anopod (requireSetup), the route's object is req.body; the service
 * checks and answers.
 */

/** POST /create-event */
export async function createEventHandler(req, res) {
  answer(res, await createEvent(req.anopod, req.body));
}

/** POST /update-event */
export async function updateEventHandler(req, res) {
  answer(res, await updateEvent(req.anopod, req.body));
}

/** POST /cancel-event */
export async function cancelEventHandler(req, res) {
  answer(res, await cancelEvent(req.anopod, req.body));
}

/** POST /list-events */
export async function listEventsHandler(req, res) {
  answer(res, await listEvents(req.anopod, req.body));
}

/** POST /get-event */
export async function getEventHandler(req, res) {
  answer(res, await getEvent(req.anopod, req.body));
}

/** POST /get-event-room-key */
export async function getEventRoomKeyHandler(req, res) {
  answer(res, await getEventRoomKey(req.body));
}

/** POST /join-event */
export async function joinEventHandler(req, res) {
  answer(res, await joinEvent(req.anopod, req.body));
}
