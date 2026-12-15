import { Router } from 'express';
import { takePhotoUpload } from '../auth/photo-upload.js';
import { requireSetup } from '../auth/require-setup.js';
import { addKeeper, getKeeper, listKeeperTags, listKeepers, searchKeepers } from './keepers.handlers.js';

/**
 * Keepers feature router: the photos that a member keeps on their anoPod
 * for a long time. Five routes at level "setup", all for the caller's own
 * keepers: its tags and what it can still save, the saving of one photo,
 * the list, one size of one keeper, and the search. A business pod is
 * refused by all five, and so is every pod while keepers are off. The
 * saving of a photo takes a form upload, which brings the photo's file
 * as bytes (takePhotoUpload), and a body as JSON.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const keepersRouter = Router();

keepersRouter.post('/list-keeper-tags', requireSetup, listKeeperTags);
keepersRouter.post('/add-keeper', takePhotoUpload, requireSetup, addKeeper);
keepersRouter.post('/list-keepers', requireSetup, listKeepers);
keepersRouter.post('/get-keeper', requireSetup, getKeeper);
keepersRouter.post('/search-keepers', requireSetup, searchKeepers);
