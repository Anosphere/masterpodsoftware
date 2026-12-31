import cluster from 'node:cluster';
import { startAlertSender, stopAlertSender } from './alerts/alert-sender.js';
import { whetherAnalyticsIsOn } from './analytics/analytics.service.js';
import { startAnalyticsTimer, stopAnalyticsTimer } from './analytics/analytics.timer.js';
import { whetherAnocutIsOn } from './anocut/anocut.service.js';
import { startAnocutTimer, stopAnocutTimer } from './anocut/anocut.timer.js';
import { whetherToolMakerIsOn } from './anotools/anotools.maker.js';
import { whetherModelsAreOn } from './anotools/anotools.models.js';
import { whetherPhotosAreOn } from './anotools/anotools.photos.js';
import { startAnoscoreTimer, stopAnoscoreTimer } from './anoscore/anoscore.timer.js';
import { startAnostoreTimer, stopAnostoreTimer } from './anostore/anostore.timer.js';
import { startAnotoolsTimer, stopAnotoolsTimer } from './anotools/anotools.timer.js';
import { createApp } from './app.js';
import { whetherCallsAreOn } from './calls/calls.livekit.js';
import { whetherChatPhotosAreChecked } from './chat/chat-photos.service.js';
import { startCallsTimer, stopCallsTimer } from './calls/calls.timer.js';
import { env } from './config/env.js';
import { whatTheCostLimitsAre } from './cost-limits/cost-limits.service.js';
import { startDaoClock, stopDaoClock } from './dao/dao-clock.js';
import { closePool, query } from './db/pool.js';
import { startHelpTimer, stopHelpTimer } from './help/help.timer.js';
import { whoAnswersJoy } from './joy/joy.answer.js';
import { whetherKeepersAreOn } from './keepers/keepers.service.js';
import { whetherLiveStreamsAreOn } from './live/live.service.js';
import { whetherNewsIsOn } from './news/news.service.js';
import { whetherPicturesAreScanned } from './pictures/scanner.js';
import { howPaymentsAreConfirmed } from './site-payments/confirm.client.js';
import { startPaymentClock, stopPaymentClock } from './site-payments/payment-clock.js';
import { whetherVideosAreOn } from './videos/videos.service.js';
import { startVideosTimer, stopVideosTimer } from './videos/videos.timer.js';

/**
 * This file runs in one of three ways, by the setting WORKERS
 * (src/config/env.js) and Node.js's cluster module.
 *
 * WORKERS not set, or 0: one process does everything. It answers the
 * requests and runs the eleven timers.
 *
 * WORKERS a number: the process that is started is the primary process. It
 * answers no request. It starts that many workers, each a process of this
 * same file with the settings that the primary process read at its own
 * start, and the cluster module has it hold the port and hand each
 * connection that comes in to a worker, each worker in its turn. It runs
 * the eleven timers. When a worker has ended, it starts a new one
 * WORKER_AGAIN_MS later.
 *
 * A worker answers requests and runs no timer. A security alert that one
 * of its own requests raised is still sent by that worker at once
 * (kickAlertSender, src/alerts/alert-sender.js). And each process that
 * answers requests keeps a list of its own in its memory, of the pods
 * that it has counted as active daily users of the current UTC day
 * (src/analytics/active-daily-users.js).
 */
const isPrimary = env.workers > 0 && cluster.isPrimary;
const isWorker = cluster.isWorker;

/** How long after a worker has ended the primary process starts a new one, in milliseconds. */
const WORKER_AGAIN_MS = 5_000;

/** How many workers of this primary process are running. */
let workersRunning = 0;

let shuttingDown = false;

// Verify the database connection before accepting traffic, so a bad
// configuration fails loudly at boot instead of on the first request. A
// worker does not: the primary process did, before it started a worker.
if (!isWorker) {
  try {
    const { rows } = await query('SHOW server_version');
    console.log(
      `Connected to PostgreSQL ${rows[0].server_version} ` +
        `at ${env.db.host}:${env.db.port}/${env.db.database}`,
    );
  } catch (err) {
    console.error('Could not connect to PostgreSQL:', err.message);
    process.exit(1);
  }
}

/**
 * What is printed and started once the port is open: by the one process
 * when it listens, and by the primary process when its first worker does.
 */
