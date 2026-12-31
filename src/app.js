import cors from 'cors';
import express from 'express';
import { alertsRouter } from './alerts/alerts.router.js';
import { analyticsRouter } from './analytics/analytics.router.js';
import { anoboxRouter } from './anobox/anobox.router.js';
import { anocutRouter } from './anocut/anocut.router.js';
import { anopodsRouter } from './anopods/anopods.router.js';
import { anosAccountsRouter } from './anos-accounts/anos-accounts.router.js';
import { anoscoreRouter } from './anoscore/anoscore.router.js';
import { anoshareRouter } from './anoshare/anoshare.router.js';
import { anostoreRouter } from './anostore/anostore.router.js';
import { anotoolsRouter } from './anotools/anotools.router.js';
import { attestingRouter } from './attesting/attesting.router.js';
import { authRouter } from './auth/auth.router.js';
import { breakGlassRouter } from './break-glass/break-glass.router.js';
import { businessRouter } from './business/business.router.js';
import { callsRouter } from './calls/calls.router.js';
import { chatRouter } from './chat/chat.router.js';
import { env } from './config/env.js';
import { daoRouter } from './dao/dao.router.js';
import { eventsRouter } from './events/events.router.js';
import { healthRouter } from './health/health.router.js';
import { helpRouter } from './help/help.router.js';
import { joyRouter } from './joy/joy.router.js';
import { keepersRouter } from './keepers/keepers.router.js';
import { licenseRouter } from './license/license.router.js';
import { liveRouter } from './live/live.router.js';
import { sitePaymentsRouter } from './site-payments/site-payments.router.js';
import { sitesRouter } from './sites/sites.router.js';
import { marketplaceRouter } from './marketplace/marketplace.router.js';
import { newsRouter } from './news/news.router.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { notificationsRouter } from './notifications/notifications.router.js';
import { passkeysRouter } from './passkeys/passkeys.router.js';
import { recoveryRouter } from './recovery/recovery.router.js';
import { securityRouter } from './security/security.router.js';
import { stickersRouter } from './stickers/stickers.router.js';
import { videosRouter } from './videos/videos.router.js';
import { vouchingRouter } from './vouching/vouching.router.js';
import { walletMemoryRouter } from './wallet-memory/wallet-memory.router.js';

/**
 * The largest JSON body accepted: a security bucket request full of images,
 * each base64 (about 4/3 of its bytes, rounded up to 1.4), plus a megabyte
 * for everything else.
 */
const JSON_LIMIT_BYTES = Math.ceil(env.maxImagesPerRequest * env.maxImageBytes * 1.4) + 1024 * 1024;

/**
 * Builds and returns the Express application.
 * Kept separate from the server so it can be imported without opening a
 * network port.
 */
