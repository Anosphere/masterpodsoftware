import { Router } from 'express';
import { requireSetup } from '../auth/require-setup.js';
import {
  deleteAnotool,
  deleteAnotoolDocument,
  downloadAnotoolDocument,
  getAnotool,
  getAnotoolDocument,
  getAnotoolPhotoHeads,
  getAnotoolPhotos,
  getAnotoolPictures,
  listAnotools,
  pressAnotoolButton,
  saveAnotoolTyped,
} from './anotools.handlers.js';

/**
 * anoTools feature router: the small apps that a member has in their
 * anoPod. Eleven routes at level "setup", all for the caller's own
 * tools: the list, one tool whole, one press of a button of a tool's
 * page, one size of the photos of some entries, the heads of the photos
 * of some entries, the delete of a tool, one document, a document's
 * Word file, the delete of a document, a tool's own pictures, and a
 * save of typed words. A business pod is refused by all eleven.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anotoolsRouter = Router();

anotoolsRouter.post('/list-anotools', requireSetup, listAnotools);
anotoolsRouter.post('/get-anotool', requireSetup, getAnotool);
anotoolsRouter.post('/press-anotool-button', requireSetup, pressAnotoolButton);
anotoolsRouter.post('/get-anotool-photos', requireSetup, getAnotoolPhotos);
anotoolsRouter.post('/get-anotool-photo-heads', requireSetup, getAnotoolPhotoHeads);
anotoolsRouter.post('/delete-anotool', requireSetup, deleteAnotool);
anotoolsRouter.post('/get-anotool-document', requireSetup, getAnotoolDocument);
anotoolsRouter.post('/download-anotool-document', requireSetup, downloadAnotoolDocument);
anotoolsRouter.post('/delete-anotool-document', requireSetup, deleteAnotoolDocument);
anotoolsRouter.post('/get-anotool-pictures', requireSetup, getAnotoolPictures);
anotoolsRouter.post('/save-anotool-typed', requireSetup, saveAnotoolTyped);
