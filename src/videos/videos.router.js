import { Router } from 'express';
import { takeVideoPart } from '../auth/photo-upload.js';
import { requireSetup } from '../auth/require-setup.js';
import { addVideoPart, deleteVideo, endVideoPlay, getVideo, playVideo, startVideoPlay, startVideoUpload } from './videos.handlers.js';

/**
 * Videos feature router: a video that a member keeps on their anoPod,
 * a video in a post of a site, and a video in a chat. Six routes at
 * level "setup": the start of an upload, one part of the phone's file,
 * where a video stands, the start of a play and its end, and the delete
 * of a chat's video by its sender. An upload is the caller's own; a
 * video keeper is handed to its own pod and to the people in a circle
 * that its pod shares it with, a post's video to whoever
 * is handed the post, and a chat's video to the members of its chat. A
 * business pod has no video keepers. Every pod is refused while videos
 * are off, but for the delete of a chat's video, which writes to the
 * database alone. A part comes as a form upload, which brings its bytes
 * (takeVideoPart).
 *
 * And one address with no session: GET /video-play, which the wallet's
 * server program asks for the player that is built into a member's
 * browser, range after range of a video. The play's 32 random bytes are
 * what lets a request in. They come in the header X-Video-Play and not
 * in the address, so that the request log of the doormen in front of
 * this server, which writes every address, holds none that plays a
 * video.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const videosRouter = Router();

videosRouter.post('/start-video-upload', requireSetup, startVideoUpload);
videosRouter.post('/add-video-part', takeVideoPart, requireSetup, addVideoPart);
videosRouter.post('/get-video', requireSetup, getVideo);
videosRouter.post('/start-video-play', requireSetup, startVideoPlay);
videosRouter.post('/end-video-play', requireSetup, endVideoPlay);
videosRouter.post('/delete-video', requireSetup, deleteVideo);
videosRouter.get('/video-play', playVideo);