function whenListening() {
  console.log(`masterpodsoftware listening on http://localhost:${env.port}`);
  // How many workers the primary process started.
  if (isPrimary) console.log(`workers: ${env.workers} started`);
  // Who answers Joy, the wallet's AI, and with which model, or that she
  // is off (src/joy/joy.answer.js, spec section 36).
  console.log(whoAnswersJoy());
  // Whether a public room's picture and the pictures of a site's post are
  // drawn again and judged before they are stored, and where the two
  // servers are called (src/pictures/scanner.js, spec sections 38 and 41).
  console.log(whetherPicturesAreScanned());
  // Whether keepers are on, the photos that an anoPod keeps, and why:
  // with the two buckets set and the image scanner on they are
  // (src/keepers/keepers.service.js).
  console.log(whetherKeepersAreOn());
  // Whether the photos of the anoTools are on, and why not: with the
  // tools' two buckets set and the image scanner on they are
  // (src/anotools/anotools.photos.js).
  console.log(whetherPhotosAreOn());
  // Whether each of the two models that a button of an anoTool can ask
  // is on, and why not: with the company's key set it is
  // (src/anotools/anotools.models.js).
  console.log(whetherModelsAreOn());
  // Whether the tool maker of the anoTools is on, in which a member has
  // Joy make a tool, and why not: with OpenAI's key set it is
  // (src/anotools/anotools.maker.js).
  console.log(whetherToolMakerIsOn());
  // The two limits by cost, on what an anoPod can have a company's AI
  // model do: what the tools limit and the total limit each get added
  // on a day of UTC and hold at the most
  // (src/cost-limits/cost-limits.service.js).
  console.log(whatTheCostLimitsAre());
  // The two names a passkey is checked under (src/auth/webauthn.js, spec
  // section 39): a personal anoPod's and a business pod's.
  console.log(`passkeys: ${env.rpId} for a personal anoPod, ${env.businessRpId} for a business pod`);
  // And the DAO clock (src/dao/dao-clock.js): once now, then every minute,
  // the expiry, the flip and the close of the DAO proposals (spec 15.5).
  startDaoClock();
  // And the alert sender (src/alerts/alert-sender.js): once now, then every
  // minute, the security alerts' emails and notifications (spec 25.6).
  startAlertSender();
  // How many validators say whether a payment on a business site is
  // complete, and among how many they are picked
  // (src/site-payments/confirm.client.js, spec section 45).
  console.log(howPaymentsAreConfirmed());
  // And the payment clock (src/site-payments/payment-clock.js): once now,
  // then every minute, the payments on business sites that are not
  // complete yet are asked of the validators (spec section 45).
  startPaymentClock();
  // And the timer of the anoTools (src/anotools/anotools.timer.js): once
  // now, then every minute, a tick does the things that the file's head
  // lists. Among them, the entries of tools that have ended are deleted
  // with the files of their photos, a pod is told when the first entries
  // of one of its tools come within 30 days of their end, and a draft of
  // the tool maker that is 24 hours old is deleted.
  startAnotoolsTimer();
  // And the timer of the anoStore (src/anostore/anostore.timer.js): once
  // now, then every minute, the data store of each added tool that
  // nobody has used for ANOSTORE_MINUTES_OPEN minutes is closed: its
  // records are encrypted as one blob and its rows are deleted.
  startAnostoreTimer();
  // And the timer of the help chats (src/help/help.timer.js): once now,
  // then every minute, the help chats whose help request was ended more
  // than HELP_CHAT_KEEP_DAYS days ago are deleted.
  startHelpTimer();
  // Whether the video calls in chat rooms are on, where the media server
  // is and how many people a call takes (src/calls/calls.livekit.js).
  console.log(whetherCallsAreOn());
  // Whether the live streams of the sites are on, and how many viewers
  // one takes: they are on while the calls are
  // (src/live/live.service.js).
  console.log(whetherLiveStreamsAreOn());
  // And the timer of the calls (src/calls/calls.timer.js): once now, then
  // every 15 seconds, the calls whose end is not written yet are asked
  // of the media server, and the end of each call that it no longer has
  // is written. The same tick looks after the live streams of the sites
  // (src/live/live.timer.js). With calls off it is not started.
  startCallsTimer();
  // Whether videos are on, the videos that an anoPod keeps and the videos
  // in the posts of the sites and in chats, and why not: with the
  // converting server's address set they are, and video keepers with
  // keepers on too (src/videos/videos.service.js).
  for (const line of whetherVideosAreOn()) console.log(line);
  // How many photos an anoPod sends into chats in 24 hours, and whether
  // each is checked before it is saved: with the image scanner on it is
  // (src/chat/chat-photos.service.js).
  console.log(whetherChatPhotosAreChecked());
  // And the timer of the videos (src/videos/videos.timer.js): once now,
  // then every 10 seconds, an upload whose file is whole is carried to
  // its end, the video saved or refused; uploads that stopped are ended
  // and the plays whose time is over are deleted. With videos off it is
  // not started.
  startVideosTimer();
  // Whether anoCut is on, the wallet's video editor, where the editing
  // server is called, and whether an edit takes a sentence, which
  // Google's model reads, and why not: with the editing server's address
  // set anoCut is on, and with Google's key set an edit takes a sentence
  // (src/anocut/anocut.service.js).
  console.log(whetherAnocutIsOn());
  // And the timer of anoCut (src/anocut/anocut.timer.js): once now, then
  // every 10 seconds, each edit that is being made is asked of the
  // editing server, a sentence is sent to Google when the editing server
  // waits for its lines, and a finished video is written as ready; the
  // plays whose time is over and the edits that nothing has used for 24
  // hours are deleted. With anoCut off it is not started.
  startAnocutTimer();
  // And the timer of the anoScore (src/anoscore/anoscore.timer.js): once
  // now, then every hour, every pod's anoScore and level are worked out
  // again from the points that are older than 48 hours.
  startAnoscoreTimer();
  // The analytics page's address and how many pods it is for, or that
  // its two settings are not set (src/analytics/analytics.service.js).
  console.log(whetherAnalyticsIsOn());
  // And the timer of the analytics (src/analytics/analytics.timer.js):
  // once now, then every hour, the rows of active_daily_users are deleted
  // whose day lies before the two days that precede the current UTC day.
  startAnalyticsTimer();
  // Whether this server makes editions of the news, and with which
  // models, and why not: with the news program's secret's SHA-256 and
  // OpenAI's key set it does (src/news/news.service.js). The news has
  // no timer: an edition is made when the news program sends a
  // country's items.
  console.log(whetherNewsIsOn());
}

