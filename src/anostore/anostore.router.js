import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import { addAnostoreTool, anostoreData, getAnostoreTool, getStoreFile, listAnostore, listAnostoreSaves, openAnostoreData, restoreAnostoreSave } from './anostore.handlers.js';

/**
 * The anoStore's router: eight routes. Seven are at level "setup", for a
 * member's wallet: the list of the tools of the anoStore, one tool, the
 * adding of a tool, one request of an added tool's page to its data
 * store, the opening of a closed data store with its blob's key, the
 * list of an added tool's blobs, and the restoring of one. A business
 * pod is refused by all seven. GET /anostore-file is level "none", like
 * /sticker-picture: a tool's files are the same for everybody, and a
 * page loads them by their addresses alone, with nothing signed.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anostoreRouter = Router();

anostoreRouter.post('/list-anostore', requireSetup, listAnostore);
anostoreRouter.post('/get-anostore-tool', requireSetup, getAnostoreTool);
anostoreRouter.post('/add-anostore-tool', requireSetup, addAnostoreTool);
anostoreRouter.post('/anostore-data', requireSetup, anostoreData);
anostoreRouter.post('/open-anostore-data', requireSetup, openAnostoreData);
anostoreRouter.post('/list-anostore-saves', requireSetup, listAnostoreSaves);
anostoreRouter.post('/restore-anostore-save', requireSetup, restoreAnostoreSave);
anostoreRouter.get('/anostore-file/*path', getStoreFile);
