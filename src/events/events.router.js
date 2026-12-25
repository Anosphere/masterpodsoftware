import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import {
  cancelEventHandler,
  createEventHandler,
  getEventHandler,
  getEventRoomKeyHandler,
  joinEventHandler,
  listEventsHandler,
  updateEventHandler,
} from './events.handlers.js';

/**
 * Events feature router: the events and their event rooms. All seven
 * routes are level "setup", as every chat route is.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const eventsRouter = Router();

eventsRouter.post('/create-event', requireSetup, createEventHandler);
eventsRouter.post('/update-event', requireSetup, updateEventHandler);
eventsRouter.post('/cancel-event', requireSetup, cancelEventHandler);
eventsRouter.post('/list-events', requireSetup, listEventsHandler);
eventsRouter.post('/get-event', requireSetup, getEventHandler);
eventsRouter.post('/get-event-room-key', requireSetup, getEventRoomKeyHandler);
eventsRouter.post('/join-event', requireSetup, joinEventHandler);
