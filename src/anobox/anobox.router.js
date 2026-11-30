import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import {
  createAnoBoxFolder,
  deleteAnoBoxFolder,
  deleteAnoBoxPost,
  listAnoBox,
  listAnoBoxFolders,
  markAnoBoxSeen,
  moveAnoBoxPost,
  renameAnoBoxFolder,
} from './anobox.handlers.js';

/**
 * anoBox feature router (spec section 42). Eight routes, all at level
 * "setup", as the reads of the sites are: the list of the posts of the
 * sites the caller follows, the mark of how far the caller has seen it, a
 * post moved into a folder or back, a post deleted from the caller's
 * anoBox, and the caller's folders listed, made, renamed and deleted.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anoboxRouter = Router();

anoboxRouter.post('/list-anobox', requireSetup, listAnoBox);
anoboxRouter.post('/mark-anobox-seen', requireSetup, markAnoBoxSeen);
anoboxRouter.post('/move-anobox-post', requireSetup, moveAnoBoxPost);
anoboxRouter.post('/delete-anobox-post', requireSetup, deleteAnoBoxPost);
anoboxRouter.post('/list-anobox-folders', requireSetup, listAnoBoxFolders);
anoboxRouter.post('/create-anobox-folder', requireSetup, createAnoBoxFolder);
anoboxRouter.post('/rename-anobox-folder', requireSetup, renameAnoBoxFolder);
anoboxRouter.post('/delete-anobox-folder', requireSetup, deleteAnoBoxFolder);
