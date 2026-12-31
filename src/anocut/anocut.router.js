import { Router } from 'express';
import { takeVideoPart } from '../auth/photo-upload.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  addAnocutPart,
  deleteAnocutEdit,
  endAnocutPlay,
  getAnocut,
  getAnocutEdit,
  listAnocutFaceEffects,
  playAnocut,
  removeAnocutVideo,
  startAnocutEdit,
  startAnocutPlay,
  startAnocutVideo,
} from './anocut.handlers.js';

/**
 * anoCut feature router: the wallet's video editor. Ten routes at level
 * "setup": what the editor's page needs when it opens, where the pod's
 * edit stands, the start of a video, one part of the phone's file, a
 * video taken out, the start of the edit, a page of face effects, the
 * start of a play and its end, and the delete of the edit. An edit is
 * the caller's own, and a pod has one. Every pod is refused while anoCut
 * is off. A part comes as a form upload, which brings its bytes
 * (takeVideoPart).
 *
 * And one address with no session: GET /anocut-play, which the wallet's
 * server program asks for the player that is built into a member's
 * browser, range after range of the finished video. The play's 32 random
 * bytes are what lets a request in. They come in the header
 * X-Anocut-Play and not in the address, so that the request log of the
 * doormen in front of this server, which writes every address, holds
 * none that plays a video.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const anocutRouter = Router();

anocutRouter.post('/get-anocut', requireSetup, getAnocut);
anocutRouter.post('/get-anocut-edit', requireSetup, getAnocutEdit);
anocutRouter.post('/start-anocut-video', requireSetup, startAnocutVideo);
anocutRouter.post('/add-anocut-part', takeVideoPart, requireSetup, addAnocutPart);
anocutRouter.post('/remove-anocut-video', requireSetup, removeAnocutVideo);
anocutRouter.post('/start-anocut-edit', requireSetup, startAnocutEdit);
anocutRouter.post('/list-anocut-face-effects', requireSetup, listAnocutFaceEffects);
anocutRouter.post('/start-anocut-play', requireSetup, startAnocutPlay);
anocutRouter.post('/end-anocut-play', requireSetup, endAnocutPlay);
anocutRouter.post('/delete-anocut-edit', requireSetup, deleteAnocutEdit);
anocutRouter.get('/anocut-play', playAnocut);
