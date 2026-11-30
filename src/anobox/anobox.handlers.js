import { answer } from '../util/result.js';
import { createFolder, deleteFolder, deletePost, list, listFolders, markSeen, movePost, renameFolder } from './anobox.service.js';

/**
 * Route handlers for the anoBox (spec section 42). HTTP in and out only:
 * the caller is req.anopod, the route's object is req.body; the service
 * checks and answers.
 */

/** POST /list-anobox */
export async function listAnoBox(req, res) {
  answer(res, await list(req.anopod, req.body));
}

/** POST /mark-anobox-seen */
export async function markAnoBoxSeen(req, res) {
  answer(res, await markSeen(req.anopod, req.body));
}

/** POST /move-anobox-post */
export async function moveAnoBoxPost(req, res) {
  answer(res, await movePost(req.anopod, req.body));
}

/** POST /delete-anobox-post */
export async function deleteAnoBoxPost(req, res) {
  answer(res, await deletePost(req.anopod, req.body));
}

/** POST /list-anobox-folders */
export async function listAnoBoxFolders(req, res) {
  answer(res, await listFolders(req.anopod));
}

/** POST /create-anobox-folder */
export async function createAnoBoxFolder(req, res) {
  answer(res, await createFolder(req.anopod, req.body));
}

/** POST /rename-anobox-folder */
export async function renameAnoBoxFolder(req, res) {
  answer(res, await renameFolder(req.anopod, req.body));
}

/** POST /delete-anobox-folder */
export async function deleteAnoBoxFolder(req, res) {
  answer(res, await deleteFolder(req.anopod, req.body));
}
