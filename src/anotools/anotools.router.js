import { Router } from 'express';
import { takePhotoUpload } from '../auth/photo-upload.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  askToolMaker,
  deleteAnotool,
  deleteAnotoolDocument,
  downloadAnotoolDocument,
  getAnotool,
  getAnotoolDocument,
  getAnotoolDraft,
  getAnotoolPhotoHeads,
  getAnotoolPhotos,
  getAnotoolPictures,
  keepAnotool,
  listAnotools,
  pressAnotoolButton,
  saveAnotoolTyped,
} from './anotools.handlers.js';

/**
 * anoTools feature router: the small apps that a member has in their
 * anoPod. Fourteen routes at level "setup", all for the caller's own
 * tools: the list, one tool whole, one press of a button of a tool's
 * page, one size of the photos of some entries, the heads of the photos
 * of some entries, the delete of a tool, one document, a document's
 * Word file, the delete of a document, a tool's own pictures, a save of
 * typed words, and the three of the tool maker: a message to Joy, who
 * makes or changes a tool, the read of the pod's draft, and the keeping
 * of it. A business pod is refused by all fourteen. A press that brings
 * a picture is a form upload, which brings the picture as bytes
 * (takePhotoUpload); every other press has a body as JSON.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anotoolsRouter = Router();

anotoolsRouter.post('/list-anotools', requireSetup, listAnotools);
anotoolsRouter.post('/get-anotool', requireSetup, getAnotool);
anotoolsRouter.post('/press-anotool-button', takePhotoUpload, requireSetup, pressAnotoolButton);
anotoolsRouter.post('/get-anotool-photos', requireSetup, getAnotoolPhotos);
anotoolsRouter.post('/get-anotool-photo-heads', requireSetup, getAnotoolPhotoHeads);
anotoolsRouter.post('/delete-anotool', requireSetup, deleteAnotool);
anotoolsRouter.post('/get-anotool-document', requireSetup, getAnotoolDocument);
anotoolsRouter.post('/download-anotool-document', requireSetup, downloadAnotoolDocument);
anotoolsRouter.post('/delete-anotool-document', requireSetup, deleteAnotoolDocument);
anotoolsRouter.post('/get-anotool-pictures', requireSetup, getAnotoolPictures);
anotoolsRouter.post('/save-anotool-typed', requireSetup, saveAnotoolTyped);
anotoolsRouter.post('/ask-tool-maker', requireSetup, askToolMaker);
anotoolsRouter.post('/get-anotool-draft', requireSetup, getAnotoolDraft);
anotoolsRouter.post('/keep-anotool', requireSetup, keepAnotool);
