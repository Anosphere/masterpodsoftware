import { startAlertSender, stopAlertSender } from './alerts/alert-sender.js';
import { whetherToolMakerIsOn } from './anotools/anotools.maker.js';
import { whetherModelsAreOn } from './anotools/anotools.models.js';
import { whetherPhotosAreOn } from './anotools/anotools.photos.js';
import { startAnotoolsTimer, stopAnotoolsTimer } from './anotools/anotools.timer.js';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { startDaoClock, stopDaoClock } from './dao/dao-clock.js';
import { closePool, query } from './db/pool.js';
import { whoAnswersJoy } from './joy/joy.answer.js';
import { whetherKeepersAreOn } from './keepers/keepers.service.js';
import { whetherPicturesAreScanned } from './pictures/scanner.js';
import { howPaymentsAreConfirmed } from './site-payments/confirm.client.js';
import { startPaymentClock, stopPaymentClock } from './site-payments/payment-clock.js';

// Verify the database connection before accepting traffic, so a bad
// configuration fails loudly at boot instead of on the first request.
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

const app = createApp();

const server = app.listen(env.port, () => {
  console.log(`masterpodsoftware listening on http://localhost:${env.port}`);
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
  // is on, and why not: with the company's key set and the model's
  // number of questions for a day not 0 it is
  // (src/anotools/anotools.models.js).
  console.log(whetherModelsAreOn());
  // Whether the tool maker of the anoTools is on, in which a member has
  // Joy make a tool, and why not: with OpenAI's key set it is
  // (src/anotools/anotools.maker.js).
  console.log(whetherToolMakerIsOn());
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
});

let shuttingDown = false;

/** Stop accepting connections, let in-flight requests finish, drain the pool. */
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopDaoClock();
  stopAlertSender();
  stopPaymentClock();
  stopAnotoolsTimer();
  console.log(`\n${signal} received, shutting down...`);

  // Safety net: never hang forever if a connection refuses to close.
  setTimeout(() => {
    console.error('Shutdown timed out, forcing exit');
    process.exit(1);
  }, 10_000).unref();

  try {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await closePool();
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