/** Starts one worker. */
function startWorker() {
  workersRunning += 1;
  cluster.fork();
}

/** The HTTP server of the one process and of a worker; the primary process has none. */
let server = null;

if (isPrimary) {
  // A worker has this process's environment, which holds what the settings
  // file held when this process started. So the flag that names the file
  // is left out of a worker's start, and a worker does not read the file
  // again: all the processes of one start have the same settings.
  cluster.setupPrimary({ execArgv: process.execArgv.filter((flag) => !flag.startsWith('--env-file=')) });
  // The port is open once the first worker listens. A shutdown that began
  // before that writes no line of a start and starts no timer.
  cluster.once('listening', () => {
    if (!shuttingDown) whenListening();
  });
  // A worker has ended. While this process is not shutting down, the log
  // gets one line, and a new worker is started WORKER_AGAIN_MS later.
  cluster.on('exit', (worker, code, signal) => {
    workersRunning -= 1;
    if (shuttingDown) return;
    console.error(`workers: one ended (${signal ?? `code ${code}`}), a new one starts in ${WORKER_AGAIN_MS / 1000} seconds`);
    setTimeout(() => {
      if (!shuttingDown) startWorker();
    }, WORKER_AGAIN_MS);
  });
  for (let n = 0; n < env.workers; n += 1) startWorker();
} else {
  const app = createApp();
  server = app.listen(env.port, isWorker ? undefined : whenListening);
}

/** How long a shutdown may take before it is forced, in milliseconds. The primary process waits for its workers, so it gets a little longer than they do. */
const SHUTDOWN_MS = 10_000;
const PRIMARY_SHUTDOWN_MS = 12_000;

/** Resolves when no worker of this primary process is running any more. */
function workersEnded() {
  return new Promise((resolve) => {
    const look = () => {
      if (workersRunning === 0) resolve();
    };
    cluster.on('exit', look);
    look();
  });
}

/**
 * Stop accepting connections, let in-flight requests finish, drain the pool.
 * Joy's work on a message of the tool maker whose wallet has gone hangs
 * on no request, so nothing waits for it: it ends with its process, and
 * its row is handed out as failed (src/anotools/anotools.maker.js).
 * The primary process has no connection of its own: it starts no new
 * worker, hands the signal on to its workers, which each do the above,
 * waits until the last of them has ended, and drains its pool.
 */
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopDaoClock();
  stopAlertSender();
  stopPaymentClock();
  stopAnotoolsTimer();
  stopAnostoreTimer();
  stopHelpTimer();
  stopCallsTimer();
  stopVideosTimer();
  stopAnocutTimer();
  stopAnoscoreTimer();
  stopAnalyticsTimer();
  // One line for a shutdown, from the process that was started first.
  if (!isWorker) console.log(`\n${signal} received, shutting down...`);

  // Safety net: never hang forever if a connection refuses to close, or
  // a worker does not end. The primary process ends the workers that are
  // still running before it goes.
  setTimeout(() => {
    console.error('Shutdown timed out, forcing exit');
    if (isPrimary) {
      for (const worker of Object.values(cluster.workers)) worker.process.kill('SIGKILL');
    }
    process.exit(1);
  }, isPrimary ? PRIMARY_SHUTDOWN_MS : SHUTDOWN_MS).unref();

  try {
    if (isPrimary) {
      for (const worker of Object.values(cluster.workers)) worker.process.kill(signal);
      await workersEnded();
    } else {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await closePool();
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
