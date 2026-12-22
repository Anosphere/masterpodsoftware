import { Router } from 'express';
import { takePhotoUpload } from '../auth/photo-upload.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  answerAnocloudtoolInvite,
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
  getToolMakerMessage,
  inviteToAnocloudtool,
  keepAnotool,
  leaveAnocloudtool,
  listAnocloudtoolPeople,
  listAnotools,
  pressAnotoolButton,
  removeFromAnocloudtool,
  saveAnotoolTyped,
  stopToolMaker,
  withdrawAnocloudtoolInvite,
} from './anotools.handlers.js';

/**
 * anoTools feature router: the small apps that a member has in their
 * anoPod. Twenty-two routes at level "setup". Ten are for the tools that
 * the caller uses, their own and the anoCloudTools of others that they
 * are in, and six for the caller's own alone: the list, one tool
 * whole, one press of a button of a tool's page, one size of the photos
 * of some entries, the heads of the photos of some entries, the delete
 * of a tool, one document, a document's Word file, the delete of a
 * document, a tool's own pictures, a save of typed words, and the five
 * of the tool maker: a message to Joy, who makes or changes a tool, the
 * read of where the pod's last message stands, the stop of a message,
 * the read of the pod's draft, and the keeping of it. Six are about the
 * people in an anoCloudTool: an invitation, its withdrawal, its answer,
 * the list of the people, leaving, and taking somebody out. A business
 * pod is refused by all twenty-two. A press that brings a picture is a form
 * upload, which brings the picture as bytes (takePhotoUpload); every
 * other press has a body as JSON.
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
anotoolsRouter.post('/get-tool-maker-message', requireSetup, getToolMakerMessage);
anotoolsRouter.post('/stop-tool-maker', requireSetup, stopToolMaker);
anotoolsRouter.post('/get-anotool-draft', requireSetup, getAnotoolDraft);
anotoolsRouter.post('/keep-anotool', requireSetup, keepAnotool);
anotoolsRouter.post('/invite-to-anocloudtool', requireSetup, inviteToAnocloudtool);
anotoolsRouter.post('/withdraw-anocloudtool-invite', requireSetup, withdrawAnocloudtoolInvite);
anotoolsRouter.post('/answer-anocloudtool-invite', requireSetup, answerAnocloudtoolInvite);
anotoolsRouter.post('/list-anocloudtool-people', requireSetup, listAnocloudtoolPeople);
anotoolsRouter.post('/leave-anocloudtool', requireSetup, leaveAnocloudtool);
anotoolsRouter.post('/remove-from-anocloudtool', requireSetup, removeFromAnocloudtool);