export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(cors({ origin: env.webOrigins }));
  app.use(express.json({ limit: JSON_LIMIT_BYTES }));

  app.get('/', (req, res) => {
    res.type('text/plain').send('masterpodsoftware');
  });

  // Feature routers. Each feature folder owns its router, service, etc.
  app.use('/health', healthRouter);
  app.use(authRouter); // owns /challenge
  app.use(notificationsRouter); // owns /list-notifications and /mark-notifications-read
  app.use(anopodsRouter); // owns /create-anopod, /unlock, /check-username, /check-anopod-status, /get-anopod-profile, /search-anopods, /get-anopod-session-keys, /get-anopod-id, /complete-setup
  app.use(passkeysRouter); // owns /add-passkey, /list-passkeys and /check-signing-passkey
  app.use(alertsRouter); // owns the eight routes of a pod's security alerts, /list-alert-settings to /keep-alert-phone, and /report-waiting-transfers
  app.use(vouchingRouter); // owns /search-usernames, /send-vouch-request, /list-vouch-requests, /approve-vouch-request, /decline-vouch-request
  app.use(businessRouter); // owns a business pod's /request-business-vouch and the moderators' /list-business-vouch-requests, /approve-business-pod, /decline-business-pod
  app.use(licenseRouter); // owns the two routes of the business license: the validators' /check-fund-payment and a business pod's /check-business-license
  app.use(sitesRouter); // owns the twenty-seven routes of the sites: the business sites' fourteen, thirteen from /list-sites to /take-down-site-post and GET /site-post-picture/:postId/:number, the personal sites' seven, /create-personal-site to /remove-site-follower, and the six of the likes and the comments, /like-site-post to /take-down-site-comment
  app.use(sitePaymentsRouter); // owns the seven routes of paying on a business site, /set-site-pay-account to /list-site-payments
  app.use(anoboxRouter); // owns the eight routes of the anoBox, /list-anobox to /delete-anobox-folder
  app.use(securityRouter); // owns /add-to-security-bucket-one, /add-to-security-bucket-two, /list-security-records
  app.use(chatRouter); // owns the twenty-one chat routes, /create-chat-room to /get-chat-public-keys
  app.use(helpRouter); // owns the seven routes of the help requests, /request-help to /end-help-chat
  app.use(callsRouter); // owns the five routes of the calls: /start-chat-call and /join-chat-call, and /remove-chat-call-person, /mute-chat-call-person and /end-chat-call of the person in charge of a call
  app.use(liveRouter); // owns the four routes of the live streams of the sites, /start-live-stream, /announce-live-stream, /watch-live-stream and /end-live-stream
  app.use(eventsRouter); // owns the seven routes of the events, /create-event, /update-event, /cancel-event, /list-events, /get-event, /get-event-room-key and /join-event
  app.use(stickersRouter); // owns /list-stickers and GET /sticker-picture/:set/:number
  app.use(marketplaceRouter); // owns /create-listing, /close-listing, /list-listings, /get-listing
  app.use(anoscoreRouter); // owns /confirm-chat-trade
  app.use(anosAccountsRouter); // owns /create-anos-account, /mark-anos-account-submitted, /list-anos-accounts, /store-first-key-blob, /get-anos-account
  app.use(walletMemoryRouter); // owns the six wallet memory routes, /add-noted-transaction to /set-wallet-settings
  app.use(joyRouter); // owns Joy's three routes, /ask-joy, /get-joy-memory and /set-joy-memory
  app.use(keepersRouter); // owns the five routes of the keepers, /list-keeper-tags, /add-keeper, /list-keepers, /get-keeper and /search-keepers
  app.use(videosRouter); // owns the seven routes of the videos, /start-video-upload, /add-video-part, /get-video, /start-video-play, /end-video-play, /delete-video and GET /video-play
  app.use(anocutRouter); // owns the eleven routes of anoCut, /get-anocut, /get-anocut-edit, /start-anocut-video, /add-anocut-part, /remove-anocut-video, /start-anocut-edit, /list-anocut-face-effects, /start-anocut-play, /end-anocut-play, /delete-anocut-edit and GET /anocut-play
  app.use(anoshareRouter); // owns the twenty-one routes of anoShare: the ten of the circles and of the people in them, /list-anoshare to /leave-anocircles, the six of the sharing of a keeper, /get-keeper-heads to /get-shared-keeper, and the five of the likes and the comments, /like-shared-keeper to /delete-shared-keeper-comment
  app.use(anostoreRouter); // owns GET /anostore-file/<the folder's name>/<path>
  app.use(anotoolsRouter); // owns the twenty-two routes of the anoTools, /list-anotools, /get-anotool, /press-anotool-button, /get-anotool-photos, /get-anotool-photo-heads, /delete-anotool, /get-anotool-document, /download-anotool-document, /delete-anotool-document, /get-anotool-pictures, /save-anotool-typed, /ask-tool-maker, /get-tool-maker-message, /stop-tool-maker, /get-anotool-draft, /keep-anotool, /invite-to-anocloudtool, /withdraw-anocloudtool-invite, /answer-anocloudtool-invite, /list-anocloudtool-people, /leave-anocloudtool and /remove-from-anocloudtool
  app.use(recoveryRouter); // owns /open-recovery-case, /unlock-recovery-pod, /get-recovery-pod
  app.use(attestingRouter); // owns the fourteen attestor routes, /list-attestors to /dismiss-attestor-case, and the person's /list-my-cases, /get-my-case, /share-lookup-id, /add-dispute-evidence
  app.use(breakGlassRouter); // owns the nine break-glass routes: the person's /file-break-glass-moves and /list-my-break-glass-moves, and the attestors' /list-break-glass-cases to /dismiss-break-glass-case
  app.use(daoRouter); // owns the six DAO voting routes, /create-dao-proposal to /list-dao-votes
  app.use(analyticsRouter); // owns /get-active-daily-users
  app.use(newsRouter); // owns the three routes of the news: the news program's /make-news-edition, and GET /news/:country/:paper and GET /news-picture/:id, which hand an edition out

  // Order matters: these must come after every router.
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
