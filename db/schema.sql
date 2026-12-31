-- db/schema.sql
--
-- The whole database schema, built from nothing. scripts/setup-db.sh applies
-- it to the database named in .env.
--
-- Safe to run again on a database that already has it: tables use IF NOT
-- EXISTS, functions and triggers use OR REPLACE, comments just overwrite.
-- It never alters a table that already exists, though, apart from the
-- idempotent ALTERs of the appointments block and of the recovery,
-- attestation, marketplace, wallet memory, case chat, seen position,
-- first key blob, chat change, message edit, Joy search, Joy picture,
-- notification number, Joy upload, business pods, business license,
-- business sites, anoBox, personal sites and keepers blocks, of the block
-- of the anoTools' script, of the help block, of the block of the
-- anoTools' readable copies, of the block of the anoCloudTools, of the
-- block of the anoTools' libraries, of the videos block, of the block of
-- the anoStore, of the block of a video keeper's chosen still picture, of
-- the block of anoShare and of the events block further down. The blocks
-- between the last twelve of those alter no table.
-- After changing this file, rebuild the local database from scratch with
--
--   npm run db:reset
--
-- Naming conventions:
--   * PostgreSQL folds unquoted identifiers to lowercase, so everything is
--     lowercase snake_case. camelCase or Capitalised names would have to be
--     double-quoted in every query forever.
--   * Table names are plural nouns (a row is one pod, the table holds pods).
--
-- Storage conventions (the same as anossoftware, so the two schemas read
-- alike):
--   * Hashes and public keys are raw bytes, stored as BYTEA, not as hex text.
--     Where the length is fixed by the algorithm, a CHECK enforces it.
--     Encode to hex or base64 at the API boundary.
--   * Money is BIGINT in millionths of a unit (6 implied decimals), never
--     floats.
--
-- Timestamps: every table has created_at and updated_at (TIMESTAMPTZ).
-- PostgreSQL has no "ON UPDATE CURRENT_TIMESTAMP", so one reusable trigger
-- function stamps updated_at, attached to every table. The WHEN clause on each
-- trigger skips the write when an UPDATE changed nothing, so updated_at only
-- moves on real changes:
--
--   CREATE OR REPLACE TRIGGER <table>_set_updated_at
--     BEFORE UPDATE ON <table>
--     FOR EACH ROW
--     WHEN (OLD.* IS DISTINCT FROM NEW.*)
--     EXECUTE FUNCTION set_updated_at();
--
-- Comments live in the database itself and show up in psql with \d+ <table>.

-- IF NOT EXISTS raises a NOTICE for every table that is already there. On a
-- re-run that is one line of noise per table, so only warnings and up show.
SET client_min_messages = warning;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- Refuses UPDATE and DELETE on append-only tables (security_images,
-- security_info): a row is the record of what was written, once.
CREATE OR REPLACE FUNCTION refuse_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;


-- ---------------------------------------------------------------------------
-- anopods: one row per anoPod.
--
-- Profile, the main passkey (the added ones are in added_passkeys), the one
-- live session (the ephemeral keys), the vouch state, and the key material
-- that arrives at setup. The eight setup columns are all null until
-- /complete-setup and all set afterwards; the num_nulls check enforces
-- that. Long keys get their unique index on sha256(column) so every value
-- stays unique without a 2.6 KB index entry.
-- identity_blob (added 2026-10-25 for the wallet) is the pod's public ledger
-- id and lookup id under its encryption key; the server cannot read it.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anopods (
  anopod_id                    BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  first_name                   TEXT        NOT NULL CHECK (char_length(first_name) BETWEEN 1 AND 100),
  last_name                    TEXT        NOT NULL CHECK (char_length(last_name) BETWEEN 0 AND 100),
  username                     TEXT        NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_]{3,32}$'),
  pass_key_credential_id       BYTEA       NOT NULL UNIQUE CHECK (octet_length(pass_key_credential_id) BETWEEN 16 AND 1023),
  pass_key_public_key          BYTEA       NOT NULL CHECK (octet_length(pass_key_public_key) <= 1024),
  ephemeral_auth_key           BYTEA       NOT NULL UNIQUE CHECK (octet_length(ephemeral_auth_key) IN (33, 65)),
  ephemeral_auth_key_pq        BYTEA       NOT NULL CHECK (octet_length(ephemeral_auth_key_pq) = 2592),
  ephemeral_expires_at         TIMESTAMPTZ NOT NULL,
  vouched                      BOOLEAN     NOT NULL DEFAULT false,
  anopod_encryption_key_blob_1 BYTEA       CHECK (octet_length(anopod_encryption_key_blob_1) <= 1024),
  anopod_encryption_key_blob_2 BYTEA       CHECK (octet_length(anopod_encryption_key_blob_2) <= 1024),
  backup_code_public_key       BYTEA       UNIQUE CHECK (octet_length(backup_code_public_key) IN (33, 65)),
  backup_code_public_key_pq    BYTEA       CHECK (octet_length(backup_code_public_key_pq) = 2592),
  chat_public_key              BYTEA       UNIQUE CHECK (octet_length(chat_public_key) IN (33, 65)),
  chat_public_key_pq           BYTEA       CHECK (octet_length(chat_public_key_pq) = 1568),
  chat_private_key_blob        BYTEA       CHECK (octet_length(chat_private_key_blob) <= 16384),
  identity_blob                BYTEA       CHECK (octet_length(identity_blob) <= 1024),
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nulls(anopod_encryption_key_blob_1, anopod_encryption_key_blob_2,
                   backup_code_public_key, backup_code_public_key_pq,
                   chat_public_key, chat_public_key_pq, chat_private_key_blob,
                   identity_blob) IN (0, 8))
);
CREATE UNIQUE INDEX IF NOT EXISTS anopods_pass_key_public_key_key       ON anopods (sha256(pass_key_public_key));
CREATE UNIQUE INDEX IF NOT EXISTS anopods_ephemeral_auth_key_pq_key     ON anopods (sha256(ephemeral_auth_key_pq));
CREATE UNIQUE INDEX IF NOT EXISTS anopods_backup_code_public_key_pq_key ON anopods (sha256(backup_code_public_key_pq));
CREATE UNIQUE INDEX IF NOT EXISTS anopods_chat_public_key_pq_key        ON anopods (sha256(chat_public_key_pq));

CREATE OR REPLACE TRIGGER anopods_set_updated_at
  BEFORE UPDATE ON anopods
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  anopods                              IS 'One row per anoPod: profile, the main passkey (the added ones are in added_passkeys), the one live session, vouch state, and the key material that arrives at setup.';
COMMENT ON COLUMN anopods.anopod_id                    IS 'Random id, 32 raw bytes, minted by /challenge for the sign-up; also the passkey''s user handle.';
COMMENT ON COLUMN anopods.first_name                   IS 'Public profile, 1 to 100 characters: a person''s first name, or the whole name of a business pod''s business (spec section 39).';
COMMENT ON COLUMN anopods.last_name                    IS 'Public profile: a person''s last name, 1 to 100 characters, or empty for a business pod (spec section 39). /create-anopod asks a personal anoPod for at least one character; the column''s check takes none.';
COMMENT ON COLUMN anopods.username                     IS 'Public, unique, lowercase: 3 to 32 of a-z, 0-9 and _.';
COMMENT ON COLUMN anopods.pass_key_credential_id       IS 'WebAuthn credential id of the pod''s main passkey, raw bytes. /unlock finds the row by it. An added passkey is found in added_passkeys.';
COMMENT ON COLUMN anopods.pass_key_public_key          IS 'The passkey''s COSE public key, as the WebAuthn library returns it at registration.';
COMMENT ON COLUMN anopods.ephemeral_auth_key           IS 'P-256 public key of the live session, 33 bytes compressed or 65 uncompressed. Signs every session request.';
COMMENT ON COLUMN anopods.ephemeral_auth_key_pq        IS 'ML-DSA-87 public key of the live session, 2592 bytes.';
COMMENT ON COLUMN anopods.ephemeral_expires_at         IS 'When the session keys stop verifying: registered + EPHEMERAL_KEY_HOURS. A new unlock replaces the keys and the date.';
COMMENT ON COLUMN anopods.vouched                      IS 'True once a super seed, or two seeds, have vouched for the pod; for a business pod, once two moderators have approved its request (spec section 39).';
COMMENT ON COLUMN anopods.anopod_encryption_key_blob_1 IS 'The pod''s encryption key wrapped under the passkey PRF-derived key (iv || ciphertext || tag, 60 bytes). Null until setup.';
COMMENT ON COLUMN anopods.anopod_encryption_key_blob_2 IS 'The same key wrapped under the backup-code-derived key (60 bytes). Null until setup; set means setup is complete.';
COMMENT ON COLUMN anopods.backup_code_public_key       IS 'P-256 public key derived from the backup code, for recovery later. Null until setup.';
COMMENT ON COLUMN anopods.backup_code_public_key_pq    IS 'ML-DSA-87 public key derived from the backup code, 2592 bytes. Null until setup.';
COMMENT ON COLUMN anopods.chat_public_key              IS 'P-256 public key of the chat key pair, 33 or 65 bytes. Room keys are wrapped to it. Null until setup.';
COMMENT ON COLUMN anopods.chat_public_key_pq           IS 'ML-KEM-1024 public key of the chat key pair, 1568 bytes. Null until setup.';
COMMENT ON COLUMN anopods.chat_private_key_blob        IS 'The chat key pair''s private half (P-256 scalar || ML-KEM seed) wrapped under the encryption key, 124 bytes. Null until setup.';
COMMENT ON COLUMN anopods.identity_blob                IS 'The public ledger id (32) || lookup id (32) wrapped under the encryption key (iv || ciphertext || tag, 92 bytes). Null until setup. The server cannot read it; /unlock hands it back.';
COMMENT ON COLUMN anopods.created_at                   IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN anopods.updated_at                   IS 'When the row last changed. Maintained by the anopods_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- public_selfies: one plaintext selfie per anoPod.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public_selfies (
  anopod_id    BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  content_type TEXT        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image        BYTEA       NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER public_selfies_set_updated_at
  BEFORE UPDATE ON public_selfies
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  public_selfies              IS 'One plaintext selfie per anoPod, written with the pod at creation. Public by design; not unique. No route changes it yet.';
COMMENT ON COLUMN public_selfies.anopod_id    IS 'The pod the selfie belongs to.';
COMMENT ON COLUMN public_selfies.content_type IS 'image/jpeg, image/png or image/webp.';
COMMENT ON COLUMN public_selfies.image        IS 'The image bytes as uploaded, at most MAX_IMAGE_BYTES.';
COMMENT ON COLUMN public_selfies.created_at   IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN public_selfies.updated_at   IS 'When the row last changed. Maintained by the public_selfies_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- challenges: single-use WebAuthn challenges handed out by /challenge.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS challenges (
  challenge  BYTEA       PRIMARY KEY CHECK (octet_length(challenge) = 32),
  purpose    TEXT        NOT NULL CHECK (purpose IN ('create', 'unlock', 'openCase', 'unlockCase', 'recover', 'addPasskey')),
  anopod_id  BYTEA       CHECK (octet_length(anopod_id) = 32),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  challenges            IS 'Single-use WebAuthn challenges from /challenge. Deleted inside the transaction that uses one; the expired ones are swept when a new one is issued.';
COMMENT ON COLUMN challenges.challenge  IS 'Random, 32 raw bytes. The phone passes it to WebAuthn.';
COMMENT ON COLUMN challenges.purpose    IS 'create for a sign-up, unlock for a session; openCase, unlockCase and recover for the recovery routes (spec 12.4.2); addPasskey for /add-passkey (spec section 19).';
COMMENT ON COLUMN challenges.anopod_id  IS 'For create, the id minted for this sign-up, which becomes the row''s id at the write; for openCase, the pod the phone named, found through the keyholders; for addPasskey, the pod the passkey is added to. Null for unlock, unlockCase and recover.';
COMMENT ON COLUMN challenges.expires_at IS 'Issued + CHALLENGE_SECONDS; for addPasskey, issued + ADD_PASSKEY_CHALLENGE_SECONDS (spec section 19).';
COMMENT ON COLUMN challenges.created_at IS 'When the row was inserted. Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- nonces: the replay cache of signed session requests.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS nonces (
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  nonce      BYTEA       NOT NULL CHECK (octet_length(nonce) BETWEEN 16 AND 32),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (anopod_id, nonce)
);

COMMENT ON TABLE  nonces            IS 'One row per (pod, nonce) seen on a verified session request. A second request with the same nonce is a replay. Swept when expired.';
COMMENT ON COLUMN nonces.anopod_id  IS 'The pod whose session keys signed the request, or, for a recovery request, the case id of the recovery pod whose keys did.';
COMMENT ON COLUMN nonces.nonce      IS 'The request''s nonce, 16 to 32 raw bytes.';
COMMENT ON COLUMN nonces.expires_at IS 'Seen + twice TIMESTAMP_WINDOW_SECONDS; a request dated outside the window is refused before it gets here.';
COMMENT ON COLUMN nonces.created_at IS 'When the row was inserted. Set by default, never changed.';

-- Every signed request deletes the expired rows before it adds its own
-- (src/auth/nonces.queries.js). With this index PostgreSQL can find the
-- expired rows without reading the whole table.
CREATE INDEX IF NOT EXISTS nonces_expires_at_idx ON nonces (expires_at);


-- ---------------------------------------------------------------------------
-- vouch_requests: open requests to be vouched for.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS vouch_requests (
  vouch_id_number BYTEA       PRIMARY KEY CHECK (octet_length(vouch_id_number) = 32),
  anopod_id_from  BYTEA       NOT NULL CHECK (octet_length(anopod_id_from) = 32),
  anopod_id_to    BYTEA       NOT NULL CHECK (octet_length(anopod_id_to) = 32),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (anopod_id_from, anopod_id_to),
  CHECK (anopod_id_from <> anopod_id_to)
);
CREATE INDEX IF NOT EXISTS vouch_requests_anopod_id_to_idx ON vouch_requests (anopod_id_to);

CREATE OR REPLACE TRIGGER vouch_requests_set_updated_at
  BEFORE UPDATE ON vouch_requests
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  vouch_requests                 IS 'Open vouch requests only: one waiting request per requester and seed. Approve and decline delete the row.';
COMMENT ON COLUMN vouch_requests.vouch_id_number IS 'Random id, 32 raw bytes. Becomes the vouch''s id on approval.';
COMMENT ON COLUMN vouch_requests.anopod_id_from  IS 'The requester.';
COMMENT ON COLUMN vouch_requests.anopod_id_to    IS 'The seed or super seed asked to vouch.';
COMMENT ON COLUMN vouch_requests.created_at      IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN vouch_requests.updated_at      IS 'When the row last changed. Maintained by the vouch_requests_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- vouches: the record of an approval.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS vouches (
  vouch_id_number       BYTEA       PRIMARY KEY CHECK (octet_length(vouch_id_number) = 32),
  anopod_id_vouched_by  BYTEA       NOT NULL CHECK (octet_length(anopod_id_vouched_by) = 32),
  anopod_id_vouched_for BYTEA       NOT NULL CHECK (octet_length(anopod_id_vouched_for) = 32),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (anopod_id_vouched_by, anopod_id_vouched_for)
);
CREATE INDEX IF NOT EXISTS vouches_anopod_id_vouched_for_idx ON vouches (anopod_id_vouched_for);

COMMENT ON TABLE  vouches                       IS 'One row per approved vouch request. Never changes. Two rows, or one by a super seed, make a pod vouched.';
COMMENT ON COLUMN vouches.vouch_id_number       IS 'The request''s vouch_id_number.';
COMMENT ON COLUMN vouches.anopod_id_vouched_by  IS 'The seed or super seed that approved.';
COMMENT ON COLUMN vouches.anopod_id_vouched_for IS 'The requester.';
COMMENT ON COLUMN vouches.created_at            IS 'When the row was inserted. Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- seeds and super_seeds: the pods that may vouch.
--
-- A pod vouched by a super seed joins seeds with vouched_by = that super
-- seed's hex id. Super seeds are made only by scripts/make-super-seed.js,
-- vouched_by = 'genesis'. vouched_by is text so it can hold either.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS seeds (
  anopod_id        BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  date_became_seed TIMESTAMPTZ NOT NULL DEFAULT now(),
  trust_score      INTEGER     NOT NULL DEFAULT 0,
  vouched_by       TEXT        NOT NULL CHECK (vouched_by = 'genesis' OR vouched_by ~ '^[0-9a-f]{64}$'),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER seeds_set_updated_at
  BEFORE UPDATE ON seeds
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  seeds                  IS 'Pods that may vouch: those a super seed vouched for. Stand-alone; no foreign keys.';
COMMENT ON COLUMN seeds.anopod_id        IS 'The seed.';
COMMENT ON COLUMN seeds.date_became_seed IS 'When the pod became a seed.';
COMMENT ON COLUMN seeds.trust_score      IS 'Starts at 0. Nothing reads it yet.';
COMMENT ON COLUMN seeds.vouched_by       IS 'Hex id of the super seed whose approval made this pod a seed, or genesis.';
COMMENT ON COLUMN seeds.created_at       IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN seeds.updated_at       IS 'When the row last changed. Maintained by the seeds_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS super_seeds (
  anopod_id              BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  date_became_super_seed TIMESTAMPTZ NOT NULL DEFAULT now(),
  trust_score            INTEGER     NOT NULL DEFAULT 0,
  vouched_by             TEXT        NOT NULL CHECK (vouched_by = 'genesis' OR vouched_by ~ '^[0-9a-f]{64}$'),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER super_seeds_set_updated_at
  BEFORE UPDATE ON super_seeds
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  super_seeds                        IS 'Pods made by the genesis script. One approval by a super seed vouches a pod and makes it a seed.';
COMMENT ON COLUMN super_seeds.anopod_id              IS 'The super seed.';
COMMENT ON COLUMN super_seeds.date_became_super_seed IS 'When the pod became a super seed.';
COMMENT ON COLUMN super_seeds.trust_score            IS 'Starts at 0. Nothing reads it yet.';
COMMENT ON COLUMN super_seeds.vouched_by             IS 'genesis for the first super seeds; otherwise the hex id of the pod that vouched.';
COMMENT ON COLUMN super_seeds.created_at             IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN super_seeds.updated_at             IS 'When the row last changed. Maintained by the super_seeds_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- appointments: the pods that are moderators or attestors, and the pods
-- that may stake for validator or masterPod (docs/schemas.md section 16;
-- the last two roles since 2026-11-10, 16.7). Written by scripts/appoint.js
-- and scripts/revoke.js; no route writes it.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS appointments (
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  role         TEXT        NOT NULL CHECK (role IN ('moderator', 'attestor', 'validator', 'masterPod')),
  appointed_by TEXT        NOT NULL CHECK (appointed_by = 'operator' OR appointed_by ~ '^[0-9a-f]{64}$'),
  appointed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (anopod_id, appointed_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS appointments_one_live_per_pod
  ON appointments (anopod_id) WHERE revoked_at IS NULL;

CREATE OR REPLACE TRIGGER appointments_set_updated_at
  BEFORE UPDATE ON appointments
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  appointments              IS 'One row per appointment of a pod: as a moderator, as an attestor, or as a pod that may stake for validator or masterPod. A pod holds the role while its row has no revoked_at; at most one such row per pod.';
COMMENT ON COLUMN appointments.anopod_id    IS 'The appointed pod.';
COMMENT ON COLUMN appointments.role         IS 'moderator, attestor, validator or masterPod. The last two let the pod stake for that purpose at the validators.';
COMMENT ON COLUMN appointments.appointed_by IS 'operator for the scripts; otherwise the hex id of the pod that appointed.';
COMMENT ON COLUMN appointments.appointed_at IS 'When the appointment was made. With anopod_id the primary key, so a pod appointed again after a revocation gets a new row.';
COMMENT ON COLUMN appointments.revoked_at   IS 'When the appointment ended; null while it stands.';
COMMENT ON COLUMN appointments.created_at   IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN appointments.updated_at   IS 'When the row last changed. Maintained by the appointments_set_updated_at trigger.';

-- The role check widened to the four roles (2026-11-10, spec 16.7), for a
-- database that already has the table; the CREATE TABLE above carries the
-- same check for a new one. Idempotent: a drop-and-add of the check under
-- its one name, as the challenges check further down.

ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_role_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_role_check
  CHECK (role IN ('moderator', 'attestor', 'validator', 'masterPod'));


-- ---------------------------------------------------------------------------
-- notifications: what the phone polls.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS notifications (
  notification_number BYTEA       PRIMARY KEY CHECK (octet_length(notification_number) = 32),
  anopod_id           BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  kind                TEXT        NOT NULL CHECK (kind IN (
                        'vouchRequest', 'vouchApproved', 'vouchDeclined', 'vouched',
                        'chatInvite', 'inviteAccepted', 'inviteDeclined',
                        'joinRequest', 'joinApproved', 'joinDeclined',
                        'tradeCaseOpened', 'disputeCaseOpened', 'caseScheduled',
                        'caseDecided', 'caseDismissed', 'recoveryCaseScheduled',
                        'passkeyAdded',
                        'transferWaiting', 'recoveryMoveWaiting', 'recoveryCaseOpened',
                        'alertSettingsChanged',
                        'businessVouchApproved', 'businessVouchDeclined', 'businessPodApproved',
                        'businessReportUpheld', 'businessReportDismissed',
                        'sitePostTakenDown', 'anoCheckRestarted',
                        'siteFollowRequest', 'siteFollowApproved', 'siteFollowRejected',
                        'sitePostCommented', 'siteCommentAnswered',
                        'sitePaymentReceived',
                        'anotoolEntriesEnding',
                        'helpChatStarted',
                        'anocloudtoolInvite', 'anocloudtoolAccepted', 'anocloudtoolDeclined',
                        'anocloudtoolRemoved', 'anocloudtoolDeleted',
                        'toolMakerAnswered',
                        'videoKeeperSaved', 'videoKeeperRefused',
                        'videoPostSaved', 'videoPostRefused',
                        'anoshareInvite', 'anoshareAccepted', 'anoshareDeclined',
                        'anoshareShared', 'anoshareCommented',
                        'anoshareVideoShared', 'anoshareVideoStopped', 'anoshareVideoFailed',
                        'eventBegun', 'eventMoved', 'eventCancelled',
                        'anocutReady', 'anocutFailed')),
  reference_id        BYTEA       NOT NULL CHECK (octet_length(reference_id) = 32),
  read_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  username            TEXT,
  tool_title          TEXT
);
CREATE INDEX IF NOT EXISTS notifications_anopod_id_created_at_idx ON notifications (anopod_id, created_at DESC);

CREATE OR REPLACE TRIGGER notifications_set_updated_at
  BEFORE UPDATE ON notifications
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  notifications                     IS 'One row per event a pod should hear about, written inside the transaction of the event it reports. Read, never deleted.';
COMMENT ON COLUMN notifications.notification_number IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN notifications.anopod_id           IS 'The pod notified.';
COMMENT ON COLUMN notifications.kind                IS 'What happened: vouchRequest, vouchApproved, vouchDeclined, vouched, chatInvite, inviteAccepted, inviteDeclined, joinRequest, joinApproved, joinDeclined, or, for an attestor case (spec 13.7), tradeCaseOpened, disputeCaseOpened, caseScheduled, caseDecided or caseDismissed, or, for a break-glass case (spec 14.7), recoveryCaseScheduled, or passkeyAdded (spec section 19), or, for a security alert (spec section 25), transferWaiting, recoveryMoveWaiting, recoveryCaseOpened or alertSettingsChanged, or, for a business pod (spec section 39), businessVouchApproved, businessVouchDeclined or businessPodApproved, or, for a business site (spec section 41), businessReportUpheld, businessReportDismissed, sitePostTakenDown or anoCheckRestarted, or, for a personal site (spec section 43), siteFollowRequest, siteFollowApproved or siteFollowRejected, or, for the comments of a site''s post (spec section 44), sitePostCommented or siteCommentAnswered, or, for a payment on a business site (spec section 45), sitePaymentReceived, or, for the entries of an anoTool that come within 30 days of their end, anotoolEntriesEnding, or, for a member whose help chat a moderator has started, helpChatStarted, or, for an anoCloudTool, anocloudtoolInvite, anocloudtoolAccepted, anocloudtoolDeclined, anocloudtoolRemoved or anocloudtoolDeleted, or, for a message in the tool maker that Joy answered, or made a tool for, after the wallet had gone, toolMakerAnswered, or, for a video (the videos block), videoKeeperSaved or videoKeeperRefused for a video keeper, and videoPostSaved or videoPostRefused for the video of a post on a site, or, for anoShare (the block of anoShare), anoshareInvite, anoshareAccepted, anoshareDeclined, anoshareShared, anoshareCommented, anoshareVideoShared, anoshareVideoStopped or anoshareVideoFailed, or, for an event (the events block), eventBegun, eventMoved or eventCancelled, or, for an edit of anoCut (the block of anoCut), anocutReady or anocutFailed.';
COMMENT ON COLUMN notifications.reference_id        IS 'The thing the kind is about: a vouch_id_number, the pod''s own anopod_id (vouched), an invite_id, a chat_room_id, a join_request_id, or the case id of an assisted_trades, escrow_disputes or break_glass_cases row, or the passkey_id of an added_passkeys row, or, for a security alert (spec section 25), an account id (transferWaiting, recoveryMoveWaiting), a recovery case id (recoveryCaseOpened), or the pod''s own anopod_id (alertSettingsChanged), or, for a business pod (spec section 39), the pod''s own anopod_id (businessVouchApproved, businessVouchDeclined, businessPodApproved), or, for a business site (spec section 41), the id of the business pod that a report was about (businessReportUpheld, businessReportDismissed), the post_id of a site_posts row (sitePostTakenDown), or the pod''s own anopod_id (anoCheckRestarted), or, for a personal site (spec section 43), the id of the personal anoPod whose site it is: the pod''s own (siteFollowRequest), or the site that was asked (siteFollowApproved, siteFollowRejected), or, for the comments of a site''s post (spec section 44), the post_id of the site_posts row that has new comments (sitePostCommented), or the id of the pod whose site answered a comment (siteCommentAnswered), or, for a payment on a business site (spec section 45), the business pod''s own anopod_id (sitePaymentReceived), or, for the entries of an anoTool that come within 30 days of their end, the tool_id of the anotools row (anotoolEntriesEnding), or, for a help chat that a moderator has started, the help_request_id of the member''s help_requests row (helpChatStarted), or, for an anoCloudTool, the tool_id of its anotools row, which can be gone (the five kinds that begin with anocloudtool), or, for an answer of Joy''s in the tool maker, the pod''s own anopod_id (toolMakerAnswered), or, for a video, the upload_id of its video_uploads row, which is the video''s id (the four kinds that begin with video), or, for anoShare, the id of the member who invited the pod or who shared keepers with it (anoshareInvite, anoshareShared), the id of the pod that answered the invitation (anoshareAccepted, anoshareDeclined), the shared_id of the shared_keepers row that has new comments (anoshareCommented), or the keeper_id of the video keeper whose check ended (the three kinds that begin with anoshareVideo), or, for an event, the event_id of its events row (eventBegun, eventMoved, eventCancelled), or, for an edit of anoCut, the edit_id of the pod''s anocut_edits row, which can be another edit''s by the time the notification is read, or gone (anocutReady, anocutFailed).';
COMMENT ON COLUMN notifications.read_at             IS 'When the phone marked it read; null while unread.';
COMMENT ON COLUMN notifications.created_at          IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN notifications.updated_at          IS 'When the row last changed. Maintained by the notifications_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- security_images and security_info: the security buckets.
--
-- Bucket one is security_images with type = 1. Bucket two is security_images
-- with type = 2 plus security_info with type = 2. Everything here is
-- ciphertext under keys the keyholders hold, not the pod. Append-only,
-- enforced by the refuse_change triggers. key_id (added 2026-10-25 for the
-- wallet) names the bucket key a row is encrypted under: the same 32 bytes
-- the pod deposited with the key's shares on the keyholders, so a moderator
-- holding the shares of key key_id knows which rows it opens.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS security_images (
  image_id     BYTEA       PRIMARY KEY CHECK (octet_length(image_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  type         SMALLINT    NOT NULL CHECK (type IN (1, 2)),
  content_type TEXT        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image        BYTEA       NOT NULL,
  key_id       BYTEA       NOT NULL CHECK (octet_length(key_id) = 32),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_images_anopod_id_idx ON security_images (anopod_id);
CREATE OR REPLACE TRIGGER security_images_append_only
  BEFORE UPDATE OR DELETE ON security_images
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  security_images              IS 'Encrypted images of the security buckets, under keys the keyholders hold. Append-only (security_images_append_only).';
COMMENT ON COLUMN security_images.image_id     IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN security_images.anopod_id    IS 'The pod the image belongs to.';
COMMENT ON COLUMN security_images.type         IS '1 for bucket one, 2 for bucket two.';
COMMENT ON COLUMN security_images.content_type IS 'The plaintext''s type: image/jpeg, image/png or image/webp.';
COMMENT ON COLUMN security_images.image        IS 'Ciphertext (iv || ciphertext || tag), at most MAX_IMAGE_BYTES.';
COMMENT ON COLUMN security_images.key_id       IS 'The bucket key the image is encrypted under, 32 raw bytes: the keyId the pod deposited with the key''s shares on the keyholders.';
COMMENT ON COLUMN security_images.created_at   IS 'When the row was inserted. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS security_info (
  info_id    BYTEA       PRIMARY KEY CHECK (octet_length(info_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  type       SMALLINT    NOT NULL CHECK (type IN (1, 2)),
  info       BYTEA       NOT NULL CHECK (octet_length(info) <= 65536),
  key_id     BYTEA       NOT NULL CHECK (octet_length(key_id) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_info_anopod_id_idx ON security_info (anopod_id);
CREATE OR REPLACE TRIGGER security_info_append_only
  BEFORE UPDATE OR DELETE ON security_info
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  security_info            IS 'Encrypted texts of security bucket two, under the bucket key. Append-only (security_info_append_only).';
COMMENT ON COLUMN security_info.info_id    IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN security_info.anopod_id  IS 'The pod the text belongs to.';
COMMENT ON COLUMN security_info.type       IS 'The bucket, 1 or 2. Only bucket two writes texts today.';
COMMENT ON COLUMN security_info.info       IS 'Ciphertext of the text (iv || ciphertext || tag), at most 65536 bytes.';
COMMENT ON COLUMN security_info.key_id     IS 'The bucket key the text is encrypted under, 32 raw bytes: the keyId the pod deposited with the key''s shares on the keyholders.';
COMMENT ON COLUMN security_info.created_at IS 'When the row was inserted. Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- chat_rooms: one row per chat room.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_rooms (
  chat_room_id      BYTEA       PRIMARY KEY CHECK (octet_length(chat_room_id) = 32),
  creator_anopod_id BYTEA       NOT NULL CHECK (octet_length(creator_anopod_id) = 32),
  type              TEXT        NOT NULL CHECK (type IN ('private', 'public', 'marketplace')),
  name              TEXT        CHECK (char_length(name) BETWEEN 1 AND 100),
  listing_id        BYTEA       CHECK (octet_length(listing_id) = 32),
  case_id           BYTEA       CHECK (octet_length(case_id) = 32),
  case_kind         TEXT        CHECK (case_kind IN ('trade', 'dispute', 'recovery')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  message_seq       BIGINT      NOT NULL DEFAULT 0 CHECK (message_seq >= 0),
  people_seq        BIGINT      NOT NULL DEFAULT 0 CHECK (people_seq >= 0),
  help_request_id   BYTEA       CHECK (octet_length(help_request_id) = 32),
  event_id          BYTEA       CHECK (octet_length(event_id) = 32),
  CHECK ((type = 'public') = (name IS NOT NULL)),
  CONSTRAINT chat_rooms_case_check CHECK ((case_id IS NULL) = (case_kind IS NULL)
    AND (case_id IS NULL OR (type = 'private' AND listing_id IS NULL))),
  CONSTRAINT chat_rooms_help_check CHECK (help_request_id IS NULL
    OR (type = 'private' AND listing_id IS NULL AND case_id IS NULL)),
  CONSTRAINT chat_rooms_event_check CHECK (event_id IS NULL
    OR (type = 'private' AND listing_id IS NULL AND case_id IS NULL AND help_request_id IS NULL))
);
CREATE INDEX IF NOT EXISTS chat_rooms_type_created_at_idx ON chat_rooms (type, created_at DESC);

CREATE OR REPLACE TRIGGER chat_rooms_set_updated_at
  BEFORE UPDATE ON chat_rooms
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  chat_rooms                   IS 'One row per chat room: private (invites only; about a listing when listing_id is set, one such room per person who connects, since 2026-11-06; a case chat when case_id is set, between an attestor and a person on that attestor case, since 2026-11-11; a help chat when help_request_id is set, between a member who asked the moderators for help and the moderators, which takes no invite: /start-help-chat and /join-help-chat write its members; an event room when event_id is set, the chat of the people who are coming to an event, which takes no invite either: /create-event and /join-event write its members), public (browsable by name, join requests) or marketplace (the old one-per-listing rooms, join requests; none made since 2026-11-06, the existing ones stay).';
COMMENT ON COLUMN chat_rooms.chat_room_id      IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN chat_rooms.creator_anopod_id IS 'The pod that made the room. It invites, answers join requests and cannot leave. In a help chat it is the moderator who started the chat: it invites nobody, and it can leave once the help request is ended. In an event room it is the event''s creator: it invites nobody, it alone begins a video call there, and it can leave once the event is over or cancelled.';
COMMENT ON COLUMN chat_rooms.type              IS 'private, public or marketplace.';
COMMENT ON COLUMN chat_rooms.name              IS 'Plaintext name, 1 to 100 characters, public rooms only; the others have none.';
COMMENT ON COLUMN chat_rooms.created_at        IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN chat_rooms.updated_at        IS 'When the row last changed. Maintained by the chat_rooms_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- chat_room_members and chat_hpke: who is in a room, and their wrapped key.
--
-- A member row and its chat_hpke row are always written and deleted
-- together.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_room_members (
  chat_room_id BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_position BIGINT NOT NULL DEFAULT 0 CHECK (seen_position >= 0),
  seen_seq BIGINT NOT NULL DEFAULT 0 CHECK (seen_seq >= 0),
  PRIMARY KEY (chat_room_id, anopod_id)
);
CREATE INDEX IF NOT EXISTS chat_room_members_anopod_id_idx ON chat_room_members (anopod_id);

COMMENT ON TABLE  chat_room_members              IS 'Who is in which room, and how far each has read (seen_position). Written and deleted together with the member''s chat_hpke row.';
COMMENT ON COLUMN chat_room_members.chat_room_id IS 'The room.';
COMMENT ON COLUMN chat_room_members.anopod_id    IS 'The member.';
COMMENT ON COLUMN chat_room_members.created_at   IS 'When the member joined. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS chat_hpke (
  chat_room_id BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  hpke_key     BYTEA       NOT NULL CHECK (octet_length(hpke_key) <= 4096),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_room_id, anopod_id)
);

COMMENT ON TABLE  chat_hpke              IS 'For each member of each room, the room key wrapped to that member''s chat public key. Stored as delivered; only that member can open it.';
COMMENT ON COLUMN chat_hpke.chat_room_id IS 'The room.';
COMMENT ON COLUMN chat_hpke.anopod_id    IS 'The member the key is wrapped to.';
COMMENT ON COLUMN chat_hpke.hpke_key     IS 'Ephemeral P-256 public key (33) || ML-KEM-1024 ciphertext (1568) || room key under the derived key (60): 1661 bytes. At most 4096.';
COMMENT ON COLUMN chat_hpke.created_at   IS 'When the row was inserted. Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- chat_room_invites and chat_room_join_requests: how a pod gets into a room.
--
-- An invite carries the wrapped room key until it is answered: accept moves
-- it into chat_hpke, decline drops it. A join request carries nothing; the
-- creator's approval brings the wrapped key.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_room_invites (
  invite_id      BYTEA       PRIMARY KEY CHECK (octet_length(invite_id) = 32),
  chat_room_id   BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  anopod_id_from BYTEA       NOT NULL CHECK (octet_length(anopod_id_from) = 32),
  anopod_id_to   BYTEA       NOT NULL CHECK (octet_length(anopod_id_to) = 32),
  hpke_key       BYTEA       NOT NULL CHECK (octet_length(hpke_key) <= 4096),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  change_seq     BIGINT      NOT NULL DEFAULT 0 CHECK (change_seq >= 0),
  UNIQUE (chat_room_id, anopod_id_to)
);
CREATE INDEX IF NOT EXISTS chat_room_invites_anopod_id_to_idx ON chat_room_invites (anopod_id_to);

COMMENT ON TABLE  chat_room_invites                IS 'Open invites to private and public rooms, each carrying the wrapped room key until answered. One open invite per room and invitee.';
COMMENT ON COLUMN chat_room_invites.invite_id      IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN chat_room_invites.chat_room_id   IS 'The room.';
COMMENT ON COLUMN chat_room_invites.anopod_id_from IS 'The inviter: the room''s creator, or a member of a listing chat bringing an attestor in.';
COMMENT ON COLUMN chat_room_invites.anopod_id_to   IS 'The invitee.';
COMMENT ON COLUMN chat_room_invites.hpke_key       IS 'The room key wrapped to the invitee''s chat public key (see chat_hpke.hpke_key).';
COMMENT ON COLUMN chat_room_invites.created_at     IS 'When the row was inserted. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS chat_room_join_requests (
  join_request_id BYTEA       PRIMARY KEY CHECK (octet_length(join_request_id) = 32),
  chat_room_id    BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  anopod_id       BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  change_seq      BIGINT      NOT NULL DEFAULT 0 CHECK (change_seq >= 0),
  UNIQUE (chat_room_id, anopod_id)
);

COMMENT ON TABLE  chat_room_join_requests                 IS 'Open requests to join a public or marketplace room. One open request per room and requester; approve and decline delete the row.';
COMMENT ON COLUMN chat_room_join_requests.join_request_id IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN chat_room_join_requests.chat_room_id    IS 'The room.';
COMMENT ON COLUMN chat_room_join_requests.anopod_id       IS 'The requester.';
COMMENT ON COLUMN chat_room_join_requests.created_at      IS 'When the row was inserted. Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- chat_room_messages: ciphertext under the room key.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_room_messages (
  message_id       BYTEA       PRIMARY KEY CHECK (octet_length(message_id) = 32),
  chat_room_id     BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  sender_anopod_id BYTEA       NOT NULL CHECK (octet_length(sender_anopod_id) = 32),
  position         BIGINT      GENERATED ALWAYS AS IDENTITY,
  message          BYTEA       CHECK (octet_length(message) <= 65536),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind             TEXT        CHECK (kind IN ('edit', 'delete')),
  target_message_id BYTEA      CHECK (octet_length(target_message_id) = 32),
  CONSTRAINT chat_room_messages_edit_delete_check CHECK ((kind IS NULL) = (target_message_id IS NULL)
    AND (message IS NULL) = (kind IS NOT DISTINCT FROM 'delete'))
);
CREATE INDEX IF NOT EXISTS chat_room_messages_room_position_idx ON chat_room_messages (chat_room_id, position);

COMMENT ON TABLE  chat_room_messages                  IS 'Messages, ciphertext under the room key, and since spec section 31 the edits and the deletes of a message, each a row of its own (kind, target_message_id). No row is ever updated. No row is deleted either, but for the rows of a help chat, which the timer of the help chats deletes with their room HELP_CHAT_KEEP_DAYS days after the help request was ended, 30 unless the setting names another number (the help block). The sender is the verified caller; there is no per-message signature.';
COMMENT ON COLUMN chat_room_messages.message_id       IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN chat_room_messages.chat_room_id     IS 'The room.';
COMMENT ON COLUMN chat_room_messages.sender_anopod_id IS 'The member who sent it.';
COMMENT ON COLUMN chat_room_messages.position         IS 'Counts up with every row written, across all rooms: a message and, since spec section 31, an edit or a delete of one. Orders a room''s rows and drives afterPosition.';
COMMENT ON COLUMN chat_room_messages.message          IS 'Ciphertext of the UTF-8 text (iv || ciphertext || tag), at most 65536 bytes: a message''s text, or an edit''s new text. Null on a delete and nowhere else (chat_room_messages_edit_delete_check, spec section 31).';
COMMENT ON COLUMN chat_room_messages.created_at       IS 'When the row was inserted. Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- listings: the marketplace.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS listings (
  listing_id   BYTEA          PRIMARY KEY CHECK (octet_length(listing_id) = 32),
  chat_room_id BYTEA          UNIQUE CHECK (octet_length(chat_room_id) = 32),
  anopod_id    BYTEA          NOT NULL CHECK (octet_length(anopod_id) = 32),
  side         TEXT           NOT NULL CHECK (side IN ('buy', 'sell')),
  quantity     BIGINT         NOT NULL CHECK (quantity > 0),
  currency     TEXT           NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  country      TEXT           NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  price        NUMERIC(24, 8) NOT NULL CHECK (price > 0),
  status       TEXT           NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at   TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listings_status_created_at_idx ON listings (status, created_at DESC);

CREATE OR REPLACE TRIGGER listings_set_updated_at
  BEFORE UPDATE ON listings
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  listings              IS 'Marketplace listings, always anos for a fiat currency. Until 2026-11-06 each listing owned one marketplace chat room; since then the people who connect each get a private room about it (chat_rooms.listing_id).';
COMMENT ON COLUMN listings.listing_id   IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN listings.chat_room_id IS 'The listing''s old marketplace room, made with it until 2026-11-06. Null for every listing made since.';
COMMENT ON COLUMN listings.anopod_id    IS 'The owner.';
COMMENT ON COLUMN listings.side         IS 'buy or sell, from the owner''s side.';
COMMENT ON COLUMN listings.quantity     IS 'Millionths of an anos (6 implied decimals).';
COMMENT ON COLUMN listings.currency     IS 'ISO 4217 code, three uppercase letters.';
COMMENT ON COLUMN listings.country      IS 'ISO 3166-1 alpha-2 code, two uppercase letters.';
COMMENT ON COLUMN listings.price        IS 'Per anos, in currency; up to 8 decimals.';
COMMENT ON COLUMN listings.status       IS 'open or closed. A closed listing takes no new join requests and no new rooms about it; an old listing''s room and its members stay.';
COMMENT ON COLUMN listings.created_at   IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN listings.updated_at   IS 'When the row last changed. Maintained by the listings_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- anos_accounts: one row per anos account a pod made (added 2026-10-25 for
-- the wallet). The masterpod keeps the account's private halves for the pod
-- (key_blob, both pairs, and since 2026-11-20 first_key_blob, pair one
-- alone, spec section 22; both under the pod's key blob key, which the
-- server cannot open)
-- and the signed creation as it went to the validator, and records when a
-- validator answered the creation (submitted_at). /get-anos-account answers
-- the validators' binding check from it: the pod that made the account and
-- whether it is vouched. The masterpod never verifies anos signatures; the
-- validators do. Stand-alone: no foreign keys; rows are never deleted.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anos_accounts (
  account_id   BYTEA       PRIMARY KEY CHECK (octet_length(account_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  account_type TEXT        NOT NULL CHECK (account_type IN ('spending', 'guarded', 'vault', 'assisted')),
  key_blob     BYTEA       NOT NULL CHECK (octet_length(key_blob) <= 1024),
  first_key_blob BYTEA     CHECK (octet_length(first_key_blob) BETWEEN 1 AND 1024),
  creation     JSONB       NOT NULL,
  submitted_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS anos_accounts_anopod_id_idx ON anos_accounts (anopod_id);

CREATE OR REPLACE TRIGGER anos_accounts_set_updated_at
  BEFORE UPDATE ON anos_accounts
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  anos_accounts              IS 'One row per anos account a pod made: the pod, the type, the private halves under the pod''s key blob key (both pairs in key_blob, pair one alone in first_key_blob), the signed creation, and when a validator answered it. Never deleted. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anos_accounts.account_id   IS 'The anos account id: SHA-256 of key1 + postQuantumKey1, as the validators compute it. 32 raw bytes.';
COMMENT ON COLUMN anos_accounts.anopod_id    IS 'The pod that made the account.';
COMMENT ON COLUMN anos_accounts.account_type IS 'spending, guarded, vault or assisted.';
COMMENT ON COLUMN anos_accounts.key_blob     IS 'Pair one and pair two''s private halves (key1 scalar || postQuantumKey1 seed || key2 scalar || postQuantumKey2 seed) wrapped under the pod''s key blob key, 156 bytes. The server cannot open it. Never changed. /list-anos-accounts hands it to the wallet only while first_key_blob is null (spec section 22).';
COMMENT ON COLUMN anos_accounts.creation     IS 'The signed creation transaction, all eight signatures, exactly as posted to the validator.';
COMMENT ON COLUMN anos_accounts.submitted_at IS 'When a validator answered the creation (/mark-anos-account-submitted). Null until then.';
COMMENT ON COLUMN anos_accounts.created_at   IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN anos_accounts.updated_at   IS 'When the row last changed. Maintained by the anos_accounts_set_updated_at trigger.';



-- ---------------------------------------------------------------------------
-- Recovery (added 2026-10-26, spec section 12): a locked-out person opens a
-- recovery case; the case gets a recovery pod of its own (a passkey, a
-- session, a hybrid key the bankers encrypt shares to); the keyholders post
-- shares to it; everything that happens to a case is an event. Four tables,
-- one column on anos_accounts, the challenges check widened. The two ALTERs
-- at the end are the one place this file changes a table that already
-- exists; both are idempotent, so npm run db:setup applies the whole block
-- to a live database.
-- ---------------------------------------------------------------------------

-- recovery_cases: one row per case. The lookup id the person recomputed,
-- the pod the keyholders named for it, the contact email or phone (one of
-- the two at least, in plain text) and the status. Nothing else about a
-- case is a column: everything that happens is a recovery_events row. The
-- partial unique index is the one-open-case-per-lookup-id rule.

CREATE TABLE IF NOT EXISTS recovery_cases (
  case_id       BYTEA       PRIMARY KEY CHECK (octet_length(case_id) = 32),
  lookup_id     BYTEA       NOT NULL CHECK (octet_length(lookup_id) = 32),
  anopod_id     BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  contact_email TEXT        CHECK (char_length(contact_email) BETWEEN 3 AND 254 AND position('@' IN contact_email) > 1),
  contact_phone TEXT        CHECK (char_length(contact_phone) BETWEEN 6 AND 32
                              AND contact_phone ~ '^[0-9 +()-]+$'
                              AND char_length(regexp_replace(contact_phone, '[^0-9]', '', 'g')) >= 6),
  status        TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'inReview', 'approved', 'delivering', 'completed', 'dismissed')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT recovery_cases_contact_check CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS recovery_cases_one_open_per_lookup_id ON recovery_cases (lookup_id) WHERE status NOT IN ('completed', 'dismissed');
CREATE INDEX IF NOT EXISTS recovery_cases_anopod_id_idx ON recovery_cases (anopod_id);
CREATE INDEX IF NOT EXISTS recovery_cases_status_created_at_idx ON recovery_cases (status, created_at DESC);

CREATE OR REPLACE TRIGGER recovery_cases_set_updated_at
  BEFORE UPDATE ON recovery_cases
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  recovery_cases               IS 'One row per recovery case: the lookup id the person recomputed, the pod the keyholders named for the lookup id, the contact email or phone and the status. Everything that happens to a case is a recovery_events row. One open case per lookup id (the partial unique index).';
COMMENT ON COLUMN recovery_cases.case_id       IS 'Random id, 32 raw bytes, minted by /open-recovery-case. The recovery pod, the shares and the events hang off it.';
COMMENT ON COLUMN recovery_cases.lookup_id     IS 'The lookup id (wallet docs/public-ledger-id.md section 6) the person recomputed on their device, 32 raw bytes. The public ledger id is never stored.';
COMMENT ON COLUMN recovery_cases.anopod_id     IS 'The pod the keyholders named for the lookup id: the one being recovered.';
COMMENT ON COLUMN recovery_cases.contact_email IS 'The email of the contact email or phone, where a moderator can reach the person: 3 to 254 characters with an @ that is not first; null when the person gave a phone number alone. Plain text, like the phone. Nothing is sent; the moderator writes by hand.';
COMMENT ON COLUMN recovery_cases.status        IS 'open, inReview, approved, delivering, completed or dismissed (spec 12.5). completed and dismissed are final.';
COMMENT ON COLUMN recovery_cases.created_at    IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN recovery_cases.updated_at    IS 'When the row last changed. Maintained by the recovery_cases_set_updated_at trigger.';


-- recovery_pods: one per case, keyed like the case. The recovery passkey
-- (registered with user handle = the pod's id, so it can become the pod's
-- passkey at the finish), the recovery session (ephemeral keys, replaced at
-- every /unlock-recovery-pod), the hybrid public key the bankers encrypt
-- shares to, and the private halves under the passkey's PRF-derived key,
-- which the server cannot open. Long keys get their unique index on
-- sha256(column), as on anopods.

CREATE TABLE IF NOT EXISTS recovery_pods (
  case_id                BYTEA       PRIMARY KEY CHECK (octet_length(case_id) = 32),
  anopod_id              BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  pass_key_credential_id BYTEA       NOT NULL UNIQUE CHECK (octet_length(pass_key_credential_id) BETWEEN 16 AND 1023),
  pass_key_public_key    BYTEA       NOT NULL CHECK (octet_length(pass_key_public_key) <= 1024),
  ephemeral_auth_key     BYTEA       NOT NULL UNIQUE CHECK (octet_length(ephemeral_auth_key) IN (33, 65)),
  ephemeral_auth_key_pq  BYTEA       NOT NULL CHECK (octet_length(ephemeral_auth_key_pq) = 2592),
  ephemeral_expires_at   TIMESTAMPTZ NOT NULL,
  hybrid_key_x25519      BYTEA       NOT NULL CHECK (octet_length(hybrid_key_x25519) = 32),
  hybrid_key_mlkem       BYTEA       NOT NULL CHECK (octet_length(hybrid_key_mlkem) = 1568),
  hybrid_key_blob        BYTEA       NOT NULL CHECK (octet_length(hybrid_key_blob) <= 1024),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS recovery_pods_ephemeral_auth_key_pq_key ON recovery_pods (sha256(ephemeral_auth_key_pq));
CREATE UNIQUE INDEX IF NOT EXISTS recovery_pods_hybrid_key_mlkem_key      ON recovery_pods (sha256(hybrid_key_mlkem));

CREATE OR REPLACE TRIGGER recovery_pods_set_updated_at
  BEFORE UPDATE ON recovery_pods
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  recovery_pods                        IS 'One recovery pod per case, keyed like the case: the recovery passkey, the recovery session, the hybrid public key the bankers encrypt shares to, and the hybrid pair''s private halves under the passkey''s PRF-derived key, which the server cannot open.';
COMMENT ON COLUMN recovery_pods.case_id                IS 'The case this pod belongs to; the primary key.';
COMMENT ON COLUMN recovery_pods.anopod_id              IS 'The pod being recovered. Also the recovery passkey''s user handle, so the passkey can become the pod''s at the finish.';
COMMENT ON COLUMN recovery_pods.pass_key_credential_id IS 'WebAuthn credential id of the recovery passkey, raw bytes. /unlock-recovery-pod finds the row by it. Unique here; the same id appears on anopods after the finish.';
COMMENT ON COLUMN recovery_pods.pass_key_public_key    IS 'The recovery passkey''s COSE public key, as the WebAuthn library returns it at registration.';
COMMENT ON COLUMN recovery_pods.ephemeral_auth_key     IS 'P-256 public key of the recovery session, 33 bytes compressed or 65 uncompressed. Signs every recovery request.';
COMMENT ON COLUMN recovery_pods.ephemeral_auth_key_pq  IS 'ML-DSA-87 public key of the recovery session, 2592 bytes.';
COMMENT ON COLUMN recovery_pods.ephemeral_expires_at   IS 'When the recovery session keys stop verifying: registered + EPHEMERAL_KEY_HOURS. /unlock-recovery-pod replaces the keys and the date.';
COMMENT ON COLUMN recovery_pods.hybrid_key_x25519      IS 'X25519 public key of the recovery hybrid pair, 32 bytes. With the ML-KEM key, what the bankers encrypt shares to.';
COMMENT ON COLUMN recovery_pods.hybrid_key_mlkem       IS 'ML-KEM-1024 public key of the recovery hybrid pair, 1568 bytes.';
COMMENT ON COLUMN recovery_pods.hybrid_key_blob        IS 'The hybrid pair''s private halves (x25519 secret || ml-kem seed) wrapped under the recovery passkey''s PRF-derived key (iv || ciphertext || tag, 124 bytes). The server cannot open it; /unlock-recovery-pod hands it back.';
COMMENT ON COLUMN recovery_pods.created_at             IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN recovery_pods.updated_at             IS 'When the row last changed. Maintained by the recovery_pods_set_updated_at trigger.';


-- recovery_shares: what the keyholders posted to a case's recovery pod, as
-- posted: a Shamir share of the backup code or of a break-glass seed,
-- encrypted to the pod's hybrid key, opened on the person's device only.
-- Append-only; the unique key makes a banker's second send of the same
-- share a no-op.

CREATE TABLE IF NOT EXISTS recovery_shares (
  share_id     BYTEA       PRIMARY KEY CHECK (octet_length(share_id) = 32),
  case_id      BYTEA       NOT NULL CHECK (octet_length(case_id) = 32),
  keyholder_id SMALLINT    NOT NULL CHECK (keyholder_id BETWEEN 1 AND 99),
  lookup_id    BYTEA       NOT NULL CHECK (octet_length(lookup_id) = 32),
  share_type   TEXT        NOT NULL CHECK (share_type IN ('backupcode', 'breakglasskey')),
  key_id       BYTEA       NOT NULL CHECK (octet_length(key_id) = 32),
  share        BYTEA       NOT NULL CHECK (octet_length(share) = 1661),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (case_id, share_type, key_id, keyholder_id)
);
CREATE INDEX IF NOT EXISTS recovery_shares_case_id_idx ON recovery_shares (case_id);
CREATE OR REPLACE TRIGGER recovery_shares_append_only
  BEFORE UPDATE OR DELETE ON recovery_shares
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  recovery_shares              IS 'What the keyholders posted to a case''s recovery pod, as posted: a Shamir share of the backup code or of a break-glass seed, encrypted to the pod''s hybrid key. Append-only; a banker''s second send of the same share is a no-op (the unique key).';
COMMENT ON COLUMN recovery_shares.share_id     IS 'Random id, 32 raw bytes, minted by /receive-recovery-share.';
COMMENT ON COLUMN recovery_shares.case_id      IS 'The case the share was posted to.';
COMMENT ON COLUMN recovery_shares.keyholder_id IS 'The keyholder that posted it, 1 to 99.';
COMMENT ON COLUMN recovery_shares.lookup_id    IS 'The lookup id the keyholder sent; equals the case''s.';
COMMENT ON COLUMN recovery_shares.share_type   IS 'backupcode or breakglasskey: which secret the share belongs to.';
COMMENT ON COLUMN recovery_shares.key_id       IS 'The key id the shares were deposited under with the keyholders, 32 raw bytes. Three shares of one key id combine.';
COMMENT ON COLUMN recovery_shares.share        IS 'The keyholder''s hybrid wire (keyholder spec 7.1): a 33-byte share encrypted to the recovery pod''s hybrid key, 1661 bytes. Opened on the person''s device only.';
COMMENT ON COLUMN recovery_shares.created_at   IS 'When the share arrived. Set by default, never changed.';


-- recovery_events: the audit trail of a case, append-only. One row per
-- thing that happened (spec 12.5); anopod_id is the moderator who acted,
-- null for the person's, the server's and the keyholders' events; details
-- holds what the kind carries. A new duty later is a new kind in the
-- check, not a new column.

CREATE TABLE IF NOT EXISTS recovery_events (
  event_id   BYTEA       PRIMARY KEY CHECK (octet_length(event_id) = 32),
  case_id    BYTEA       NOT NULL CHECK (octet_length(case_id) = 32),
  kind       TEXT        NOT NULL CHECK (kind IN (
               'opened', 'scheduled', 'bucketOneViewed', 'bucketTwoViewed',
               'approvalSigned', 'rejectionSigned', 'approved', 'dismissed',
               'shareReceived', 'recovered', 'completed')),
  anopod_id  BYTEA       CHECK (octet_length(anopod_id) = 32),
  details    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recovery_events_case_id_created_at_idx ON recovery_events (case_id, created_at);
CREATE OR REPLACE TRIGGER recovery_events_append_only
  BEFORE UPDATE OR DELETE ON recovery_events
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  recovery_events            IS 'The audit trail of a case, append-only: one row per thing that happened (spec 12.5). anopod_id is the moderator who acted, null for the person''s, the server''s and the keyholders'' events.';
COMMENT ON COLUMN recovery_events.event_id   IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN recovery_events.case_id    IS 'The case the event belongs to.';
COMMENT ON COLUMN recovery_events.kind       IS 'opened, scheduled, bucketOneViewed, bucketTwoViewed, approvalSigned, rejectionSigned, approved, dismissed, shareReceived, recovered or completed. A new duty later is a new kind, not a new column.';
COMMENT ON COLUMN recovery_events.anopod_id  IS 'The moderator who acted. Null for the person''s, the server''s and the keyholders'' events.';
COMMENT ON COLUMN recovery_events.details    IS 'What the kind carries (spec 12.5): {} for opened, approved, recovered and completed; { at, meetLink } for scheduled; { keyIds } for the bucket views; { accountId, note, signedAt, signatures } for a sign-off; { reason, note } for dismissed; { keyholderId, shareType, keyId } for shareReceived.';
COMMENT ON COLUMN recovery_events.created_at IS 'When the row was inserted. Set by default, never changed.';


-- The break-glass column on anos_accounts, and the challenges check widened
-- to the three recovery purposes and, on 2026-11-18, to addPasskey (spec
-- section 19). Both idempotent: IF NOT EXISTS, and a drop-and-add of the
-- check under its one name.

ALTER TABLE anos_accounts ADD COLUMN IF NOT EXISTS break_glass_blob BYTEA CHECK (octet_length(break_glass_blob) <= 1024);

COMMENT ON COLUMN anos_accounts.break_glass_blob IS 'The account''s 32-byte break-glass seed wrapped under the pod''s encryption key (60 bytes), stored at the finish of a recovery (/store-break-glass-blob). Null until then. The server cannot open it.';

ALTER TABLE challenges DROP CONSTRAINT IF EXISTS challenges_purpose_check;
ALTER TABLE challenges ADD CONSTRAINT challenges_purpose_check
  CHECK (purpose IN ('create', 'unlock', 'openCase', 'unlockCase', 'recover', 'addPasskey'));


-- ---------------------------------------------------------------------------
-- Attestation (added 2026-10-26, spec section 13): an attestor pod (a pod
-- named attestor... that a super seed vouched for, 13.2) opens a case on an
-- assisted trade waiting for attestations or on a disputed escrow, works it
-- and signs the validators' own follow-up object; the person shares their
-- lookup id, the parties upload evidence; everything that happens to a case
-- is an attestor_events row. Five tables, and the notifications check
-- widened to the five case kinds, inline in its CREATE TABLE above and by
-- the ALTER pair at the end, both idempotent, so npm run db:setup applies
-- the whole block to a live database. No foreign keys; the services keep
-- the references straight.
-- ---------------------------------------------------------------------------

-- assisted_trades: one case per assisted trade. transaction_id is the
-- trade's id on the validators, account_id the sender's anos account,
-- anopod_id the pod that made it (from anos_accounts), opened_by the
-- attestor pod that opened the case, lookup_id what the person shared: null
-- until then and null again once the case is decided or dismissed. The
-- partial unique index is the one-open-case-per-trade rule; a dismissed
-- trade can get a new case. Nothing else about a case is a column:
-- everything that happens is an attestor_events row.

CREATE TABLE IF NOT EXISTS assisted_trades (
  case_id        BYTEA       PRIMARY KEY CHECK (octet_length(case_id) = 32),
  transaction_id BYTEA       NOT NULL CHECK (octet_length(transaction_id) = 32),
  account_id     BYTEA       NOT NULL CHECK (octet_length(account_id) = 32),
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  opened_by      BYTEA       NOT NULL CHECK (octet_length(opened_by) = 32),
  lookup_id      BYTEA       CHECK (octet_length(lookup_id) = 32),
  status         TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'inReview', 'decided', 'dismissed')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS assisted_trades_one_open_per_transaction ON assisted_trades (transaction_id) WHERE status IN ('open', 'inReview');
CREATE INDEX IF NOT EXISTS assisted_trades_anopod_id_idx         ON assisted_trades (anopod_id);
CREATE INDEX IF NOT EXISTS assisted_trades_status_created_at_idx ON assisted_trades (status, created_at DESC);

CREATE OR REPLACE TRIGGER assisted_trades_set_updated_at
  BEFORE UPDATE ON assisted_trades
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  assisted_trades                IS 'One case per assisted trade waiting for attestations on the validators: the trade, the sender''s account and pod, the attestor pod that opened the case, the lookup id the person shared, the status. Everything that happens to a case is an attestor_events row. One open case per trade (the partial unique index).';
COMMENT ON COLUMN assisted_trades.case_id        IS 'Random id, 32 raw bytes, minted by /open-trade-case. The events and the notifications name it.';
COMMENT ON COLUMN assisted_trades.transaction_id IS 'The assisted transfer''s transaction id on the validators, 32 raw bytes. The attestations the attestors sign name it.';
COMMENT ON COLUMN assisted_trades.account_id     IS 'The sender''s anos account, the assisted account the transfer spends from.';
COMMENT ON COLUMN assisted_trades.anopod_id      IS 'The pod that made the sender''s account (anos_accounts.anopod_id at open): the person the case is about, the party notified.';
COMMENT ON COLUMN assisted_trades.opened_by      IS 'The attestor pod that opened the case.';
COMMENT ON COLUMN assisted_trades.lookup_id      IS 'The lookup id the person shared (/share-lookup-id), 32 raw bytes, what the attestor pulls the bucket keys from the keyholders by. Null until shared; null again once the case is decided or dismissed.';
COMMENT ON COLUMN assisted_trades.status         IS 'open, inReview, decided or dismissed (spec 13.5). decided and dismissed are final.';
COMMENT ON COLUMN assisted_trades.created_at     IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN assisted_trades.updated_at     IS 'When the row last changed. Maintained by the assisted_trades_set_updated_at trigger.';


-- escrow_disputes: one case per disputed escrow. account_id and anopod_id
-- are the seller and their pod, account_id_to and anopod_id_to the buyer
-- and theirs, disputed_by whichever of the two signed the dispute (as the
-- validator reported it), opened_by the attestor pod, case_key_x25519 and
-- case_key_mlkem the public halves of the case key the evidence is
-- encrypted to (spec 13.6). The private halves are never on this row: they
-- sit in escrow_dispute_keys, wrapped to each attestor pod.

CREATE TABLE IF NOT EXISTS escrow_disputes (
  case_id         BYTEA       PRIMARY KEY CHECK (octet_length(case_id) = 32),
  transaction_id  BYTEA       NOT NULL CHECK (octet_length(transaction_id) = 32),
  account_id      BYTEA       NOT NULL CHECK (octet_length(account_id) = 32),
  account_id_to   BYTEA       NOT NULL CHECK (octet_length(account_id_to) = 32),
  anopod_id       BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  anopod_id_to    BYTEA       NOT NULL CHECK (octet_length(anopod_id_to) = 32),
  disputed_by     BYTEA       NOT NULL CHECK (octet_length(disputed_by) = 32),
  opened_by       BYTEA       NOT NULL CHECK (octet_length(opened_by) = 32),
  case_key_x25519 BYTEA       NOT NULL CHECK (octet_length(case_key_x25519) = 32),
  case_key_mlkem  BYTEA       NOT NULL CHECK (octet_length(case_key_mlkem) = 1568),
  status          TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'inReview', 'decided', 'dismissed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS escrow_disputes_one_open_per_transaction ON escrow_disputes (transaction_id) WHERE status IN ('open', 'inReview');
CREATE INDEX IF NOT EXISTS escrow_disputes_anopod_id_idx         ON escrow_disputes (anopod_id);
CREATE INDEX IF NOT EXISTS escrow_disputes_anopod_id_to_idx      ON escrow_disputes (anopod_id_to);
CREATE INDEX IF NOT EXISTS escrow_disputes_status_created_at_idx ON escrow_disputes (status, created_at DESC);

CREATE OR REPLACE TRIGGER escrow_disputes_set_updated_at
  BEFORE UPDATE ON escrow_disputes
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  escrow_disputes                 IS 'One case per disputed escrow on the validators: the escrow, the seller''s and the buyer''s accounts and pods, who disputed, the attestor pod that opened the case, the public halves of the case key the evidence is encrypted to, the status. Everything that happens to a case is an attestor_events row. One open case per escrow (the partial unique index).';
COMMENT ON COLUMN escrow_disputes.case_id         IS 'Random id, 32 raw bytes, minted by /open-dispute-case. The keys, the evidence, the events and the notifications name it; also the aad of every keyForCase.';
COMMENT ON COLUMN escrow_disputes.transaction_id  IS 'The escrow transfer''s transaction id on the validators, 32 raw bytes. The verdicts the attestors sign name it.';
COMMENT ON COLUMN escrow_disputes.account_id      IS 'The seller''s anos account: the escrow transfer''s sender.';
COMMENT ON COLUMN escrow_disputes.account_id_to   IS 'The buyer''s anos account: the escrow transfer''s receiver.';
COMMENT ON COLUMN escrow_disputes.anopod_id       IS 'The pod that made the seller''s account (anos_accounts.anopod_id at open): a party, notified, uploads evidence.';
COMMENT ON COLUMN escrow_disputes.anopod_id_to    IS 'The pod that made the buyer''s account: the other party.';
COMMENT ON COLUMN escrow_disputes.disputed_by     IS 'Whichever of the two accounts signed the escrowDispute, as the validator reported it.';
COMMENT ON COLUMN escrow_disputes.opened_by       IS 'The attestor pod that opened the case and made the case key.';
COMMENT ON COLUMN escrow_disputes.case_key_x25519 IS 'X25519 public key of the case''s hybrid pair, 32 bytes (spec 13.6). With the ML-KEM key, what every keyForCase is encrypted to.';
COMMENT ON COLUMN escrow_disputes.case_key_mlkem  IS 'ML-KEM-1024 public key of the case''s hybrid pair, 1568 bytes.';
COMMENT ON COLUMN escrow_disputes.status          IS 'open, inReview, decided or dismissed (spec 13.5). decided and dismissed are final.';
COMMENT ON COLUMN escrow_disputes.created_at      IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN escrow_disputes.updated_at      IS 'When the row last changed. Maintained by the escrow_disputes_set_updated_at trigger.';


-- escrow_dispute_keys: the case's private key wrapped to each attestor
-- pod's chat public key, exactly as chat_hpke holds a room key for a member
-- (a longer plaintext, the 96 secret bytes, so 1725 bytes in practice and
-- up to 4096). Written at open for every attestor pod and by
-- /share-case-key afterwards; every row of a case is deleted in the
-- transaction that decides or dismisses it, so no row changes.

CREATE TABLE IF NOT EXISTS escrow_dispute_keys (
  case_id     BYTEA       NOT NULL CHECK (octet_length(case_id) = 32),
  anopod_id   BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  wrapped_key BYTEA       NOT NULL CHECK (octet_length(wrapped_key) <= 4096),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, anopod_id)
);

COMMENT ON TABLE  escrow_dispute_keys             IS 'For each attestor pod holding a dispute case''s private key, that key wrapped to the pod''s chat public key, as chat_hpke holds a room key. Written at open and by /share-case-key; every row of a case is deleted when the case is decided or dismissed.';
COMMENT ON COLUMN escrow_dispute_keys.case_id     IS 'The dispute case.';
COMMENT ON COLUMN escrow_dispute_keys.anopod_id   IS 'The attestor pod the key is wrapped to.';
COMMENT ON COLUMN escrow_dispute_keys.wrapped_key IS 'The case pair''s 96 secret bytes (x25519 secret || ml-kem seed) wrapped as a room key is (spec 13.6): ephemeral P-256 public key (33) || ML-KEM-1024 ciphertext (1568) || the secret under the derived key (124): 1725 bytes. At most 4096. Only that pod can open it.';
COMMENT ON COLUMN escrow_dispute_keys.created_at  IS 'When the row was inserted. Set by default, never changed.';


-- escrow_dispute_evidence: one row per file a party uploaded to a dispute
-- case. The file is ciphertext under a fresh content key; the row carries
-- that key twice: under the uploader's pod encryption key (their own copy,
-- which stays for good) and encrypted to the case key (the attestors' copy,
-- set to null in the transaction that decides or dismisses the case). The
-- server can open none of it. Supplying a file to a later case copies the
-- row with a new case-key wrap; nothing is re-sent.

CREATE TABLE IF NOT EXISTS escrow_dispute_evidence (
  evidence_id  BYTEA       PRIMARY KEY CHECK (octet_length(evidence_id) = 32),
  case_id      BYTEA       NOT NULL CHECK (octet_length(case_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  content_type TEXT        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  file         BYTEA       NOT NULL,
  key_for_me   BYTEA       NOT NULL CHECK (octet_length(key_for_me) = 60),
  key_for_case BYTEA       CHECK (octet_length(key_for_case) = 1660),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS escrow_dispute_evidence_case_id_idx   ON escrow_dispute_evidence (case_id);
CREATE INDEX IF NOT EXISTS escrow_dispute_evidence_anopod_id_idx ON escrow_dispute_evidence (anopod_id);

CREATE OR REPLACE TRIGGER escrow_dispute_evidence_set_updated_at
  BEFORE UPDATE ON escrow_dispute_evidence
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  escrow_dispute_evidence              IS 'One row per file a party uploaded to a dispute case: the ciphertext under a fresh content key, that key under the uploader''s pod encryption key (stays) and encrypted to the case key (nulled when the case is decided or dismissed). The server can open none of it. A party sees only their own rows; the attestors see both sides.';
COMMENT ON COLUMN escrow_dispute_evidence.evidence_id  IS 'Random id, 32 raw bytes, minted by /add-dispute-evidence. A copy made for a later case gets its own.';
COMMENT ON COLUMN escrow_dispute_evidence.case_id      IS 'The dispute case the row belongs to.';
COMMENT ON COLUMN escrow_dispute_evidence.anopod_id    IS 'The uploader: the seller''s or the buyer''s pod.';
COMMENT ON COLUMN escrow_dispute_evidence.content_type IS 'The plaintext''s type: image/jpeg, image/png or image/webp.';
COMMENT ON COLUMN escrow_dispute_evidence.file         IS 'The file''s bytes under the content key (iv || ciphertext || tag), at most MAX_IMAGE_BYTES plus the overhead.';
COMMENT ON COLUMN escrow_dispute_evidence.key_for_me   IS 'The content key under the uploader''s pod encryption key (iv || ciphertext || tag, 60 bytes). The uploader''s copy; stays for good.';
COMMENT ON COLUMN escrow_dispute_evidence.key_for_case IS 'The content key encrypted to the case key as a share is encrypted to a keyholder (keyholder spec 7.1, aad the case id), 1660 bytes. The attestors'' copy; null once the case is decided or dismissed.';
COMMENT ON COLUMN escrow_dispute_evidence.created_at   IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN escrow_dispute_evidence.updated_at   IS 'When the row last changed (the case-key copy removed). Maintained by the escrow_dispute_evidence_set_updated_at trigger.';


-- attestor_events: the log of both kinds of case, and since 2026-11-08 of
-- the break-glass cases too (section 14), append-only. One row per
-- thing that happened (spec 13.5); anopod_id is the acting pod, an attestor
-- or a party, null for the server's own events (decided, lookupIdCleared,
-- evidenceDeleted); details holds what the kind carries, the signed
-- follow-up objects included. A new duty later is a new kind in the check,
-- not a new column.

CREATE TABLE IF NOT EXISTS attestor_events (
  event_id   BYTEA       PRIMARY KEY CHECK (octet_length(event_id) = 32),
  case_id    BYTEA       NOT NULL CHECK (octet_length(case_id) = 32),
  kind       TEXT        NOT NULL CHECK (kind IN (
               'opened', 'lookupIdShared', 'evidenceAdded', 'scheduled',
               'bucketOneViewed', 'bucketTwoViewed', 'caseKeyShared',
               'attestationSigned', 'verdictSigned', 'decided',
               'lookupIdCleared', 'evidenceDeleted', 'sent', 'dismissed')),
  anopod_id  BYTEA       CHECK (octet_length(anopod_id) = 32),
  details    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attestor_events_case_id_created_at_idx ON attestor_events (case_id, created_at);
CREATE OR REPLACE TRIGGER attestor_events_append_only
  BEFORE UPDATE OR DELETE ON attestor_events
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  attestor_events            IS 'The log of the attestor cases (assisted_trades, escrow_disputes and, since 2026-11-08, break_glass_cases), append-only: one row per thing that happened (spec 13.5 and 14.5). anopod_id is the acting pod, an attestor or a party; null for the server''s own events.';
COMMENT ON COLUMN attestor_events.event_id   IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN attestor_events.case_id    IS 'The case the event belongs to: an assisted_trades, an escrow_disputes or a break_glass_cases row (a case id names one row in one table).';
COMMENT ON COLUMN attestor_events.kind       IS 'opened, lookupIdShared, evidenceAdded, scheduled, bucketOneViewed, bucketTwoViewed, caseKeyShared, attestationSigned, verdictSigned, decided, lookupIdCleared, evidenceDeleted, sent or dismissed. A new duty later is a new kind, not a new column.';
COMMENT ON COLUMN attestor_events.anopod_id  IS 'The acting pod: an attestor, or a party (lookupIdShared, evidenceAdded). Null for the server''s own events: decided, lookupIdCleared, evidenceDeleted.';
COMMENT ON COLUMN attestor_events.details    IS 'What the kind carries (spec 13.5): { transactionId, accountId } or { transactionId, accountId, accountIdTo, disputedBy, keyHolders } for opened; {} for lookupIdShared and lookupIdCleared; { evidenceIds } for evidenceAdded; { at, meetLink } for scheduled; { keyIds } for the bucket views; { anopodId } for caseKeyShared; { attestorId, attestation } for attestationSigned and { arbitratorId, verdict, object } for verdictSigned, the whole signed follow-up object included; { attestorIds } or { verdict, arbitratorIds } for decided; on a break-glass case (spec 14.5) { moves } for opened and { attestorId, attestations } for attestationSigned, the whole objects in move order; { evidence, keys } (the counts) for evidenceDeleted; { validator, results } for sent; { reason, note } for dismissed.';
COMMENT ON COLUMN attestor_events.created_at IS 'When the row was inserted: the statement''s clock (clock_timestamp()), so events one transaction writes keep their order.';


-- The notifications check widened to the five case kinds of spec 13.7
-- and, on 2026-11-11, to recoveryCaseScheduled (spec 14.7) and, on
-- 2026-11-18, to passkeyAdded (spec section 19) and, on 2026-11-21, to
-- transferWaiting, recoveryMoveWaiting, recoveryCaseOpened and
-- alertSettingsChanged (spec section 25), and to businessVouchApproved,
-- businessVouchDeclined and businessPodApproved (spec section 39), and to
-- businessReportUpheld, businessReportDismissed, sitePostTakenDown and
-- anoCheckRestarted (spec section 41), and to siteFollowRequest,
-- siteFollowApproved and siteFollowRejected (spec section 43), and to
-- sitePostCommented and siteCommentAnswered (spec section 44), and to
-- sitePaymentReceived (spec section 45), and to anotoolEntriesEnding,
-- which the timer of the anoTools writes, and to helpChatStarted, which
-- /start-help-chat writes, and to the five kinds of the anoCloudTools
-- (the block of the anoCloudTools), and to toolMakerAnswered, which
-- /ask-tool-maker writes (the block of the tool maker's last message).
-- And to videoKeeperSaved, videoKeeperRefused, videoPostSaved and
-- videoPostRefused, which the timer of the videos writes (the videos
-- block). And to the eight kinds of anoShare (the block of anoShare).
-- And to eventBegun, eventMoved and eventCancelled (the events block).
-- And to anocutReady and anocutFailed, which the timer of anoCut
-- writes (the block of anoCut).
-- Idempotent: a
-- drop-and-add of the check under its one name, as the challenges check
-- above.

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('vouchRequest', 'vouchApproved', 'vouchDeclined', 'vouched',
                  'chatInvite', 'inviteAccepted', 'inviteDeclined',
                  'joinRequest', 'joinApproved', 'joinDeclined',
                  'tradeCaseOpened', 'disputeCaseOpened', 'caseScheduled',
                  'caseDecided', 'caseDismissed', 'recoveryCaseScheduled',
                  'passkeyAdded',
                  'transferWaiting', 'recoveryMoveWaiting', 'recoveryCaseOpened',
                  'alertSettingsChanged',
                  'businessVouchApproved', 'businessVouchDeclined', 'businessPodApproved',
                  'businessReportUpheld', 'businessReportDismissed',
                  'sitePostTakenDown', 'anoCheckRestarted',
                  'siteFollowRequest', 'siteFollowApproved', 'siteFollowRejected',
                  'sitePostCommented', 'siteCommentAnswered',
                  'sitePaymentReceived',
                  'anotoolEntriesEnding',
                  'helpChatStarted',
                  'anocloudtoolInvite', 'anocloudtoolAccepted', 'anocloudtoolDeclined',
                  'anocloudtoolRemoved', 'anocloudtoolDeleted',
                  'toolMakerAnswered',
                  'videoKeeperSaved', 'videoKeeperRefused',
                  'videoPostSaved', 'videoPostRefused',
                  'anoshareInvite', 'anoshareAccepted', 'anoshareDeclined',
                  'anoshareShared', 'anoshareCommented',
                  'anoshareVideoShared', 'anoshareVideoStopped', 'anoshareVideoFailed',
                  'eventBegun', 'eventMoved', 'eventCancelled',
                  'anocutReady', 'anocutFailed'));


-- The marketplace block (2026-11-06): chat_rooms.listing_id, the listing a
-- room is about, with its index and a backfill for the old marketplace
-- rooms, and listings.chat_room_id made nullable, since a listing no longer
-- gets a room of its own. The column and the nullable chat_room_id are also
-- inline in the two CREATE TABLEs above, for a fresh database; the index
-- and the column comment are here only, after the column exists on a live
-- one. All idempotent: IF NOT EXISTS, an UPDATE that finds nothing the
-- second time, a DROP NOT NULL that changes nothing on a nullable column.

ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS listing_id BYTEA CHECK (octet_length(listing_id) = 32);
CREATE INDEX IF NOT EXISTS chat_rooms_listing_id_idx ON chat_rooms (listing_id) WHERE listing_id IS NOT NULL;
UPDATE chat_rooms r SET listing_id = l.listing_id FROM listings l
 WHERE l.chat_room_id = r.chat_room_id AND r.listing_id IS NULL;
ALTER TABLE listings ALTER COLUMN chat_room_id DROP NOT NULL;

COMMENT ON COLUMN chat_rooms.listing_id IS 'The listing the room is about, 32 raw bytes, or null. Set on a private room made by /create-chat-room with a listingId (2026-11-06) and, by the marketplace block''s backfill, on every old marketplace room.';


-- ---------------------------------------------------------------------------
-- The wallet memory block (added 2026-11-07, wallet spec 4.6 and 4.7): what
-- a wallet remembers for its pod. noted_transactions: one row per ledger
-- transaction the person noted for their tax records, the ledger's own facts
-- in the clear (the masterpod already links a pod to its accounts and the
-- validators hold the chain) and the private part, the kind, the money, the
-- currency and the memo, under the pod's encryption key, which this server
-- cannot open. wallet_settings: one row per pod, one blob of the small things
-- the wallet remembers (the Protect your passkey answer first), under the same
-- key. Stand-alone: no foreign keys. A note is deleted when the person removes
-- it; the settings row is replaced in place.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS noted_transactions (
  note_id          BYTEA       PRIMARY KEY CHECK (octet_length(note_id) = 32),
  anopod_id        BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  transaction_id   BYTEA       NOT NULL CHECK (octet_length(transaction_id) = 32),
  account_id       BYTEA       NOT NULL CHECK (octet_length(account_id) = 32),
  other_account_id BYTEA       CHECK (octet_length(other_account_id) = 32),
  position         BIGINT      NOT NULL CHECK (position >= 0),
  transacted_at    TIMESTAMPTZ NOT NULL,
  amount           BIGINT      NOT NULL CHECK (amount >= 0),
  sent             BOOLEAN     NOT NULL,
  note_blob        BYTEA       NOT NULL CHECK (octet_length(note_blob) <= 4096),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (anopod_id, transaction_id, account_id)
);
CREATE INDEX IF NOT EXISTS noted_transactions_anopod_id_transacted_at_idx ON noted_transactions (anopod_id, transacted_at DESC);

CREATE OR REPLACE TRIGGER noted_transactions_set_updated_at
  BEFORE UPDATE ON noted_transactions
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  noted_transactions                  IS 'One row per note a pod made on a ledger transaction for its tax records: the ledger''s facts in the clear and the private part (the kind, the money, the currency, the memo) under the pod''s encryption key. One note per pod, transaction and account: a transfer between two of the pod''s own accounts can hold one for each of the two. Deleted when the person removes it. Stand-alone; no foreign keys.';
COMMENT ON COLUMN noted_transactions.note_id          IS 'Random id, 32 raw bytes, minted by /add-noted-transaction.';
COMMENT ON COLUMN noted_transactions.anopod_id        IS 'The pod that noted it.';
COMMENT ON COLUMN noted_transactions.transaction_id   IS 'The transaction''s id on the validators, 32 raw bytes.';
COMMENT ON COLUMN noted_transactions.account_id       IS 'The pod''s anos account the transaction belongs to (an anos_accounts row of the pod''s).';
COMMENT ON COLUMN noted_transactions.other_account_id IS 'The other side of the transaction as the wallet shows it (the receiver when the pod sent, the sender when it received), or null when there is none.';
COMMENT ON COLUMN noted_transactions.position         IS 'The transaction''s position on the ledger, as /list-transactions answers it.';
COMMENT ON COLUMN noted_transactions.transacted_at    IS 'When the validators wrote the transaction (createdAt).';
COMMENT ON COLUMN noted_transactions.amount           IS 'Millionths of an anos, as the ledger says it.';
COMMENT ON COLUMN noted_transactions.sent             IS 'True when the anos left the pod''s account, false when they came in or nothing moved.';
COMMENT ON COLUMN noted_transactions.note_blob        IS 'Ciphertext of the private part (iv || ciphertext || tag), at most 4096 bytes: a JSON object with the kind, the money, the currency, the memo and the tag, under the pod''s encryption key (wallet spec 7). The server cannot open it.';
COMMENT ON COLUMN noted_transactions.created_at       IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN noted_transactions.updated_at       IS 'When the row last changed. Maintained by the noted_transactions_set_updated_at trigger.';

-- The unique rule widened to pod, transaction and account (2026-11-20, spec
-- section 11, "A note for each account of a transfer between a pod's own
-- accounts"), for a database that already has the table; the CREATE TABLE
-- above carries the same rule for a new one. Before, the rule was pod and
-- transaction: a transfer between two of a pod's own accounts, which is one
-- transaction standing in both accounts' histories, could hold one note
-- only. Every row written under the old rule fits the new one. Idempotent:
-- the old rule dropped under its name IF EXISTS, and a drop-and-add of the
-- new rule under its one name, as the appointments check.

ALTER TABLE noted_transactions DROP CONSTRAINT IF EXISTS noted_transactions_anopod_id_transaction_id_key;
ALTER TABLE noted_transactions DROP CONSTRAINT IF EXISTS noted_transactions_anopod_id_transaction_id_account_id_key;
ALTER TABLE noted_transactions ADD CONSTRAINT noted_transactions_anopod_id_transaction_id_account_id_key
  UNIQUE (anopod_id, transaction_id, account_id);

CREATE TABLE IF NOT EXISTS wallet_settings (
  anopod_id     BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  settings_blob BYTEA       NOT NULL CHECK (octet_length(settings_blob) <= 16384),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER wallet_settings_set_updated_at
  BEFORE UPDATE ON wallet_settings
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  wallet_settings               IS 'One row per pod: the small things its wallet remembers, as one encrypted JSON object (the Protect your passkey answer first; wallet spec 7). Written whole by /set-wallet-settings. The server cannot open it.';
COMMENT ON COLUMN wallet_settings.anopod_id     IS 'The pod.';
COMMENT ON COLUMN wallet_settings.settings_blob IS 'Ciphertext of the settings object (iv || ciphertext || tag), at most 16384 bytes, under the pod''s encryption key.';
COMMENT ON COLUMN wallet_settings.created_at    IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN wallet_settings.updated_at    IS 'When the row last changed. Maintained by the wallet_settings_set_updated_at trigger.';


-- ---------------------------------------------------------------------------
-- The break-glass block (added 2026-11-08, spec section 14): the recovery
-- case as the attestors see it. The key blobs of a pod's anos accounts open
-- under a key from the passkey's PRF output alone (wallet spec 7, 2026-11-08),
-- so a lost passkey kills the old accounts' keys for good. At the finish of
-- the recovery the wallet makes a new account of the same type for each old
-- account that holds anos, posts a breakGlassTransfer for each to a
-- validator, signed by the account's break-glass pair (anossoftware spec 22),
-- and files the moves here (/file-break-glass-moves). Two attestors list the
-- case beside the trades, check the person once more against the recovery
-- case's two moderator approvals and sign one attestation per move; the
-- deciding attestor's app posts them to a validator. break_glass_cases: one
-- row per recovery case the finish filed moves for, keyed by the recovery
-- case's own id. break_glass_moves: one row per move, append-only. The
-- attestors' actions are attestor_events rows with the case id (the kinds
-- scheduled, bucketOneViewed, bucketTwoViewed, attestationSigned, decided,
-- sent and dismissed; opened records the filing), as trades and disputes
-- already share that log. No foreign keys; the services keep the references
-- straight.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS break_glass_cases (
  case_id    BYTEA       PRIMARY KEY CHECK (octet_length(case_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  status     TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'inReview', 'decided', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS break_glass_cases_status_created_at_idx ON break_glass_cases (status, created_at DESC);

CREATE OR REPLACE TRIGGER break_glass_cases_set_updated_at
  BEFORE UPDATE ON break_glass_cases
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  break_glass_cases            IS 'One row per recovery case whose finish filed break-glass moves: the recovery case seen by the attestors. The recovered pod and the status; the moves are break_glass_moves rows, everything that happens is an attestor_events row with this case id. Stand-alone; no foreign keys.';
COMMENT ON COLUMN break_glass_cases.case_id    IS 'The recovery case''s id (recovery_cases.case_id), 32 raw bytes: a break-glass case is the recovery case seen by the attestors. Written by /file-break-glass-moves at the finish; the moves and the attestor_events of the case name it.';
COMMENT ON COLUMN break_glass_cases.anopod_id  IS 'The recovered pod: the person whose old accounts the moves empty, the caller of /file-break-glass-moves (recovery_cases.anopod_id).';
COMMENT ON COLUMN break_glass_cases.status     IS 'open, inReview, decided or dismissed (spec 14.5), the statuses of a trade case. decided and dismissed are final.';
COMMENT ON COLUMN break_glass_cases.created_at IS 'When the row was inserted (the first filing). Set by default, never changed.';
COMMENT ON COLUMN break_glass_cases.updated_at IS 'When the row last changed. Maintained by the break_glass_cases_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS break_glass_moves (
  transaction_id BYTEA       PRIMARY KEY CHECK (octet_length(transaction_id) = 32),
  case_id        BYTEA       NOT NULL CHECK (octet_length(case_id) = 32),
  account_id     BYTEA       NOT NULL CHECK (octet_length(account_id) = 32),
  account_id_to  BYTEA       NOT NULL CHECK (octet_length(account_id_to) = 32),
  account_type   TEXT        NOT NULL CHECK (account_type IN ('spending', 'guarded', 'vault', 'assisted')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS break_glass_moves_case_id_idx ON break_glass_moves (case_id);
CREATE OR REPLACE TRIGGER break_glass_moves_append_only
  BEFORE UPDATE OR DELETE ON break_glass_moves
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  break_glass_moves                IS 'One row per break-glass move a recovery''s finish filed: the breakGlassTransfer on the validators, the old account it empties, the new account of the same type it fills, the type. One move per transaction (the primary key). Append-only; the attestors sign one attestation per row.';
COMMENT ON COLUMN break_glass_moves.transaction_id IS 'The breakGlassTransfer''s transaction id on the validators, 32 raw bytes. The attestations the attestors sign name it.';
COMMENT ON COLUMN break_glass_moves.case_id        IS 'The break-glass case the move belongs to: a break_glass_cases row, and so a recovery_cases row.';
COMMENT ON COLUMN break_glass_moves.account_id     IS 'The old account, whose keys died with the passkey: the move''s sender (an anos_accounts row of the recovered pod''s).';
COMMENT ON COLUMN break_glass_moves.account_id_to  IS 'The new account the finish made: the move''s receiver (an anos_accounts row of the same pod''s, of the same type).';
COMMENT ON COLUMN break_glass_moves.account_type   IS 'spending, guarded, vault or assisted: the type both accounts have, checked at filing (the validators check it again).';
COMMENT ON COLUMN break_glass_moves.created_at     IS 'When the row was inserted (the filing). Set by default, never changed.';


-- ---------------------------------------------------------------------------
-- The DAO voting block (added 2026-11-08, spec section 15): plain-text
-- proposals and stake-weighted votes, the ledger of the DAO. One staked anos
-- of the daoVote purpose is one vote (anossoftware spec 2): a pod's weight is
-- the whole anos of dao_vote_stake summed over its anos accounts, read from a
-- validator (/list-dao-stakes) and boiled down to one weight per pod when a
-- proposal is posted and again when it goes to a vote. dao_proposals: one row
-- per proposal, pending while it collects support like a petition, open while
-- it takes votes, then accepted, rejected or expired. dao_votes: one row per
-- pod per stage, a support in the pending stage or a vote for or against in
-- the official stage, append-only; the row keeps the voter's weight, so the
-- archive stands on its own. dao_snapshot_weights: the weights of the
-- proposal's current snapshot, replaced when the proposal goes open and
-- deleted when it finishes, so no trigger on it. A clock in the masterpod
-- (src/dao/dao-clock.js) runs the expiry, the flip to open and the close
-- every minute. No foreign keys; the service keeps the references straight.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS dao_proposals (
  proposal_id    BYTEA       PRIMARY KEY CHECK (octet_length(proposal_id) = 32),
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  title          TEXT        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  body           TEXT        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  status         TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'accepted', 'rejected', 'expired')),
  snapshot_total BIGINT      NOT NULL CHECK (snapshot_total >= 0),
  snapshot_at    TIMESTAMPTZ NOT NULL,
  needed         BIGINT      NOT NULL CHECK (needed >= 1),
  pending_until  TIMESTAMPTZ NOT NULL,
  opened_at      TIMESTAMPTZ,
  vote_closes_at TIMESTAMPTZ,
  decided_at     TIMESTAMPTZ,
  result_for     BIGINT,
  result_against BIGINT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dao_proposals_status_created_at_idx ON dao_proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS dao_proposals_status_decided_at_idx ON dao_proposals (status, decided_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS dao_proposals_one_pending_per_pod_idx ON dao_proposals (anopod_id) WHERE status = 'pending';

CREATE OR REPLACE TRIGGER dao_proposals_set_updated_at
  BEFORE UPDATE ON dao_proposals
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  dao_proposals                IS 'One row per DAO proposal (spec 15.3): plain text, the proposer''s pod, the status, the current snapshot''s total, the support needed, the stage times and the result. Pending while it collects support, open while it takes votes, then accepted, rejected or expired; never deleted. Stand-alone; no foreign keys.';
COMMENT ON COLUMN dao_proposals.proposal_id    IS 'Random id, 32 raw bytes, minted by /create-dao-proposal.';
COMMENT ON COLUMN dao_proposals.anopod_id      IS 'The proposer''s pod. One pending proposal per pod at a time: the partial unique index dao_proposals_one_pending_per_pod_idx.';
COMMENT ON COLUMN dao_proposals.title          IS 'Plain text, 1 to 100 characters, trimmed, shown as typed.';
COMMENT ON COLUMN dao_proposals.body           IS 'Plain text, 1 to 5000 characters, trimmed, shown as typed; no links, no formatting.';
COMMENT ON COLUMN dao_proposals.status         IS 'pending (collecting support), open (taking votes), accepted, rejected or expired (spec 15.5). The flip and the clock move it; the last three are final. Expired proposals leave the lists but stay here.';
COMMENT ON COLUMN dao_proposals.snapshot_total IS 'All DAO votes (whole anos, never millionths) in the current snapshot: the posting snapshot''s total while pending, replaced by the fresh snapshot''s when the proposal goes open.';
COMMENT ON COLUMN dao_proposals.snapshot_at    IS 'The validator''s asOf of the current snapshot; replaced together with snapshot_total.';
COMMENT ON COLUMN dao_proposals.needed         IS 'The support (whole anos) that takes the proposal to a vote: max(1, ceil(the posting snapshot''s total * DAO_PROPOSAL_PERCENT / 100)). Never changes.';
COMMENT ON COLUMN dao_proposals.pending_until  IS 'When the pending stage ends: the posting + DAO_PENDING_MINUTES. A proposal still pending then expires.';
COMMENT ON COLUMN dao_proposals.opened_at      IS 'When the proposal went open (the flip). Null before.';
COMMENT ON COLUMN dao_proposals.vote_closes_at IS 'When the vote ends: opened_at + DAO_VOTE_MINUTES. Null before the flip.';
COMMENT ON COLUMN dao_proposals.decided_at     IS 'When the proposal finished: the close (accepted or rejected) or the expiry. Null before.';
COMMENT ON COLUMN dao_proposals.result_for     IS 'The votes for (whole anos) at the close. Null before it, and on an expired proposal.';
COMMENT ON COLUMN dao_proposals.result_against IS 'The votes against (whole anos) at the close. Null before it, and on an expired proposal.';
COMMENT ON COLUMN dao_proposals.created_at     IS 'When the row was inserted (the posting). Set by default, never changed.';
COMMENT ON COLUMN dao_proposals.updated_at     IS 'When the row last changed. Maintained by the dao_proposals_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS dao_votes (
  proposal_id BYTEA       NOT NULL CHECK (octet_length(proposal_id) = 32),
  anopod_id   BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  stage       TEXT        NOT NULL CHECK (stage IN ('pending', 'official')),
  vote        TEXT        NOT NULL CHECK (vote IN ('for', 'against')),
  weight      BIGINT      NOT NULL CHECK (weight >= 1),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (proposal_id, anopod_id, stage),
  CHECK (stage = 'official' OR vote = 'for')
);
CREATE INDEX IF NOT EXISTS dao_votes_anopod_id_created_at_idx ON dao_votes (anopod_id, created_at DESC);
CREATE OR REPLACE TRIGGER dao_votes_append_only
  BEFORE UPDATE OR DELETE ON dao_votes
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  dao_votes             IS 'One row per pod per stage of a DAO proposal (spec 15.3): a support while the proposal was pending, a vote for or against while it was open, each with the pod''s weight at the time. Append-only: one action per pod per stage, no undo. Every row is public.';
COMMENT ON COLUMN dao_votes.proposal_id IS 'The proposal (a dao_proposals row).';
COMMENT ON COLUMN dao_votes.anopod_id   IS 'The pod that supported or voted. One row per pod per stage: the primary key.';
COMMENT ON COLUMN dao_votes.stage       IS 'pending: a support, given while the proposal collected support. official: a vote, given while it was open. A support is not a vote; everyone votes fresh.';
COMMENT ON COLUMN dao_votes.vote        IS 'for or against. In the pending stage always for (the check): a support.';
COMMENT ON COLUMN dao_votes.weight      IS 'The pod''s DAO votes (whole anos) in the proposal''s snapshot at the time: the posting snapshot in the pending stage, the fresh one in the official stage. Kept here, so the archive stands once the snapshot rows are gone.';
COMMENT ON COLUMN dao_votes.created_at  IS 'When the row was inserted. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS dao_snapshot_weights (
  proposal_id BYTEA  NOT NULL CHECK (octet_length(proposal_id) = 32),
  anopod_id   BYTEA  NOT NULL CHECK (octet_length(anopod_id) = 32),
  weight      BIGINT NOT NULL CHECK (weight >= 1),
  PRIMARY KEY (proposal_id, anopod_id)
);

COMMENT ON TABLE  dao_snapshot_weights             IS 'The current snapshot of a DAO proposal (spec 15.6): one row per pod with DAO votes, as a validator answered them when the proposal was posted, replaced by a fresh read when it goes open, deleted when it finishes. The weight a support or a vote is recorded with. No trigger: the service replaces and deletes these rows.';
COMMENT ON COLUMN dao_snapshot_weights.proposal_id IS 'The proposal (a dao_proposals row).';
COMMENT ON COLUMN dao_snapshot_weights.anopod_id   IS 'A pod with DAO votes in the snapshot. Pods at 0 have no row.';
COMMENT ON COLUMN dao_snapshot_weights.weight      IS 'The pod''s DAO votes (whole anos): the millionths of dao_vote_stake summed over the pod''s anos accounts, floored.';


-- The case chat block (2026-11-11): chat_rooms.case_id and case_kind, the
-- attestor case a private room is about and which of the three kinds it
-- is, with the check that keeps the two together and off a room about a
-- listing; and recovery_cases.contact_phone, with contact_email made
-- nullable and the check that a case has at least one of the two. The
-- columns and the two named checks are also inline in the two CREATE
-- TABLEs above, for a fresh database; the comments of the three new
-- columns are here only, after the columns exist on a live one. No index:
-- nothing reads a room by its case. All idempotent: IF NOT EXISTS, a
-- drop-and-add of each named check under its one name, a DROP NOT NULL
-- that changes nothing on a nullable column.

ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS case_id BYTEA CHECK (octet_length(case_id) = 32);
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS case_kind TEXT CHECK (case_kind IN ('trade', 'dispute', 'recovery'));
ALTER TABLE chat_rooms DROP CONSTRAINT IF EXISTS chat_rooms_case_check;
ALTER TABLE chat_rooms ADD CONSTRAINT chat_rooms_case_check
  CHECK ((case_id IS NULL) = (case_kind IS NULL) AND (case_id IS NULL OR (type = 'private' AND listing_id IS NULL)));
ALTER TABLE recovery_cases ADD COLUMN IF NOT EXISTS contact_phone TEXT
  CHECK (char_length(contact_phone) BETWEEN 6 AND 32 AND contact_phone ~ '^[0-9 +()-]+$'
         AND char_length(regexp_replace(contact_phone, '[^0-9]', '', 'g')) >= 6);
ALTER TABLE recovery_cases ALTER COLUMN contact_email DROP NOT NULL;
ALTER TABLE recovery_cases DROP CONSTRAINT IF EXISTS recovery_cases_contact_check;
ALTER TABLE recovery_cases ADD CONSTRAINT recovery_cases_contact_check
  CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL);

COMMENT ON COLUMN chat_rooms.case_id           IS 'The attestor case the room is about, 32 raw bytes, or null: the case id of an assisted_trades, an escrow_disputes or a break_glass_cases row. Set on a private room made by /create-chat-room with a caseId (2026-11-11), by an appointed attestor while the case is open or in review: a case chat. Never set on a room about a listing (chat_rooms_case_check).';
COMMENT ON COLUMN chat_rooms.case_kind         IS 'Which table case_id names: trade (assisted_trades), dispute (escrow_disputes) or recovery (break_glass_cases). Set with case_id and null with it (chat_rooms_case_check).';
COMMENT ON COLUMN recovery_cases.contact_phone IS 'The phone of the contact email or phone (2026-11-11), where a moderator can reach the person: 6 to 32 characters, digits, spaces, +, - and round brackets, with at least 6 digits, kept as typed; null when the person gave an email alone. Plain text, like the email. A case has at least one of the two (recovery_cases_contact_check).';


-- ---------------------------------------------------------------------------
-- The added passkeys block (added 2026-11-18, spec section 19): the passkeys a
-- pod added after its first one. The main passkey stays on the anopods row,
-- and the pod's key blob key stays the one made from that passkey's PRF
-- output (wallet spec 7). An added passkey carries its own copies: the pod's
-- encryption key under its own KEK_prf, and the pod's key blob key under a
-- key from its own PRF output. So every passkey of a pod opens the same two
-- keys, and nothing stored before changes. /add-passkey inserts a row;
-- /unlock looks here when the credential id is on no anopods row; the finish
-- of a recovery (/recover-with-backup-code) deletes the pod's rows. No route
-- removes one row. Stand-alone: no foreign keys. No trigger: a row is never
-- updated.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS added_passkeys (
  passkey_id                   BYTEA       PRIMARY KEY CHECK (octet_length(passkey_id) = 32),
  anopod_id                    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  pass_key_credential_id       BYTEA       NOT NULL UNIQUE CHECK (octet_length(pass_key_credential_id) BETWEEN 16 AND 1023),
  pass_key_public_key          BYTEA       NOT NULL CHECK (octet_length(pass_key_public_key) <= 1024),
  anopod_encryption_key_blob_1 BYTEA       NOT NULL CHECK (octet_length(anopod_encryption_key_blob_1) BETWEEN 1 AND 1024),
  wrapped_key_blob_key         BYTEA       NOT NULL CHECK (octet_length(wrapped_key_blob_key) BETWEEN 1 AND 1024),
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS added_passkeys_pass_key_public_key_key ON added_passkeys (sha256(pass_key_public_key));
CREATE INDEX IF NOT EXISTS added_passkeys_anopod_id_created_at_idx ON added_passkeys (anopod_id, created_at);

COMMENT ON TABLE  added_passkeys                              IS 'One row per passkey a pod added after its first (spec section 19): the passkey, and its own copies of the pod''s encryption key and key blob key. Inserted by /add-passkey; deleted, all of the pod''s, by the finish of a recovery. Never updated. Stand-alone; no foreign keys.';
COMMENT ON COLUMN added_passkeys.passkey_id                   IS 'Random id, 32 raw bytes, minted by /add-passkey. The wallet keys the passkey''s name by it.';
COMMENT ON COLUMN added_passkeys.anopod_id                    IS 'The pod the passkey unlocks. Also the passkey''s user handle.';
COMMENT ON COLUMN added_passkeys.pass_key_credential_id       IS 'WebAuthn credential id of the added passkey, raw bytes. /unlock finds the row by it when no anopods row has it.';
COMMENT ON COLUMN added_passkeys.pass_key_public_key          IS 'The added passkey''s COSE public key, as the WebAuthn library returns it at registration.';
COMMENT ON COLUMN added_passkeys.anopod_encryption_key_blob_1 IS 'The pod''s encryption key wrapped under this passkey''s PRF-derived key (iv || ciphertext || tag, 60 bytes). The server cannot open it; /unlock hands it back as blob1.';
COMMENT ON COLUMN added_passkeys.wrapped_key_blob_key         IS 'The pod''s key blob key wrapped under a key from this passkey''s PRF output (iv || ciphertext || tag, 60 bytes; wallet spec 7). The server cannot open it; /unlock hands it back.';
COMMENT ON COLUMN added_passkeys.created_at                   IS 'When the row was inserted (the add). Set by default, never changed.';


-- The seen position block (2026-11-19, spec section 21):
-- chat_room_members.seen_position, the highest message position a member
-- has seen in the room, 0 until the member's wallet reports one. The
-- column is also inline in the CREATE TABLE above, for a fresh database.
-- No index: nothing looks a member up by it. Idempotent: IF NOT EXISTS.

ALTER TABLE chat_room_members ADD COLUMN IF NOT EXISTS seen_position BIGINT NOT NULL DEFAULT 0 CHECK (seen_position >= 0);

COMMENT ON COLUMN chat_room_members.seen_position IS 'The highest message position the member has seen in the room (spec section 21), 0 until the member''s wallet reports one. Raised by /mark-messages-seen, never lowered, never above the room''s newest row, which since spec section 31 can be an edit or a delete of a message. /list-chat-rooms hands it to every member of the room.';


-- The first key blob block (2026-11-20, spec section 22):
-- anos_accounts.first_key_blob, pair one's private halves alone, under the
-- pod's key blob key. Once an account has one, /list-anos-accounts hands
-- the wallet that blob and no longer key_blob, which holds pair two as
-- well. The wallet stores it with a new account (/create-anos-account)
-- and, for an account made before this block, at the pod's next login
-- (/store-first-key-blob). Written once and never changed; key_blob is
-- never changed either. The column is also inline in the CREATE TABLE
-- above, for a fresh database. No index: nothing looks an account up by
-- it. Idempotent: IF NOT EXISTS.

ALTER TABLE anos_accounts ADD COLUMN IF NOT EXISTS first_key_blob BYTEA CHECK (octet_length(first_key_blob) BETWEEN 1 AND 1024);

COMMENT ON COLUMN anos_accounts.first_key_blob IS 'Pair one''s private halves alone (key1 scalar || postQuantumKey1 seed) wrapped under the pod''s key blob key, 92 bytes (spec section 22). The server cannot open it. Once it is set, /list-anos-accounts hands it to the wallet as keyBlob in place of key_blob. Null until the wallet stored it, with the account (/create-anos-account) or later (/store-first-key-blob). Written once, never changed.';


-- The security alerts block (2026-11-21, spec section 25): four new tables.
-- alert_emails and alert_phones are where a pod's alerts go. alert_transfers
-- is what the validators have reported, one row per report with its own
-- facts, so that 25 like reports of one transfer make one alert and a report
-- with other facts still counts. alert_messages is one row
-- per message to one email or one phone, sent by the alert sender
-- (src/alerts/). The four notification kinds that come with them are in the
-- notifications check, above. Idempotent: IF NOT EXISTS and OR REPLACE.

CREATE TABLE IF NOT EXISTS alert_emails (
  email_id        BYTEA       PRIMARY KEY CHECK (octet_length(email_id) = 32),
  anopod_id       BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  email           TEXT        NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254 AND position('@' IN email) > 1),
  language        TEXT        NOT NULL CHECK (language IN ('en', 'th')),
  code            TEXT        CHECK (code ~ '^[0-9]{6}$'),
  code_expires_at TIMESTAMPTZ,
  code_tries      INTEGER     NOT NULL DEFAULT 0 CHECK (code_tries >= 0),
  verified_at     TIMESTAMPTZ,
  removes_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_emails_anopod_id_email_key ON alert_emails (anopod_id, lower(email));

CREATE OR REPLACE TRIGGER alert_emails_set_updated_at
  BEFORE UPDATE ON alert_emails
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  alert_emails                 IS 'The emails a pod''s security alerts go to (spec section 25), in plain text: the server has to read an address to send to it. A row belongs to the pod, not to an account, and nothing deletes it but its own removal.';
COMMENT ON COLUMN alert_emails.email_id        IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN alert_emails.anopod_id       IS 'The pod whose alerts go here.';
COMMENT ON COLUMN alert_emails.email           IS 'The address as typed, trimmed: 3 to 254 characters with an @ that is not first. One row per pod and address, compared in lower case.';
COMMENT ON COLUMN alert_emails.language        IS 'en or th: the language the wallet showed when the address was added. Every email to this address is written in it.';
COMMENT ON COLUMN alert_emails.code            IS 'The six-digit code sent to the address, until it is typed back or replaced. Null once the address is confirmed.';
COMMENT ON COLUMN alert_emails.code_expires_at IS 'Until when the code may be typed back: ten minutes after it was made.';
COMMENT ON COLUMN alert_emails.code_tries      IS 'How many wrong codes were typed against the current code; at five the code is used up.';
COMMENT ON COLUMN alert_emails.verified_at     IS 'When the code was typed back; null until then. Alerts go only to a confirmed address.';
COMMENT ON COLUMN alert_emails.removes_at      IS 'When the row is deleted: set by /remove-alert-email to a month ahead, cleared by /keep-alert-email. Until then the address gets every alert.';
COMMENT ON COLUMN alert_emails.created_at      IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN alert_emails.updated_at      IS 'When the row last changed. Maintained by the alert_emails_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS alert_phones (
  phone_id    BYTEA       PRIMARY KEY CHECK (octet_length(phone_id) = 32),
  anopod_id   BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  endpoint    TEXT        NOT NULL CHECK (char_length(endpoint) BETWEEN 20 AND 1024),
  p256dh      BYTEA       NOT NULL CHECK (octet_length(p256dh) = 65),
  auth        BYTEA       NOT NULL CHECK (octet_length(auth) = 16),
  label       TEXT        NOT NULL CHECK (label IN ('iphone', 'ipad', 'android', 'computer', 'other')),
  removes_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT alert_phones_anopod_id_endpoint_key UNIQUE (anopod_id, endpoint)
);
CREATE INDEX IF NOT EXISTS alert_phones_endpoint_idx ON alert_phones (endpoint);

CREATE OR REPLACE TRIGGER alert_phones_set_updated_at
  BEFORE UPDATE ON alert_phones
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  alert_phones            IS 'The phones a pod''s security alerts go to (spec section 25): one row per browser that allowed notifications, with what the browser handed the wallet. Two pods used on one phone hold a row each with the same endpoint.';
COMMENT ON COLUMN alert_phones.phone_id   IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN alert_phones.anopod_id  IS 'The pod whose alerts go here.';
COMMENT ON COLUMN alert_phones.endpoint   IS 'The delivery address the browser''s delivery service gave: an https URL on one of the known services. Whoever knows it can send to the phone, so no route answers it.';
COMMENT ON COLUMN alert_phones.p256dh     IS 'The browser''s public key for this subscription, 65 raw bytes: a message is locked to it.';
COMMENT ON COLUMN alert_phones.auth       IS 'The browser''s secret for this subscription, 16 raw bytes.';
COMMENT ON COLUMN alert_phones.label      IS 'What kind of device, as the wallet read it when the alerts were turned on: iphone, ipad, android, computer or other. Only for the list on the wallet''s page.';
COMMENT ON COLUMN alert_phones.removes_at IS 'When the row is deleted: set by /remove-alert-phone to a month ahead, cleared by /keep-alert-phone. Until then the phone gets every alert.';
COMMENT ON COLUMN alert_phones.created_at IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN alert_phones.updated_at IS 'When the row last changed. Maintained by the alert_phones_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS alert_transfers (
  report_id        BYTEA       PRIMARY KEY CHECK (octet_length(report_id) = 32),
  transaction_id   BYTEA       NOT NULL CHECK (octet_length(transaction_id) = 32),
  account_id       BYTEA       NOT NULL CHECK (octet_length(account_id) = 32),
  anopod_id        BYTEA       CHECK (octet_length(anopod_id) = 32),
  transaction_type TEXT        NOT NULL CHECK (transaction_type IN ('guardedAnosTransfer', 'vaultAnosTransfer', 'assistedAnosTransfer', 'breakGlassTransfer')),
  amount           TEXT        NOT NULL CHECK (amount ~ '^[1-9][0-9]{0,38}$'),
  writes_at        TIMESTAMPTZ,
  validator_id     INTEGER     NOT NULL CHECK (validator_id > 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alert_transfers_transaction_id_idx ON alert_transfers (transaction_id);
CREATE INDEX IF NOT EXISTS alert_transfers_validator_id_created_at_idx ON alert_transfers (validator_id, created_at);

CREATE OR REPLACE TRIGGER alert_transfers_append_only
  BEFORE UPDATE OR DELETE ON alert_transfers
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

COMMENT ON TABLE  alert_transfers                  IS 'The waiting transfers the validators have reported (spec section 25): one row per report with its own facts. Validators that report one transfer with the same facts make one row, written by the first of them; a report that names another account, amount, kind or moment for the same transfer is a row of its own, so that no validator can keep a true report from counting. Append-only.';
COMMENT ON COLUMN alert_transfers.report_id        IS 'The SHA-256 of the report''s facts in canonical form (the transfer''s id, the account, the kind, the amount, the moment), 32 raw bytes.';
COMMENT ON COLUMN alert_transfers.transaction_id   IS 'The transfer''s id on the validators, 32 raw bytes.';
COMMENT ON COLUMN alert_transfers.account_id       IS 'The sending account.';
COMMENT ON COLUMN alert_transfers.anopod_id        IS 'The pod that made the sending account, from anos_accounts; null when no pod made it, and then nobody is alerted.';
COMMENT ON COLUMN alert_transfers.transaction_type IS 'guardedAnosTransfer, vaultAnosTransfer, assistedAnosTransfer or breakGlassTransfer, as the validator reported it.';
COMMENT ON COLUMN alert_transfers.amount           IS 'Millionths of an anos, a decimal string, as the validator reported it.';
COMMENT ON COLUMN alert_transfers.writes_at        IS 'The moment the transfer may be written, as the validator reported it; null for a transfer that waits for two attestors alone.';
COMMENT ON COLUMN alert_transfers.validator_id     IS 'The validator whose report wrote the row. A validator may write 1,000 rows in 24 hours.';
COMMENT ON COLUMN alert_transfers.created_at       IS 'When the row was inserted. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS alert_messages (
  message_id   BYTEA       PRIMARY KEY CHECK (octet_length(message_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  kind         TEXT        NOT NULL CHECK (kind IN (
                 'emailCode', 'transferWaiting', 'recoveryMoveWaiting', 'recoveryCaseOpened',
                 'emailAdded', 'emailRemoving', 'emailKept',
                 'phoneAdded', 'phoneRemoving', 'phoneKept', 'phoneUnreachable', 'phoneOn')),
  email_id     BYTEA       CHECK (octet_length(email_id) = 32),
  phone_id     BYTEA       CHECK (octet_length(phone_id) = 32),
  details      JSONB       NOT NULL DEFAULT '{}'::jsonb,
  tries        INTEGER     NOT NULL DEFAULT 0 CHECK (tries >= 0),
  next_try_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at      TIMESTAMPTZ,
  gave_up_at   TIMESTAMPTZ,
  last_error   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT alert_messages_one_destination CHECK ((email_id IS NULL) <> (phone_id IS NULL))
);
CREATE INDEX IF NOT EXISTS alert_messages_due_idx ON alert_messages (next_try_at) WHERE sent_at IS NULL AND gave_up_at IS NULL;
CREATE INDEX IF NOT EXISTS alert_messages_anopod_id_created_at_idx ON alert_messages (anopod_id, created_at DESC);

CREATE OR REPLACE TRIGGER alert_messages_set_updated_at
  BEFORE UPDATE ON alert_messages
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  alert_messages             IS 'One row per message to one email or one phone (spec section 25), written inside the transaction of the event it reports and sent by the alert sender. Kept after it is sent. It holds no address: the address is read from alert_emails or alert_phones when the message is sent.';
COMMENT ON COLUMN alert_messages.message_id  IS 'Random id, 32 raw bytes. Also the key the email company is given so that one message is never sent twice.';
COMMENT ON COLUMN alert_messages.anopod_id   IS 'The pod the message is for.';
COMMENT ON COLUMN alert_messages.kind        IS 'What the message says: emailCode, transferWaiting, recoveryMoveWaiting, recoveryCaseOpened, emailAdded, emailRemoving, emailKept, phoneAdded, phoneRemoving, phoneKept, phoneUnreachable or phoneOn.';
COMMENT ON COLUMN alert_messages.email_id    IS 'The alert_emails row the message goes to; null when it goes to a phone.';
COMMENT ON COLUMN alert_messages.phone_id    IS 'The alert_phones row the message goes to; null when it goes to an email.';
COMMENT ON COLUMN alert_messages.details     IS 'What the kind carries: { accountId, accountType, amount, writesAt } for the two transfer kinds; { emailId } or { phoneId, label } for a change of the settings, naming the email or the phone that changed, with removesAt for the two removing kinds; { label } for a phone that is gone; {} otherwise.';
COMMENT ON COLUMN alert_messages.tries       IS 'How many times a send failed.';
COMMENT ON COLUMN alert_messages.next_try_at IS 'When the sender takes the row next: now at first, later after each failure.';
COMMENT ON COLUMN alert_messages.sent_at     IS 'When the email company or the phone''s delivery service took the message; null until then.';
COMMENT ON COLUMN alert_messages.gave_up_at  IS 'When the sender stopped trying: after three days of failures, or when the address or the phone is gone; null otherwise.';
COMMENT ON COLUMN alert_messages.last_error  IS 'The last failure, in a few words, with no address in it.';
COMMENT ON COLUMN alert_messages.created_at  IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN alert_messages.updated_at  IS 'When the row last changed. Maintained by the alert_messages_set_updated_at trigger.';


-- The room picture block (2026-11-22, spec section 27): one new table.
-- chat_room_pictures is the picture of a public chat room, set by the room's
-- creator and public like the room's name. Idempotent: IF NOT EXISTS and
-- OR REPLACE.

CREATE TABLE IF NOT EXISTS chat_room_pictures (
  chat_room_id BYTEA       PRIMARY KEY CHECK (octet_length(chat_room_id) = 32),
  content_type TEXT        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image        BYTEA       NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 100000),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER chat_room_pictures_set_updated_at
  BEFORE UPDATE ON chat_room_pictures
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  chat_room_pictures              IS 'The picture of a public chat room (spec section 27), at most one per room, set by the room''s creator with /set-chat-room-picture. In the clear and public, like the room''s name.';
COMMENT ON COLUMN chat_room_pictures.chat_room_id IS 'The room the picture belongs to.';
COMMENT ON COLUMN chat_room_pictures.content_type IS 'image/jpeg, image/png or image/webp. With the image scanner on (spec section 38) every picture is stored as image/jpeg.';
COMMENT ON COLUMN chat_room_pictures.image        IS 'The picture''s bytes: as uploaded, or with the image scanner on (spec section 38) the JPEG that the redraw server drew from them. At most 320 pixels wide and high and at most 100,000 bytes.';
COMMENT ON COLUMN chat_room_pictures.created_at   IS 'When the room got its first picture. Set by default, never changed.';
COMMENT ON COLUMN chat_room_pictures.updated_at   IS 'When the picture was last set: what the room lists hand out as pictureAt. Maintained by the chat_room_pictures_set_updated_at trigger.';


-- The stickers block (2026-11-23, spec section 28): three new tables.
-- sticker_sets is the sets of the wallet's stickers, which a person sends
-- in a chat or as a comment under a post of a site, each with its
-- place in the row of sets. stickers is one row per sticker: its set, its
-- number, its place in the set and its picture. sticker_tags is the words
-- that bring a sticker up while a person types. The stickers are the same
-- for everybody and public. scripts/stickers.js alone writes the three
-- tables; no route does. Idempotent: IF NOT EXISTS and OR REPLACE.

CREATE TABLE IF NOT EXISTS sticker_sets (
  set_name   TEXT        PRIMARY KEY CHECK (set_name ~ '^[a-z0-9-]{1,32}$'),
  place      INTEGER     NOT NULL CHECK (place >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER sticker_sets_set_updated_at
  BEFORE UPDATE ON sticker_sets
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  sticker_sets            IS 'The sets of the wallet''s stickers, which a person sends in a chat or as a comment under a post of a site, one row per set. Written by scripts/stickers.js, which adds a set and never moves or deletes one; read by /list-stickers.';
COMMENT ON COLUMN sticker_sets.set_name   IS 'The set''s name: small letters, digits and hyphens, at most 32 characters. It travels inside every message that carries one of the set''s stickers, so it is never changed.';
COMMENT ON COLUMN sticker_sets.place      IS 'The set''s place in the row of sets: the sets are handed out by this number, the smallest first, and by name where two hold the same number. A new set gets the highest number plus one.';
COMMENT ON COLUMN sticker_sets.created_at IS 'When the set was added. Set by default, never changed.';
COMMENT ON COLUMN sticker_sets.updated_at IS 'When the row last changed: when the set was last moved in the row. Maintained by the sticker_sets_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS stickers (
  set_name   TEXT        NOT NULL CHECK (set_name ~ '^[a-z0-9-]{1,32}$'),
  number     TEXT        NOT NULL CHECK (number ~ '^[0-9]{2}$' AND number <> '00'),
  place      INTEGER     NOT NULL CHECK (place >= 1),
  image      BYTEA       NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 150000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (set_name, number)
);

CREATE OR REPLACE TRIGGER stickers_set_updated_at
  BEFORE UPDATE ON stickers
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  stickers            IS 'One row per sticker (spec section 28), with its picture. In the clear and public: a sticker is the same for everybody. Written by scripts/stickers.js; read by /list-stickers, without the picture, and by /sticker-picture, which hands out the picture.';
COMMENT ON COLUMN stickers.set_name   IS 'The set the sticker belongs to: sticker_sets.set_name.';
COMMENT ON COLUMN stickers.number     IS 'The sticker''s number in its set, two digits, 01 to 99. A message that carries the sticker holds the set''s name and this number, so a number is never given to another picture.';
COMMENT ON COLUMN stickers.place      IS 'The sticker''s place in its set: the stickers of a set are handed out by this number, the smallest first. scripts/stickers.js sets it to the sticker''s line in the set''s file, at every run.';
COMMENT ON COLUMN stickers.image      IS 'The picture''s bytes, a WebP, still or moving: at most 150,000 bytes, and at most 370 pixels wide and 320 high by the script''s check. Never changed: a redrawn sticker gets a new number.';
COMMENT ON COLUMN stickers.created_at IS 'When the sticker was added. Set by default, never changed.';
COMMENT ON COLUMN stickers.updated_at IS 'When the row last changed: when the sticker last got another place in its set. Maintained by the stickers_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS sticker_tags (
  set_name   TEXT        NOT NULL CHECK (set_name ~ '^[a-z0-9-]{1,32}$'),
  number     TEXT        NOT NULL CHECK (number ~ '^[0-9]{2}$' AND number <> '00'),
  tag        TEXT        NOT NULL CHECK (char_length(tag) BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (set_name, number, tag)
);

COMMENT ON TABLE  sticker_tags            IS 'The tag words of the stickers (spec section 28), one row per sticker and word: the words that bring a sticker up while a person types. The wallet matches them on the phone; this server never searches them. Written by scripts/stickers.js, which adds and deletes rows to bring a sticker''s words in line with its set''s file; read by /list-stickers. A row is never updated.';
COMMENT ON COLUMN sticker_tags.set_name   IS 'The sticker''s set: stickers.set_name.';
COMMENT ON COLUMN sticker_tags.number     IS 'The sticker''s number: stickers.number.';
COMMENT ON COLUMN sticker_tags.tag        IS 'One tag: a word or several, in small letters, in any language, 1 to 100 characters. A sticker holds a tag once.';
COMMENT ON COLUMN sticker_tags.created_at IS 'When the row was inserted. Set by default, never changed.';


-- The chat change block (2026-11-24, spec section 29): one counter and five
-- numbers, so that /list-chat-rooms can hand a wallet only what is new of
-- its chat list, and /list-messages only the seen positions that rose.
-- chat_change_seq is the counter, a sequence. chat_rooms.message_seq takes
-- its next value when a message is written in the room, and since spec
-- section 31 when an edit or a delete of one is. chat_rooms.people_seq
-- takes it when a member joins or leaves, an invite to the room is made or
-- answered, the room's picture is set, the room's listing is closed, a
-- trade is recorded for the room or the room's help request is ended.
-- chat_room_invites.change_seq and chat_room_join_requests.change_seq take
-- it when the invite or the request is written, and
-- chat_room_members.seen_seq when that member's seen_position changes.
-- Triggers set all five, so the triggers also number the writes of a
-- server that still runs the code of before. Two statements of the server
-- name one of them in a write: /record-chat-trade gives people_seq its
-- next value itself, since chat_room_trades has no trigger (the chat trade
-- block further down says why), and so does /end-help-chat, since
-- help_requests has none (the help block at the end). The five columns are
-- also inline in the four CREATE TABLEs above, for a fresh database; their
-- comments are here only.
-- No index: message_seq changes with every message, and nothing looks a
-- row up by one of the numbers. On its first run the block numbers once
-- what is there: every open invite, every open join request and every
-- member row with a seen_position above 0. A room keeps 0 in both numbers
-- until its next change. Idempotent: IF NOT EXISTS, OR REPLACE, and three
-- UPDATEs that find nothing the second time.

CREATE SEQUENCE IF NOT EXISTS chat_change_seq;

ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS message_seq BIGINT NOT NULL DEFAULT 0 CHECK (message_seq >= 0);
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS people_seq BIGINT NOT NULL DEFAULT 0 CHECK (people_seq >= 0);
ALTER TABLE chat_room_invites ADD COLUMN IF NOT EXISTS change_seq BIGINT NOT NULL DEFAULT 0 CHECK (change_seq >= 0);
ALTER TABLE chat_room_join_requests ADD COLUMN IF NOT EXISTS change_seq BIGINT NOT NULL DEFAULT 0 CHECK (change_seq >= 0);
ALTER TABLE chat_room_members ADD COLUMN IF NOT EXISTS seen_seq BIGINT NOT NULL DEFAULT 0 CHECK (seen_seq >= 0);

UPDATE chat_room_invites SET change_seq = nextval('chat_change_seq') WHERE change_seq = 0;
UPDATE chat_room_join_requests SET change_seq = nextval('chat_change_seq') WHERE change_seq = 0;
UPDATE chat_room_members SET seen_seq = nextval('chat_change_seq') WHERE seen_position > 0 AND seen_seq = 0;

-- Gives a new invite or join request its number.
CREATE OR REPLACE FUNCTION set_change_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.change_seq := nextval('chat_change_seq');
  RETURN NEW;
END;
$$;

-- Gives a member row a new number when its seen_position changes.
CREATE OR REPLACE FUNCTION set_seen_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.seen_seq := nextval('chat_change_seq');
  RETURN NEW;
END;
$$;

-- Numbers the message_seq of the room a new message is in.
CREATE OR REPLACE FUNCTION set_room_message_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE chat_rooms SET message_seq = nextval('chat_change_seq') WHERE chat_room_id = NEW.chat_room_id;
  RETURN NULL;
END;
$$;

-- Numbers the people_seq of the room that a member row, an invite or a
-- room picture belongs to: the row's own chat_room_id, the old row's on a
-- DELETE.
CREATE OR REPLACE FUNCTION set_room_people_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE chat_rooms SET people_seq = nextval('chat_change_seq') WHERE chat_room_id = OLD.chat_room_id;
  ELSE
    UPDATE chat_rooms SET people_seq = nextval('chat_change_seq') WHERE chat_room_id = NEW.chat_room_id;
  END IF;
  RETURN NULL;
END;
$$;

-- Numbers the people_seq of every room about a listing, each room with a
-- number of its own.
CREATE OR REPLACE FUNCTION set_listing_rooms_people_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE chat_rooms SET people_seq = nextval('chat_change_seq') WHERE listing_id = NEW.listing_id;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER chat_room_invites_set_change_seq
  BEFORE INSERT ON chat_room_invites
  FOR EACH ROW
  EXECUTE FUNCTION set_change_seq();

CREATE OR REPLACE TRIGGER chat_room_join_requests_set_change_seq
  BEFORE INSERT ON chat_room_join_requests
  FOR EACH ROW
  EXECUTE FUNCTION set_change_seq();

CREATE OR REPLACE TRIGGER chat_room_members_set_seen_seq
  BEFORE UPDATE ON chat_room_members
  FOR EACH ROW
  WHEN (OLD.seen_position IS DISTINCT FROM NEW.seen_position)
  EXECUTE FUNCTION set_seen_seq();

CREATE OR REPLACE TRIGGER chat_room_messages_set_room_message_seq
  AFTER INSERT ON chat_room_messages
  FOR EACH ROW
  EXECUTE FUNCTION set_room_message_seq();

CREATE OR REPLACE TRIGGER chat_room_members_set_room_people_seq
  AFTER INSERT OR DELETE ON chat_room_members
  FOR EACH ROW
  EXECUTE FUNCTION set_room_people_seq();

CREATE OR REPLACE TRIGGER chat_room_invites_set_room_people_seq
  AFTER INSERT OR DELETE ON chat_room_invites
  FOR EACH ROW
  EXECUTE FUNCTION set_room_people_seq();

-- A picture's first row, and a row that really changed: the same picture
-- set again changes nothing and numbers nothing.
CREATE OR REPLACE TRIGGER chat_room_pictures_set_room_people_seq
  AFTER INSERT ON chat_room_pictures
  FOR EACH ROW
  EXECUTE FUNCTION set_room_people_seq();

CREATE OR REPLACE TRIGGER chat_room_pictures_set_room_people_seq_on_change
  AFTER UPDATE ON chat_room_pictures
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_room_people_seq();

CREATE OR REPLACE TRIGGER listings_set_listing_rooms_people_seq
  AFTER UPDATE ON listings
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION set_listing_rooms_people_seq();

COMMENT ON SEQUENCE chat_change_seq IS 'The one counter of the changes of the chat lists (spec section 29). Triggers take its next value into chat_rooms.message_seq and people_seq, chat_room_invites.change_seq, chat_room_join_requests.change_seq and chat_room_members.seen_seq, and /record-chat-trade and /end-help-chat each take it into chat_rooms.people_seq by a statement of their own. A number is taken when the row is written, a moment before its transaction is committed. No route reads the counter itself.';
COMMENT ON COLUMN chat_rooms.message_seq               IS 'The counter''s value (chat_change_seq) when a message, or since spec section 31 an edit or a delete of one, was last written in the room (spec section 29); 0 until the first such row after the column was added. Set by the chat_room_messages_set_room_message_seq trigger. /list-chat-rooms hands a room''s newest message to a wallet whose `since` is below it.';
COMMENT ON COLUMN chat_rooms.people_seq                IS 'The counter''s value (chat_change_seq) when the room last changed in another way than by a message: a member joined or left, an invite to it was made or answered, its picture was set, its listing was closed (spec section 29), a trade was recorded for it (chat_room_trades), or its help request was ended (help_requests); 0 until the first such change after the column was added. Set by triggers on chat_room_members, chat_room_invites, chat_room_pictures and listings, and by a statement of their own of /record-chat-trade and of /end-help-chat. /list-chat-rooms hands the room whole to a wallet whose `since` is below it.';
COMMENT ON COLUMN chat_room_invites.change_seq         IS 'The counter''s value (chat_change_seq) when the invite was written (spec section 29). Set by the chat_room_invites_set_change_seq trigger; an invite that was open when the column was added got its number then. /list-chat-rooms hands the invite to a wallet whose `since` is below it.';
COMMENT ON COLUMN chat_room_join_requests.change_seq   IS 'The counter''s value (chat_change_seq) when the request was written (spec section 29). Set by the chat_room_join_requests_set_change_seq trigger; a request that was open when the column was added got its number then. /list-chat-rooms hands the request to a wallet whose `since` is below it.';
COMMENT ON COLUMN chat_room_members.seen_seq           IS 'The counter''s value (chat_change_seq) when the member''s seen_position last changed (spec section 29); 0 while seen_position is 0. Set by the chat_room_members_set_seen_seq trigger; a row that held a seen_position when the column was added got its number then. /list-messages hands the member''s position to a wallet whose `seenSince` is below it.';

-- Joy, the wallet's AI (2026-11-24, spec section 30): two tables, added at
-- the end for a database that already has the rest. Nothing above changes.

CREATE TABLE IF NOT EXISTS joy_memories (
  anopod_id   BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  memory_blob BYTEA       NOT NULL CHECK (octet_length(memory_blob) <= 32768),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER joy_memories_set_updated_at
  BEFORE UPDATE ON joy_memories
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  joy_memories             IS 'One row per pod: the member''s memory file for Joy, as one blob the wallet made under the pod''s encryption key (spec section 30). This server cannot open it. Written whole by /set-joy-memory.';
COMMENT ON COLUMN joy_memories.anopod_id   IS 'The pod.';
COMMENT ON COLUMN joy_memories.memory_blob IS 'Ciphertext of the memory file, at most 32768 bytes. The file itself is text of at most 10240 bytes.';
COMMENT ON COLUMN joy_memories.created_at  IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN joy_memories.updated_at  IS 'When the row last changed. Maintained by the joy_memories_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS joy_usage (
  anopod_id          BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  day                DATE        NOT NULL,
  messages           INTEGER     NOT NULL DEFAULT 0 CHECK (messages >= 0),
  input_tokens       BIGINT      NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      BIGINT      NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens  BIGINT      NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens BIGINT      NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  searches           INTEGER     NOT NULL DEFAULT 0 CHECK (searches >= 0),
  pictures           INTEGER     NOT NULL DEFAULT 0 CHECK (pictures >= 0),
  uploads            INTEGER     NOT NULL DEFAULT 0 CHECK (uploads >= 0),
  PRIMARY KEY (anopod_id, day)
);

CREATE OR REPLACE TRIGGER joy_usage_set_updated_at
  BEFORE UPDATE ON joy_usage
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  joy_usage                    IS 'One row per pod and day (UTC): how many messages the pod sent Joy that day in her own chat, the tokens Anthropic counted for them (spec section 30), since spec section 32 the web searches Anthropic made for them, since spec section 33 the pictures OpenAI made for them and, since spec section 37, the pictures the pod sent Joy with them. Holds no text of a message and no picture. A record of what the pod used: no limit is read from it, and what a pod has left of its two limits by cost is in cost_limits.';
COMMENT ON COLUMN joy_usage.anopod_id          IS 'The pod.';
COMMENT ON COLUMN joy_usage.day                IS 'The day, in UTC.';
COMMENT ON COLUMN joy_usage.messages           IS 'The messages the pod sent Joy that day in her own chat. Counted when /ask-joy takes a message, before the company that answers is called, so a message that then fails is counted too. A message in the tool maker is counted in tool_maker_usage; a row of a day on which the code of before that table ran holds the tool maker''s messages and tokens too.';
COMMENT ON COLUMN joy_usage.input_tokens       IS 'Input tokens Anthropic billed at the full price (usage.input_tokens), summed.';
COMMENT ON COLUMN joy_usage.output_tokens      IS 'Output tokens (usage.output_tokens), the model''s thinking included, summed.';
COMMENT ON COLUMN joy_usage.cache_read_tokens  IS 'Input tokens read from Anthropic''s prompt cache (usage.cache_read_input_tokens), summed.';
COMMENT ON COLUMN joy_usage.cache_write_tokens IS 'Input tokens written to Anthropic''s prompt cache (usage.cache_creation_input_tokens), summed.';
COMMENT ON COLUMN joy_usage.created_at         IS 'When the row was inserted. Set by default, never changed.';
COMMENT ON COLUMN joy_usage.updated_at         IS 'When the row last changed. Maintained by the joy_usage_set_updated_at trigger.';


-- The message edit block (2026-11-24, spec section 31): a person edits and
-- deletes their own chat messages. An edit or a delete is a new row of
-- chat_room_messages, with a position of its own; no row is ever updated,
-- and none is deleted but with its whole room, a help chat that the timer
-- of the help chats deletes (the help block). chat_room_messages.kind says
-- what a row is, edit or delete,
-- and is null on a message. chat_room_messages.target_message_id is the
-- message an edit or a delete is about, and is null on a message. message
-- becomes nullable: an edit carries the new text's ciphertext and a delete
-- carries none. chat_room_messages_edit_delete_check holds the three kinds
-- of row: the two new columns are set together or not at all, and message
-- is null on a delete and nowhere else. The two columns, the nullable
-- message and the check are also inline in the CREATE TABLE above, for a
-- fresh database; the index and the comments of the two columns are here
-- only, after the columns exist on a live one. The index is on
-- target_message_id, for the rows that have one: /list-messages and
-- /list-chat-rooms look up the rows that name a message. No trigger and no
-- counter of its own: an edit or a delete is an insert, so
-- chat_room_messages_set_room_message_seq numbers its room as it does for
-- a message. All idempotent: IF NOT EXISTS, a DROP NOT NULL that changes
-- nothing on a nullable column, and a drop-and-add of the named check
-- under its one name.

ALTER TABLE chat_room_messages ADD COLUMN IF NOT EXISTS kind TEXT CHECK (kind IN ('edit', 'delete'));
ALTER TABLE chat_room_messages ADD COLUMN IF NOT EXISTS target_message_id BYTEA CHECK (octet_length(target_message_id) = 32);
ALTER TABLE chat_room_messages ALTER COLUMN message DROP NOT NULL;
ALTER TABLE chat_room_messages DROP CONSTRAINT IF EXISTS chat_room_messages_edit_delete_check;
ALTER TABLE chat_room_messages ADD CONSTRAINT chat_room_messages_edit_delete_check
  CHECK ((kind IS NULL) = (target_message_id IS NULL) AND (message IS NULL) = (kind IS NOT DISTINCT FROM 'delete'));
CREATE INDEX IF NOT EXISTS chat_room_messages_target_message_id_idx ON chat_room_messages (target_message_id) WHERE target_message_id IS NOT NULL;

COMMENT ON COLUMN chat_room_messages.kind              IS 'What the row is (spec section 31): null on a message, edit on a row that gives a message a new text, delete on a row that takes a message away. Set at the insert, by /edit-message and /delete-message, and never changed.';
COMMENT ON COLUMN chat_room_messages.target_message_id IS 'The message an edit or a delete is about (spec section 31): the message_id of a message of the same room, 32 raw bytes. Null on a message. Once a later row of the room names a message, /list-messages hands the earlier rows about it out without their ciphertext.';


-- The Joy search block (2026-11-24, spec section 32): Joy looks things up
-- on the web. joy_usage.searches counts the web searches that Anthropic
-- made for a pod's messages of a day. The column is also inline in the
-- CREATE TABLE above, for a fresh database, as the table's last column
-- until the Joy picture block; its comment is here only, after the
-- column exists on a live one. A row that was written before the column
-- holds 0. No index: the column is written with its own row, which a
-- statement names by its key. The code of before this block names
-- its columns in both of its statements on joy_usage, so it runs on a
-- database that has the block. Idempotent: IF NOT EXISTS.

ALTER TABLE joy_usage ADD COLUMN IF NOT EXISTS searches INTEGER NOT NULL DEFAULT 0 CHECK (searches >= 0);

COMMENT ON COLUMN joy_usage.searches IS 'The web searches Anthropic made for the messages the pod sent Joy that day (usage.server_tool_use.web_search_requests), summed (spec section 32); 0 on a day without one.';


-- The Joy picture block (2026-11-25, spec section 33): Joy has pictures
-- made. joy_usage.pictures counts the pictures that OpenAI made for a
-- pod's messages of a day. The column is also inline in the CREATE TABLE
-- above, after searches, for a fresh database, as the table's last
-- column until the Joy upload block; its comment is here only, after the
-- column exists on a live one. A row that was written before the column
-- holds 0. No index: the column is written with its own row, which a
-- statement names by its key. The code of before this block names
-- its columns in both of its statements on joy_usage, so it runs on a
-- database that has the block. Idempotent: IF NOT EXISTS.

ALTER TABLE joy_usage ADD COLUMN IF NOT EXISTS pictures INTEGER NOT NULL DEFAULT 0 CHECK (pictures >= 0);

COMMENT ON COLUMN joy_usage.pictures IS 'The pictures OpenAI made for the messages the pod sent Joy that day (spec section 33); 0 on a day without one. A picture that OpenAI refused, or that failed, is not counted.';


-- The notification number block (2026-11-25, spec section 34): every
-- notification gets a running number, so that /list-notifications can hand
-- a wallet only the notifications that are new, and
-- /mark-notifications-read can mark everything up to a number.
-- notification_seq is the counter, a sequence of its own. notifications.seq
-- takes its next value by the column's default when a row is written:
-- notify() names its columns, so no statement of the server sets seq, no
-- trigger is needed, and the rows of a server that still runs the code of
-- before are numbered too. The column is in this block only, and not
-- inline in the CREATE TABLE above: its default names the sequence, which
-- is made here. On a fresh database the block adds the column to the empty
-- table, so a fresh database and a live one hold the same columns in the
-- same order. On its first run on a live database the block numbers once
-- the rows that are there, oldest first: in the order of created_at, and
-- the rows of one moment by notification_number from the highest down.
-- For those rows the order of seq from the highest down is then the order
-- /list-notifications had before, created_at DESC and then
-- notification_number. The numbering is one statement: the rows in their
-- order, each with the counter's next value, kept in a materialized WITH so
-- that every number is taken exactly once. Then the column gets its default
-- and NOT NULL. One index, on (anopod_id, seq): a pod's rows in the order
-- of their numbers. Idempotent: IF NOT EXISTS, an UPDATE that finds no row
-- without a number the second time, and a SET DEFAULT and a SET NOT NULL
-- that change nothing on a column that has them.

CREATE SEQUENCE IF NOT EXISTS notification_seq;

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS seq BIGINT;

WITH numbered AS MATERIALIZED (
  SELECT oldest_first.notification_number, nextval('notification_seq') AS seq
  FROM (SELECT notification_number FROM notifications WHERE seq IS NULL
        ORDER BY created_at, notification_number DESC) AS oldest_first
)
UPDATE notifications SET seq = numbered.seq
FROM numbered
WHERE notifications.notification_number = numbered.notification_number;

ALTER TABLE notifications ALTER COLUMN seq SET DEFAULT nextval('notification_seq');
ALTER TABLE notifications ALTER COLUMN seq SET NOT NULL;

CREATE INDEX IF NOT EXISTS notifications_anopod_id_seq_idx ON notifications (anopod_id, seq);

COMMENT ON SEQUENCE notification_seq IS 'The counter of the notifications (spec section 34). notifications.seq takes its next value, by the column''s default, when a notification is written. A number is taken when the row is written, a moment before its transaction is committed. No route reads the counter itself.';
COMMENT ON COLUMN notifications.seq IS 'The notification''s running number (spec section 34): the next value of the counter notification_seq, taken by the column''s default when the row is written. A row that was there when the column was added got its number then, the oldest first. /list-notifications hands the rows out in the order of this number, the highest first, and hands a wallet the rows above the `since` it sends; /mark-notifications-read with `upTo` marks the unread rows up to a number.';


-- The Joy files block (2026-11-25, spec section 35): one new table.
-- joy_files holds the files that Joy reads with her tool read_file: how
-- the wallet works and what the anoSphere is. One row for each file, its
-- name and its whole text. The files are the same for every member and
-- hold nothing secret: Joy tells a member what stands in them.
-- scripts/joy-files.js alone writes the table; no route does, and no
-- route hands it out. The server reads one row by its name each time Joy
-- calls the tool, and keeps no copy. The code of before this block does
-- not know the table, so it runs on a database that has the block.
-- Idempotent: IF NOT EXISTS and OR REPLACE.

CREATE TABLE IF NOT EXISTS joy_files (
  file_name  TEXT        PRIMARY KEY CHECK (file_name ~ '^[a-z0-9-]{1,32}$'),
  content    TEXT        NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 300000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER joy_files_set_updated_at
  BEFORE UPDATE ON joy_files
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  joy_files            IS 'The files that Joy reads with her tool read_file (spec section 35), one row for each file. In the clear, and the same for every member. Written by scripts/joy-files.js, which adds a file and replaces a file''s text and never takes a row out; read by the server, one row by its name, each time Joy calls the tool. No route reads or writes the table.';
COMMENT ON COLUMN joy_files.file_name  IS 'The file''s name, which is the name that Joy calls the tool with: wallet, anosphere or anotools. Small letters, digits and hyphens, at most 32 characters. Which names there are is a list of the code (src/joy/joy.files.js).';
COMMENT ON COLUMN joy_files.content    IS 'The whole file, as text: 1 to 300,000 bytes of UTF-8. It goes to the model as it stands here, whole.';
COMMENT ON COLUMN joy_files.created_at IS 'When the file was first written. Set by default, never changed.';
COMMENT ON COLUMN joy_files.updated_at IS 'When the file''s text last changed. Maintained by the joy_files_set_updated_at trigger. A write of the same text changes nothing.';


-- The Joy upload block (2026-11-26, spec section 37): a member sends Joy
-- one picture with a message. joy_usage.uploads counts the pictures that
-- a pod sent Joy on a day. The column is also inline in the CREATE TABLE
-- above, as the table's last column, after pictures, for a fresh
-- database; its comment is here only, after the column exists on a live
-- one. A row that was written before the column holds 0. No index: the
-- column is raised by a statement of its own that names the row by
-- its key. No picture is stored: the column is a number. The code of
-- before this block names its columns in both of its statements on
-- joy_usage, so it runs on a database that has the block. The code of
-- this block raises the column for a message that carries a picture, so
-- the block goes onto a database before that code runs. Idempotent: IF
-- NOT EXISTS.

ALTER TABLE joy_usage ADD COLUMN IF NOT EXISTS uploads INTEGER NOT NULL DEFAULT 0 CHECK (uploads >= 0);

COMMENT ON COLUMN joy_usage.uploads IS 'The pictures the pod sent Joy that day, one with a message (spec section 37); 0 on a day without one. Counted when /ask-joy takes a message with a picture, before the company that answers is called, so a picture whose answer then fails is counted too, and so is the same picture sent again.';


-- ---------------------------------------------------------------------------
-- The business pods block (spec section 39): one new table, and one check
-- of anopods widened.
--
-- A business pod is an anoPod of its own: an anopods row like any other,
-- with its own passkey, username, keys and anos accounts, and one row here.
-- The row here is what makes a pod a business pod: the masterpod asks
-- whether one is there whenever it finds an anoPod by its id, its username
-- or its passkey (the three finders of src/anopods/anopods.queries.js).
-- Both rows are written in one transaction by /create-anopod with a
-- `business` in its payload, so a business pod never stands without its
-- row here. The business's name is the pod's anopods.first_name, and its
-- last_name is empty, so every list that prints a pod's two names prints
-- the business's name.
--
-- No seed vouches for a business pod. It asks the moderators
-- (/request-business-vouch), and the request names the personal anoPod of
-- the person behind the business. The request is kept on the pod's own row:
-- person_anopod_id and requested_at. Two different moderators approve
-- (/approve-business-pod): the first writes first_approved_by and
-- first_approved_at, the second writes second_approved_by and vouched_at
-- and sets anopods.vouched, the flag that every gate of this server reads.
-- That flag is all a business pod shares with the seeds' vouching: it has
-- no row in vouches, a seed's approval of it is refused, and it can send
-- no vouch request, so it never becomes a seed. One moderator can decline
-- (/decline-business-pod): the request and its first approval are taken off
-- the row, declined_by and declined_at keep the last decline, and the pod
-- can ask again. From vouched_at the pod is "pending anoCheck", and three
-- months later it is "anoChecked": nothing is stored for that and nothing
-- runs on that day, the answer is worked out from vouched_at each time.
-- (Since spec section 41 a report about the business that a moderator
-- upheld starts the three months again: they then run from
-- ano_check_from, a column of the business sites block.)
--
-- The check on anopods.last_name is widened from 1 to 100 characters to 0
-- to 100, for a business pod's empty last name; the CREATE TABLE above
-- carries the same check for a fresh database. Idempotent: a drop-and-add
-- of the check under its one name, as the challenges check above. The code
-- of before this block names its columns and writes a last name of at least
-- one character, so it runs on a database that has the block. The code of
-- this block asks business_pods whenever it finds an anoPod (a login, every
-- signed request), so the block goes onto a database before that code runs.
--
-- Stand-alone: no foreign keys. One partial index, for the moderators'
-- list of open requests. Idempotent: IF NOT EXISTS and OR REPLACE.
-- ---------------------------------------------------------------------------

ALTER TABLE anopods DROP CONSTRAINT IF EXISTS anopods_last_name_check;
ALTER TABLE anopods ADD CONSTRAINT anopods_last_name_check
  CHECK (char_length(last_name) BETWEEN 0 AND 100);

CREATE TABLE IF NOT EXISTS business_pods (
  anopod_id           BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  kind                TEXT        NOT NULL CHECK (kind IN ('solo', 'registered')),
  country             TEXT        NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  registration_number TEXT        CHECK (char_length(registration_number) BETWEEN 1 AND 100),
  person_anopod_id    BYTEA       CHECK (octet_length(person_anopod_id) = 32),
  requested_at        TIMESTAMPTZ,
  first_approved_by   BYTEA       CHECK (octet_length(first_approved_by) = 32),
  first_approved_at   TIMESTAMPTZ,
  second_approved_by  BYTEA       CHECK (octet_length(second_approved_by) = 32),
  vouched_at          TIMESTAMPTZ,
  declined_by         BYTEA       CHECK (octet_length(declined_by) = 32),
  declined_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_until          TIMESTAMPTZ,
  ano_check_from      TIMESTAMPTZ,
  CONSTRAINT business_pods_registration_check
    CHECK ((kind = 'registered') = (registration_number IS NOT NULL)),
  CONSTRAINT business_pods_request_check
    CHECK ((person_anopod_id IS NULL) = (requested_at IS NULL) AND person_anopod_id <> anopod_id),
  CONSTRAINT business_pods_first_approval_check
    CHECK ((first_approved_by IS NULL) = (first_approved_at IS NULL) AND (first_approved_by IS NULL OR requested_at IS NOT NULL)),
  CONSTRAINT business_pods_second_approval_check
    CHECK ((second_approved_by IS NULL) = (vouched_at IS NULL) AND (second_approved_by IS NULL OR first_approved_by IS NOT NULL)
           AND second_approved_by <> first_approved_by),
  CONSTRAINT business_pods_decline_check
    CHECK ((declined_by IS NULL) = (declined_at IS NULL))
);
CREATE INDEX IF NOT EXISTS business_pods_open_requests_idx
  ON business_pods (requested_at) WHERE requested_at IS NOT NULL AND vouched_at IS NULL;

CREATE OR REPLACE TRIGGER business_pods_set_updated_at
  BEFORE UPDATE ON business_pods
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  business_pods                     IS 'One row per business pod (spec section 39), written with the pod''s anopods row by /create-anopod. Having a row here is what makes an anoPod a business pod. It holds the business''s facts, which never change, where the pod''s vouching by the moderators stands, since spec section 40 until when its license is paid, and since spec section 41 from when its three months run after a report about it was upheld. The business''s name is the pod''s anopods.first_name. Stand-alone; no foreign keys.';
COMMENT ON COLUMN business_pods.anopod_id           IS 'The business pod: the id of its anopods row.';
COMMENT ON COLUMN business_pods.kind                IS 'solo for a person who runs a business as themselves, registered for a business that is registered with a government. Given at /create-anopod, never changed.';
COMMENT ON COLUMN business_pods.country             IS 'The business''s country as the person picked it: two capital letters (ISO 3166-1 alpha-2). The server keeps no list of countries. Never changed.';
COMMENT ON COLUMN business_pods.registration_number IS 'The registration number of a registered business as the person typed it, 1 to 100 characters; null for a solo business (business_pods_registration_check). Plain text, read by the moderators. Never changed.';
COMMENT ON COLUMN business_pods.person_anopod_id    IS 'The personal anoPod of the person behind the business: the one that the open request names and, once the pod is vouched, the one that the approved request named. That id is a part of the pod''s public ledger id (wallet docs/public-ledger-id.md). Null while no request is open and the pod is not vouched: before the first request, and after a decline.';
COMMENT ON COLUMN business_pods.requested_at        IS 'When the open request was made by /request-business-vouch, and, once the pod is vouched, when the approved request was made. Null with person_anopod_id (business_pods_request_check).';
COMMENT ON COLUMN business_pods.first_approved_by   IS 'The moderator pod that gave the request its first approval; null until then, and again after a decline.';
COMMENT ON COLUMN business_pods.first_approved_at   IS 'When the first approval was given.';
COMMENT ON COLUMN business_pods.second_approved_by  IS 'The moderator pod that gave the second approval, never the one that gave the first (business_pods_second_approval_check); null until the pod is vouched.';
COMMENT ON COLUMN business_pods.vouched_at          IS 'When the second approval was given, which is when anopods.vouched was set for the pod. From this moment the pod is "pending anoCheck", and three months later "anoChecked"; both are worked out each time they are asked, from this column or, once a report about the business was upheld (spec section 41), from ano_check_from.';
COMMENT ON COLUMN business_pods.declined_by         IS 'The moderator pod that last declined a request of this pod; null when none was ever declined. Kept when the pod asks again.';
COMMENT ON COLUMN business_pods.declined_at         IS 'When that decline was made.';
COMMENT ON COLUMN business_pods.created_at          IS 'When the row was inserted, with the pod. Set by default, never changed.';
COMMENT ON COLUMN business_pods.updated_at          IS 'When the row last changed. Maintained by the business_pods_set_updated_at trigger.';

-- ---------------------------------------------------------------------------
-- The business license block (spec section 40): the record of prices, and
-- one column of business_pods.
--
-- A business pod is active while its license is paid. It pays into the fund
-- with a payment of the validators' type paymentToFund whose paymentFor is
-- businessLicense. The payment carries an amount and no months: what it
-- buys is worked out by this server (src/license/license-count.js), from
-- the record of prices below. A payment buys whole calendar months at the
-- price of its own day, and a pod is paid at most twelve months ahead.
--
-- license_prices is that record: what one month costs, from which day on.
-- A price is not changed once its first day has come, because payments
-- were counted by it. No route writes the table: scripts/license-price.js
-- writes a price, or takes one out, while its first day is still ahead.
-- The first price is written here, by this file, when the table holds no
-- row: 1 anos for one month. So a database that has this file takes
-- license payments at once, and a record that the script has added to is
-- left as it is. A table emptied by hand is filled again by the next run
-- of this file: an empty record is no way to hold payments off.
--
-- business_pods.paid_until is the one date it all comes down to: the pod
-- is active while it is ahead. Nothing runs when it passes; it is held
-- against the clock each time it is read. It is written by
-- /check-business-license, which reads the pod's payments from a validator
-- and counts them anew each time, and it only moves on: a count that finds
-- an earlier date has read less of the chain and leaves the row as it is.
--
-- The code of before this block names its columns and does not read the
-- new one, so it runs on a database that has the block. The code of this
-- block reads paid_until whenever it reads a business pod's row, a
-- business pod's /check-anopod-status among them, so the block goes onto a
-- database before that code runs. Idempotent: IF NOT EXISTS, and the first
-- price is written into an empty table alone.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS license_prices (
  starts_at  TIMESTAMPTZ PRIMARY KEY,
  price      BIGINT      NOT NULL CHECK (price > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO license_prices (starts_at, price)
SELECT TIMESTAMPTZ '2026-11-29 00:00:00+00', 1000000
WHERE NOT EXISTS (SELECT 1 FROM license_prices);

COMMENT ON TABLE  license_prices            IS 'The record of prices of the business license (spec section 40): one row per price, what one month costs from which day on. A payment is counted at the price in force at its own date: the row with the latest starts_at that is not after it. The first row is written by this file into an empty table; later rows by scripts/license-price.js, each with a first day that was still ahead when it was written. No route writes it. Stand-alone; no foreign keys.';
COMMENT ON COLUMN license_prices.starts_at  IS 'The first moment of the price: it is in force from here until the next row''s starts_at. The script takes a day, and the price holds from 00:00 UTC of it.';
COMMENT ON COLUMN license_prices.price      IS 'What one month of the license costs from starts_at on, in millionths of an anos: 1000000 is 1 anos. Above zero.';
COMMENT ON COLUMN license_prices.created_at IS 'When the row was written. Set by default.';

ALTER TABLE business_pods ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ;

COMMENT ON COLUMN business_pods.paid_until IS 'The date the pod''s license is paid until (spec section 40); null for a pod that has bought nothing. The pod is active while it is ahead: nothing is stored for that and nothing runs when it passes. Written by /check-business-license from a count of the pod''s license payments on the chain, and only ever to a later date. It can be worked out again at any time from the chain and license_prices alone: set to NULL by hand, the next count writes it anew.';

-- ---------------------------------------------------------------------------
-- The business sites block (spec section 41): five new tables, one counter,
-- one column of business_pods, and the notifications check widened.
--
-- A business pod has a site: a page of its own that every anoPod with a
-- finished setup can read and follow. Nothing makes a site. A business pod
-- has one from its first paid license on, which is the moment its
-- business_pods.paid_until is set, and it keeps it when the license runs
-- out. The site shows what the pod's two rows hold (the business's name,
-- its picture, its kind and its country, and whether it is "pending
-- anoCheck" or "anoChecked") and three things of its own: a few lines about
-- the business, its posts, and how many follow it.
--
-- sites holds the few lines. A row is written the first time the owner
-- saves them; a business pod without a row has a site all the same, with
-- no lines.
--
-- site_posts is one row for each post: its text, in the clear, and the
-- counter's number, which is the order the posts were written in, over all
-- sites. A post is never taken out of the table. The owner's delete and a
-- moderator's take-down both write removed_at and removed_by, and from
-- then on no route hands the post or its pictures out, with one
-- exception: the owner's own list still shows a post that a moderator took
-- down, marked, without its pictures. removed_by tells the two apart: the
-- site's own pod, or a moderator's.
--
-- site_post_pictures is the pictures of a post, at most four, in the
-- clear. With the image scanner on (spec section 38) each is the JPEG that
-- the redraw server drew from the upload and the AI server passed. A
-- picture is handed out by its address alone, with nothing signed, as a
-- sticker's is: GET /site-post-picture/<post id>/<number>. The owner's
-- delete of a post deletes its pictures' rows; a moderator's take-down
-- leaves them in the table, where no route reads them.
--
-- site_follows is who follows which site. A follow is one tap and asks
-- nobody: a business site is public. (Since spec section 42 a row also
-- says where the follow begins for the follower's anoBox: from_seq, a
-- column of the anoBox block.)
--
-- business_reports is the reports that people send about a business from
-- its site. A report is open until one moderator closes it, as upheld or
-- as dismissed. One person has one open report about one business at a
-- time (the partial unique index). An upheld report starts the business's
-- three months again: it writes business_pods.ano_check_from, the moment
-- the three months of "pending anoCheck" run from. While that column is
-- null they run from vouched_at, the second approval.
--
-- The notifications check is widened by four kinds, in the one drop-and-add
-- above and in the CREATE TABLE: businessReportUpheld and
-- businessReportDismissed tell the person who sent a report how it was
-- closed; sitePostTakenDown and anoCheckRestarted tell a business that a
-- moderator took one of its posts down, and that its three months have
-- started again.
--
-- Since spec section 43 the tables sites, site_posts, site_post_pictures
-- and site_follows also hold the few lines, the posts, the pictures and
-- the follows of the personal sites (the personal sites block, further
-- down in this file). A site's id there is then a personal anoPod's.
--
-- The code of before this block names its columns and reads none of the
-- new tables, so it runs on a database that has the block. The code of
-- this block reads ano_check_from whenever it reads a business pod's row,
-- a business pod's /check-anopod-status among them, so the block goes
-- onto a database before that code runs. Stand-alone: no foreign keys.
-- Idempotent: IF NOT EXISTS and OR REPLACE.
-- ---------------------------------------------------------------------------

ALTER TABLE business_pods ADD COLUMN IF NOT EXISTS ano_check_from TIMESTAMPTZ;

COMMENT ON COLUMN business_pods.ano_check_from IS 'The moment the three months of "pending anoCheck" run from, when a report about the business was upheld (spec section 41): the moment the newest such report was closed. Null for a business that no upheld report names; its three months run from vouched_at. Written by /close-business-report.';

CREATE TABLE IF NOT EXISTS sites (
  anopod_id  BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  about      TEXT        NOT NULL CHECK (char_length(about) BETWEEN 0 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER sites_set_updated_at
  BEFORE UPDATE ON sites
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  sites            IS 'The few lines a business writes about itself on its site (spec section 41), one row per site that has some. A row is written by the owner''s first /set-site-about; a business pod without a row has a site all the same. In the clear and public. Since spec section 43 also the few lines of a personal site, written by the same route and in the clear too; whether a personal anoPod has a site is said by personal_sites, not by a row here. Stand-alone; no foreign keys.';
COMMENT ON COLUMN sites.anopod_id  IS 'The site: the id of the pod it belongs to, a business pod or, since spec section 43, a personal anoPod. A pod has one site.';
COMMENT ON COLUMN sites.about      IS 'The few lines, as the owner typed them: 0 to 1000 characters, plain text.';
COMMENT ON COLUMN sites.created_at IS 'When the lines were first saved. Set by default, never changed.';
COMMENT ON COLUMN sites.updated_at IS 'When the lines last changed. Maintained by the sites_set_updated_at trigger.';

CREATE SEQUENCE IF NOT EXISTS site_post_seq;

COMMENT ON SEQUENCE site_post_seq IS 'The counter of the posts of all sites (spec section 41). site_posts.seq takes its next value, by the column''s default, when a post is written. A number is taken when the row is written, a moment before its transaction is committed. No route reads the counter itself.';

CREATE TABLE IF NOT EXISTS site_posts (
  post_id    BYTEA       PRIMARY KEY CHECK (octet_length(post_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  seq        BIGINT      NOT NULL UNIQUE DEFAULT nextval('site_post_seq'),
  body       TEXT        NOT NULL CHECK (char_length(body) BETWEEN 0 AND 5000),
  edited_at  TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  removed_by BYTEA       CHECK (octet_length(removed_by) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT site_posts_removed_check
    CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX IF NOT EXISTS site_posts_site_seq_idx ON site_posts (anopod_id, seq DESC);

CREATE OR REPLACE TRIGGER site_posts_set_updated_at
  BEFORE UPDATE ON site_posts
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  site_posts            IS 'One row per post of a site (spec section 41), with its text in the clear. Written by /create-site-post. A row is never deleted: the owner''s /delete-site-post and a moderator''s /take-down-site-post write removed_at and removed_by, and no route hands a removed post or its pictures out, but for the owner''s own list, which still shows a post that a moderator took down, without its pictures. Since spec section 43 a post of a personal site is a row here too, with an empty body: its text is ciphertext in site_post_texts, and it is handed to the site''s owner and followers alone. Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_posts.post_id    IS 'Random id, 32 raw bytes. It is part of the address of each of the post''s pictures.';
COMMENT ON COLUMN site_posts.anopod_id  IS 'The site the post is on: the id of its business pod, or, since spec section 43, of the personal anoPod whose personal site it is.';
COMMENT ON COLUMN site_posts.seq        IS 'The post''s running number: the next value of the counter site_post_seq, taken by the column''s default when the row is written. A post that is written later takes a higher number, over all sites. Within one site that is also the order in which the posts are committed (the business pod''s row lock, spec 41.5, and for a personal site the lock of its row of personal_sites, spec section 43); over two sites a post with a lower number can be committed after one with a higher number. A site''s posts are handed out in the order of this number, the highest first. Since spec section 42 the number is also where a follow begins (site_follows.from_seq) and what a pod''s mark is held against (anobox_marks.seen_seq).';
COMMENT ON COLUMN site_posts.body       IS 'The post''s text as the owner typed it, 0 to 5000 characters, plain text. Empty for a post of pictures alone. /edit-site-post replaces it. Always empty for a post of a personal site (spec section 43), whose text is in site_post_texts.';
COMMENT ON COLUMN site_posts.edited_at  IS 'When the text was last changed by /edit-site-post; null for a post that was never changed.';
COMMENT ON COLUMN site_posts.removed_at IS 'When the post was removed; null while it stands. Set with removed_by (site_posts_removed_check).';
COMMENT ON COLUMN site_posts.removed_by IS 'The pod that removed the post: the site''s own pod when the owner deleted it, a moderator''s pod when a moderator took it down. The owner is still shown a post that a moderator took down, marked so.';
COMMENT ON COLUMN site_posts.created_at IS 'When the post was written. Set by default, never changed.';
COMMENT ON COLUMN site_posts.updated_at IS 'When the row last changed. Maintained by the site_posts_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS site_post_pictures (
  post_id      BYTEA       NOT NULL CHECK (octet_length(post_id) = 32),
  number       SMALLINT    NOT NULL CHECK (number BETWEEN 1 AND 4),
  content_type TEXT        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image        BYTEA       NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 600000),
  width        INTEGER     NOT NULL CHECK (width BETWEEN 1 AND 720),
  height       INTEGER     NOT NULL CHECK (height BETWEEN 1 AND 720),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, number)
);

COMMENT ON TABLE  site_post_pictures              IS 'The pictures of a site''s posts (spec section 41), at most four for a post. In the clear and public, like the post. Written with the post by /create-site-post and never changed; handed out by GET /site-post-picture/<post id>/<number>, to anybody who has that address, while the post stands. Deleted when the owner deletes the post (/delete-site-post); kept, and read by no route, when a moderator took the post down. Since spec section 43 the pictures of a personal site''s post are rows here too, and those are not in the clear: image holds the picture encrypted to the site''s key, and the same address hands those bytes out. Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_post_pictures.post_id      IS 'The post the picture belongs to: site_posts.post_id.';
COMMENT ON COLUMN site_post_pictures.number       IS 'The picture''s place in its post, 1 to 4.';
COMMENT ON COLUMN site_post_pictures.content_type IS 'image/jpeg, image/png or image/webp. With the image scanner on (spec section 38) every picture is stored as image/jpeg. For a picture of a personal site''s post (spec section 43) it is the type of the picture inside the encrypted bytes, and it is not handed out with them.';
COMMENT ON COLUMN site_post_pictures.image        IS 'The picture''s bytes: as uploaded, or with the image scanner on (spec section 38) the JPEG that the redraw server drew from them. At most 720 pixels wide and high and at most 600,000 bytes. For a picture of a personal site''s post (spec section 43): those same bytes encrypted to the site''s key by this server, right after the picture check, as e.public (32) || ML-KEM-1024 ciphertext (1568) || iv (12) || ciphertext || tag (16), which is 1,628 bytes more than the picture; so such a picture itself has at most 598,372 bytes. Only a wallet that holds the site''s secret opens it. width and height are the plain picture''s.';
COMMENT ON COLUMN site_post_pictures.width        IS 'The picture''s width in pixels, as its own header names it. A list of posts hands it out, so that a page can keep the picture''s place before the picture has come.';
COMMENT ON COLUMN site_post_pictures.height       IS 'The picture''s height in pixels, as its own header names it.';
COMMENT ON COLUMN site_post_pictures.created_at   IS 'When the row was inserted, with its post. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS site_follows (
  anopod_id          BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  follower_anopod_id BYTEA       NOT NULL CHECK (octet_length(follower_anopod_id) = 32),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  from_seq           BIGINT      NOT NULL CHECK (from_seq >= 0),
  site_key           BYTEA       CHECK (octet_length(site_key) BETWEEN 1 AND 4096),
  PRIMARY KEY (anopod_id, follower_anopod_id),
  CONSTRAINT site_follows_not_own_check
    CHECK (anopod_id <> follower_anopod_id)
);
CREATE INDEX IF NOT EXISTS site_follows_follower_idx ON site_follows (follower_anopod_id, created_at DESC);

COMMENT ON TABLE  site_follows                    IS 'Who follows which site (spec section 41), one row per site and follower. Written by /follow-site and deleted by /unfollow-site. No route updates a row. Since spec section 42 a row also carries from_seq, where the follow begins for the follower''s anoBox: a trigger sets it at the insert, and the anoBox block filled it once in the rows that were there before the column. Since spec section 43 a follow of a personal site is a row here too: written by /approve-site-follow, when the site''s owner approves a request, with site_key, and deleted by the follower''s /unfollow-site or by the owner''s /remove-site-follower. Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_follows.anopod_id          IS 'The site that is followed: the id of its business pod, or, since spec section 43, of the personal anoPod whose personal site it is.';
COMMENT ON COLUMN site_follows.follower_anopod_id IS 'The pod that follows it, never the site''s own (site_follows_not_own_check).';
COMMENT ON COLUMN site_follows.created_at         IS 'When the pod began to follow the site. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS business_reports (
  report_id          BYTEA       PRIMARY KEY CHECK (octet_length(report_id) = 32),
  anopod_id          BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  reporter_anopod_id BYTEA       NOT NULL CHECK (octet_length(reporter_anopod_id) = 32),
  words              TEXT        NOT NULL CHECK (char_length(words) BETWEEN 1 AND 2000),
  outcome            TEXT        CHECK (outcome IN ('upheld', 'dismissed')),
  closed_by          BYTEA       CHECK (octet_length(closed_by) = 32),
  closed_at          TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT business_reports_not_own_check
    CHECK (anopod_id <> reporter_anopod_id),
  CONSTRAINT business_reports_closed_check
    CHECK ((outcome IS NULL) = (closed_by IS NULL) AND (outcome IS NULL) = (closed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS business_reports_one_open_key
  ON business_reports (anopod_id, reporter_anopod_id) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS business_reports_open_idx
  ON business_reports (created_at) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS business_reports_closed_idx
  ON business_reports (anopod_id, outcome) WHERE outcome IS NOT NULL;

CREATE OR REPLACE TRIGGER business_reports_set_updated_at
  BEFORE UPDATE ON business_reports
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  business_reports                    IS 'The reports that people send about a business from its site (spec section 41), one row per report. Written by /report-business; closed by one moderator with /close-business-report. Open while outcome is null. A row is never deleted. Stand-alone; no foreign keys.';
COMMENT ON COLUMN business_reports.report_id          IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN business_reports.anopod_id          IS 'The business pod the report is about.';
COMMENT ON COLUMN business_reports.reporter_anopod_id IS 'The pod that sent the report, never the business itself (business_reports_not_own_check). One pod has one open report about one business at a time (business_reports_one_open_key).';
COMMENT ON COLUMN business_reports.words              IS 'What is wrong, in the reporter''s own words: 1 to 2000 characters, plain text, read by the moderators.';
COMMENT ON COLUMN business_reports.outcome            IS 'How a moderator closed the report: upheld or dismissed; null while it is open. An upheld report starts the business''s three months again (business_pods.ano_check_from).';
COMMENT ON COLUMN business_reports.closed_by          IS 'The moderator pod that closed the report; null while it is open.';
COMMENT ON COLUMN business_reports.closed_at          IS 'When the report was closed; null while it is open.';
COMMENT ON COLUMN business_reports.created_at         IS 'When the report was sent. Set by default, never changed.';
COMMENT ON COLUMN business_reports.updated_at         IS 'When the row last changed. Maintained by the business_reports_set_updated_at trigger.';

-- ---------------------------------------------------------------------------
-- The anoBox block (spec section 42): three new tables, one column of
-- site_follows with the trigger that sets it, one index on site_posts, and
-- two functions that read by that index.
--
-- A pod's anoBox is where the posts of the sites it follows arrive: the
-- posts that a followed site wrote after the pod began to follow it, the
-- newest first. Nothing copies a post for a follower. A post is stored
-- once, in site_posts, and a pod's anoBox is worked out when it is asked
-- for, from site_follows and site_posts. So a post that its owner deleted
-- or that a moderator took down is gone from every anoBox at once, and an
-- unfollow takes a site's posts out of the follower's anoBox.
--
-- site_follows.from_seq says where a follow begins: the running number of
-- the site's newest post that stands at the moment the follow is written,
-- 0 for a site that has none. The follower's anoBox holds the site's posts
-- with a number above it. A trigger sets it at the insert, so /follow-site
-- names no such column. The number is exact, because a site's posts are
-- written one after the other: /create-site-post locks the business pod's
-- row before the post takes its number and holds the lock until the post
-- is committed (spec 41.5), so every post of the site that is committed
-- after the trigger's read has a higher number. A removed post never
-- stands again, so it does not matter that the trigger passes it over.
-- (Since spec section 43 a personal site's post is written with the
-- site's row of personal_sites locked in the same way, and a follow of a
-- personal site, which an approval writes, gets its number from the same
-- trigger.)
--
-- site_posts_newest_idx is the index that the anoBox's reads go by: a
-- site's standing posts, the newest first. It is on (anopod_id, (- seq))
-- and gets no entry for a removed post. The reads that walk a site's
-- posts name (- seq), the number with a minus sign, and not seq itself,
-- and that is on purpose: no other index holds that expression, so
-- PostgreSQL cannot take site_posts_seq_key for them, which holds the
-- posts of ALL sites by their number. With plain seq it took that index
-- in a database of few sites, and read every site's posts to find the
-- few of one site.
--
-- anobox_count_new and anobox_newest are those two reads: the count of a
-- pod's new posts, which /check-anopod-status asks for every open wallet
-- every five seconds, and one page of a pod's anoBox. Each walks the
-- index from a site's newest post down and stops after a few posts. They
-- are functions, and not statements of the code as every other read of
-- this server is, for one reason: a function can carry a setting. Each
-- carries enable_bitmapscan = off and enable_seqscan = off, which hold
-- for that function's own read and for nothing else. Without them
-- PostgreSQL is free to gather ALL of a site's posts above a number
-- first, through a bitmap of the index or by reading the whole table,
-- and to sort them, whenever it expects that to cost a little less; it
-- did so in databases of many small sites and one busy one, for a busy
-- site's posts of years. The two settings forbid nothing: they make those
-- two ways look very dear to PostgreSQL. One more way to gather all of a
-- site's posts is touched by neither, the index site_posts_site_seq_idx
-- with a sort. PostgreSQL has not been seen to take it: there it has to
-- read every post of the site, where the walk reads a few, and it counts
-- that as the dearer of the two.
--
-- anobox_folders is a pod's own folders, each with a name.
--
-- anobox_posts holds a row for one pod and one post only when the pod did
-- something with the post: moved it into a folder (folder_id is set), or
-- deleted it from its anoBox (folder_id is null). A post that a followed
-- site wrote after the follow began, and that has no row, is in the anoBox
-- itself. Moving a post back to the anoBox deletes its row.
--
-- anobox_marks is one number for each pod, "seen up to here": the running
-- number of the newest post that the pod's anoBox held when the pod last
-- opened it, or of a newer post that the pod has moved or deleted since.
-- /check-anopod-status counts the posts of a pod's anoBox above it, for
-- the number on the wallet's menu.
--
-- One rule ties the two together, and the code keeps it, not the
-- database: no post above a pod's mark has a row of that pod in
-- anobox_posts. A move into a folder and a delete raise the pod's mark to
-- the post's number before they write the post's first row; every post up
-- to that number then counts as seen, on every site the pod follows. So
-- the count for the status never asks anobox_posts.
--
-- The code of before this block names its columns and reads none of the
-- new tables, so it runs on a database that has the block: its
-- /follow-site writes a row, and the trigger gives the row its number.
-- The code of this block reads from_seq, the three tables and the two
-- functions, so the block goes onto a database before that code runs. Stand-alone:
-- no foreign keys. Idempotent: IF NOT EXISTS and OR REPLACE, an UPDATE
-- that finds no row without a number the second time, and a SET NOT NULL
-- that changes nothing on a column that has it.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS site_posts_newest_idx ON site_posts (anopod_id, (- seq)) WHERE removed_at IS NULL;

ALTER TABLE site_follows ADD COLUMN IF NOT EXISTS from_seq BIGINT CHECK (from_seq >= 0);

-- A follow that was written before the column was there gets its number
-- from its own moment: the site's newest post of up to then that stands
-- on the day of this run.
UPDATE site_follows f
   SET from_seq = coalesce((SELECT p.seq FROM site_posts p
                             WHERE p.anopod_id = f.anopod_id AND p.removed_at IS NULL
                               AND p.created_at <= f.created_at
                             ORDER BY (- p.seq) LIMIT 1), 0)
 WHERE f.from_seq IS NULL;

ALTER TABLE site_follows ALTER COLUMN from_seq SET NOT NULL;

-- Gives a new follow the running number of the site's newest standing
-- post. An insert that names a number of its own keeps it: so a copy of
-- the table's rows into a new database (a restore of the data alone)
-- keeps every follow where it began.
CREATE OR REPLACE FUNCTION set_site_follow_from_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.from_seq IS NULL THEN
    NEW.from_seq := coalesce((SELECT p.seq FROM site_posts p
                               WHERE p.anopod_id = NEW.anopod_id AND p.removed_at IS NULL
                               ORDER BY (- p.seq) LIMIT 1), 0);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER site_follows_set_from_seq
  BEFORE INSERT ON site_follows
  FOR EACH ROW
  EXECUTE FUNCTION set_site_follow_from_seq();

COMMENT ON COLUMN site_follows.from_seq IS 'Where the follow begins (spec section 42): the running number (site_posts.seq) of the site''s newest post that stood at the moment the follow was written, 0 for a site that had none. The follower''s anoBox holds the site''s posts with a number above it. Set by the site_follows_set_from_seq trigger at the insert when the insert names no number, and /follow-site names none; never changed. A row that was there when the column was added got the number of the site''s newest post of up to its created_at that stood on that day.';

CREATE TABLE IF NOT EXISTS anobox_folders (
  folder_id  BYTEA       PRIMARY KEY CHECK (octet_length(folder_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  name       TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS anobox_folders_name_key ON anobox_folders (anopod_id, lower(name));

CREATE OR REPLACE TRIGGER anobox_folders_set_updated_at
  BEFORE UPDATE ON anobox_folders
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  anobox_folders            IS 'The folders of a pod''s anoBox (spec section 42), one row per folder. A pod makes its own folders, by name, and has none at first. Written by /create-anobox-folder, renamed by /rename-anobox-folder, deleted by /delete-anobox-folder, which takes the folder''s rows of anobox_posts with it. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anobox_folders.folder_id  IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN anobox_folders.anopod_id  IS 'The pod whose folder it is.';
COMMENT ON COLUMN anobox_folders.name       IS 'The folder''s name as the pod typed it, without the blanks at its ends: 1 to 40 characters, plain text, with no control character and no line or paragraph separator in it, and not made of blanks and format characters alone. One pod has no two folders whose names differ only in capital and small letters, as the database''s lower() tells them (anobox_folders_name_key).';
COMMENT ON COLUMN anobox_folders.created_at IS 'When the folder was made. Set by default, never changed.';
COMMENT ON COLUMN anobox_folders.updated_at IS 'When the folder was last renamed. Maintained by the anobox_folders_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS anobox_posts (
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  post_id    BYTEA       NOT NULL CHECK (octet_length(post_id) = 32),
  folder_id  BYTEA       CHECK (octet_length(folder_id) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (anopod_id, post_id)
);

CREATE OR REPLACE TRIGGER anobox_posts_set_updated_at
  BEFORE UPDATE ON anobox_posts
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  anobox_posts            IS 'What a pod did with a post of its anoBox (spec section 42), one row per pod and post, and only for a post that the pod moved into a folder or deleted from its anoBox. A post that a followed site wrote after the follow began, and that has no row here, is in the pod''s anoBox itself. Written by /move-anobox-post and /delete-anobox-post, which raise the pod''s mark (anobox_marks) to the post''s number before a post''s first row is written: no post above a pod''s mark has a row here. A move back to the anoBox deletes the row, and so does /delete-anobox-folder for the rows of its folder. It holds no copy of a post: the post is read from site_posts, and one that was removed there is handed out nowhere. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anobox_posts.anopod_id  IS 'The pod whose anoBox the row is of.';
COMMENT ON COLUMN anobox_posts.post_id    IS 'The post: site_posts.post_id.';
COMMENT ON COLUMN anobox_posts.folder_id  IS 'The folder the pod moved the post into: anobox_folders.folder_id. Null for a post that the pod deleted from its anoBox: it is in no list of that pod any more, and stays on its site.';
COMMENT ON COLUMN anobox_posts.created_at IS 'When the row was written: the pod moved or deleted the post and had no row for it. A move back to the anoBox deletes the row, so a later move writes a new one. Set by default, never changed.';
COMMENT ON COLUMN anobox_posts.updated_at IS 'When the row last changed: the post went to another folder, or was deleted. Maintained by the anobox_posts_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS anobox_marks (
  anopod_id  BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  seen_seq   BIGINT      NOT NULL CHECK (seen_seq >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER anobox_marks_set_updated_at
  BEFORE UPDATE ON anobox_marks
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  anobox_marks            IS 'How far each pod has seen its anoBox (spec section 42), one row per pod that has sent /mark-anobox-seen, or has moved or deleted a post. /check-anopod-status counts the posts of the pod''s anoBox with a running number above seen_seq: the number on the wallet''s menu. Written by /mark-anobox-seen, and raised by /move-anobox-post and /delete-anobox-post to the number of a post that gets its first row in anobox_posts, so that no post above a pod''s mark has a row of that pod there. A pod without a row has seen nothing. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anobox_marks.anopod_id  IS 'The pod.';
COMMENT ON COLUMN anobox_marks.seen_seq   IS 'The running number (site_posts.seq) up to which the pod has seen its anoBox. Raised by /mark-anobox-seen, and by a move and a delete of a post above it; never lowered, and never above the highest number a post has.';
COMMENT ON COLUMN anobox_marks.created_at IS 'When the pod''s first mark was written. Set by default, never changed.';
COMMENT ON COLUMN anobox_marks.updated_at IS 'When the mark was last raised. Maintained by the anobox_marks_set_updated_at trigger.';

-- The count of a pod's new posts, to `most` at the most: the standing
-- posts of the sites the pod follows that have a running number above the
-- follow's from_seq and above the pod's mark. It does not ask whether the
-- pod moved or deleted one of them: by the code's rule no post above a
-- pod's mark has a row of that pod in anobox_posts. The ORDER BY in the
-- part is there for PostgreSQL and not for the answer: with it the walk
-- from a site's newest post down stops at `most`. For a pod whose mark is
-- up to date it is one look into the index for each followed site.
CREATE OR REPLACE FUNCTION anobox_count_new(pod BYTEA, most INTEGER)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET enable_bitmapscan = off
SET enable_seqscan = off
AS $$
  SELECT count(*)::int
    FROM (
      SELECT 1
        FROM site_follows f
       CROSS JOIN LATERAL (
         SELECT 1
           FROM site_posts p
          WHERE p.anopod_id = f.anopod_id
            AND (- p.seq) < - greatest(f.from_seq, coalesce((SELECT m.seen_seq FROM anobox_marks m WHERE m.anopod_id = pod), 0))
            AND p.removed_at IS NULL
          ORDER BY (- p.seq)
          LIMIT most
       ) above
       WHERE f.follower_anopod_id = pod
       LIMIT most
    ) counted
$$;

-- One page of a pod's anoBox: the newest `most` posts with a running
-- number below `below`, over all the sites the pod follows, the newest
-- first, each with the site it is on. For each followed site the newest
-- `most` standing posts that the pod has not moved or deleted are read
-- from the index, and the newest `most` of them all are kept. The posts at
-- a site's top that the pod itself moved or deleted are passed over one
-- by one.
--
-- Two things in it are there for PostgreSQL and change no answer. The
-- OFFSET 0 keeps the test for the pod's own rows a look-up for each post
-- that the walk reaches: put together with the posts in PostgreSQL's own
-- way, the posts lose their order, and all of a site's posts are read
-- before the first is handed out. And the follow's from_seq is held
-- against a post after the walk, not inside it: a site's posts come
-- newest first, so when one is of before the follow, every post after it
-- is too, and nothing is lost; inside, as a second bound beside `below`,
-- it makes PostgreSQL expect next to no post between the two bounds.
--
-- ROWS tells PostgreSQL how many rows to expect of the function: 50,
-- which is the most that /list-anobox asks for. It is no bound. Without
-- it PostgreSQL expects a thousand rows of every such function, and
-- plans the statement that calls this one for a thousand.
CREATE OR REPLACE FUNCTION anobox_newest(pod BYTEA, below BIGINT, most INTEGER)
RETURNS TABLE (post_id BYTEA, seq BIGINT, site_id BYTEA, body TEXT, created_at TIMESTAMPTZ, edited_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
ROWS 50
SET enable_bitmapscan = off
SET enable_seqscan = off
AS $$
  SELECT p.post_id, p.seq, f.anopod_id, p.body, p.created_at, p.edited_at
    FROM site_follows f
   CROSS JOIN LATERAL (
     SELECT sp.post_id, sp.seq, sp.body, sp.created_at, sp.edited_at
       FROM site_posts sp
      WHERE sp.anopod_id = f.anopod_id
        AND (- sp.seq) > - below
        AND sp.removed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM anobox_posts x WHERE x.anopod_id = pod AND x.post_id = sp.post_id OFFSET 0)
      ORDER BY (- sp.seq)
      LIMIT most
   ) p
   WHERE f.follower_anopod_id = pod
     AND p.seq > f.from_seq
   ORDER BY p.seq DESC
   LIMIT most
$$;

COMMENT ON FUNCTION anobox_count_new(BYTEA, INTEGER) IS 'How many posts of a pod''s anoBox have a running number above the pod''s mark, counted to the second argument at the most (spec section 42): the number on the wallet''s menu, which /check-anopod-status asks for. It walks site_posts_newest_idx for each followed site and never asks anobox_posts. It carries two settings that keep PostgreSQL to that walk.';
COMMENT ON FUNCTION anobox_newest(BYTEA, BIGINT, INTEGER) IS 'One page of a pod''s anoBox (spec section 42): the newest posts below a running number, at most as many as the third argument says, over all the sites the pod follows, without the posts that the pod moved or deleted. Read by /list-anobox. It walks site_posts_newest_idx for each followed site, and carries two settings that keep PostgreSQL to that walk.';

-- ---------------------------------------------------------------------------
-- The personal sites block (spec section 43): three new tables, one column
-- of site_follows, and the notifications check widened.
--
-- A personal anoPod can have a site of its own, a personal site. It is
-- made with one request and costs nothing. Everybody with a finished
-- setup can find it and sees whose it is, the few lines its owner wrote
-- (a row of sites) and how many follow it. Its posts are for its
-- followers alone. Nobody follows it with one tap: a pod asks, and the
-- owner approves or rejects, as a chat room's creator answers a request
-- to join.
--
-- personal_sites is one row for each personal site: the row is what makes
-- a personal anoPod have a site. It holds the public halves of the site's
-- key, a hybrid pair of X25519 and ML-KEM-1024 that the owner's wallet
-- made, and the owner's own copy of the pair's secret, wrapped to the
-- owner's chat key. This server never holds the secret in the clear. It
-- needs the public halves for one thing: to encrypt a picture of the
-- site's post to the site, right after the picture check.
--
-- site_follow_requests is the open requests to follow a personal site. A
-- request carries nothing. The owner's approval deletes it and writes the
-- follow; a rejection deletes it. One pod has one open request for one
-- site at a time.
--
-- site_follows.site_key is what an approval brings: the site's secret
-- wrapped to the follower's chat key by the owner's wallet, as chat_hpke
-- holds a room's key for a member. Null for a follow of a business site,
-- which needs no key. An unfollow and the owner's removal of a follower
-- delete the row and the wrapped copy with it. The site's key itself
-- never changes: a pod that was taken out is kept out by this server,
-- which hands it no post of the site any more.
--
-- site_post_texts is the text of a personal site's post, as ciphertext
-- under a key that the site's followers hold. The post itself is a row of
-- site_posts like every post, with an empty body and a running number
-- from the one counter, so that the anoBox takes it in as it takes a
-- business's post (spec section 42). The pictures of such a post are rows
-- of site_post_pictures, each encrypted to the site's public halves.
--
-- Why the ciphertext has a table of its own and is no column of
-- site_posts, and why a personal site's picture keeps to the 600,000
-- bytes of site_post_pictures.image: a new column or a wider check would
-- make this file lock site_posts or site_post_pictures whole at every
-- update, and the anoBox's reads take those two tables in another order
-- than this file would (spec section 42 has the order). site_follows is
-- locked whole by the anoBox block already, so its new column adds no
-- table to that list.
--
-- The notifications check is widened by three kinds, in the one
-- drop-and-add above and in the CREATE TABLE: siteFollowRequest tells an
-- owner that somebody asks to follow the site; siteFollowApproved and
-- siteFollowRejected tell the pod that asked how the owner answered.
--
-- The code of before this block names its columns and reads none of the
-- new tables, so it runs on a database that has the block. The code of
-- this block reads the three tables and site_key at the reads of a site,
-- of a site's posts and of the anoBox, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS and OR REPLACE.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS personal_sites (
  anopod_id  BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  key_x25519 BYTEA       NOT NULL CHECK (octet_length(key_x25519) = 32),
  key_mlkem  BYTEA       NOT NULL CHECK (octet_length(key_mlkem) = 1568),
  owner_key  BYTEA       NOT NULL CHECK (octet_length(owner_key) BETWEEN 1 AND 4096),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER personal_sites_set_updated_at
  BEFORE UPDATE ON personal_sites
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  personal_sites            IS 'One row per personal site (spec section 43): the site of a personal anoPod, which has one once its owner made it with /create-personal-site. The row is what says that the site is there, and it is never deleted. It holds the public halves of the site''s key and the owner''s own wrapped copy of the key''s secret. The site''s few lines are a row of sites, its posts rows of site_posts, its follows rows of site_follows. The write of a post locks this row first, as a business''s post locks the business pod''s row. Stand-alone; no foreign keys.';
COMMENT ON COLUMN personal_sites.anopod_id  IS 'The site: the id of the personal anoPod it belongs to. A pod has one site, and a business pod has none here.';
COMMENT ON COLUMN personal_sites.key_x25519 IS 'X25519 public key of the site''s hybrid pair, 32 bytes, as the owner''s wallet sent it. With the ML-KEM key, what this server encrypts a checked picture of the site''s post to (site_post_pictures.image). Never changed.';
COMMENT ON COLUMN personal_sites.key_mlkem  IS 'ML-KEM-1024 public key of the site''s hybrid pair, 1568 bytes. Never changed.';
COMMENT ON COLUMN personal_sites.owner_key  IS 'The owner''s own copy of the pair''s 96 secret bytes (x25519 secret || ml-kem seed), wrapped to the owner''s chat public key as a dispute case''s secret is wrapped (escrow_dispute_keys.wrapped_key): ephemeral P-256 public key (33) || ML-KEM-1024 ciphertext (1568) || the secret under the derived key (124): 1725 bytes. At most 4096. Only the owner''s wallet can open it; /get-site hands it to the owner alone.';
COMMENT ON COLUMN personal_sites.created_at IS 'When the site was made. Set by default, never changed.';
COMMENT ON COLUMN personal_sites.updated_at IS 'When the row last changed. No route changes a row; maintained by the personal_sites_set_updated_at trigger.';

CREATE TABLE IF NOT EXISTS site_follow_requests (
  request_id          BYTEA       PRIMARY KEY CHECK (octet_length(request_id) = 32),
  anopod_id           BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  requester_anopod_id BYTEA       NOT NULL CHECK (octet_length(requester_anopod_id) = 32),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT site_follow_requests_one_open_key
    UNIQUE (anopod_id, requester_anopod_id),
  CONSTRAINT site_follow_requests_not_own_check
    CHECK (anopod_id <> requester_anopod_id)
);
CREATE INDEX IF NOT EXISTS site_follow_requests_site_idx ON site_follow_requests (anopod_id, created_at);
CREATE INDEX IF NOT EXISTS site_follow_requests_requester_idx ON site_follow_requests (requester_anopod_id, created_at DESC);

COMMENT ON TABLE  site_follow_requests                     IS 'Open requests to follow a personal site (spec section 43), one row per request. Written by /request-site-follow; the owner''s /approve-site-follow and /reject-site-follow delete the row, the first with the follow written in the same transaction. A request carries nothing: the approval brings the wrapped key. One open request per site and requester. Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_follow_requests.request_id          IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN site_follow_requests.anopod_id           IS 'The personal site that is asked: the id of its personal anoPod.';
COMMENT ON COLUMN site_follow_requests.requester_anopod_id IS 'The pod that asks, never the site''s own (site_follow_requests_not_own_check). One pod has one open request for one site at a time (site_follow_requests_one_open_key).';
COMMENT ON COLUMN site_follow_requests.created_at          IS 'When the request was sent. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS site_post_texts (
  post_id    BYTEA       PRIMARY KEY CHECK (octet_length(post_id) = 32),
  sealed     BYTEA       NOT NULL CHECK (octet_length(sealed) BETWEEN 28 AND 20028),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER site_post_texts_set_updated_at
  BEFORE UPDATE ON site_post_texts
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE  site_post_texts            IS 'The text of a personal site''s post, as ciphertext (spec section 43), one row per such post. Written with the post''s row of site_posts by /create-site-post, replaced by /edit-site-post, and deleted when the owner deletes the post (/delete-site-post). A post is a personal site''s exactly when it has a row here; a business site''s post has none, and its text is site_posts.body. This server cannot read a row. Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_post_texts.post_id    IS 'The post: site_posts.post_id.';
COMMENT ON COLUMN site_post_texts.sealed     IS 'Ciphertext of the post''s UTF-8 text (iv || ciphertext || tag), made by the owner''s wallet under the site''s text key, which a wallet works out from the site''s secret. 28 bytes for an empty text, the text of a post of pictures alone; at most 20,028, which holds 5,000 characters of four bytes each. The wallet keeps a text to 5,000 characters; this server can only count bytes.';
COMMENT ON COLUMN site_post_texts.created_at IS 'When the row was inserted, with its post. Set by default, never changed.';
COMMENT ON COLUMN site_post_texts.updated_at IS 'When the text was last replaced. Maintained by the site_post_texts_set_updated_at trigger.';

ALTER TABLE site_follows ADD COLUMN IF NOT EXISTS site_key BYTEA CHECK (octet_length(site_key) BETWEEN 1 AND 4096);

COMMENT ON COLUMN site_follows.site_key IS 'For a follow of a personal site (spec section 43): the site''s 96 secret bytes wrapped to the follower''s chat public key by the owner''s wallet, as personal_sites.owner_key is wrapped for the owner: 1725 bytes, at most 4096. Written by /approve-site-follow and never changed; only the follower''s wallet can open it. Null for a follow of a business site.';

-- ---------------------------------------------------------------------------
-- The likes and comments block (spec section 44): three new tables, one
-- counter, and the notifications check widened.
--
-- A post of a site takes likes and comments, on a business's site and on
-- a personal site alike. Whoever is handed a post can like it and write
-- under it: every anoPod with a finished setup for a post of a business
-- site, the site's owner and its followers for a post of a personal site.
--
-- site_post_likes is one row for each like. A pod likes a post once, and
-- taking the like back deletes the row.
--
-- site_post_comments is one row for each comment. A comment is a text, or
-- a sticker, which is its code as the whole text, as in a chat. On a
-- business site the text is in the clear (body), as the post's is. On a
-- personal site it is ciphertext (sealed), which the writer's wallet made
-- under the site's text key, as the owner's wallet makes a post's text:
-- this server stores it and cannot read it. A row holds one of the two.
-- A reply is a comment that names the comment it answers (reply_to); only
-- the site's own pod writes one, and only to a comment that is no reply
-- itself. seq is the comment's running number, from the counter
-- site_comment_seq: a post's comments are handed out by it, the newest
-- first, and the replies under a comment the oldest first.
--
-- A comment goes away in two ways. On a business site its row stays,
-- marked: removed_at and removed_by say when and by which pod, the
-- writer's own, the site's or a moderator's, and no route hands it out
-- again. On a personal site the row is deleted, and the ciphertext with
-- it. Either way the replies under a comment go with it. The owner's
-- delete of a personal site's post deletes the post's comments too.
--
-- site_post_counts keeps a post's two numbers: how many like it, and how
-- many comments stand under it, replies among them. A like and a comment
-- change the row in their own transaction, so a list of posts reads two
-- numbers and counts nothing. The row is also what the comments of one
-- post wait at: a comment, a delete of a comment, a take-down of one and
-- the owner's delete of a personal site's post each take it before they
-- lock or write the post's row or a comment's, so they come one after the
-- other for one post and the number is exact. A post has no row until its
-- first like or comment. The owner's delete of a personal site's post
-- writes a row of two zeros for a post that had none.
--
-- What these tables do not have, and why. site_post_counts and
-- site_post_likes have no index but their primary key and no trigger, and
-- site_post_comments has no trigger: each of those would make this file
-- lock its table against writers at every update, until the file's run
-- ends. A comment's write takes the post's row of site_post_counts first
-- and writes its notification after it, and this file locks notifications
-- early. With a lock of this file on site_post_counts the two could wait
-- for each other in a ring. So no table here has an updated_at. The three
-- indexes of site_post_comments do lock that table against writers, after
-- every table of before: of the tables that this file locks, a
-- transaction of a comment writes that one last, after its notification
-- and after it has locked its post's row of site_posts
-- (src/sites/feedback.queries.js has the whole order and its reasons).
-- (Since the site payments block below, site_payments is locked after it;
-- no transaction touches both.)
--
-- The index of a post's comments holds the comments that stand and
-- answer none, and no other row: the list of a post's comments walks
-- exactly what it hands out, however many removed comments and replies
-- the post has.
--
-- For a later block: a comment's transaction reads site_post_comments at
-- its start, for the day's count, and writes it at its end. That is safe
-- while this file takes only its index locks there. An ALTER TABLE of
-- site_post_comments would lock it whole, and the two could wait in a
-- ring.
--
-- The notifications check is widened by two kinds, in the one
-- drop-and-add above and in the CREATE TABLE: sitePostCommented tells a
-- site's owner that a post has new comments, and siteCommentAnswered
-- tells a comment's writer that the site answered it.
--
-- The code of before this block names its columns and reads none of the
-- new tables, so it runs on a database that has the block. The code of
-- this block reads site_post_counts and site_post_likes at every list of
-- posts, a site's and the anoBox's, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS site_post_counts (
  post_id  BYTEA   PRIMARY KEY CHECK (octet_length(post_id) = 32),
  likes    INTEGER NOT NULL DEFAULT 0 CHECK (likes >= 0),
  comments INTEGER NOT NULL DEFAULT 0 CHECK (comments >= 0)
);

COMMENT ON TABLE  site_post_counts          IS 'The two numbers of a post (spec section 44), one row per post that somebody has liked or written a comment under, and per post of a personal site that its owner deleted: how many like it, and how many comments stand under it. Changed in the transaction of the like or of the comment itself (/like-site-post, /unlike-site-post, /create-site-comment, /delete-site-comment, /take-down-site-comment, and /delete-site-post for a personal site''s post), so the lists of posts read a number and count nothing. A comment, a delete of a comment, a take-down and the owner''s delete of a personal site''s post take the row before they lock or write the post''s row or a comment''s: the comments of one post are written one after the other. It has no index of its own, no trigger and no times: this file must never lock it against a writer (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_post_counts.post_id  IS 'The post: site_posts.post_id.';
COMMENT ON COLUMN site_post_counts.likes    IS 'How many pods like the post: its rows of site_post_likes. Never below 0.';
COMMENT ON COLUMN site_post_counts.comments IS 'How many comments stand under the post, replies among them: its rows of site_post_comments that are not removed. Never below 0. The owner''s delete of a personal site''s post deletes those rows and sets it to 0.';

CREATE TABLE IF NOT EXISTS site_post_likes (
  post_id    BYTEA       NOT NULL CHECK (octet_length(post_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, anopod_id)
);

COMMENT ON TABLE  site_post_likes            IS 'Who likes which post (spec section 44), one row per post and pod. Written by /like-site-post and deleted by /unlike-site-post; no route updates a row, and no route hands out who likes a post: a list of posts says how many do (site_post_counts.likes) and whether the reader does. In the clear for a personal site''s post too. A row stays when its post is removed, and when its pod no longer follows a personal site. It has no index of its own and no trigger (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_post_likes.post_id    IS 'The post that is liked: site_posts.post_id.';
COMMENT ON COLUMN site_post_likes.anopod_id  IS 'The pod that likes it. A pod likes a post once (the primary key). The site''s own pod can like its own post.';
COMMENT ON COLUMN site_post_likes.created_at IS 'When the pod liked the post. Set by default, never changed.';

CREATE SEQUENCE IF NOT EXISTS site_comment_seq;

COMMENT ON SEQUENCE site_comment_seq IS 'The counter of the comments of all posts (spec section 44). site_post_comments.seq takes its next value, by the column''s default, when a comment is written. No route reads the counter itself.';

CREATE TABLE IF NOT EXISTS site_post_comments (
  comment_id BYTEA       PRIMARY KEY CHECK (octet_length(comment_id) = 32),
  post_id    BYTEA       NOT NULL CHECK (octet_length(post_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  seq        BIGINT      NOT NULL DEFAULT nextval('site_comment_seq'),
  reply_to   BYTEA       CHECK (octet_length(reply_to) = 32),
  body       TEXT        CHECK (char_length(body) BETWEEN 1 AND 1000),
  sealed     BYTEA       CHECK (octet_length(sealed) BETWEEN 29 AND 4028),
  removed_at TIMESTAMPTZ,
  removed_by BYTEA       CHECK (octet_length(removed_by) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT site_post_comments_text_check
    CHECK ((body IS NULL) <> (sealed IS NULL)),
  CONSTRAINT site_post_comments_removed_check
    CHECK ((removed_at IS NULL) = (removed_by IS NULL)),
  CONSTRAINT site_post_comments_reply_check
    CHECK (reply_to IS NULL OR reply_to <> comment_id)
);
CREATE INDEX IF NOT EXISTS site_post_comments_post_idx ON site_post_comments (post_id, seq DESC) WHERE reply_to IS NULL AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS site_post_comments_reply_idx ON site_post_comments (reply_to, seq) WHERE reply_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS site_post_comments_writer_idx ON site_post_comments (anopod_id, created_at);

COMMENT ON TABLE  site_post_comments            IS 'The comments under the posts of the sites (spec section 44), one row per comment. Written by /create-site-comment. A comment on a business site''s post has its text in the clear (body) and is never deleted: its writer''s or the site''s /delete-site-comment and a moderator''s /take-down-site-comment write removed_at and removed_by, on the comment and on the replies under it, and no route hands a removed comment out. A comment on a personal site''s post has its text as ciphertext (sealed), which this server cannot read, and its row is deleted by /delete-site-comment, with the replies under it, and with all the comments of its post when the owner deletes the post (/delete-site-post). No route changes a comment''s text. It has no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_post_comments.comment_id IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN site_post_comments.post_id    IS 'The post the comment stands under: site_posts.post_id.';
COMMENT ON COLUMN site_post_comments.anopod_id  IS 'The pod that wrote the comment: any pod with a finished setup on a business site, the site''s owner or a follower on a personal site. For a reply it is the site''s own pod.';
COMMENT ON COLUMN site_post_comments.seq        IS 'The comment''s running number: the next value of the counter site_comment_seq, taken by the column''s default when the row is written. A comment that is written later takes a higher number, over all posts; the comments of one post are also committed in the order of their numbers, since each waits at the post''s row of site_post_counts. A post''s comments are handed out by this number, the highest first, and the replies under a comment the lowest first.';
COMMENT ON COLUMN site_post_comments.reply_to   IS 'For a reply: the comment it answers, site_post_comments.comment_id, a comment of the same post that answers none itself. Only the site''s own pod writes a reply. Null for a comment that answers none.';
COMMENT ON COLUMN site_post_comments.body       IS 'The text of a comment on a business site''s post, as its writer typed it: 1 to 1000 characters, plain text, not blank. A sticker is its code as the whole text, [sticker:<set>/<number>], as in a chat. Null for a comment on a personal site''s post (site_post_comments_text_check).';
COMMENT ON COLUMN site_post_comments.sealed     IS 'The text of a comment on a personal site''s post: ciphertext of its UTF-8 text (iv || ciphertext || tag), made by the writer''s wallet under the site''s text key, which every follower''s wallet works out from the site''s secret (spec section 43). 29 to 4028 bytes: 28 bytes are an empty text, which no comment is, and 4028 hold 1000 characters of four bytes each. The wallet keeps a comment to 1000 characters; this server can only count bytes. Null for a comment on a business site''s post.';
COMMENT ON COLUMN site_post_comments.removed_at IS 'When the comment was removed; null while it stands. Set with removed_by (site_post_comments_removed_check). Only a comment on a business site''s post is ever marked: one on a personal site''s post is deleted.';
COMMENT ON COLUMN site_post_comments.removed_by IS 'The pod that removed the comment: its writer''s, the site''s own, or a moderator''s. A reply that went with its comment carries the same pod.';
COMMENT ON COLUMN site_post_comments.created_at IS 'When the comment was written. Set by default, never changed.';

-- ---------------------------------------------------------------------------
-- The site payments block (spec section 45): three new tables, one
-- counter, and the notifications check widened.
--
-- A pod pays a business on the business's site, with anos. The payment is
-- a plain transfer between two anos accounts, which the validators write.
-- This server never moves anos. It keeps the record that says who paid
-- which business, what for and how much, so that a business is never paid
-- by somebody it cannot name.
--
-- site_pay_accounts is the account a business picked to be paid into, one
-- row for a business pod that has picked one. Nobody can pay on a site
-- whose business has no row.
--
-- site_pay_buttons is the pay buttons a business made: each is what a
-- payment is for, in a few words, and what one of it costs. They stand
-- on the business's site, in the clear, as its posts do. A payer picks a
-- button and a quantity, and pays the button's amount times the quantity.
--
-- site_payments is one row for each payment, written BEFORE its transfer
-- is sent to a validator: the transfer's id, which the payer's wallet
-- knows as soon as it has built the transfer, the business, the payer,
-- both accounts, the amount, what it is for and how many. A row begins
-- as "processing" and the business sees it at once. (A third state,
-- "before", is for a row that turns out to be no payment: its transfer
-- was written before the row was.) It becomes
-- "complete" when the validators say that a transfer with that id, those
-- two accounts and that amount is written on the chain, and that it was
-- written after the row was. This server asks them at two moments: when
-- the payer's wallet says that it has sent the transfer, and by its own
-- clock, which runs once a minute and takes a row in its first ten
-- minutes at every run (src/site-payments/payment-clock.js). So a
-- payment is recorded whoever closes which page when. A row that is not
-- complete after ten minutes is no longer handed to the business; the
-- clock still asks about it, once right then and after that once an
-- hour, for seven more days, and deletes it then, when three validators
-- say that no such transfer is written: the validators keep a transfer
-- that they have approved until they write again, however long they
-- stand still, so a transfer can be written late, and its row is then
-- complete after all.
--
-- What these tables do not have, and why. site_pay_accounts and
-- site_pay_buttons have no index but their primary key, no trigger and no
-- updated_at: each of those would make this file lock its table against
-- writers at every update. site_payments has three indexes, so this file
-- does lock it against writers, last of all, after site_post_comments.
-- Of the tables that this file locks, a transaction of the code writes
-- that one last: the write that makes a payment complete locks the
-- payment's row first, which no run of this file waits for, then writes
-- its notification, and then changes the row
-- (src/site-payments/site-payments.queries.js has the whole order and
-- its reasons).
--
-- For a later block: an ALTER TABLE of site_payments would lock it whole,
-- and the write above holds a payment's row while it waits for
-- notifications: the two could wait in a ring.
--
-- The notifications check is widened by one kind, in the one drop-and-add
-- above and in the CREATE TABLE: sitePaymentReceived tells a business
-- that a payment on its site is complete.
--
-- The code of before this block names its columns and reads none of the
-- new tables, so it runs on a database that has the block. The code of
-- this block reads site_pay_accounts and site_pay_buttons at every read
-- of a business's site, so the block goes onto a database before that
-- code runs. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS site_pay_accounts (
  anopod_id  BYTEA PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  account_id BYTEA NOT NULL CHECK (octet_length(account_id) = 32)
);

COMMENT ON TABLE  site_pay_accounts            IS 'The account a business is paid into on its site (spec section 45), one row per business pod that has picked one. Written and deleted by /set-site-pay-account, by the business itself. /get-site hands the account''s id to every reader of a site whose license is paid, as payTo: a payer''s wallet needs it to build the transfer. /start-site-payment takes a payment only into this account. It has no index of its own, no trigger and no times: this file must never lock it against a writer (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_pay_accounts.anopod_id  IS 'The business pod: business_pods.anopod_id.';
COMMENT ON COLUMN site_pay_accounts.account_id IS 'The anos account that receives: one of the business pod''s own rows of anos_accounts, of any type, when it was picked.';

CREATE TABLE IF NOT EXISTS site_pay_buttons (
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  button_id  BYTEA       NOT NULL CHECK (octet_length(button_id) = 32),
  what       TEXT        NOT NULL CHECK (char_length(what) BETWEEN 1 AND 100),
  amount     BIGINT      NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (anopod_id, button_id)
);

COMMENT ON TABLE  site_pay_buttons            IS 'The pay buttons of the business sites (spec section 45), one row per button: what a payment is for and what one of it costs. Written by /create-site-pay-button, changed by /edit-site-pay-button and deleted by /delete-site-pay-button, by the business itself; a business has 20 at the most. /get-site hands them to every reader of a site that can be paid on, in the order they were made. A payment copies a button''s words into its own row, so a later change of a button changes no payment. It has no index but its primary key, whose first column is the business, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_pay_buttons.anopod_id  IS 'The business pod whose button it is: business_pods.anopod_id.';
COMMENT ON COLUMN site_pay_buttons.button_id  IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN site_pay_buttons.what       IS 'What a payment by this button is for, as the business typed it: 1 to 100 characters, plain text, not blank. In the clear, as a post''s text is.';
COMMENT ON COLUMN site_pay_buttons.amount     IS 'What one of it costs, in millionths of an anos. Above zero, and at most what 99 of it still fit a transfer''s amount.';
COMMENT ON COLUMN site_pay_buttons.created_at IS 'When the button was made. Set by default, never changed: the buttons are handed out by it, the oldest first.';

CREATE SEQUENCE IF NOT EXISTS site_payment_seq;

COMMENT ON SEQUENCE site_payment_seq IS 'The counter of the payments on business sites (spec section 45). site_payments.seq takes its next value, by the column''s default, when a payment''s row is written, and once more when the payment is marked complete. No route reads the counter itself.';

CREATE TABLE IF NOT EXISTS site_payments (
  transaction_id BYTEA       PRIMARY KEY CHECK (octet_length(transaction_id) = 32),
  seq            BIGINT      NOT NULL DEFAULT nextval('site_payment_seq'),
  anopod_id_to   BYTEA       NOT NULL CHECK (octet_length(anopod_id_to) = 32),
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  account_id     BYTEA       NOT NULL CHECK (octet_length(account_id) = 32),
  account_id_to  BYTEA       NOT NULL CHECK (octet_length(account_id_to) = 32),
  amount         BIGINT      NOT NULL CHECK (amount > 0),
  button_id      BYTEA       CHECK (octet_length(button_id) = 32),
  what           TEXT        CHECK (char_length(what) BETWEEN 1 AND 100),
  quantity       INTEGER     NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
  state          TEXT        NOT NULL DEFAULT 'processing' CHECK (state IN ('processing', 'complete', 'before')),
  chain_position BIGINT      CHECK (chain_position >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_at     TIMESTAMPTZ,
  unanswered     BOOLEAN     NOT NULL DEFAULT false,
  completed_at   TIMESTAMPTZ,
  CONSTRAINT site_payments_button_check
    CHECK (button_id IS NULL OR what IS NOT NULL),
  CONSTRAINT site_payments_open_pay_check
    CHECK (button_id IS NOT NULL OR quantity = 1),
  CONSTRAINT site_payments_complete_check
    CHECK ((state = 'complete') = (completed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS site_payments_seller_idx ON site_payments (anopod_id_to, seq DESC);
CREATE INDEX IF NOT EXISTS site_payments_payer_idx ON site_payments (anopod_id, created_at);
CREATE INDEX IF NOT EXISTS site_payments_open_idx ON site_payments (created_at) WHERE state = 'processing';

COMMENT ON TABLE  site_payments                IS 'The payments on the business sites (spec section 45), one row per payment. Written by /start-site-payment, by the payer''s session, before the payment''s transfer is sent to a validator. A row is "processing" until the validators say that its transfer is written, and "complete" from then on: /confirm-site-payment, which the payer''s wallet sends after the transfer, and this server''s own clock (src/site-payments/payment-clock.js), ask three validators and write the mark. A row whose transfer three validators place before the row itself gets a third state, "before": it is no payment, and it is kept. /list-site-payments hands a business its rows that are complete, and for ten minutes the ones that are still processing. A row that is still processing ten minutes and seven days after it began is deleted at an ask in which three validators answer and not one of them has a plain transfer with its id. No route changes what a row says of its payment. It has no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_payments.transaction_id IS 'The id of the payment''s transfer: the SHA-256 of the transfer''s payload, which the payer''s wallet works out when it builds the transfer. It names the link of the validators'' chain that the transfer becomes. One transfer is one payment (the primary key).';
COMMENT ON COLUMN site_payments.seq            IS 'The payment''s running number: the next value of the counter site_payment_seq, taken by the column''s default when the row is written, and taken anew when the payment is marked complete. A business''s payments are handed out by it, the highest first: a payment that is processing stands where it began, and one that is complete where it was completed, so a payment that is completed late is the newest then. The write that completes a payment, the mark "before", the release of a claim and the delete of a row that is given up also know by it that the row is still the one that was taken for the ask.';
COMMENT ON COLUMN site_payments.anopod_id_to   IS 'The business pod that is paid: business_pods.anopod_id.';
COMMENT ON COLUMN site_payments.anopod_id      IS 'The pod that pays: the session that sent /start-site-payment, never a value of the request. Its name is read from its own row whenever a payment is handed out; its picture is not handed out with a payment.';
COMMENT ON COLUMN site_payments.account_id     IS 'The anos account the payment leaves: a spending account of the paying pod (anos_accounts), as the request named it.';
COMMENT ON COLUMN site_payments.account_id_to  IS 'The anos account the payment arrives in: the business''s row of site_pay_accounts at the moment the payment began.';
COMMENT ON COLUMN site_payments.amount         IS 'The amount of the transfer, in millionths of an anos. For a payment by a pay button it is the button''s amount times the quantity, which /start-site-payment checks.';
COMMENT ON COLUMN site_payments.button_id      IS 'The pay button the payment was made by: site_pay_buttons.button_id as it stood then. Null for a payment by the open Pay, whose amount the payer typed.';
COMMENT ON COLUMN site_payments.what           IS 'What the payment is for: for a payment by a pay button the button''s words at that moment, copied, which are the words the payer''s wallet showed (/start-site-payment checks that); for a payment by the open Pay what the payer typed, or null when they typed nothing. 1 to 100 characters. The payer''s own words are handed to the business only once the payment is complete.';
COMMENT ON COLUMN site_payments.quantity       IS 'How many: 1 to 99 for a payment by a pay button, and 1 for a payment by the open Pay (site_payments_open_pay_check).';
COMMENT ON COLUMN site_payments.state          IS 'processing: the row is written and the validators have not said that the transfer is written. complete: three validators said that a plain transfer with this id, these two accounts and this amount is written on the chain, and that it was written after this row was, with ten minutes'' room for their clocks. A complete row never goes back. before: three validators said that such a transfer is written, and every one of them wrote it before this row was, by more than those ten minutes: the row is no payment. No list hands it out, nobody asks about it again, and it is never deleted.';
COMMENT ON COLUMN site_payments.chain_position IS 'The position of the transfer''s link on the validators'' chain, as the three validators answered it; null unless the payment is complete.';
COMMENT ON COLUMN site_payments.created_at     IS 'When the payment began: when its row was written. Set by default, never changed.';
COMMENT ON COLUMN site_payments.checked_at     IS 'When the row was last taken for an ask of the validators, by this server''s clock or by its payer''s own question; null until it was. The clock takes a row that is processing once a minute in its first ten minutes, unless its payer asked in the last fifty seconds, once right after those minutes, and then once an hour. A payer''s question takes it once in three seconds at the most, in its first ten minutes alone.';
COMMENT ON COLUMN site_payments.unanswered     IS 'True while the last ask that this server''s clock took the row for settled nothing: fewer than three validators answered, or the three did not agree. Such an ask does not count as the ask: the clock takes the row again fifty seconds after checked_at, at any age. The next taking of the row, by the clock or by its payer''s question, sets it back to false.';
COMMENT ON COLUMN site_payments.completed_at   IS 'When the payment was marked complete, by this server''s clock: the moment this server learned that the transfer is written, which is later than the moment the validators wrote it. Null unless the payment is complete (site_payments_complete_check).';

-- ---------------------------------------------------------------------------
-- The chat trade block: which escrow trade belongs to which marketplace
-- chat, in two new tables. The design is in
-- forclaude/marketplace-chat-trade-plan-1.md.
--
-- A marketplace chat is a private room about a listing. Its seller puts
-- anos in escrow for its buyer from the card at the top of the chat, and
-- both wallets read from the validators whether the anos are held. The
-- validators do not know the chat, so this server keeps which trade
-- belongs to which chat.
--
-- chat_room_trades is one row for each trade: the id of the trade's
-- transfer, which the seller's wallet knows as soon as it has built the
-- transfer, and the chat that the trade was started in.
-- /record-chat-trade writes the row BEFORE the transfer is sent, and the
-- wallet sends nothing when the row is not written. The id is the
-- primary key, so one trade stands on one chat and on no other. A wallet
-- shows in a chat only a trade whose id that chat holds here, or that a
-- message of before names (chat_trade_text_cut, below), so no trade that
-- is started after this block's first run shows in two chats. A row is
-- written with no question to the validators: a row whose transfer was
-- never sent stays, and shows nothing. /list-chat-rooms hands each
-- marketplace chat its ids as `trades`. The validators are asked about
-- a row's transfer later, and only for the anoScore: once a trader's
-- wallet says that the trade's anos were released (/confirm-chat-trade,
-- the anoScore block).
--
-- chat_trade_text_cut is one row, written once, by this block's first
-- run on a database: the highest position of chat_room_messages at that
-- moment, 0 on a database without messages. Before this block a wallet
-- found a chat's trade by the transaction id in a message of the chat,
-- which a member can also type by hand. A wallet still counts an id that
-- a message names when the message's position is at or below this
-- number, so that a chat of before keeps its trade, and it counts no
-- later message. Positions count across all rooms, so a room that is
-- made later has no message at or below the number. The INSERT below
-- finds the row there at every later run and writes nothing. It must
-- stay that way: a second, higher number would make messages count that
-- were typed after the first, and a typed id is what this block is there
-- against.
--
-- What chat_room_trades does not have, and why: no index by a statement
-- of its own, no trigger and no updated_at. Each of those would make
-- this file lock the table against writers at every update. Its two
-- indexes are made with the table, by the primary key and by the UNIQUE.
-- For the same reason no trigger numbers the chat when a row is
-- written: /record-chat-trade gives chat_rooms.people_seq its next value
-- itself (raiseRoomPeopleSeq in src/chat/chat.queries.js, which says
-- what must not stand before it in its transaction).
--
-- For a later block: an ALTER TABLE of chat_room_trades would lock it
-- whole, and the transaction of /record-chat-trade holds its new row
-- while it waits for chat_rooms: the two could wait in a ring.
--
-- The code of before this block reads neither table, so it runs on a
-- database that has the block. The code of this block reads both at
-- every read of a chat list, so the block goes onto a database before
-- that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS, and one INSERT that writes nothing the second time.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_room_trades (
  transaction_id BYTEA       PRIMARY KEY CHECK (octet_length(transaction_id) = 32),
  chat_room_id   BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  position       BIGINT      GENERATED ALWAYS AS IDENTITY,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chat_room_id, position)
);

COMMENT ON TABLE  chat_room_trades                IS 'The escrow trades of the marketplace chats, one row per trade: which chat a trade belongs to. Written by /record-chat-trade, by the chat''s seller, before the trade''s transfer is sent. One trade stands on one chat (the primary key), and a chat holds 20 at the most. /list-chat-rooms hands a marketplace chat its rows'' ids as `trades`, the oldest first, and a wallet shows in a chat only a trade that the chat holds here or that a message of before names (chat_trade_text_cut). A row is written with no question to the validators: one whose transfer was never sent stays. Once a trader''s wallet says that a trade''s anos were released, /confirm-chat-trade asks three validators about the row''s transfer, for the anoScore. No row is ever changed or deleted. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN chat_room_trades.transaction_id IS 'The id of the trade''s transfer: the SHA-256 of the transfer''s payload, which the seller''s wallet works out when it builds the transfer. It names the escrow trade on the validators.';
COMMENT ON COLUMN chat_room_trades.chat_room_id   IS 'The marketplace chat the trade was started in: chat_rooms.chat_room_id of a private room about a listing.';
COMMENT ON COLUMN chat_room_trades.anopod_id      IS 'The pod that stored the row: the chat''s seller, which is the owner of a listing that sells and the room''s creator for a listing that buys.';
COMMENT ON COLUMN chat_room_trades.position       IS 'Counts up with every row written, across all chats. Orders a chat''s trades: a wallet takes the first of them that the validators hold.';
COMMENT ON COLUMN chat_room_trades.created_at     IS 'When the row was written, which is before the trade''s transfer was sent. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS chat_trade_text_cut (
  only_row   BOOLEAN     PRIMARY KEY DEFAULT true CHECK (only_row),
  position   BIGINT      NOT NULL CHECK (position >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Written once. With the row there, the WHERE holds for no message, so
-- none is read; the statement then offers the number 0, and ON CONFLICT
-- drops it: nothing is written.
INSERT INTO chat_trade_text_cut (position)
SELECT COALESCE(max(position), 0) FROM chat_room_messages
 WHERE NOT EXISTS (SELECT 1 FROM chat_trade_text_cut)
ON CONFLICT (only_row) DO NOTHING;

COMMENT ON TABLE  chat_trade_text_cut            IS 'Up to which message a marketplace chat''s trade is still found by a transaction id in a message''s text: one row, written once, by the first run of db/schema.sql that has this table, and never changed. /list-chat-rooms hands its number to every marketplace chat as `tradeTextUntil`. A wallet counts an id that a message names only when the message''s position is at or below the number. Every later trade is found by its row of chat_room_trades alone, so an id that somebody types into a chat counts for nothing.';
COMMENT ON COLUMN chat_trade_text_cut.only_row   IS 'Always true, and the primary key: the table holds one row.';
COMMENT ON COLUMN chat_trade_text_cut.position   IS 'The highest chat_room_messages.position when the row was written, 0 for a database that had no message then.';
COMMENT ON COLUMN chat_trade_text_cut.created_at IS 'When the row was written. Set by default, never changed.';

-- ---------------------------------------------------------------------------
-- The keepers block: the photos that an anoPod keeps for a long time, in
-- two new tables, and the check of joy_files.content widened. The design
-- is in forclaude/keepers-plan-1.md.
--
-- A keeper is a photo that a member saves on their anoPod, or a video:
-- the videos block says how a video becomes a keeper, whose three sizes
-- are the video's still picture. For a photo, the wallet
-- sends it in three sizes. This server has each size drawn again by the
-- redraw server and has the AI server's two models work on the middle
-- size: Gemma 4 writes a few tags and a short text about it, and SigLIP 2
-- makes the 1,152 numbers by which a search finds a picture. Then this
-- server encrypts the three redrawn pictures to the anoPod's own public
-- key and writes them as one file to two buckets, one at Cloudflare and
-- one at Google. No picture is stored here: a row holds the file's name,
-- and a size is read back from Cloudflare by its place in the file.
--
-- keepers is one row for each keeper: whose it is, the name of its file,
-- how long each of the three encrypted sizes is, the day and time the
-- photo was taken, the place when the photo's file named one, what the
-- two models made of the photo, and when it was saved. Everything in a
-- row is in the clear, and it is what a search works with: this server
-- cannot open a photo that it has stored, so it reads the photo's row. A
-- photo's row is written once, by /add-keeper, after the file is in both
-- buckets, and a video's by the timer of the videos. No route changes or
-- deletes one.
--
-- keeper_tags is one row for each tag that a member put on a keeper, as
-- the member typed it, in the clear. A keeper has ten at the most. The rows are
-- written with the keeper's row, in one transaction.
--
-- What these tables do not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. The indexes are made
-- with the tables, by the primary keys and by the UNIQUEs. A keeper's id
-- stands last in each UNIQUE, so none of them refuses a row that the
-- primary key takes. keepers (anopod_id, taken_at, keeper_id) is the
-- order of a pod's list and the days of a search; keepers (anopod_id,
-- created_at, keeper_id) is the count of a pod's last 24 hours;
-- keeper_tags (anopod_id, tag, keeper_id) is a pod's tags, how often each
-- is used, and the keepers that carry a tag.
--
-- The check of joy_files.content is set here to the largest size that a
-- file of Joy's may have, 300,000 bytes; the CREATE TABLE above carries
-- the same check for a fresh database. When her wallet file outgrows the
-- number, it is raised in both places and in FILE_MAX_BYTES of
-- src/joy/joy.files.js. Idempotent: a drop-and-add of the check under
-- its one name, as the challenges check above.
--
-- The code of before this block reads neither of the new tables and
-- takes a file of Joy's of 100,000 bytes at the most, so it runs on a
-- database that has the block. The code of this block reads keepers at
-- every one of its five routes, so the block goes onto a database before
-- that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

ALTER TABLE joy_files DROP CONSTRAINT IF EXISTS joy_files_content_check;
ALTER TABLE joy_files ADD CONSTRAINT joy_files_content_check
  CHECK (octet_length(content) BETWEEN 1 AND 300000);

CREATE TABLE IF NOT EXISTS keepers (
  keeper_id       BYTEA            PRIMARY KEY CHECK (octet_length(keeper_id) = 32),
  anopod_id       BYTEA            NOT NULL CHECK (octet_length(anopod_id) = 32),
  file_name       TEXT             NOT NULL CHECK (file_name ~ '^[0-9a-f]{64}/[0-9a-f]{64}-[0-9a-f]{16}$'),
  thumbnail_bytes INTEGER          NOT NULL CHECK (thumbnail_bytes > 1629),
  medium_bytes    INTEGER          NOT NULL CHECK (medium_bytes > 1629),
  original_bytes  INTEGER          NOT NULL CHECK (original_bytes > 1629),
  taken_at        TIMESTAMP        NOT NULL,
  taken_known     BOOLEAN          NOT NULL,
  latitude        DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
  longitude       DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
  gemma_tags      TEXT[]           NOT NULL CHECK (cardinality(gemma_tags) BETWEEN 1 AND 12),
  gemma_text      TEXT             NOT NULL CHECK (char_length(gemma_text) BETWEEN 1 AND 1000),
  numbers         BYTEA            NOT NULL CHECK (octet_length(numbers) = 4608),
  created_at      TIMESTAMPTZ      NOT NULL DEFAULT now(),
  CONSTRAINT keepers_place_check
    CHECK ((latitude IS NULL) = (longitude IS NULL)),
  UNIQUE (anopod_id, taken_at, keeper_id),
  UNIQUE (anopod_id, created_at, keeper_id)
);

COMMENT ON TABLE  keepers                 IS 'The keepers, one row per keeper: a photo that a member keeps on their anoPod, or a video, whose row is written by the timer of the videos with the video''s still picture as its three sizes (the videos block; the video itself is the keeper''s row of videos). A photo''s row is written by /add-keeper, by the pod itself, after the photo''s three sizes were drawn again, encrypted to the pod''s own public key and written as one file to the bucket at Cloudflare and to the bucket at Google; and by a press of an anoTool''s button of the anoSkill make_keeper (/press-anotool-button), which makes a keeper of a photo that the tool saved: the photo''s sizes, opened with keys that the pod''s wallet handed over, are encrypted again and written to the same two buckets, and such a keeper has no tags of the member''s. The photo is not here: this server reads a size back from Cloudflare by the file''s name and the three lengths. Everything in a row is in the clear. /list-keepers, /get-keeper and /search-keepers hand a pod its own rows and nobody else''s; the place and the numbers are handed to nobody, and the model''s tags and text only to the AI server, which reads them at a search. The routes of anoShare hand the people in a circle that the pod shares a keeper with one size of the keeper''s file at a time, and of this row nothing but the keeper''s id (the block of anoShare). No row is ever changed or deleted. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN keepers.keeper_id       IS 'The keeper''s id: 32 random bytes that the pod''s wallet makes before it sends the photo, so that a photo which is sent a second time is stored once. An id that another pod holds is refused.';
COMMENT ON COLUMN keepers.anopod_id       IS 'The pod whose keeper it is: the session that sent /add-keeper or, for a video keeper, /start-video-upload, never a value of the request. A personal anoPod; a business pod has no keepers.';
COMMENT ON COLUMN keepers.file_name       IS 'The name of the keeper''s file, the same in both buckets: the pod''s id, a slash, the keeper''s id, a hyphen and 8 random bytes that this server makes at each try, all in hex. The random bytes keep a second try from writing over a file at Google, where this server''s key can only add.';
COMMENT ON COLUMN keepers.thumbnail_bytes IS 'How many bytes the encrypted thumbnail has. It lies first in the file. An encrypted size is 1,629 bytes longer than its picture: the fresh public key, the ML-KEM ciphertext, the iv and the tag.';
COMMENT ON COLUMN keepers.medium_bytes    IS 'How many bytes the encrypted 720-pixel picture has. It lies second in the file, right after the thumbnail.';
COMMENT ON COLUMN keepers.original_bytes  IS 'How many bytes the encrypted original has, the picture with its longer side at 4,096 pixels at the most. It lies last in the file.';
COMMENT ON COLUMN keepers.taken_at        IS 'The day and time the photo was taken, as the camera wrote them, with no time zone: a photo taken at 23:30 on 13 April reads 13 April wherever it is looked at. When the photo''s file named no day (taken_known is false), the day and time of the phone at the upload. A pod''s keepers are handed out by it, the newest first, and a search that names a time reads the keepers of those days.';
COMMENT ON COLUMN keepers.taken_known     IS 'Whether the photo''s file named the day and time: true, and taken_at is the camera''s; false, and taken_at is the phone''s own at the upload. As the wallet said it.';
COMMENT ON COLUMN keepers.latitude        IS 'Where the photo was taken, as its file named it: degrees north of the equator, south below zero. Null when the file named no place; set and null together with longitude (keepers_place_check). Nothing reads it.';
COMMENT ON COLUMN keepers.longitude       IS 'Degrees east of Greenwich, west below zero. Null when the file named no place.';
COMMENT ON COLUMN keepers.gemma_tags      IS 'The tags that the AI server''s model, Gemma 4, wrote about the 720-pixel picture when the keeper was saved: 1 to 12 short words or phrases, in English. A search reads them.';
COMMENT ON COLUMN keepers.gemma_text      IS 'The text that Gemma 4 wrote about the picture then: what the photo shows, with the writing in it that matters, 1 to 1,000 characters, in English. A search reads it.';
COMMENT ON COLUMN keepers.numbers         IS 'The 1,152 numbers that the AI server''s second model, SigLIP 2, made of the 720-pixel picture: 4,608 bytes, each number 32 bits with the low byte first, brought to the length one. A picture is close to a search''s words when the sum of the 1,152 products of its numbers and theirs is large.';
COMMENT ON COLUMN keepers.created_at      IS 'When the keeper was saved: when its row was written, by this server''s clock. Set by default, never changed. A pod saves KEEPERS_PER_DAY keepers in any 24 hours, counted from here.';

CREATE TABLE IF NOT EXISTS keeper_tags (
  keeper_id BYTEA    NOT NULL CHECK (octet_length(keeper_id) = 32),
  anopod_id BYTEA    NOT NULL CHECK (octet_length(anopod_id) = 32),
  position  SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 10),
  tag       TEXT     NOT NULL CHECK (char_length(tag) BETWEEN 1 AND 40),
  PRIMARY KEY (keeper_id, position),
  UNIQUE (anopod_id, tag, keeper_id)
);

COMMENT ON TABLE  keeper_tags           IS 'The tags that members put on their keepers, one row per keeper and tag, in the clear. Written in the transaction that writes the keeper''s row, by /add-keeper and, for a video keeper, by the timer of the videos. /list-keeper-tags hands a pod its own tags, the most used first; a keeper is handed out with its tags; and a search sends a pod''s tags to Anthropic with the sentence that is searched. No row is ever changed or deleted. It has no index by a statement of its own, no trigger and no times (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN keeper_tags.keeper_id IS 'The keeper that carries the tag: keepers.keeper_id.';
COMMENT ON COLUMN keeper_tags.anopod_id IS 'The pod whose keeper it is, as on the keeper''s own row: a pod''s tags are read by it.';
COMMENT ON COLUMN keeper_tags.position  IS 'The tag''s place among its keeper''s tags, from 1, in the order the wallet sent them. A keeper has 10 at the most.';
COMMENT ON COLUMN keeper_tags.tag       IS 'The tag as the member typed it: 1 to 40 characters, with no space around it. A keeper carries a tag once (the UNIQUE).';

-- ---------------------------------------------------------------------------
-- The anoTools block: the small apps that a member has in their anoPod, in
-- three new tables. It alters no table. The design is in
-- forclaude/anotools-plan-1.md.
--
-- An anoTool, or a tool, is one page of HTML and CSS, its buttons, and one
-- script or none (the block of the anoTools' script, further down). Each
-- button calls one anoSkill, such as "Save an entry", and this server
-- does that work. An entry is one thing that a tool saved at one press of
-- a button: one expense, one book, one card.
--
-- anotools is one row for each tool: whose it is, its title, icon and
-- colour, its page as two texts, the fields that one entry of it holds,
-- and its two settings. Everything in a row is in the clear.
--
-- anotool_buttons is one row for each button of a tool: the name that the
-- button carries in the page, the anoSkill that it calls, and that
-- anoSkill's settings. In the clear too.
--
-- anotool_entries is one row for each entry. What the entry says is
-- encrypted with the tool's key: 32 bytes that the pod's wallet works out
-- for that one tool, and that arrive in every signed request which reads
-- or writes an entry. This server encrypts and opens with that key while
-- the request runs and writes the key nowhere (src/crypto/tool-key.js),
-- so what an entry says cannot be read from this table. While a tool is
-- in use its entries stand readable in a table of their own (the block of
-- the anoTools' readable copies, further down). Readable here are whose
-- entry it is, when it was saved and when it ends.
--
-- No route carries a tool. A tool that a member adds from the anoStore
-- is a row of anotools with no page of its own, written by
-- /add-anostore-tool (the block of the anoStore, at the end of this
-- file). A member makes a tool, and changes one, by writing to Joy, the
-- wallet's AI, in the tool maker: this server checks
-- the tool that Joy hands over and writes the rows of anotools and
-- anotool_buttons itself, into the pod's draft, and it writes a kept
-- tool's rows anew when its member keeps a change (the block of the
-- tool maker, further down). One route deletes a tool for its member,
-- /delete-anotool: it deletes the tool's row and the rows of its
-- buttons. A draft's rows are deleted the same way when its change is
-- kept, when a hand-over for another thing takes its place, and by the
-- timer when the draft is 24 hours old. One column is written by
-- nothing and is null in every row: anotools.deleted_at.
-- anotools.shop_tool_id is written for a tool that a member added from
-- the anoStore (the block of the anoStore, at the end of this file) and
-- is null in every other row. The three columns
-- of an entry's photo, anotool_entries.numbers, file_name and
-- size_bytes, are written by a save that carries a photo and are null in
-- an entry without one. All five are in the tables from the start, so
-- that a table which holds rows is not altered on the day code begins to
-- write them. The block of the anoTools' photos, further down, says
-- what is done with a photo and who deletes an entry's row.
--
-- What these tables do not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. The indexes are made
-- with the tables, by the primary keys and by the UNIQUEs. An id stands
-- last in three of the UNIQUEs, so none of those refuses a row that the
-- primary key takes. anotools (anopod_id, created_at, tool_id) is a pod's
-- tools in the order in which they were made; anotool_buttons (tool_id,
-- name) is the button that a press names, and no tool has two buttons of
-- one name; anotool_entries (tool_id, saved_at, entry_id) is a tool's
-- entries in the order in which they were saved, which is how they are
-- read for the tool's readable copy and how they are counted;
-- anotool_entries (ends_at, entry_id) is the entries by the moment at
-- which they end.
--
-- The code of before this block reads none of the three tables, so it
-- runs on a database that has the block. The code of this block reads
-- anotools at every one of its routes, so the block goes onto a
-- database before that code runs. Stand-alone: no foreign keys.
-- Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anotools (
  tool_id      BYTEA       PRIMARY KEY CHECK (octet_length(tool_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  title        TEXT        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 40),
  icon         TEXT        NOT NULL CHECK (icon ~ '^[a-z][a-z0-9_]{0,39}$'),
  colour       TEXT        NOT NULL CHECK (colour ~ '^[a-z]{1,20}$'),
  html         TEXT        NOT NULL CHECK (octet_length(html) BETWEEN 1 AND 20000),
  css          TEXT        NOT NULL CHECK (octet_length(css) <= 20000),
  fields       JSONB       NOT NULL CHECK (jsonb_typeof(fields) = 'array'),
  keeps        TEXT        NOT NULL CHECK (keeps IN ('one_year', 'no_end')),
  full_photo   BOOLEAN     NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  shop_tool_id BYTEA       CHECK (octet_length(shop_tool_id) = 32),
  script       TEXT        NOT NULL DEFAULT '' CHECK (octet_length(script) <= 40000),
  libraries    JSONB       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(libraries) = 'array'),
  UNIQUE (anopod_id, created_at, tool_id)
);

COMMENT ON TABLE  anotools              IS 'The anoTools, one row per tool: a small app of a member''s own, which is one page of HTML and CSS, its buttons, and one script or none. An anoCloudTool, which several members use together, has its row here like every other tool, and one in anocloudtools. Everything in a row is in the clear. No route carries a tool. A row is written by this server when Joy, the wallet''s AI, hands a tool over in the tool maker and the check has taken it: as the pod''s draft, which its row of anotool_drafts marks, and written anew at each later hand-over for that draft. A tool that a member adds from the anoStore gets its row from /add-anostore-tool: it names the tool of the anoStore in shop_tool_id and has no page of its own (the block of the anoStore). When a member keeps a change of a kept tool, /keep-anotool writes the draft''s title, icon, colour, page, script, libraries, fields and two settings into the kept tool''s row; a row''s tool_id, anopod_id and created_at are never changed. /list-anotools hands a pod its own kept tools and the anoCloudTools that it is in, and /get-anotool one of those, and nobody else''s, /press-anotool-button does the work of one button of one, and /delete-anotool deletes the row of one, with the rows of its buttons. A tool whose deleted_at is set is handed out by no route. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotools.tool_id      IS 'The tool''s id: 32 random bytes. The tool''s key, with which its entries are encrypted, belongs to this id: the pod''s wallet works the key out for this one tool, that of an anoCloudTool out of the tool''s secret (anocloudtool_people.secret), and this server is handed it with a request and keeps it nowhere.';
COMMENT ON COLUMN anotools.anopod_id    IS 'The pod whose tool it is, in an anoCloudTool its owner''s. A personal anoPod; a business pod is handed no tool.';
COMMENT ON COLUMN anotools.title        IS 'The tool''s name, as its owner reads it: 1 to 40 characters.';
COMMENT ON COLUMN anotools.icon         IS 'The name of one of the wallet''s own icons, such as savings: small letters, digits and underscores. This server hands it out and does not read it.';
COMMENT ON COLUMN anotools.colour       IS 'The colour of the square behind the tool''s icon, by its name, such as purple. This server hands it out and does not read it.';
COMMENT ON COLUMN anotools.html         IS 'The tool''s page as HTML, 1 to 20,000 bytes. This server checks it before it is written (src/anotools/anotools.check.js), hands it as it lies here to the tool''s own pod, and in an anoCloudTool to the pods that are in it, and hands it to OpenAI when Joy reads the tool in the tool maker.';
COMMENT ON COLUMN anotools.css          IS 'The look of the tool''s page as CSS, at most 20,000 bytes; it can be empty. Handed out with the page.';
COMMENT ON COLUMN anotools.fields       IS 'What one entry of the tool holds: a JSON list of fields, each { name, label, kind, choices }. name is what a value is kept under, label is what the member reads, kind is text, number, day, choice or tags, and choices is the list of a choice field''s choices, empty for every other kind. In an anoCloudTool a field can also be of the kind person, a username, and each has who: everybody, or owner when the owner alone sees what the entries hold in it. A press that saves or changes an entry is held against the fields, and a filter, an order, a sum and a count go by them. For a button whose answer from a model fills boxes, the form of that answer is made from the fields of those boxes, and their names, labels, kinds and choices go to the model''s company with the question.';
COMMENT ON COLUMN anotools.keeps        IS 'How long the tool keeps what it saved: one_year or no_end. An entry of a tool that keeps one year gets its ends_at one year after it is saved; an entry of a tool with no end gets none.';
COMMENT ON COLUMN anotools.full_photo   IS 'Whether the tool keeps each photo at full size too. A save that carries a photo takes three sizes for a tool that has this set, the small picture, the 720-pixel picture and the full photo at 4,096 pixels at the most, and the first two alone for any other tool. Handed out with the tool.';
COMMENT ON COLUMN anotools.created_at   IS 'When the row was written, by this server''s clock. Set by default, never changed. A pod''s tools are handed out in this order, the oldest first.';
COMMENT ON COLUMN anotools.deleted_at   IS 'When the tool''s owner deleted the tool; null for a tool that stands. Nothing writes it: /delete-anotool deletes a tool''s row at once and sets no moment. A tool that has it set is handed out by no route, and no button of it can be pressed.';
COMMENT ON COLUMN anotools.shop_tool_id IS 'The tool of the anoStore that this tool was added from, by that tool''s id (anostore_tools.store_tool_id); null for every other tool. Written by /add-anostore-tool, when a member adds a tool of the anoStore, and never changed. A tool that has it set is an added tool: its page is the files of the tool of the anoStore, and its own row holds a page of one space, no fields, no button and no script, an icon and a colour that the wallet shows only where the tool''s own picture does not load, and the title that the tool of the anoStore had when it was added. The requests that name an added tool read the title of the tool of the anoStore itself, which an update can change (TITLE in src/anotools/anocloudtools.queries.js). What it saves is its data store (the block of the anoStore). The tool maker changes no such tool. The column''s name is from the anoStore''s earlier name, the anoShop.';

CREATE TABLE IF NOT EXISTS anotool_buttons (
  tool_id  BYTEA    NOT NULL CHECK (octet_length(tool_id) = 32),
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 20),
  name     TEXT     NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,19}$'),
  skill    TEXT     NOT NULL CHECK (skill ~ '^[a-z][a-z0-9_]{0,39}$'),
  settings JSONB    NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  PRIMARY KEY (tool_id, position),
  UNIQUE (tool_id, name)
);

COMMENT ON TABLE  anotool_buttons          IS 'The buttons of the anoTools, one row per button of a tool: which anoSkill the button calls, and with which settings. In the clear. No route carries a row. The rows of a tool are written by this server with the tool, all of them anew: at a hand-over of Joy''s in the tool maker, for the pod''s draft, and when a member keeps a change of a kept tool, where /keep-anotool puts the draft''s rows in the place of the kept tool''s. /get-anotool hands a pod the rows of a tool that it uses, /press-anotool-button reads the one row that a press names, or all rows of an anoCloudTool, and /delete-anotool deletes the rows of a tool with the tool''s own row. It has no index by a statement of its own, no trigger and no times (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_buttons.tool_id  IS 'The tool whose button it is: anotools.tool_id.';
COMMENT ON COLUMN anotool_buttons.position IS 'The row''s place among its tool''s rows, from 1. A tool has 20 at the most, and they are handed out in this order.';
COMMENT ON COLUMN anotool_buttons.name     IS 'The name that the button carries in the tool''s page: 1 to 20 small letters, digits or underscores, the first a letter. A press names its button by it, and a tool has no two rows of one name (the UNIQUE).';
COMMENT ON COLUMN anotool_buttons.skill    IS 'The anoSkill that the button calls, by its name in code, such as save_entry. /press-anotool-button runs save_entry, find_entries, change_entries, make_keeper, ask_small_model, ask_large_model, make_document, list_documents, make_layout and save_picture, and answers 400 anoskill not built for a row of any other name.';
COMMENT ON COLUMN anotool_buttons.settings IS 'The anoSkill''s settings for this button, a JSON object with fourteen keys: form, list, instruction, fills, answer, web_search, with_photo, sort_by, newest_first, delete, layout, stays, picture and keeps_form. With the button''s name and its anoSkill, which have columns of their own, a button''s row has sixteen keys. A key that the anoSkill does not use is null, an empty list or false. This server reads thirteen of them: of a row that finds entries, sort_by (the field, or day for the moment of the save, that the found entries are put in order by) and newest_first (true turns the order round); of a row that changes entries, delete (true: the press deletes them); of a row that asks a model, instruction (what the model is told to do), fills (the boxes of the form that the answer fills; with none, the answer is plain text), with_photo (true: a photo goes along) and web_search (true: the large model may search the web); of a row that makes a document, layout (the name of the layout that its documents are made with, or null when the member picks one in the form), stays (true: a finished document stays as it was made; false: it follows later changes of its layout and of its entries), and list (the list whose ticked entries go into the document); of a row that saves a picture of the tool''s own, picture (the picture''s name); and of a row that saves an entry or makes a document, keeps_form (true: the row''s form stays as it is after the button''s work; false or absent: the typed words of the form, and for a document of the list, are deleted with the save) and form and list (which form and which list those typed words belong to). It hands all fourteen out with the tool. A button of an anoCloudTool has two keys more, who and entries, which this server reads at every press: who may press it, everybody or owner, and on whose entries or documents it works, all, or own for those that the person who presses saved (src/anotools/anocloudtools.access.js).';

CREATE TABLE IF NOT EXISTS anotool_entries (
  entry_id   BYTEA       PRIMARY KEY CHECK (octet_length(entry_id) = 32),
  tool_id    BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  content    BYTEA       NOT NULL CHECK (octet_length(content) > 28),
  numbers    BYTEA       CHECK (octet_length(numbers) > 28),
  file_name  TEXT,
  size_bytes INTEGER[],
  saved_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at    TIMESTAMPTZ,
  change_number BIGINT   NOT NULL DEFAULT 0 CHECK (change_number >= 0),
  change_id  BYTEA       CHECK (octet_length(change_id) = 32),
  changed_by BYTEA       CHECK (octet_length(changed_by) = 32),
  changed_at TIMESTAMPTZ,
  UNIQUE (tool_id, saved_at, entry_id),
  UNIQUE (ends_at, entry_id)
);

COMMENT ON TABLE  anotool_entries            IS 'The entries of the anoTools, one row per entry: one thing that a tool saved at one press of a button. What the entry says is ciphertext under the tool''s key, which this server is handed with a press and writes nowhere, so it opens a row only during a press that carries the key. Whose entry it is, when it was saved and when it ends are in the clear. Written by /press-anotool-button, by the tool''s own pod, or in an anoCloudTool by a pod that is in it: a button of the anoSkill save_entry writes a row, one of change_entries writes a row''s content anew or, for a delete, sets a row''s ends_at to that moment, one of find_entries opens the tool''s rows for the tool''s readable copy when there is none (anotool_readable_entries), one of make_keeper reads one row, and one of ask_small_model or ask_large_model reads the name of the file and the lengths of the sizes of one row''s photo, for a question about that photo. Beside the buttons, a change of the tool that alters how long it keeps things moves the ends_at of its rows, at /keep-anotool and at a hand-over of the tool maker. A row whose ends_at has passed has ended: no route reads it, and the timer of the anoTools deletes it, after the file of its photo (src/anotools/anotools.timer.js). An entry is handed to its own pod, in the answer to a press, and in an anoCloudTool to the pods that are in the tool, as far as its settings let them see it, and to nobody else; at a question about a saved photo, the photo''s 720-pixel size goes to Anthropic or OpenAI. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_entries.entry_id   IS 'The entry''s id: 32 random bytes that the pod''s wallet makes before it sends the press, so that an entry which is sent a second time is saved once. An id that another tool holds is refused, and in an anoCloudTool one that another person saved.';
COMMENT ON COLUMN anotool_entries.tool_id    IS 'The tool that saved the entry: anotools.tool_id. It is bound into the encryption of content, so a row that is moved to another tool does not open.';
COMMENT ON COLUMN anotool_entries.anopod_id  IS 'The pod whose entry it is: the session that sent the press, never a value of the request. It is the pod of the entry''s tool, and in an anoCloudTool the pod in it that saved the entry; it stays when that pod leaves the tool.';
COMMENT ON COLUMN anotool_entries.content    IS 'What the entry says: the JSON text { "values": { ... } }, the entry''s values by the names of the tool''s fields, and for an entry with a photo { "values": { ... }, "photo": { ... } }, with the photo''s facts beside the values: the day and time it was taken, whether its file named them, the place, and the tags and the text that the AI server''s model wrote about it. Encrypted with the tool''s key by AES-256-GCM. The bytes are a random iv of 12 bytes, the ciphertext and the tag of 16 bytes. Authenticated with them are the label masterpod/tool-entry/v1, a slash, the word content, the tool''s id and the entry''s id. The values are at most 8,000 bytes as JSON; in an anoCloudTool those that everybody sees and those that the owner alone sees are each at most that.';
COMMENT ON COLUMN anotool_entries.numbers    IS 'The 1,152 numbers that the model SigLIP 2 made of an entry''s photo, 4,608 bytes, encrypted with the tool''s key as content is, with the word numbers in the place of the word content. Written by a save that carries a photo, and opened during a press that searches the tool by a sentence or that makes the photo a keeper. Null for an entry without a photo.';
COMMENT ON COLUMN anotool_entries.file_name  IS 'The name of the file of an entry''s photo, the same in the tools'' two buckets: the id of the pod that saved it, a slash, the tool''s id, a slash, the entry''s id, a hyphen and 8 random bytes that this server makes at each try, all in hex. The random bytes keep a second try from writing over or deleting the file of the first. In the clear. Written by a save that carries a photo; null for an entry without one.';
COMMENT ON COLUMN anotool_entries.size_bytes IS 'The lengths in bytes of the encrypted sizes of an entry''s photo, in the order in which they lie in the file: the small picture, the 720-pixel picture and, in a tool that keeps the full photo, the full photo. An encrypted size is 1,629 bytes longer than its picture. In the clear: a size is read back from Cloudflare by them. Written by a save that carries a photo; null for an entry without one.';
COMMENT ON COLUMN anotool_entries.saved_at   IS 'The moment of the save: when the row was written, by this server''s clock. Set by default and never changed, also when the entry''s values are changed. A tool''s entries are read in this order.';
COMMENT ON COLUMN anotool_entries.ends_at    IS 'The moment at which the entry ends: one year after saved_at for an entry of a tool that keeps one year (anotools.keeps), null for an entry of a tool with no end. When a change of the tool alters how long it keeps things, the ends of its entries are moved: an entry that had no end ends one year after the change, and an entry that had not ended loses its end (src/anotools/anotools.drafts.js). A member''s delete and the delete of the entry''s tool set it to the moment of the delete. An entry whose ends_at has passed has ended: every read of a tool leaves it out, and the timer of the anoTools deletes its row, after the file of its photo.';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' photos: the photo of an entry, the entries
-- that have ended and the timer that deletes them, in two new tables. It
-- alters no table by a statement of its own. The design is in
-- forclaude/anotools-plan-2.md.
--
-- An entry of an anoTool can hold one photo. The wallet sends it with
-- the press that saves the entry, in two or three sizes. This server has
-- each size drawn again by the redraw server and has the AI server's two
-- models work on the middle size, as for a keeper. Then it encrypts each
-- redrawn size to the anoPod's own public key and writes them as one
-- file to two buckets of the tools' own, one at Cloudflare and one at
-- Google. No picture is stored here. The entry's row, which the
-- anoTools block made with the columns for it, holds the file's name and
-- the lengths of the sizes in the clear, and, encrypted with the tool's
-- key, the photo's day and place, the model's words and SigLIP 2's
-- numbers.
--
-- An entry has ended when the moment in its ends_at has passed. Three
-- things make that so: a member's delete and /delete-anotool, which set
-- the moment to now, and the year of a tool that keeps one year, which
-- runs from the save, or from a change that made the tool keep one
-- year. From that moment no route reads the entry. Its row is deleted by the timer
-- of the anoTools (src/anotools/anotools.timer.js), which runs once a
-- minute on every masterpod: it takes ended entries, deletes the file of
-- each at Cloudflare and then at Google, and then the row.
--
-- anotool_photo_saves is one row for each photo that a pod saved into a
-- tool, written in the transaction that writes the entry's row. An
-- anoPod saves ANOTOOLS_PHOTOS_PER_DAY photos into its tools in any 24
-- hours, counted from these rows. The count cannot come from the
-- entries' own rows: a deleted entry's row is gone within a minute, and
-- a pod would get its photos back by deleting. The timer deletes a row
-- here when it is older than 24 hours.
--
-- anotool_timer is one row, written once, by this block's first run on a
-- database: the moment up to which the timer has looked for entries that
-- come within 30 days of their end. A tick of the timer takes the row,
-- writes one notification of the kind anotoolEntriesEnding for each tool
-- of which an entry came within 30 days of its end since that moment,
-- unless the tool's pod has one about that tool already, and sets the
-- row to now. A masterpod that finds the row held by another does
-- nothing, so three masterpods that tick at the same moment write a
-- notification once. The INSERT below finds the row there at every later
-- run and writes nothing.
--
-- The notifications check is widened by that one kind, in the one
-- drop-and-add above and in the CREATE TABLE.
--
-- What these tables do not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. The indexes are made
-- with the tables, by the primary keys and by the UNIQUE.
-- anotool_photo_saves (anopod_id, saved_at, entry_id) is the count of a
-- pod's last 24 hours; anotool_photo_saves (saved_at, entry_id) is the
-- rows that are older than 24 hours.
--
-- The code of before this block reads neither of the two tables, so it
-- runs on a database that has the block. The code of this block reads
-- anotool_timer at every tick of its timer and anotool_photo_saves at
-- every save that carries a photo, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys. Idempotent: IF
-- NOT EXISTS, and one INSERT that writes nothing the second time.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anotool_photo_saves (
  anopod_id BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  saved_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  entry_id  BYTEA       NOT NULL CHECK (octet_length(entry_id) = 32),
  PRIMARY KEY (anopod_id, saved_at, entry_id),
  UNIQUE (saved_at, entry_id)
);

COMMENT ON TABLE  anotool_photo_saves           IS 'The photos that pods saved into their anoTools in the last 24 hours, one row per photo. Written by /press-anotool-button, by a save that carries a photo, in the transaction that writes the entry''s row, and by a button that saves a picture of the tool''s own, in the transaction that writes the picture''s row: such a picture counts as one photo. A pod saves ANOTOOLS_PHOTOS_PER_DAY photos into its tools in any 24 hours, counted from these rows and not from the entries'' own, so that a photo still counts after its entry is deleted. In the clear; handed to nobody. No row is changed. The timer of the anoTools deletes a row when it is older than 24 hours. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_photo_saves.anopod_id IS 'The pod that saved the photo: the session that sent the press, never a value of the request.';
COMMENT ON COLUMN anotool_photo_saves.saved_at  IS 'When the photo was saved: the moment of its entry''s save, by this server''s clock. Set when the row is written, never changed. The 24 hours are counted from it.';
COMMENT ON COLUMN anotool_photo_saves.entry_id  IS 'The entry that the photo was saved with: anotool_entries.entry_id. The entry''s row can be gone while this row is still there. For a picture of a tool''s own it holds the picture''s id: anotool_pictures.picture_id.';

CREATE TABLE IF NOT EXISTS anotool_timer (
  only_row   BOOLEAN     PRIMARY KEY DEFAULT true CHECK (only_row),
  told_until TIMESTAMPTZ NOT NULL
);

-- Written once. With the row there, the SELECT hands out no row, and
-- nothing is written.
INSERT INTO anotool_timer (told_until)
SELECT now()
 WHERE NOT EXISTS (SELECT 1 FROM anotool_timer)
ON CONFLICT (only_row) DO NOTHING;

COMMENT ON TABLE  anotool_timer            IS 'The timer of the anoTools: one row, written once, by the first run of db/schema.sql that has this table. The timer takes the row at each tick, with a lock that waits for nobody, so of the masterpods that tick at the same moment one looks for the tools whose entries come within 30 days of their end and writes their notifications. Handed to nobody.';
COMMENT ON COLUMN anotool_timer.only_row   IS 'Always true, and the primary key: the table holds one row.';
COMMENT ON COLUMN anotool_timer.told_until IS 'The moment up to which the timer has looked for entries that come within 30 days of their end: the moment of the first run of db/schema.sql that has this table, and then of the last tick that looked. A tick tells the entries whose ends_at lies after this moment plus 30 days and no later than its own moment plus 30 days.';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' questions: the count of the questions that
-- a pod's tools ask a model, in one new table. It alters no table. The
-- design is in forclaude/anotools-plan-3.md.
--
-- A button of an anoTool can ask a model: the small model, which is
-- Anthropic's, or the large model, which is OpenAI's. The text of the
-- boxes of the tool's page, the photo that goes along and the model's
-- answer pass through this server's memory and are stored nowhere. What
-- is kept of a question is that it was asked, and what the company
-- counted for it.
--
-- anotool_usage is one row for each anoPod and day, by the clock of UTC:
-- how many questions the pod's tools asked each of the two models on
-- that day, the tokens that the two companies counted for them, and the
-- steps of the large model's web search that were a search. The rows
-- are a record of what a pod's tools asked: no limit is read from them,
-- and what a question costs counts toward the pod's total limit (the
-- block of the limits by cost). A question is counted with one
-- statement. A message to Joy in her own chat is counted in joy_usage and a
-- message in the tool maker in tool_maker_usage, neither of them here,
-- and a tool's question and its web searches are counted in neither of
-- those two tables. No row is deleted.
--
-- What this table does not have, and why: no index by a statement of its
-- own, no trigger and no times. Each of those would make this file lock
-- the table against writers at every update, and the row's day is its
-- time. The index is made with the table, by its primary key: the pod
-- and the day.
--
-- The code of before this block does not read the table, so it runs on a
-- database that has the block. The code of this block writes the table
-- at every question to a model, so the block goes onto a database before
-- that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anotool_usage (
  anopod_id           BYTEA   NOT NULL CHECK (octet_length(anopod_id) = 32),
  day                 DATE    NOT NULL,
  small_questions     INTEGER NOT NULL DEFAULT 0 CHECK (small_questions >= 0),
  small_input_tokens  BIGINT  NOT NULL DEFAULT 0 CHECK (small_input_tokens >= 0),
  small_output_tokens BIGINT  NOT NULL DEFAULT 0 CHECK (small_output_tokens >= 0),
  large_questions     INTEGER NOT NULL DEFAULT 0 CHECK (large_questions >= 0),
  large_input_tokens  BIGINT  NOT NULL DEFAULT 0 CHECK (large_input_tokens >= 0),
  large_cached_tokens BIGINT  NOT NULL DEFAULT 0 CHECK (large_cached_tokens >= 0),
  large_output_tokens BIGINT  NOT NULL DEFAULT 0 CHECK (large_output_tokens >= 0),
  large_searches      INTEGER NOT NULL DEFAULT 0 CHECK (large_searches >= 0),
  PRIMARY KEY (anopod_id, day)
);

COMMENT ON TABLE  anotool_usage                     IS 'The questions that the anoTools ask a model, one row per pod and day (UTC): how many questions the pod''s tools asked the small model and the large model on that day, the tokens that Anthropic and OpenAI counted for them, and the web searches that OpenAI made for them. Holds no text of a question, no photo and no answer. Written by /press-anotool-button, by a button of the anoSkill ask_small_model or ask_large_model: the question is counted before the company is asked, and the tokens are added when its answer has ended. No limit is read from it. In the clear; handed to nobody. No row is deleted. It has no index by a statement of its own, no trigger and no times (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_usage.anopod_id           IS 'The pod whose tools asked: the session that sent the press, never a value of the request.';
COMMENT ON COLUMN anotool_usage.day                 IS 'The day, in UTC, by this server''s clock.';
COMMENT ON COLUMN anotool_usage.small_questions     IS 'The questions that the pod''s tools asked the small model that day, over all its tools. Counted when a press has passed its checks, right before Anthropic is asked, so a refused press is not counted and a question whose answer then fails is.';
COMMENT ON COLUMN anotool_usage.small_input_tokens  IS 'The tokens in that Anthropic counted for those questions, summed. A question whose answer broke off before its end adds none.';
COMMENT ON COLUMN anotool_usage.small_output_tokens IS 'The tokens out that Anthropic counted for those questions, summed.';
COMMENT ON COLUMN anotool_usage.large_questions     IS 'The questions that the pod''s tools asked the large model that day, over all its tools. Counted as small_questions is, right before OpenAI is asked.';
COMMENT ON COLUMN anotool_usage.large_input_tokens  IS 'The tokens in that OpenAI counted for those questions without the ones that were read from its cache, summed. The tokens that OpenAI wrote to its cache for a question are among them. A question whose answer broke off before its end adds none.';
COMMENT ON COLUMN anotool_usage.large_cached_tokens IS 'The tokens in that OpenAI read from its cache for those questions, summed.';
COMMENT ON COLUMN anotool_usage.large_output_tokens IS 'The tokens out that OpenAI counted for those questions, the model''s thinking included, summed.';
COMMENT ON COLUMN anotool_usage.large_searches      IS 'The web searches that OpenAI made for those questions, summed: the steps of its search tool that were a search. 0 on a day without one. They are not counted among Joy''s web searches of the day.';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' documents: the layouts of a tool's documents,
-- the documents, a tool's own pictures and typed words, in four new
-- tables. It alters no table. The design is in
-- forclaude/anotools-plan-3-documents.md.
--
-- A document is what a button of the anoSkill make_document saves: what
-- the member typed into the boxes of a form, which entries go with it,
-- and a layout. A layout is the description of what a document looks
-- like: HTML and CSS under a name. The pod's wallet fills a layout for
-- the screen, and for a download this server hands the layout, the texts
-- and the document's pictures to the AI server, whose builder makes the
-- Word file. No file is stored: a Word file is built anew at every
-- download.
--
-- anotool_layouts is one row for each layout of a tool. A layout is a
-- part of its tool, as the tool's page is, and lies in the clear. A
-- button of the anoSkill make_layout has the large model write one from
-- a member's description, the AI server's builder checks it, and this
-- server writes the row: a new one, or the HTML and the CSS in the place
-- of the ones of that name. A tool holds 20 at the most.
--
-- anotool_documents is one row for each document. Its title and its
-- content are encrypted with the tool's key, as what an entry says is,
-- under a label of their own (src/crypto/tool-key.js), so a document
-- cannot be read from the database. Readable beside them are whose
-- document it is, when it was saved and when it ends. A document ends as
-- an entry does: one year after its save in a tool that keeps one year,
-- and never in a tool with no end; a change of how long the tool keeps
-- things moves the end, as it moves an entry's. A member's delete deletes the row at
-- once, /delete-anotool deletes the rows of its tool, and the timer of
-- the anoTools deletes the rows of the documents that have ended. A
-- document holds no photo: a photo's file belongs to its entry.
--
-- anotool_pictures is one row for each upload of a picture of a tool's
-- own, such as a logo, which the tool's page and its layouts show by its
-- name. A button of the anoSkill save_picture carries the picture in two
-- sizes. This server has both drawn again by the redraw server, encrypts
-- each to the anoPod's own public key, as it encrypts a photo's sizes,
-- and writes them as one file to the tools' two buckets. The AI server
-- is not asked about it. A new upload under a name gives the picture of
-- that name its end, and so does /delete-anotool; the timer then deletes
-- the file in both buckets, and then the row. A picture has no other
-- end. A tool holds 5 at the most, and an upload counts as one of the
-- pod's photos of 24 hours (anotool_photo_saves).
--
-- anotool_typed is one row for each form of a tool's page, and for each
-- of its lists, in which a member has typed or ticked something that is
-- not saved yet. The pod's wallet encrypts what stands there with a key
-- that this server is never handed, and sends it while the member types;
-- this server writes the bytes over the row and hands them back with the
-- tool, so that the words are there again after a dead phone and on
-- another device. A row is deleted when the wallet sends nothing for it,
-- in the transaction of a save or of a new document whose button empties
-- its form, and with its tool; and the tool maker deletes a draft's rows
-- when a hand-over changes the draft, and an ordinary kept tool's when a
-- change of it is kept. A pod has 40 rows in one tool at the most, and a
-- row has 100,000 bytes.
--
-- What these tables do not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. The indexes are made
-- with the tables, by the primary keys and by the UNIQUEs. An id stands
-- last in four of the UNIQUEs, so none of those refuses a row that the
-- primary key takes. anotool_layouts (tool_id, name) is a tool's layouts
-- by their names, and no tool has two layouts of one name;
-- anotool_documents (tool_id, saved_at, document_id) is a tool's
-- documents in the order in which they were made, and anotool_documents
-- (ends_at, document_id) is the documents by the moment at which they
-- end; anotool_pictures (tool_id, name, ended_at, picture_id) is a
-- tool's pictures by their names and ends, and anotool_pictures
-- (ended_at, picture_id) is the pictures by their end; anotool_typed
-- (tool_id, anopod_id, kind, name) is what one pod has typed into a tool,
-- by its kind and name.
--
-- The code of before this block reads none of the four tables, so it
-- runs on a database that has the block. The code of this block reads
-- anotool_layouts and anotool_typed whenever a tool opens, and its timer
-- reads anotool_documents at every tick, and anotool_pictures too while
-- a tool's photos are on, so the block goes onto a database before that
-- code runs. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anotool_layouts (
  tool_id    BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  name       TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  html       TEXT        NOT NULL CHECK (octet_length(html) BETWEEN 1 AND 20000),
  css        TEXT        NOT NULL CHECK (octet_length(css) <= 20000),
  written_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tool_id, name)
);

COMMENT ON TABLE  anotool_layouts            IS 'The layouts of the anoTools'' documents, one row per layout of a tool: the description of what a document looks like, as HTML and CSS under a name. A layout is a part of its tool and lies in the clear, as the tool''s page does: words that the model wrote into it, such as a school''s name, can be read here. Written by /press-anotool-button, by a button of the anoSkill make_layout, after the AI server''s builder has checked what the large model wrote: a new row, or the HTML and the CSS in the place of the ones of that name. And by the tool maker: a hand-over of Joy''s writes the layouts that it brings into the pod''s draft, after the same check, and /keep-anotool gives a kept tool the layouts of the draft that changes it. /get-anotool hands a pod the names of the layouts of a tool that it uses, a button of the anoSkill make_document copies one into a new document, /get-anotool-document and /download-anotool-document read one for a document that follows later changes, the AI server is handed one for a check and for a download, and OpenAI is handed one that Joy reads in the tool maker. /delete-anotool deletes the rows of a tool. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_layouts.tool_id    IS 'The tool whose layout it is: anotools.tool_id. A tool holds 20 layouts at the most.';
COMMENT ON COLUMN anotool_layouts.name       IS 'The layout''s name, as the member typed it or as Joy gave it in the tool maker: 1 to 40 characters, with no space around it and no line break. A tool has no two layouts of one name (the primary key), and a new layout under a name that is taken is written over the old one.';
COMMENT ON COLUMN anotool_layouts.html       IS 'The layout as HTML, 1 to 20,000 bytes: what stands inside a document''s body, with the parts that are filled in for a document. This server reads nothing in it: the AI server''s builder checks it before it is written here and again before every Word file.';
COMMENT ON COLUMN anotool_layouts.css        IS 'The look of the layout as CSS, at most 20,000 bytes; it can be empty.';
COMMENT ON COLUMN anotool_layouts.written_at IS 'When the layout was last written, by this server''s clock: when it was made, or when a new one took its place under the same name. The copy in a draft of a change has the moment of the kept tool''s layout as long as it reads the same. When the change of an anoCloudTool is kept, a layout that somebody had made meanwhile counts by it.';

CREATE TABLE IF NOT EXISTS anotool_documents (
  document_id BYTEA       PRIMARY KEY CHECK (octet_length(document_id) = 32),
  tool_id     BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  anopod_id   BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  title       BYTEA       NOT NULL CHECK (octet_length(title) > 28),
  content     BYTEA       NOT NULL CHECK (octet_length(content) > 28),
  saved_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at     TIMESTAMPTZ,
  UNIQUE (tool_id, saved_at, document_id),
  UNIQUE (ends_at, document_id)
);

COMMENT ON TABLE  anotool_documents             IS 'The documents of the anoTools, one row per document: what a button of the anoSkill make_document saved at one press. Its title and its content are ciphertext under the tool''s key, which this server is handed with a request and writes nowhere, so it opens a row only during a request that carries the key. Whose document it is, when it was saved and when it ends are in the clear. Written by /press-anotool-button, by the tool''s own pod, or in an anoCloudTool by a pod that is in it. A button of the anoSkill list_documents reads the titles of a tool''s rows, /get-anotool-document reads one row, and /download-anotool-document reads one row and hands what it says to the AI server, which builds the Word file and keeps nothing. /delete-anotool-document deletes one row, /delete-anotool the rows of a tool, and the timer of the anoTools the rows whose ends_at has passed (src/anotools/anotools.timer.js). No row is changed but in the moment at which it ends: when a change of the tool alters how long the tool keeps things, the ends of the tool''s documents are moved, at /keep-anotool for a kept tool and at a hand-over of the tool maker for a draft (src/anotools/anotools.drafts.js). A document is handed to its own pod, in an anoCloudTool also to the pods that its settings let see it, and to nobody else but the AI server for the length of a download. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_documents.document_id IS 'The document''s id: 32 random bytes that the pod''s wallet makes before it sends the press, so that a document which is sent a second time is made once. An id that another tool holds is refused, and in an anoCloudTool one that another person made.';
COMMENT ON COLUMN anotool_documents.tool_id     IS 'The tool that made the document: anotools.tool_id. It is bound into the encryption of title and content, so a row that is moved to another tool does not open. A tool holds ANOTOOLS_DOCUMENTS_PER_TOOL documents at the most.';
COMMENT ON COLUMN anotool_documents.anopod_id   IS 'The pod whose document it is: the session that sent the press, never a value of the request. It is the pod of the document''s tool, and in an anoCloudTool the pod in it that made the document.';
COMMENT ON COLUMN anotool_documents.title       IS 'The document''s title, 1 to 200 characters, with the spaces around it taken off: the text of the box title of the form that the document was made from. Encrypted with the tool''s key by AES-256-GCM. The bytes are a random iv of 12 bytes, the ciphertext and the tag of 16 bytes. Authenticated with them are the label masterpod/tool-document/v1, a slash, the word title, the tool''s id and the document''s id. It has a column of its own so that a list of documents opens the titles alone.';
COMMENT ON COLUMN anotool_documents.content     IS 'What the document says, a JSON text: boxes (the texts of at most 20 boxes of the form, of at most 20,000 characters together, each under its box''s name), list (the name of the list whose ticked entries went into it, or null), entryIds (the ids of at most 100 entries of the tool, in the order in which they stood in the list), layout (the document''s own copy of its layout: name, html and css), stays (whether the document stays as it was made), and, for a document that stays, entries (the values and the moment of the save of each of those entries, as they were when the document was made). Encrypted as title is, with the word content in the place of the word title. A photo is never copied into it: the file of a photo belongs to its entry.';
COMMENT ON COLUMN anotool_documents.saved_at    IS 'The moment of the save: when the row was written, by this server''s clock. Set by default and never changed. A tool''s documents are listed by it, the newest first.';
COMMENT ON COLUMN anotool_documents.ends_at     IS 'The moment at which the document ends: one year after saved_at for a document of a tool that keeps one year (anotools.keeps), null for a document of a tool with no end. A change of how long the tool keeps things moves it, as it moves an entry''s end (anotool_entries.ends_at). A document whose ends_at has passed has ended: every read leaves it out, and the timer of the anoTools deletes its row.';

CREATE TABLE IF NOT EXISTS anotool_pictures (
  picture_id BYTEA       PRIMARY KEY CHECK (octet_length(picture_id) = 32),
  tool_id    BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  name       TEXT        NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,19}$'),
  file_name  TEXT        NOT NULL,
  size_bytes INTEGER[]   NOT NULL CHECK (array_length(size_bytes, 1) = 2),
  saved_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ,
  UNIQUE (tool_id, name, ended_at, picture_id),
  UNIQUE (ended_at, picture_id)
);

COMMENT ON TABLE  anotool_pictures            IS 'The pictures of the anoTools'' own, one row per upload: a picture that a member put into a tool, such as a logo, which the tool''s page and its layouts show by its name. The picture is not here: its two sizes lie as one file in the tools'' two buckets, encrypted to the pod''s own public key, or for an anoCloudTool to the tool''s own, and this server reads a size back from Cloudflare by the file''s name and the two lengths. Everything in a row is in the clear. Written by /press-anotool-button, by a button of the anoSkill save_picture, by the tool''s own pod, or in an anoCloudTool by a pod that its settings let press that button. /get-anotool-pictures hands a pod the small size and the head of the 720-pixel size of each picture of a tool that it uses that has not ended, and /download-anotool-document opens the 720-pixel size of a picture in memory, with a key that the pod''s wallet hands over, for the AI server to build it into a Word file. A row whose ended_at is set has ended: no route reads it, and the timer of the anoTools deletes the file and then the row (src/anotools/anotools.timer.js). A shared tool does not carry a picture. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_pictures.picture_id IS 'The picture''s id: 32 random bytes that this server makes at the upload. It stands in the place of an entry''s id in the encryption of the two sizes, so that a wallet opens a picture as it opens a photo.';
COMMENT ON COLUMN anotool_pictures.tool_id    IS 'The tool whose picture it is: anotools.tool_id. A tool holds 5 pictures that have not ended at the most.';
COMMENT ON COLUMN anotool_pictures.anopod_id  IS 'The pod whose picture it is: the session that sent the press, never a value of the request. It is the pod of the picture''s tool, and in an anoCloudTool the pod in it that uploaded the picture.';
COMMENT ON COLUMN anotool_pictures.name       IS 'The picture''s name, from the row of the button that saved it (the key picture of anotool_buttons.settings): 1 to 20 small letters, digits or underscores, the first a letter. A tool has one picture of a name that has not ended: an upload under a name gives the picture of that name its end.';
COMMENT ON COLUMN anotool_pictures.file_name  IS 'The name of the picture''s file, the same in the tools'' two buckets: the pod''s id, a slash, the tool''s id, a slash, the picture''s id, a hyphen and 8 random bytes that this server makes at each try, all in hex. In the clear.';
COMMENT ON COLUMN anotool_pictures.size_bytes IS 'The lengths in bytes of the two encrypted sizes of the picture, in the order in which they lie in the file: the small picture and the 720-pixel picture. An encrypted size is 1,629 bytes longer than its picture. In the clear: a size is read back from Cloudflare by them.';
COMMENT ON COLUMN anotool_pictures.saved_at   IS 'The moment of the save: when the row was written, by this server''s clock. Set by default and never changed.';
COMMENT ON COLUMN anotool_pictures.ended_at   IS 'The moment at which the picture ended: when another upload took its place under the same name, or when its tool was deleted. Null for a picture that has not ended. A picture has no end date of its own, also in a tool that keeps one year. The timer of the anoTools deletes the file and the row of a picture that has ended.';

CREATE TABLE IF NOT EXISTS anotool_typed (
  tool_id    BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  kind       TEXT        NOT NULL CHECK (kind IN ('form', 'list')),
  name       TEXT        NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,23}$'),
  bytes      BYTEA       NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 100000),
  written_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tool_id, anopod_id, kind, name)
);

COMMENT ON TABLE  anotool_typed            IS 'The typed words of the anoTools, one row per tool, pod and form, and per tool, pod and list: what stands in the boxes of a form of a tool''s page, or which entries of a list are ticked, before the member has pressed a button. An ordinary anoTool has the rows of one pod, and an anoCloudTool those of everybody in it, each handed to its own pod alone. The bytes are ciphertext under a key of the pod''s wallet that this server is never handed, so this server cannot open a row. Which tool, which pod, which form or list, when and how many bytes are in the clear. Written by /save-anotool-typed, by a pod that uses the tool, over the row of its own that is there; /get-anotool hands a pod its own rows. A row is deleted when the wallet sends nothing for its form or list, in the transaction of a button of the anoSkill save_entry or make_document whose row does not keep its form, and by /delete-anotool with its tool. The tool maker deletes a tool''s rows too: a draft''s when a hand-over changes the draft, and an ordinary kept tool''s when a change of it is kept; at a kept change of an anoCloudTool they stay. A pod that leaves an anoCloudTool, or is removed from it, loses its rows. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_typed.tool_id    IS 'The tool in whose page the words were typed: anotools.tool_id. A pod has 40 rows in one tool at the most.';
COMMENT ON COLUMN anotool_typed.anopod_id  IS 'The pod whose words they are: the session that sent the request, never a value of the request. It is the pod of the tool, and in an anoCloudTool any pod that is in it.';
COMMENT ON COLUMN anotool_typed.kind       IS 'What the row is of: form, for the boxes of a form, or list, for the ticks of a list.';
COMMENT ON COLUMN anotool_typed.name       IS 'The name of the form or of the list in the tool''s page: 1 to 24 small letters, digits or underscores, the first a letter. A pod has one row of a kind and a name in one tool (the primary key).';
COMMENT ON COLUMN anotool_typed.bytes      IS 'What the wallet encrypted, 1 to 100,000 bytes: a form''s boxes or a list''s ticked entries, compressed and then encrypted with a key that the wallet works out for this one tool and that never leaves it. This server hands the bytes back as they came and reads nothing in them.';
COMMENT ON COLUMN anotool_typed.written_at IS 'When the row was last written, by this server''s clock: at each save of that form or list.';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' tool maker: the draft of a tool that Joy made
-- and that its member has not kept yet, and the tools that a pod kept in
-- the last 24 hours, in two new tables. It alters no table. The design is
-- in forclaude/anotools-plan-4.md.
--
-- A member makes an anoTool, and changes one, by writing to Joy, the
-- wallet's AI, in the wallet's tool maker. Joy hands a whole tool over,
-- this server checks it, and what passes the check is written as the
-- pod's draft: a tool like any other in anotools, anotool_buttons and
-- anotool_layouts, under an id of its own. The member tries the draft in
-- the wallet and then keeps it or throws it away. So from this block on
-- the rows of those three tables are written by this server: at a
-- hand-over, for the pod's draft, and when a member keeps a change of a
-- kept tool. No route carries a tool, so no tool gets around the check.
-- A tool that a member adds from the anoStore is written another way, by
-- /add-anostore-tool: its row of anotools holds no page and no script,
-- so there is nothing in it to check, and its files are its maker's (the
-- block of the anoStore, at the end of this file).
--
-- anotool_drafts is one row for each draft, and so one for each anoPod at
-- the most: which tool is the draft, whose it is, which kept tool it is a
-- change of, or none for a new tool, and the moment of Joy's last change
-- of it. The row is what marks a tool as a draft: /list-anotools leaves
-- such a tool out, and it counts toward neither of the two limits on
-- tools. It is deleted when the member keeps the tool, which stands as a
-- kept tool from then on; and with the draft when the member throws it
-- away, when its change is kept, when the kept tool that it changes is
-- deleted, and when the timer of the anoTools deletes it, 24 hours after
-- Joy's last change.
--
-- anotool_keeps is one row for each tool that a pod kept, written in the
-- transaction that keeps it. An anoPod keeps ANOTOOLS_TOOLS_PER_DAY tools
-- in any 24 hours, counted from these rows. The count cannot come from
-- the tools' own rows: a deleted tool's row is gone at once, and a pod
-- would get its tools of the day back by deleting. The timer deletes a
-- row here when it is older than 24 hours.
--
-- What these tables do not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. The indexes are made
-- with the tables, by the primary keys and by the UNIQUEs. anotool_drafts
-- (tool_id) is a draft by its id; anotool_drafts (anopod_id) is a pod's
-- draft, and no pod has two; anotool_drafts (changed_at, tool_id) is the
-- drafts by the moment of their last change, which the timer reads.
-- anotool_keeps (anopod_id, kept_at, tool_id) is the count of a pod's
-- last 24 hours; anotool_keeps (kept_at, tool_id) is the rows that are
-- older than 24 hours.
--
-- The code of before this block reads neither of the two tables, so it
-- runs on a database that has the block. The code of this block reads
-- anotool_drafts whenever a pod's tools are listed and at every tick of
-- its timer, so the block goes onto a database before that code runs.
-- Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anotool_drafts (
  tool_id    BYTEA       PRIMARY KEY CHECK (octet_length(tool_id) = 32),
  anopod_id  BYTEA       NOT NULL UNIQUE CHECK (octet_length(anopod_id) = 32),
  changes    BYTEA       CHECK (octet_length(changes) = 32),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (changed_at, tool_id)
);

COMMENT ON TABLE  anotool_drafts            IS 'The drafts of the anoTools'' tool maker, one row per draft: a tool that Joy, the wallet''s AI, made for a pod and that the pod''s member has not kept yet. The tool itself lies where every tool lies, in anotools, anotool_buttons and anotool_layouts, and what its member saved while trying it lies where every tool''s lies; this row is what marks it as a draft. A pod has one draft at the most (the UNIQUE). Written by /ask-tool-maker, when a tool that Joy hands over has passed the check: a new row for a new draft, and the moment of the last change set anew when the pod''s draft is changed where it stands. /get-anotool-draft hands a pod its own draft, and /list-anotools leaves a draft out. The row is deleted by /keep-anotool, when the member keeps the tool or keeps the change; by /delete-anotool, when the member throws the draft away or deletes the kept tool that it changes; by a hand-over for another thing, which deletes the draft first; and by the timer of the anoTools, 24 hours after Joy''s last change (src/anotools/anotools.timer.js). In the clear; handed to nobody but its own pod. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_drafts.tool_id    IS 'The draft''s id, which is a tool''s id: anotools.tool_id. 32 random bytes that this server makes when it writes a new draft. It stays when the draft is changed where it stands, and it is the kept tool''s id when a draft of a new tool is kept.';
COMMENT ON COLUMN anotool_drafts.anopod_id  IS 'The pod whose draft it is: the session that sent the message to Joy, never a value of the request. A pod has one draft at the most.';
COMMENT ON COLUMN anotool_drafts.changes    IS 'The kept tool that the draft is a change of, by its id: anotools.tool_id. Null for a draft of a new tool. A draft that changes a kept tool is a copy of that tool with the change, under an id of its own, and holds nothing of what the kept tool saved. When the member keeps the change, the kept tool takes the draft''s title, icon, colour, page, script, libraries, fields, two settings, buttons and layouts, and the draft is deleted.';
COMMENT ON COLUMN anotool_drafts.changed_at IS 'The moment of Joy''s last change of the draft, by this server''s clock: when the draft was written, and each time a later hand-over changed it where it stands. A draft waits 24 hours from this moment; then the timer of the anoTools deletes it, with what its member saved while trying it. Trying the draft does not move it.';

CREATE TABLE IF NOT EXISTS anotool_keeps (
  anopod_id BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  kept_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  tool_id   BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  PRIMARY KEY (anopod_id, kept_at, tool_id),
  UNIQUE (kept_at, tool_id)
);

COMMENT ON TABLE  anotool_keeps           IS 'The tools that pods kept in the last 24 hours, one row per kept tool. Written by /keep-anotool, when a member keeps a draft of a new tool, in the transaction that makes the draft a kept tool. A kept change of a tool writes no row. A pod keeps ANOTOOLS_TOOLS_PER_DAY tools in any 24 hours, counted from these rows and not from the tools'' own, so that a tool still counts after it is deleted. In the clear; handed to nobody. No row is changed. The timer of the anoTools deletes a row when it is older than 24 hours. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_keeps.anopod_id IS 'The pod that kept the tool: the session that sent /keep-anotool, never a value of the request.';
COMMENT ON COLUMN anotool_keeps.kept_at   IS 'When the tool was kept, by this server''s clock. Set when the row is written, never changed. The 24 hours are counted from it.';
COMMENT ON COLUMN anotool_keeps.tool_id   IS 'The tool that was kept: anotools.tool_id. The tool''s row can be gone while this row is still there.';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' script: a tool can have one script, which
-- Joy, the wallet's AI, writes in the tool maker when a member asks for
-- something that the parts of a tool's page cannot do by themselves.
-- anotools.script holds it, in the clear, beside the page's HTML and CSS.
-- The column is also inline in the CREATE TABLE of anotools above, for a
-- fresh database, after the column shop_tool_id; its comment is here only,
-- after the column exists on a live one. A tool that was made before the
-- column holds an empty text, which is a tool with no script. No index:
-- the column is read with its own row.
--
-- The code of before this block names its columns in every statement on
-- anotools, so it runs on a database that has the block: a tool that it
-- writes gets the empty text. The code of this block reads the column
-- whenever a tool is read whole, so the block goes onto a database before
-- that code runs. It alters one table and makes none. Idempotent: IF NOT
-- EXISTS.
-- ---------------------------------------------------------------------------

ALTER TABLE anotools ADD COLUMN IF NOT EXISTS script TEXT NOT NULL DEFAULT '' CHECK (octet_length(script) <= 40000);

COMMENT ON COLUMN anotools.script IS 'The tool''s one script as JavaScript, at most 40,000 bytes; an empty text for a tool that has none. Joy, the wallet''s AI, writes it in the tool maker. This server checks before it is written that it can be read as JavaScript (src/anotools/anotools.check.js), and never runs it. It hands it as it lies here, with the page, to the tool''s own pod, and in an anoCloudTool to each pod in it that has agreed to it, and to OpenAI when Joy reads the tool in the tool maker. Running it is the wallet''s, in the frame that shows the tool''s page.';

-- ---------------------------------------------------------------------------
-- The help block: a member asks the moderators for help, in two new
-- tables and one new column. The design is in
-- forclaude/help-button-plan-1.md.
--
-- A member whose anoPod is vouched and set up sends a help request, which
-- holds no word of theirs. The moderators see the help requests that are
-- pending and the ones that are current. One of them starts the help
-- chat, a private chat room with the member, and every other moderator
-- on the moderator list gets a help invite to it. A moderator ends the
-- chat, and HELP_CHAT_KEEP_DAYS days later, 30 unless the setting names
-- another number, the timer of the help chats deletes it
-- (src/help/help.timer.js).
--
-- help_requests is one row for each help request: who asked and when,
-- where it stands, which is pending, then current, then ended, which
-- moderator started the chat and when, and which moderator ended it and
-- when. help_requests_started_ended_check ties those four columns to the
-- status, so no row says current and names no moderator, and
-- help_requests_not_own_check holds that the member who asked neither
-- started nor ended the chat. help_requests_one_open allows a member one
-- row that is not ended. It is an exclusion constraint: a unique index
-- over the rows that are not ended, which can be declared inside the
-- table. An ended row is kept for good, as the record of who asked and
-- which moderators started and ended the chat.
--
-- help_invites is one row for each moderator's help invite to one help
-- chat: the chat's room key, wrapped for that moderator. It is written
-- when the chat is started, and deleted when that moderator joins the
-- chat, when the chat is ended, and when that moderator's appointment is
-- revoked (scripts/revoke.js). It is no row of chat_room_invites: nobody
-- accepts or declines it, and no notification is written for it.
--
-- chat_rooms.help_request_id is the help request that a room is the help
-- chat of, and null on every other room. It is the only tie between a
-- help request and its chat, and chat_rooms_help_request_id_key allows a
-- help request one chat. chat_rooms_help_check holds that a help chat is
-- a private room about no listing and no attestor case. The column and
-- the check are also inline in the CREATE TABLE of chat_rooms above, for
-- a fresh database, the column as the table's last; the index and the
-- column's comment are here only, after the column exists on a live one.
--
-- The notifications check is widened by one kind, helpChatStarted, in
-- the one drop-and-add above and in the CREATE TABLE.
--
-- What the two tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. Their indexes are
-- made with the tables: by the primary keys, and by the exclusion
-- constraint, whose index holds the rows that are not ended by the
-- member who asked. Every read of the pending and the current help
-- requests goes through that index.
--
-- The locks. Five requests lock the help request's row before anything
-- else: /start-help-chat and /end-help-chat for an update, and
-- /join-help-chat, /send-message in a help chat and /send-chat-photo in
-- a help chat as a share. So for one help request a start, a join, an
-- end, a message and a photo come one after the other where they have
-- to: no message and no photo is written after the end, and nobody joins
-- after it. A run of this file never locks the two tables,
-- so it never waits for such a lock. After that lock, those transactions
-- and the timer's take the tables that a run of this file does lock in
-- this file's own order: appointments, then notifications, then
-- chat_rooms, then the other chat tables. The triggers of the chat
-- change block write to chat_rooms after a member row and after a
-- message. So a transaction that writes one of those, and has no write
-- to chat_rooms before it, first takes the lock on chat_rooms that an
-- ordinary write takes (lockChatRoomsForWrite in src/help/help.queries.js):
-- one that held chat_room_members while it waited for chat_rooms would
-- hold what a run of this file asks for next, and the two would wait in
-- a ring. A read of anopods stands after the lock on appointments, which
-- a run of this file locks whole long before it locks anopods whole. And
-- a read of a chat table stands after the lock on chat_rooms, or is the
-- transaction's last statement.
--
-- For a later block: an ALTER TABLE of help_requests would lock it
-- whole, and the transactions above hold a row of it while they wait for
-- the other tables: the two could wait in a ring.
--
-- The code of before this block reads neither of the two tables, and it
-- names its columns in every statement on chat_rooms, so it runs on a
-- database that has the block: a room that it makes is no help chat. The
-- code of this block reads help_requests at every read of a chat list,
-- so the block goes onto a database before that code runs. Stand-alone:
-- no foreign keys. Idempotent: IF NOT EXISTS, and a drop-and-add of the
-- named check under its one name.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS help_requests (
  help_request_id BYTEA       PRIMARY KEY CHECK (octet_length(help_request_id) = 32),
  anopod_id       BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  status          TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'current', 'ended')),
  asked_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_by      BYTEA       CHECK (octet_length(started_by) = 32),
  started_at      TIMESTAMPTZ,
  ended_by        BYTEA       CHECK (octet_length(ended_by) = 32),
  ended_at        TIMESTAMPTZ,
  CONSTRAINT help_requests_started_ended_check CHECK (
    (started_by IS NULL) = (status = 'pending') AND (started_at IS NULL) = (status = 'pending')
    AND (ended_by IS NULL) = (status <> 'ended') AND (ended_at IS NULL) = (status <> 'ended')),
  CONSTRAINT help_requests_not_own_check CHECK (
    started_by IS DISTINCT FROM anopod_id AND ended_by IS DISTINCT FROM anopod_id),
  CONSTRAINT help_requests_one_open EXCLUDE USING btree (anopod_id WITH =) WHERE (status <> 'ended')
);

COMMENT ON TABLE  help_requests                 IS 'The help requests, one row per help request: a member asked the moderators for help. Written by /request-help, by the member''s own pod, as pending. /start-help-chat sets it to current, with the moderator who started the help chat, and /end-help-chat sets it to ended, with the moderator who ended it. It holds no word of the member''s. In the clear: the pending and the current rows are handed to the moderators, a member''s own row that is not ended to that member, and an ended row to nobody but through its chat''s entry of a chat list. A row is never deleted: an ended one is the record of who asked and which moderators started and ended the chat. A member has one row that is not ended (help_requests_one_open). It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN help_requests.help_request_id IS 'Random id, 32 raw bytes, made by this server when the member asks.';
COMMENT ON COLUMN help_requests.anopod_id       IS 'The member who asked: the session that sent /request-help, never a value of the request.';
COMMENT ON COLUMN help_requests.status          IS 'pending: the member waits for a moderator. current: a moderator has started the help chat. ended: a moderator has ended it. A row only moves forward, and an ended row is never changed.';
COMMENT ON COLUMN help_requests.asked_at        IS 'When the member asked. Set when the row is written, never changed. The moderators'' lists are in its order, the oldest first.';
COMMENT ON COLUMN help_requests.started_by      IS 'The moderator who started the help chat: the session that sent /start-help-chat. Null while the row is pending. Never the member who asked (help_requests_not_own_check).';
COMMENT ON COLUMN help_requests.started_at      IS 'When the help chat was started; null while the row is pending.';
COMMENT ON COLUMN help_requests.ended_by        IS 'The moderator who ended the help chat: the session that sent /end-help-chat. Null until the row is ended. Never the member who asked.';
COMMENT ON COLUMN help_requests.ended_at        IS 'When the help chat was ended; null until then. The timer of the help chats deletes the chat once this moment is HELP_CHAT_KEEP_DAYS days past.';

CREATE TABLE IF NOT EXISTS help_invites (
  help_request_id BYTEA       NOT NULL CHECK (octet_length(help_request_id) = 32),
  anopod_id       BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  hpke_key        BYTEA       NOT NULL CHECK (octet_length(hpke_key) BETWEEN 1 AND 4096),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (help_request_id, anopod_id)
);

COMMENT ON TABLE  help_invites                 IS 'The help invites, one row per moderator and help chat: the chat''s room key, wrapped for a moderator who was on the moderator list when the chat was started and did not start it. Written by /start-help-chat, in the transaction that makes the chat, one row for every other moderator. /join-help-chat deletes the caller''s row and writes the caller into the chat with its key; /end-help-chat deletes the rows that are left; scripts/revoke.js deletes the rows of a moderator whose appointment it ends. A moderator is told on its own line of /list-help-requests whether it has a row; nobody else is told. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN help_invites.help_request_id IS 'The help request whose chat the invite is to: help_requests.help_request_id.';
COMMENT ON COLUMN help_invites.anopod_id       IS 'The moderator the room key is wrapped for.';
COMMENT ON COLUMN help_invites.hpke_key        IS 'The room key wrapped to that moderator''s chat public keys (see chat_hpke.hpke_key), as the wallet of the moderator who started the chat sent it. This server cannot open it.';
COMMENT ON COLUMN help_invites.created_at      IS 'When the row was written: when the help chat was started. Set by default, never changed.';

ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS help_request_id BYTEA CHECK (octet_length(help_request_id) = 32);
ALTER TABLE chat_rooms DROP CONSTRAINT IF EXISTS chat_rooms_help_check;
ALTER TABLE chat_rooms ADD CONSTRAINT chat_rooms_help_check
  CHECK (help_request_id IS NULL OR (type = 'private' AND listing_id IS NULL AND case_id IS NULL));
CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_help_request_id_key ON chat_rooms (help_request_id) WHERE help_request_id IS NOT NULL;

COMMENT ON COLUMN chat_rooms.help_request_id IS 'The help request that the room is the help chat of: help_requests.help_request_id, 32 raw bytes. Null on every other room. Set by /start-help-chat when it makes the room, and never changed. A help request has one chat (chat_rooms_help_request_id_key), and a help chat is a private room about no listing and no attestor case (chat_rooms_help_check).';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' readable copies: the entries of the tools
-- that are in use, as text that PostgreSQL can read, in two new tables
-- and with one new collation. Its one ALTER is of its own second table,
-- for what CREATE TABLE has no words for. The design is in
-- forclaude/anocloudtools-plan-1.md.
--
-- What an entry says is ciphertext in anotool_entries, so PostgreSQL can
-- neither filter nor sort nor add up there. When a list of a tool is
-- asked for and the tool has no readable copy, this server opens all
-- entries of the tool with the key that the request carried and writes
-- them here. PostgreSQL makes every list from the copy, the first one
-- too. A save, a change and a delete of an entry write to the encrypted
-- row and to the copy in one transaction. The timer of the anoTools
-- (src/anotools/anotools.timer.js) deletes a copy five minutes after the
-- tool was last used.
--
-- anotool_readable_copies is one row for each tool that has a copy. It
-- is written last, in the transaction that writes the copy, so a copy
-- whose row is there is whole.
--
-- anotool_readable_entries is one row for each entry of those tools.
--
-- Both tables are UNLOGGED, and they have to stay so. PostgreSQL writes
-- the rows of an unlogged table into no write-ahead log, so no statement
-- finds them on the other two database servers, and pgBackRest leaves
-- such a table out of every backup. After a crash of PostgreSQL, and on a
-- server that becomes the leader, both tables are empty, both at the same
-- time, and the next list of a tool makes its copy anew. Never a table
-- that has to survive a crash may be tied to one of the two.
--
-- On the disk of the leading server there can be more than the tables
-- show. The files keep the bytes of a deleted copy until PostgreSQL
-- writes over them or cuts the files, and a large list can put some into
-- a temporary file while it runs. A leader that went down keeps what was
-- there until PostgreSQL starts on it again, which empties both tables.
--
-- PostgreSQL has a second place for what stands in a table: its
-- statistics (pg_statistic), for which it samples every table from time
-- to time and keeps whole values of it. That table is logged, so it
-- reaches the other servers and the backups, and it keeps the samples
-- after the rows are gone. So the four columns that hold what an entry
-- says have SET STATISTICS 0: PostgreSQL samples nothing of them. A
-- column that is ever added here and holds something readable needs the
-- same, before the first row is written. And PostgreSQL's own log must
-- not write down statements with their values, because the entries travel
-- to PostgreSQL as such values: log_statement stays none, and none of
-- log_min_duration_statement, log_min_duration_sample,
-- log_transaction_sample_rate and log_parameter_max_length_on_error is
-- set. A pg_dump of the leading server takes the rows of these two tables
-- along, unless it is told --no-unlogged-table-data.
--
-- What the two tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. The two primary
-- keys are their indexes. And no check on what an entry says: PostgreSQL
-- writes the row that fails a check into its own log.
--
-- The collation anotool_text is the order of the texts in a tool's
-- lists: that of a Thai dictionary, in which Latin letters stand as in
-- English and a number inside a text counts by its value. Two texts that
-- are alike to it are equal (deterministic = false), so that the order
-- of their saves decides between them.
--
-- The code of before this block reads neither of the two tables, so it
-- runs on a database that has the block. But what it saves, changes and
-- deletes is not in a copy that the code of this block made, and its
-- timer deletes no copy. So the two tables are emptied together, TRUNCATE
-- anotool_readable_copies, anotool_readable_entries, when the last server
-- has the code of this block, and also after a step back to the code of
-- before. The code of this block reads anotool_readable_copies at every
-- list, save, change and delete of a tool, so the block goes onto a
-- database before that code runs.
-- Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE COLLATION IF NOT EXISTS anotool_text (provider = icu, locale = 'th-u-kk-kn', deterministic = false);

COMMENT ON COLLATION anotool_text IS 'The order of the texts in the lists of the anoTools: that of a Thai dictionary, with Latin letters as in English, accents written in either of their two forms alike, and numbers inside a text by their value, so that "Box 2" stands before "Box 10".';

CREATE UNLOGGED TABLE IF NOT EXISTS anotool_readable_copies (
  tool_id    BYTEA       PRIMARY KEY CHECK (octet_length(tool_id) = 32),
  copy_id    BYTEA       NOT NULL CHECK (octet_length(copy_id) = 32),
  key_sha256 BYTEA       NOT NULL CHECK (octet_length(key_sha256) = 32),
  used_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  anotool_readable_copies            IS 'The tools that have a readable copy of their entries, one row per tool: the copy''s rows are in anotool_readable_entries, and a copy whose row is here is whole. Written by /press-anotool-button, by the first list of a tool that has none. The timer of the anoTools deletes a row, with the copy''s entries, five minutes after the tool was last used. A change of the tool in the tool maker and the delete of the tool delete them at once. UNLOGGED: on the leading database server alone, in no backup, and empty after a crash (the block''s head says more). Handed to nobody. It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_readable_copies.tool_id    IS 'The tool whose entries were copied: anotools.tool_id. A tool has one copy at the most.';
COMMENT ON COLUMN anotool_readable_copies.copy_id    IS 'The copy''s own id: 32 random bytes that this server makes for each copy. A list names the copy that it was put together for, so that it is never answered from a copy that was made after a change of the tool.';
COMMENT ON COLUMN anotool_readable_copies.key_sha256 IS 'The SHA-256 of the tool''s key with which the copy was made. A list, a save and a change that bring another key are refused. The key has 32 bytes that look random, so nobody can work it out from this.';
COMMENT ON COLUMN anotool_readable_copies.used_at    IS 'When the copy was last used, by this server''s clock: when it was made, or the last list, save, change or delete of an entry since. The five minutes are counted from it.';

CREATE UNLOGGED TABLE IF NOT EXISTS anotool_readable_entries (
  tool_id  BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  saved_at TIMESTAMPTZ NOT NULL,
  entry_id BYTEA       NOT NULL CHECK (octet_length(entry_id) = 32),
  ends_at  TIMESTAMPTZ,
  photo    BOOLEAN     NOT NULL,
  taken_at TEXT,
  says     JSONB       STORAGE EXTERNAL NOT NULL,
  folded   JSONB       STORAGE EXTERNAL NOT NULL,
  sorted   JSONB       STORAGE EXTERNAL NOT NULL,
  saved_by BYTEA       CHECK (octet_length(saved_by) = 32),
  PRIMARY KEY (tool_id, saved_at, entry_id)
);

-- No samples of what the entries say: the block's head says why.
ALTER TABLE anotool_readable_entries
  ALTER COLUMN taken_at SET STATISTICS 0,
  ALTER COLUMN says     SET STATISTICS 0,
  ALTER COLUMN folded   SET STATISTICS 0,
  ALTER COLUMN sorted   SET STATISTICS 0;

COMMENT ON TABLE  anotool_readable_entries           IS 'The entries of the tools that have a readable copy, one row per entry, READABLE: the one place in this database where an entry of a tool is not encrypted. (A photo''s facts stand readable in keepers too, once its member made it a keeper.) Every list, sum and count of a tool is made from these rows, and so is the choice of the photos that a search by a sentence looks through. Written by /press-anotool-button, with the row of the tool in anotool_readable_copies. A press that changes or deletes an entry does so here too, in the same transaction; an entry whose year is over stays here until the copy is deleted, and no list reads it. Deleted with the copy, five minutes after the tool was last used. UNLOGGED: on the leading database server alone, in no backup, and empty after a crash (the block''s head says more). An entry is handed to nobody but the tool''s own pod and, in an anoCloudTool, the pods that are in it, as far as the tool''s settings let them see it. It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anotool_readable_entries.tool_id   IS 'The tool that saved the entry: anotools.tool_id.';
COMMENT ON COLUMN anotool_readable_entries.saved_at  IS 'The moment of the save, as on the entry''s own row.';
COMMENT ON COLUMN anotool_readable_entries.entry_id  IS 'The entry: anotool_entries.entry_id.';
COMMENT ON COLUMN anotool_readable_entries.ends_at   IS 'The moment at which the entry ends, as on the entry''s own row; null for an entry of a tool with no end. A list leaves out an entry whose end has passed.';
COMMENT ON COLUMN anotool_readable_entries.photo     IS 'Whether the entry has a photo.';
COMMENT ON COLUMN anotool_readable_entries.taken_at  IS 'The day and time on which the entry''s photo was taken, YYYY-MM-DDTHH:MM:SS as a camera writes them; null for an entry without a photo. A search by a sentence that names days reads it.';
COMMENT ON COLUMN anotool_readable_entries.says      IS 'The entry''s values by the names of the tool''s fields, as a list hands them out: only fields that the tool has, and only values that have the form of their field''s kind. The character with the number 0, which PostgreSQL''s text cannot hold, is left out of a text. A long value is not compressed (STORAGE EXTERNAL): compressing took more than half of the time in which a copy of long texts is written.';
COMMENT ON COLUMN anotool_readable_entries.folded    IS 'The entry''s texts and tags as two texts are compared when capital and small letters count as the same, by the names of their fields, worked out by this server. A text or a list of tags that is the same in both forms stands in says alone.';
COMMENT ON COLUMN anotool_readable_entries.sorted    IS 'What a list is put in order by, by the names of the fields, worked out by this server: the tags of an entry as one text with commas between them, and a text that holds Thai digits with the digits 0 to 9 in their place; the first 100 characters of each. A list that goes by any other text takes the first 100 characters of the text in says.';

-- ---------------------------------------------------------------------------
-- The block of the anoCloudTools: anoTools that several members use
-- together, in three new tables, with new columns in three tables and a
-- wider key in one. The design is in forclaude/anocloudtools-plan-2.md.
--
-- An anoCloudTool is an anoTool in every way that the blocks above say:
-- its rows lie in anotools, anotool_buttons, anotool_layouts,
-- anotool_entries, anotool_documents, anotool_pictures and
-- anotool_typed. The member who had Joy make it is its owner, and
-- anotools.anopod_id names that member's pod. The owner invites other
-- members, and whoever accepts uses the tool with the owner: all of them
-- save into the same place. A tool that has a row in anocloudtools is an
-- anoCloudTool, from the first hand-over of Joy's to its delete, and a
-- tool that a member added from the anoStore for several people from the
-- moment it was added; no tool ever becomes one later, and none stops
-- being one.
--
-- Its key. An ordinary anoTool's key is worked out by the one wallet that
-- uses it. The key of an anoCloudTool has to be had by several wallets, so
-- the owner's wallet makes 96 random bytes, the tool's secret, from which
-- a wallet works out two things: the key with which the entries and the
-- documents are encrypted, and the private half of a key pair of the
-- tool's own, to which its photos are encrypted. Each person in the tool
-- has a copy of the secret that is encrypted for that person's anoPod, as
-- a private chat's room key is. This server holds those copies and can
-- open none, and is handed the key of the entries with each request that
-- reads or writes entries or documents, as with an ordinary anoTool. It
-- holds the key's SHA-256, so that a request which brings another key is
-- refused: one entry that was saved with another key would stop every
-- list of the tool.
--
-- anocloudtools is one row for each such tool: the public halves of its
-- key pair, the SHA-256 of the key of its entries, the names of fields that
-- were once the owner's alone and that a change took out, and the numbers
-- by which a wallet that shows the tool learns that something has changed.
--
-- anocloudtool_people is one row for each person in such a tool, the owner
-- among them: their copy of the secret, since when they are in it, what
-- they have agreed to, and two numbers of their own. Whoever has no row
-- here, and is not the owner, has nothing of the tool: every request asks
-- this table, and a press that writes asks it once more under the lock of
-- the tool's row, with which a person is taken off it.
--
-- anocloudtool_invites is one row for each invitation that waits for its
-- answer, with the copy of the secret that the person gets when they
-- accept. The row is deleted when they answer, when the owner withdraws it
-- and with the tool.
--
-- anotool_entries gets four columns: the number, the id, the pod and the
-- moment of the entry's last change. They are written in an anoCloudTool
-- alone. Two people can have one entry on the screen. A change and a
-- delete name the number that the wallet was shown for each entry, and
-- when an entry has another one now, somebody has changed it since and
-- nothing is written. The id is the request's own, so a change whose
-- answer was lost and that is sent again is found to be done.
--
-- anotool_readable_entries gets one column, the pod that saved the entry,
-- because a button of an anoCloudTool can be made to work on one's own
-- entries alone.
--
-- notifications gets two columns, a username and a tool's title, for the
-- five kinds of the anoCloudTools: the tool can be gone when such a
-- notification is read. They are null for every other kind. The check is
-- widened by the five kinds in the one drop-and-add above and in the
-- CREATE TABLE.
--
-- anotool_typed gets the pod into its primary key, because several people
-- type into one form of an anoCloudTool. The DO below changes the key
-- once, on a database that has the old one, and does nothing later.
--
-- The new columns and the wider key are also in the CREATE TABLEs above,
-- for a fresh database; the columns' comments are here only, after the
-- columns exist on a live one.
--
-- What the three tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. The indexes are
-- made with the tables, by the primary keys and by the UNIQUEs: the
-- UNIQUE (anopod_id, tool_id) of the people is the tools that a pod is in,
-- and the UNIQUE (anopod_id, invited_at, tool_id) of the invitations is a
-- pod's own in the order in which they came.
--
-- The code of before this block names its columns in every statement on
-- the four tables that the block changes, so it runs on a database that
-- has the block, but for one thing: it saves typed words under the old key
-- of anotool_typed, which is refused. A wallet sends them again at the
-- next change. The code of this block reads anocloudtools at every request
-- of a tool, so the block goes onto a database before that code runs.
-- Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS, and two DOs
-- that look first.
--
-- For a step back to the code of before, once there are anoCloudTools: that
-- code takes one for an ordinary anoTool of its owner's, whose wallet would
-- save into it with another key, so they are hidden first
-- (anotools.deleted_at), and that code needs the old key of anotool_typed
-- back. The file of before is never applied again: its check of the kinds of
-- notifications refuses the five new ones.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anocloudtools (
  tool_id          BYTEA   PRIMARY KEY CHECK (octet_length(tool_id) = 32),
  photo_key        BYTEA   NOT NULL CHECK (octet_length(photo_key) = 33),
  photo_key_pq     BYTEA   NOT NULL CHECK (octet_length(photo_key_pq) = 1568),
  key_sha256       BYTEA   NOT NULL CHECK (octet_length(key_sha256) = 32),
  tool_changes     INTEGER NOT NULL DEFAULT 0 CHECK (tool_changes >= 0),
  former_fields    TEXT[]  NOT NULL DEFAULT '{}',
  changes          BIGINT  NOT NULL DEFAULT 0 CHECK (changes >= 0),
  entries_change   BIGINT  NOT NULL DEFAULT 0 CHECK (entries_change >= 0),
  documents_change BIGINT  NOT NULL DEFAULT 0 CHECK (documents_change >= 0)
);

COMMENT ON TABLE  anocloudtools                  IS 'The anoCloudTools, one row per tool: an anoTool that its owner uses together with the members whom they invite. The tool itself lies in anotools and its tables, as every tool does, and this row is what makes it an anoCloudTool. Written by /ask-tool-maker, when the first hand-over of Joy''s writes the draft; a draft that is a change of a kept anoCloudTool gets a row of its own with the kept tool''s keys. Written by /add-anostore-tool for a tool of the anoStore that a member adds for several people. Deleted with the tool. Everything in it is in the clear. The wallets of the people in the tool are told the numbers, and the key''s SHA-256 and the public halves are handed to nobody. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocloudtools.tool_id          IS 'The tool: anotools.tool_id.';
COMMENT ON COLUMN anocloudtools.photo_key        IS 'The P-256 half of the public key of the tool''s own, 33 bytes compressed. This server encrypts every photo and every picture of the tool to it, whoever saves it, as it encrypts a photo of an ordinary anoTool to its pod''s own key; and for a tool that was added from the anoStore every blob of its data store (anostore_blobs). The owner''s wallet works the pair out of the tool''s secret. Never changed.';
COMMENT ON COLUMN anocloudtools.photo_key_pq     IS 'The ML-KEM-1024 half of that public key, 1,568 bytes. Never changed.';
COMMENT ON COLUMN anocloudtools.key_sha256       IS 'The SHA-256 of the key of the tool''s entries, as the owner''s wallet sent it when the tool was made. A request that brings a key with another SHA-256 is refused. The key has 32 bytes that look random, so nobody can work it out from this. Never changed. A tool that was added from the anoStore has no entries: its owner''s wallet sends the value all the same, and nothing reads it.';
COMMENT ON COLUMN anocloudtools.tool_changes     IS 'How often the tool itself has been changed: its page, script, fields, buttons or settings, by a kept change, or for a draft by a later hand-over of Joy''s. A press names the number with which its wallet opened the tool, and is refused when the tool has another one, because a button can have another meaning since.';
COMMENT ON COLUMN anocloudtools.former_fields    IS 'The names of the fields that were once the owner''s alone and that the tool does not have any more, because a change took them out. What the entries hold under such a name stays in them. When a later change brings the name back for everybody, the owner is told that everybody will see it (effectsOf in src/anotools/anotools.drafts.js). A name that the tool has again is not here.';
COMMENT ON COLUMN anocloudtools.changes          IS 'The number of the last change in what the tool saved. Each save, each change and each delete of entries gets one, and each new and each deleted document: its moment in milliseconds since the beginning of 1970, or one more than the last number where that is higher. So the numbers grow from change to change, and nobody reads from one how many changes there were. A change by the owner of nothing but fields that are the owner''s alone gets none. An entry''s change_number is one of these numbers.';
COMMENT ON COLUMN anocloudtools.entries_change   IS 'The number of the last of those changes that was one of entries.';
COMMENT ON COLUMN anocloudtools.documents_change IS 'The number of the last of those changes that was one of documents.';

CREATE TABLE IF NOT EXISTS anocloudtool_people (
  tool_id          BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  anopod_id        BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  secret           BYTEA       NOT NULL CHECK (octet_length(secret) = 1725),
  joined_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  agreed_script    BOOLEAN     NOT NULL DEFAULT false,
  agreed_ai        BOOLEAN     NOT NULL DEFAULT false,
  entries_change   BIGINT      NOT NULL DEFAULT 0 CHECK (entries_change >= 0),
  documents_change BIGINT      NOT NULL DEFAULT 0 CHECK (documents_change >= 0),
  PRIMARY KEY (tool_id, anopod_id),
  UNIQUE (anopod_id, tool_id)
);

COMMENT ON TABLE  anocloudtool_people               IS 'Who is in an anoCloudTool, one row per person and tool, the tool''s owner among them. Written by /ask-tool-maker for the owner, with the tool''s first draft, by /add-anostore-tool for the owner of a tool that was added from the anoStore, and by /answer-anocloudtool-invite for a person who accepts. Deleted by /leave-anocloudtool, by /remove-from-anocloudtool and with the tool. Every request for a tool that is not the caller''s own reads the caller''s row here, and without one the tool is not found. Who is in a tool is told to everybody in it; a copy of the secret is handed to its own person alone. An anoCloudTool has ANOTOOLS_PEOPLE_PER_TOOL people at the most, the open invitations counted with them. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocloudtool_people.tool_id       IS 'The anoCloudTool: anocloudtools.tool_id.';
COMMENT ON COLUMN anocloudtool_people.anopod_id     IS 'The person, by their anoPod. A personal anoPod with a finished setup; never a business pod.';
COMMENT ON COLUMN anocloudtool_people.secret        IS 'The person''s copy of the tool''s secret, 96 bytes encrypted to the chat public keys of their anoPod by a wallet: the owner''s own copy by the owner''s wallet when the tool was made, and everybody else''s by the owner''s wallet at the invitation. 1,725 bytes, in the form of a personal site''s key (site_follows.site_key). This server cannot open it.';
COMMENT ON COLUMN anocloudtool_people.joined_at     IS 'Since when the person is in the tool: when they accepted, or for the owner when the tool was made. Set by default, never changed.';
COMMENT ON COLUMN anocloudtool_people.agreed_script IS 'Whether the person has agreed that the tool''s script runs on their devices. Asked when they accept, and again when a kept change gives the tool its first script. Until then /get-anotool hands them nothing of a tool that has a script but the question. Not asked of the owner, who had Joy make the tool. A tool that was added from the anoStore has no script in its row, so nobody is asked.';
COMMENT ON COLUMN anocloudtool_people.agreed_ai     IS 'Whether the person has agreed that buttons of the tool send texts or photos from it to an AI company. Asked as agreed_script is.';
COMMENT ON COLUMN anocloudtool_people.entries_change   IS 'The number (anocloudtools.changes) of the last change of an entry that this person saved, whoever changed it. With it a wallet of somebody whom the tool''s settings show only their own entries is told of those changes and of no other.';
COMMENT ON COLUMN anocloudtool_people.documents_change IS 'The same for the documents that this person made.';

CREATE TABLE IF NOT EXISTS anocloudtool_invites (
  tool_id    BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  secret     BYTEA       NOT NULL CHECK (octet_length(secret) = 1725),
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tool_id, anopod_id),
  UNIQUE (anopod_id, invited_at, tool_id)
);

COMMENT ON TABLE  anocloudtool_invites            IS 'The invitations to anoCloudTools that wait for an answer, one row per tool and person. Written by /invite-to-anocloudtool, by the tool''s owner. Deleted by /answer-anocloudtool-invite, which puts a person who accepts on the list of people, by /withdraw-anocloudtool-invite and with the tool. Told to the person invited (/list-anotools) and to the owner (/list-anocloudtool-people). It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocloudtool_invites.tool_id    IS 'The anoCloudTool: anocloudtools.tool_id. A kept tool; nobody is invited into a draft.';
COMMENT ON COLUMN anocloudtool_invites.anopod_id  IS 'The person invited, by their anoPod. A person has one open invitation to a tool at the most (the primary key).';
COMMENT ON COLUMN anocloudtool_invites.secret     IS 'The copy of the tool''s secret for that person, as anocloudtool_people.secret holds it once they accept. This server cannot open it, and hands it to nobody before that.';
COMMENT ON COLUMN anocloudtool_invites.invited_at IS 'When the owner invited the person. Set by default, never changed.';

-- The new columns of the three tables, each added once. An ALTER TABLE
-- holds a table against every read and write for as long as this file
-- runs, also an ADD COLUMN IF NOT EXISTS that finds the column there. So
-- each of these looks first, and every later run leaves the tables alone.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'anotool_entries'::regclass AND attname = 'change_number') THEN
    ALTER TABLE anotool_entries
      ADD COLUMN change_number BIGINT NOT NULL DEFAULT 0 CHECK (change_number >= 0),
      ADD COLUMN change_id     BYTEA CHECK (octet_length(change_id) = 32),
      ADD COLUMN changed_by    BYTEA CHECK (octet_length(changed_by) = 32),
      ADD COLUMN changed_at    TIMESTAMPTZ;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'anotool_readable_entries'::regclass AND attname = 'saved_by') THEN
    ALTER TABLE anotool_readable_entries ADD COLUMN saved_by BYTEA CHECK (octet_length(saved_by) = 32);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'notifications'::regclass AND attname = 'tool_title') THEN
    ALTER TABLE notifications
      ADD COLUMN username   TEXT,
      ADD COLUMN tool_title TEXT;
  END IF;
END;
$$;

COMMENT ON COLUMN anotool_entries.change_number IS 'In an anoCloudTool the number (anocloudtools.changes) of the entry''s last change, or of its save when nobody has changed it since. A change and a delete name the number that the wallet was shown, and are refused when the entry has another one. 0 in an ordinary anoTool.';
COMMENT ON COLUMN anotool_entries.change_id     IS 'In an anoCloudTool the id of the entry''s last change: 32 random bytes that the wallet makes for each change, so that a change which is sent a second time is answered as done and not taken for somebody else''s. Null for an entry that nobody has changed, and in an ordinary anoTool.';
COMMENT ON COLUMN anotool_entries.changed_by    IS 'In an anoCloudTool the pod that changed the entry last: the session that sent the press. Null for an entry that nobody has changed, and in an ordinary anoTool.';
COMMENT ON COLUMN anotool_entries.changed_at    IS 'In an anoCloudTool the moment of the entry''s last change, by this server''s clock. Null for an entry that nobody has changed, and in an ordinary anoTool.';

COMMENT ON COLUMN anotool_readable_entries.saved_by IS 'The pod that saved the entry, as on the entry''s own row (anotool_entries.anopod_id). A list that works on the caller''s own entries alone, and a filter by who saved an entry, go by it.';

COMMENT ON COLUMN notifications.username   IS 'For the five kinds of the anoCloudTools, the username of the member who did what the notification tells: the owner for anocloudtoolInvite, anocloudtoolRemoved and anocloudtoolDeleted, and the member invited for anocloudtoolAccepted and anocloudtoolDeclined. Null for every other kind.';
COMMENT ON COLUMN notifications.tool_title IS 'For the same five kinds, the title that the tool had at that moment. Null for every other kind.';

-- One key changed, once: the pod goes into the primary key of the typed
-- words. The look at the old key keeps every later run from touching the
-- table.
DO $$
BEGIN
  IF (SELECT cardinality(conkey) FROM pg_constraint WHERE conrelid = 'anotool_typed'::regclass AND contype = 'p') = 3 THEN
    ALTER TABLE anotool_typed DROP CONSTRAINT anotool_typed_pkey, ADD PRIMARY KEY (tool_id, anopod_id, kind, name);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- The block of the tool maker's messages: the count of the messages that
-- a pod sends in the tool maker, in one new table. It alters no table.
-- The design is in forclaude/anotools-maker-model-plan-1.md.
--
-- In the tool maker a member has Joy make a tool, or change one. A
-- message there is the request /ask-tool-maker, and the model of OpenAI
-- that ANOTOOLS_MAKER_MODEL names answers it. The chat's words and the
-- member's memory file pass through this server's memory and are stored
-- nowhere. What is kept of a message is that it was sent, and what
-- OpenAI counted for it; and of a pod's last message also where it
-- stands, and Joy's answer to it as bytes that this server cannot open
-- (the block of the tool maker's last message).
--
-- tool_maker_usage is one row for each anoPod and day, by the clock of
-- UTC: how many messages the pod sent in the tool maker on that day, and
-- the tokens that OpenAI counted for them. Every message is counted,
-- also one that Joy answers in words alone, with one statement. The
-- rows are a record of what a pod sent: no limit is read from them, and
-- what a message costs counts toward the pod's tools limit and its
-- total limit (the block of the limits by cost). No row is deleted.
--
-- The code of before this block counts a message of the tool maker in
-- joy_usage, among the pod's messages to Joy, and adds its tokens there.
-- So a row of joy_usage of a day on which that code ran holds the tool
-- maker's messages and tokens too, and a row of a day on which only the
-- code of this block ran holds those of Joy's own chat alone.
--
-- What this table does not have, and why: no index by a statement of its
-- own, no trigger and no times, as anotool_usage has none, whose block
-- says why. The index is made with the table, by its primary key: the
-- pod and the day.
--
-- The code of before this block does not read the table, so it runs on a
-- database that has the block. The code of this block writes the table
-- at every message of the tool maker, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tool_maker_usage (
  anopod_id          BYTEA   NOT NULL CHECK (octet_length(anopod_id) = 32),
  day                DATE    NOT NULL,
  messages           INTEGER NOT NULL DEFAULT 0 CHECK (messages >= 0),
  input_tokens       BIGINT  NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      BIGINT  NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens  BIGINT  NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens BIGINT  NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  PRIMARY KEY (anopod_id, day)
);

COMMENT ON TABLE  tool_maker_usage                    IS 'The messages of the tool maker, one row per pod and day (UTC): how many messages the pod sent in the tool maker on that day, and the tokens that OpenAI counted for them. Holds no text of a message and nothing of a tool. Written by /ask-tool-maker: the message is counted before OpenAI is asked, and the tokens are added when its answer has ended. No limit is read from it. In the clear; handed to nobody. No row is deleted. It has no index by a statement of its own, no trigger and no times (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN tool_maker_usage.anopod_id          IS 'The pod that sent the messages: the session that sent them, never a value of the request.';
COMMENT ON COLUMN tool_maker_usage.day                IS 'The day, in UTC, by this server''s clock.';
COMMENT ON COLUMN tool_maker_usage.messages           IS 'The messages that the pod sent in the tool maker that day, every one of them, also one that Joy answered in words alone. Counted when a message has passed its checks, right before OpenAI is asked, so a refused message is not counted and a message whose answer then fails is.';
COMMENT ON COLUMN tool_maker_usage.input_tokens       IS 'The tokens in that OpenAI counted for those messages at the full price, summed: its count of the tokens in without the ones that were read from its cache or written to it.';
COMMENT ON COLUMN tool_maker_usage.output_tokens      IS 'The tokens out that OpenAI counted for those messages, the model''s thinking included, summed.';
COMMENT ON COLUMN tool_maker_usage.cache_read_tokens  IS 'The tokens in that OpenAI read from its cache for those messages, summed.';
COMMENT ON COLUMN tool_maker_usage.cache_write_tokens IS 'The tokens in that OpenAI wrote to its cache for those messages, summed.';

-- ---------------------------------------------------------------------------
-- The calls block: the video calls in chat rooms, in one new table. The
-- design is in forclaude/video-chat-plan-1.md.
--
-- A call is one session of video chat in a chat room: from the moment a
-- member starts it until the last person has left it, or until the
-- person who started it ends it for everybody. The wallets send
-- picture and sound to the media server, which runs LiveKit, and never
-- to this server. This server decides who may join a call, by an access
-- token that it signs (src/calls/).
--
-- chat_room_calls is one row for each call: the chat it was in, who
-- started it, when it started, and when it ended. It holds no row and no
-- column for a person who joins a call. /start-chat-call writes the row
-- after LiveKit has created the call. The end is written when this
-- server finds that LiveKit no longer has the call: by the timer of the
-- calls (src/calls/calls.timer.js), or by /join-chat-call or
-- /start-chat-call when somebody asks for the call before the timer came
-- to it. /end-chat-call, of the person who started the call, has
-- LiveKit close it and writes the end then. A row is never deleted.
--
-- chat_room_calls_one_running allows a chat one call whose end is not
-- written. It is an exclusion constraint: a unique index over the rows
-- with no end, which can be declared inside the table. Two starts in one
-- chat at the same moment write one row, and the second joins the call
-- of the first. Its index holds the running calls alone, and every read
-- of a chat's running call goes through it: /list-chat-rooms for each
-- room, and the timer's read of all of them.
--
-- A start and an end each give the chat's room its next people_seq
-- (raiseRoomPeopleSeq in src/chat/chat.queries.js), so /list-chat-rooms
-- hands the room whole, with its `call`, to the wallets of its members.
--
-- What the table does not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update.
--
-- The locks. A transaction that writes a row here writes to chat_rooms
-- after it and reads no table in between. A run of this file never
-- locks chat_room_calls, so it never waits for such a transaction, and
-- the transaction holds nothing that the run asks for: the two cannot
-- wait in a ring.
--
-- For a later block: an ALTER TABLE of chat_room_calls would lock it
-- whole, and the transactions above hold a row of it while they wait for
-- chat_rooms: the two could wait in a ring.
--
-- The code of before this block does not read the table, so it runs on a
-- database that has the block. The code of this block reads it at every
-- read of a chat list, so the block goes onto a database before that
-- code runs. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_room_calls (
  call_id      BYTEA       PRIMARY KEY CHECK (octet_length(call_id) = 32),
  chat_room_id BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  started_by   BYTEA       NOT NULL CHECK (octet_length(started_by) = 32),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at     TIMESTAMPTZ,
  CONSTRAINT chat_room_calls_one_running EXCLUDE USING btree (chat_room_id WITH =) WHERE (ended_at IS NULL)
);

COMMENT ON TABLE  chat_room_calls              IS 'The video calls of the chat rooms, one row per call: the chat, who started it, when it started and when it ended. Holds nobody who joined a call, and no picture and no sound. Written by /start-chat-call; the end by the timer of the calls, by a join or by /end-chat-call. Never deleted.';
COMMENT ON COLUMN chat_room_calls.call_id      IS 'Random id, 32 raw bytes, made by this server when the call starts. LiveKit on the media server knows the call by this id alone, and the wallets derive the call''s key from the chat''s key and this id.';
COMMENT ON COLUMN chat_room_calls.chat_room_id IS 'The chat the call is in: chat_rooms.chat_room_id of a private room that is about no listing and no attestor case and is no help chat.';
COMMENT ON COLUMN chat_room_calls.started_by   IS 'The pod that started the call: the session that sent /start-chat-call, never a value of the request. It is in charge of the call while the call runs: it alone can take a person out of it, turn another person''s microphone off and end it for everybody.';
COMMENT ON COLUMN chat_room_calls.started_at   IS 'When the call started: when its row was written, after LiveKit had created the call. Set by default, never changed.';
COMMENT ON COLUMN chat_room_calls.ended_at     IS 'When this server found that the media server no longer has the call, which is some seconds after the last person left it, or at once when the pod that started the call ended it for everybody. Null while the call is running.';

-- ---------------------------------------------------------------------------
-- The live streams block: the live streams of the sites, in two new tables.
-- The design is in forclaude/live-streams-plan-1.md.
--
-- A live stream is one session in which the owner of a site sends their
-- camera's picture and their microphone's sound to members who only
-- watch, from the request that starts it until it ends. It is a post on
-- the site: the post is written once the streamer's picture or sound is
-- at the media server, it arrives in the followers' anoBoxes like every
-- post, and it stays after the end. A business pod goes live while its
-- license is paid, and every anoPod with a finished setup can watch. A
-- personal anoPod goes live on its personal site, and only its followers
-- can watch. The wallets send and receive picture and sound at the media
-- server, which runs LiveKit, and never at this server. This server
-- decides who may go live and who may watch, by the access tokens that it
-- signs (src/live/, src/calls/calls.livekit.js). Nothing is recorded.
--
-- site_live_streams is one row for each live stream. /start-live-stream
-- writes it after LiveKit has created the room, with no post yet.
-- /announce-live-stream writes the post, once LiveKit says that the
-- streamer is in the room and sends, and puts the post's id and the
-- start into the row: from then on the live stream is announced. A live
-- stream that is never announced has no post, and no member sees it. The
-- end is written by /end-live-stream, by the owner's /delete-site-post
-- and a moderator's /take-down-site-post of the live stream's post, by
-- the timer of the calls (src/calls/calls.timer.js), and by a
-- /start-live-stream or a /watch-live-stream that finds the room gone. A
-- row is never deleted.
--
-- site_live_stream_viewers is one row for each member who watches a live
-- stream: the member's anoPod and a made-up id, which is the id that
-- LiveKit and every wallet in the room know that member by. A row is
-- written the first time /watch-live-stream lets a member in, and it is
-- in the clear. No route hands a row out. When a live stream ends, its
-- rows are counted, the number goes into site_live_streams.watched, and
-- the rows are deleted, all in the transaction that writes the end. So
-- this table holds who watches the live streams that are running, and
-- nobody who watched one that has ended.
--
-- site_live_streams_one_running allows a site one live stream whose end
-- is not written. It is an exclusion constraint, as the calls' is: a
-- unique index over the rows with no end, which can be declared inside
-- the table. The reads of the running live streams go through it: the
-- one of /check-anopod-status for every open wallet, and a site's own.
--
-- site_live_streams_room_open is an index and no rule: the id is the
-- primary key, so no two rows can ever break it. It holds the live
-- streams whose room LiveKit may still have, which are the running ones
-- and the ended ones whose room this server has not yet seen gone. The
-- timer reads exactly those rows at each of its runs, and the table
-- keeps every live stream there ever was. It is declared as an exclusion
-- constraint because that is the one way to declare an index over a
-- part of the rows inside a table.
--
-- What the two tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. site_posts gets
-- no column: a post's live stream is found by the post's id
-- (site_live_streams_post_id_key), because a new column would make this
-- file lock site_posts whole at every update, and the anoBox's reads
-- take the sites' tables in another order than this file locks them
-- (the personal sites block says so of its own text table).
--
-- The locks. A run of this file never locks either table, so it waits
-- for no transaction's row here. A transaction that writes the post of a
-- live stream locks the site's row first, as /create-site-post does,
-- then the live stream's row, then writes a new row of site_posts and,
-- for a personal site, of site_post_texts, and writes the live stream's
-- row last. The owner's delete and a moderator's take-down write their
-- row of site_posts first and end the live stream after it; the post of
-- an announce is a new row that neither of them can name yet. A
-- transaction that only ends a live stream, or that writes a viewer's
-- row, touches these two tables alone: it locks the live stream's row
-- first, then the viewers' rows. So no two of them wait for each other
-- in a ring.
--
-- For a later block: an ALTER TABLE of either table would lock it whole,
-- and the transactions above hold a row of site_posts while they wait
-- for a row here: the two could wait in a ring.
--
-- The code of before this block does not read the tables, so it runs on
-- a database that has the block. The code of this block reads
-- site_live_streams at every /check-anopod-status of a pod with a
-- finished setup and at every list of posts, so the block goes onto a
-- database before that code runs. Stand-alone: no foreign keys.
-- Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS site_live_streams (
  live_stream_id  BYTEA       PRIMARY KEY CHECK (octet_length(live_stream_id) = 32),
  anopod_id       BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  post_id         BYTEA       CHECK (octet_length(post_id) = 32),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at      TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  ended_by        TEXT        CHECK (ended_by IN ('streamer', 'streamer gone', 'not announced', 'room gone', 'post deleted', 'post taken down')),
  gone_since      TIMESTAMPTZ,
  no_sender_since TIMESTAMPTZ,
  watching        INTEGER     NOT NULL DEFAULT 0 CHECK (watching >= 0),
  watched         INTEGER     CHECK (watched >= 0),
  room_closed_at  TIMESTAMPTZ,
  CONSTRAINT site_live_streams_post_id_key UNIQUE (post_id),
  CONSTRAINT site_live_streams_one_running EXCLUDE USING btree (anopod_id WITH =) WHERE (ended_at IS NULL),
  CONSTRAINT site_live_streams_room_open EXCLUDE USING btree (live_stream_id WITH =) WHERE (room_closed_at IS NULL),
  CONSTRAINT site_live_streams_announced_check
    CHECK ((post_id IS NULL) = (started_at IS NULL)),
  CONSTRAINT site_live_streams_ended_check
    CHECK ((ended_at IS NULL) = (ended_by IS NULL) AND (ended_at IS NULL) = (watched IS NULL))
);

COMMENT ON TABLE  site_live_streams                 IS 'The live streams of the sites, one row per live stream: the site, its post once it is announced, when it started and ended and how it ended, since when the streamer is gone, how many were watching at the timer''s last run, and how many different members watched. Holds no picture and no sound, and nobody who watched. Written by /start-live-stream; the post by /announce-live-stream; the end by /end-live-stream, by a delete or a take-down of its post, by the timer of the calls, or by a request that finds the room gone. Never deleted. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_live_streams.live_stream_id  IS 'Random id, 32 raw bytes, made by this server when the live stream starts. LiveKit on the media server knows the live stream''s room by this id alone, and for a personal site the wallets derive the live stream''s key from the site''s secret and this id.';
COMMENT ON COLUMN site_live_streams.anopod_id       IS 'The site that is live: the id of its business pod, or of the personal anoPod whose personal site it is. The streamer is in the room under this id. A site has one live stream with no end at the most (site_live_streams_one_running).';
COMMENT ON COLUMN site_live_streams.post_id         IS 'The live stream''s post: site_posts.post_id, written by /announce-live-stream. Null until then, and for good for a live stream that was never announced. A post has one live stream at the most (site_live_streams_post_id_key); the lists of posts find a post''s live stream by this column.';
COMMENT ON COLUMN site_live_streams.created_at      IS 'When the row was written: /start-live-stream, after LiveKit had created the room. Set by default, never changed. A live stream that is not announced two minutes after it is ended by the timer.';
COMMENT ON COLUMN site_live_streams.started_at      IS 'When the live stream started for the members: the moment its post was written, which is site_posts.created_at of that post. Null until it is announced (site_live_streams_announced_check).';
COMMENT ON COLUMN site_live_streams.ended_at        IS 'When the live stream ended; null while it is running. For an end because the streamer was gone for two minutes it is the moment in gone_since, so that the wait is not counted into the live stream''s length. Set with ended_by and watched (site_live_streams_ended_check).';
COMMENT ON COLUMN site_live_streams.ended_by        IS 'How it ended: streamer (the owner''s /end-live-stream), streamer gone (the timer: the streamer was gone for two minutes), not announced (the timer: no post two minutes after the row was written), room gone (LiveKit no longer had the room, as after its restart), post deleted (the owner deleted the post), post taken down (a moderator took the post down).';
COMMENT ON COLUMN site_live_streams.gone_since      IS 'For a running live stream that is announced: the moment at which the timer first found the streamer gone, which is when LiveKit''s record says that the streamer is not in the room and LiveKit counts nobody there who sends; null while the streamer is there. The timer empties it when the streamer is back, and ends the live stream once it is two minutes old. /announce-live-stream empties it too.';
COMMENT ON COLUMN site_live_streams.no_sender_since IS 'For a running live stream that is announced: the moment at which the timer first found that LiveKit''s record says that the streamer is in the room while LiveKit counts nobody there who sends; null otherwise. LiveKit''s count of the people who send is a second sign beside its record of the streamer, which the timer asks for with GetParticipant: the record is written at events and could be left behind by one. Once this moment is two minutes old the timer ends the live stream, as it does for a streamer who is gone.';
COMMENT ON COLUMN site_live_streams.watching        IS 'How many viewers LiveKit counted in the room at the timer''s last run: its number of people, less one while LiveKit counts somebody who sends, which in a live stream only the streamer can. The lists of posts and /check-anopod-status hand it out for a post whose wallet is not connected to the live stream. 0 once the live stream has ended.';
COMMENT ON COLUMN site_live_streams.watched         IS 'How many different members watched: the number of rows that the live stream had in site_live_stream_viewers at the moment at which its end was written. Null while it is running.';
COMMENT ON COLUMN site_live_streams.room_closed_at  IS 'When this server saw that LiveKit no longer has the live stream''s room; null while LiveKit may still have it. After an end the timer sends DeleteRoom again at each of its runs until this is set. The timer reads the rows in which it is null (site_live_streams_room_open).';

CREATE TABLE IF NOT EXISTS site_live_stream_viewers (
  live_stream_id BYTEA       NOT NULL CHECK (octet_length(live_stream_id) = 32),
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  viewer_id      BYTEA       NOT NULL CHECK (octet_length(viewer_id) = 32),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (live_stream_id, anopod_id)
);

COMMENT ON TABLE  site_live_stream_viewers                IS 'Who watches the live streams that are running, one row per live stream and member: written the first time /watch-live-stream lets the member in, in the clear, and handed out by no route. When a live stream ends, its rows are counted into site_live_streams.watched and deleted, in the transaction that writes the end: the table holds nobody who watched a live stream that has ended. It has no index of its own and no trigger. Stand-alone; no foreign keys.';
COMMENT ON COLUMN site_live_stream_viewers.live_stream_id IS 'The live stream: site_live_streams.live_stream_id.';
COMMENT ON COLUMN site_live_stream_viewers.anopod_id      IS 'The member who watches: the session that sent /watch-live-stream, never a value of the request. A member has one row for a live stream, however often they leave and come back (the primary key). The streamer has none.';
COMMENT ON COLUMN site_live_stream_viewers.viewer_id      IS 'The made-up id under which this member is in the live stream''s room: 32 random bytes that this server made for this member in this live stream. It stands in the member''s access token in the place of the anoPod''s id, so that LiveKit, the streamer''s wallet and the other viewers'' wallets are told a made-up id and never who a viewer is. It is the same for every connection of the member to this live stream, so a second connection takes the place of the first.';
COMMENT ON COLUMN site_live_stream_viewers.created_at     IS 'When the member was first let in. Set by default, never changed.';

-- ---------------------------------------------------------------------------
-- The block of the anoTools' libraries: a tool's script can use
-- ready-made libraries, such as one that draws charts or one that makes
-- music. anotools.libraries holds the names of the libraries that a
-- tool's script uses, as a JSON list, in the order in which the wallet
-- runs them before the script. This server holds no library's file: the
-- wallet has them. The column is also inline in the CREATE TABLE of
-- anotools above, for a fresh database, as the table's last column; its
-- comment is here only, after the column exists on a live one. A tool
-- that was made before the column holds an empty list, which is a tool
-- that uses no library. No index: the column is read with its own row.
--
-- The code of before this block names its columns in every statement on
-- anotools, so it runs on a database that has the block: a tool that it
-- writes gets the empty list. The code of this block reads the column
-- whenever a tool is read whole, so the block goes onto a database before
-- that code runs. It alters one table and makes none, and its ALTER locks
-- anotools as the ALTER of the block of the anoTools' script does at
-- every run of this file. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

ALTER TABLE anotools ADD COLUMN IF NOT EXISTS libraries JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(libraries) = 'array');

COMMENT ON COLUMN anotools.libraries IS 'The names of the ready-made libraries that the tool''s script uses, as a JSON list of texts, in the order in which the wallet runs them before the script; an empty list for a tool that uses none. Joy, the wallet''s AI, names them when she hands the tool over, and this server checks each name against its own list before it is written (LIBRARIES in src/anotools/anotools.check.js). It hands the list out with the tool, as it lies here. No library''s file is here: the wallet has them.';

-- ---------------------------------------------------------------------------
-- The block of the tool maker's last message: where the last message
-- that a pod sent in the tool maker stands, in one new table. It alters
-- no table: the check on notifications.kind, further up, takes one kind
-- more, toolMakerAnswered, in the drop-and-add that is there.
--
-- A message in the tool maker is the request /ask-tool-maker. Joy's work
-- on it takes minutes, and this server carries it to its end whether the
-- wallet that sent it is still connected or not. A wallet that comes
-- back has to be told where the message stands, and the process of this
-- server that it asks can be another one than the process that works on
-- the message. So that is written here.
--
-- tool_maker_messages is one row for each anoPod: its last message in
-- the tool maker. /ask-tool-maker writes the row when it takes a
-- message, in the place of the row of the pod's message before. While
-- Joy works, the process that works on the message writes beat_at every
-- 5 seconds, and reads stop_asked with the same statement. When Joy's
-- work has ended, that process writes how it ended, and Joy's answer to
-- the member, encrypted to the pod's own key. /get-tool-maker-message
-- hands a pod its own row, and /stop-tool-maker sets stop_asked. The
-- timer of the anoTools deletes a row 24 hours after its message came
-- (src/anotools/anotools.timer.js).
--
-- A message is under way while its row says working and its beat_at is
-- less than 30 seconds old. A row that says working with an older
-- beat_at is one whose process has ended, as at a restart of this
-- server: it is handed out as failed, and the pod's next message takes
-- its place. While a message is under way, a second message of the same
-- pod is refused.
--
-- What the row holds of the message itself: nothing of the member's
-- words, which are stored nowhere, and Joy's answer as bytes that only
-- the pod's wallet can open.
--
-- What this table does not have, and why: no index by a statement of its
-- own, no trigger and no updated_at, as tool_maker_usage has none. The
-- index is made with the table, by its primary key, the pod.
--
-- The locks. /ask-tool-maker takes the pod's row of anopods, then
-- writes the pod's row of cost_limits, then the pod's row of
-- tool_maker_usage, then the pod's row here, in one transaction. Every
-- other write here is one statement on the pod's row alone, the timer's
-- one delete of the old rows, or a transaction that writes the pod's
-- row first and a new row of notifications after it. A run of this file
-- never locks the table.
-- So no two of them wait for each other in a ring.
--
-- The code of before this block does not read the table, so it runs on a
-- database that has the block. The code of this block writes the table
-- at every message of the tool maker, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tool_maker_messages (
  anopod_id  BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  message_id BYTEA       NOT NULL CHECK (octet_length(message_id) = 16),
  changes    BYTEA       CHECK (octet_length(changes) = 32),
  cloud      BOOLEAN     NOT NULL,
  state      TEXT        NOT NULL DEFAULT 'working' CHECK (state IN ('working', 'done', 'failed', 'stopped')),
  making     BOOLEAN     NOT NULL DEFAULT false,
  beat_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  stop_asked BOOLEAN     NOT NULL DEFAULT false,
  tool       BOOLEAN     NOT NULL DEFAULT false,
  answer     BYTEA,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ,
  CONSTRAINT tool_maker_messages_ended_check CHECK ((state = 'working') = (ended_at IS NULL))
);

COMMENT ON TABLE  tool_maker_messages            IS 'The last message that each pod sent in the tool maker, one row per pod: what it is about, where it stands, and Joy''s answer to it. Written by /ask-tool-maker when it takes a message, in the place of the row of the pod''s message before; while Joy works, by the process that works on the message, every 5 seconds; and by that process when Joy''s work has ended. /get-tool-maker-message hands a pod its own row, and /stop-tool-maker sets stop_asked. The timer of the anoTools deletes a row 24 hours after its message came. Holds nothing of the member''s words. Everything but answer is in the clear; handed to nobody but its own pod. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN tool_maker_messages.anopod_id  IS 'The pod that sent the message: the session that sent it, never a value of the request. A pod has one row.';
COMMENT ON COLUMN tool_maker_messages.message_id IS 'The message''s id, 16 random bytes that the pod''s wallet made for it and sent with /ask-tool-maker; this server makes them for a message that came with none. A wallet tells by it whether the row is about the message that it sent. The process that works on the message writes only the row that carries this id, and /stop-tool-maker stops only the message that it names.';
COMMENT ON COLUMN tool_maker_messages.changes    IS 'What the message is about: the kept tool that the member wants changed, by its id (anotools.tool_id), or null for a new tool.';
COMMENT ON COLUMN tool_maker_messages.cloud      IS 'What the message is about: true for an anoCloudTool, a new one or the kept one that is to be changed.';
COMMENT ON COLUMN tool_maker_messages.state      IS 'Where the message stands. working: Joy''s work is under way, or its process has ended without writing an end, which beat_at tells. done: her answer ended. failed: it failed. stopped: the member stopped it. A row that says working with a beat_at of 30 seconds ago or older is handed out as failed and counts as not under way.';
COMMENT ON COLUMN tool_maker_messages.making     IS 'True once Joy has begun to hand a tool over in the answer to this message.';
COMMENT ON COLUMN tool_maker_messages.beat_at    IS 'The moment at which the process that works on the message last wrote that it is still at work, by this server''s clock: every 5 seconds while Joy works. Not written after the end.';
COMMENT ON COLUMN tool_maker_messages.stop_asked IS 'True once the member has asked for a stop of this message, with /stop-tool-maker. The process that works on the message reads it every 5 seconds, with the statement that writes beat_at, and then stops its request to OpenAI.';
COMMENT ON COLUMN tool_maker_messages.tool       IS 'True when a hand-over of this message was taken and the pod''s draft is written.';
COMMENT ON COLUMN tool_maker_messages.answer     IS 'Joy''s answer to the member, encrypted to the pod''s own public key (chat_public_key and chat_public_key_pq of its anopods row) as a keeper''s photo is, with the label masterpod/tool-maker-answer/v1 and with that label, the pod''s id and the message''s id as authenticated data. This server cannot open it once it is written. Inside, as JSON: text, her words as far as they came, and for an answer that ended stop, how it ended: end, length or refused. Null while the message is under way, and for a message whose process ended without writing an end.';
COMMENT ON COLUMN tool_maker_messages.started_at IS 'When this server took the message, by its clock. The timer deletes the row 24 hours later.';
COMMENT ON COLUMN tool_maker_messages.ended_at   IS 'When Joy''s work on the message ended; null while it is under way, and for a message whose process ended without writing an end (tool_maker_messages_ended_check).';

-- ---------------------------------------------------------------------------
-- The videos block: a video that a member keeps on their anoPod, a
-- video in a post of a site, and a video in a chat, in four new tables,
-- and four new kinds of notification. It alters one check of
-- notifications and the one column of its own fourth table that CREATE
-- TABLE has no words for. The design is in
-- forclaude/video-in-the-wallet-plan-1.md, for a video keeper and for
-- everything that every kind of video shares, in
-- forclaude/video-in-the-wallet-plan-2.md, for a post's video, and in
-- forclaude/video-in-the-wallet-plan-3.md, for a chat's video.
--
-- A video keeper is a keeper: its row of keepers is written as a photo's
-- is, with the video's still picture as the keeper's three sizes. The
-- video itself is a second file in the keepers' two buckets, and its own
-- facts are its row of videos.
--
-- A post's video is a video in a post of a site: one video in a post
-- that has no picture. Its facts are its row of videos too, which names
-- the post, and the video itself lies here, in video_pieces, cut into
-- pieces of one megabyte. For a business site neither the pieces nor the
-- still picture are encrypted, as a business site's pictures are not.
-- For a personal site this server encrypts both to a key pair that the
-- owner's wallet made for that one video and whose private half this
-- server never has: the wallet of the owner and of every follower whom
-- the owner approved works that pair out from the site's secret.
--
-- A chat's video is a video that a member sends into a chat with one
-- person, a group chat or a public room: a private room that is about
-- no listing and no attestor case and is no help chat, or a public room.
-- Its facts are its row of videos, which names the chat, and the video
-- itself lies in video_pieces, as a post's does. This server encrypts
-- the pieces and the still picture to a key pair that the sender's
-- wallet made for that one video and whose private half this server
-- never has: the wallet of every member of the chat works that pair out
-- from the room's key (chat_hpke). A chat's messages are ciphertext
-- under that same key, so this server writes no message for a video and
-- reads none: the sender's wallet sends a message that names the video's
-- id when the phone's file is whole, and no table here says which
-- message that is. The sender deletes the video with /delete-video.
--
-- video_uploads is one row for each upload of a video: whose it is, what
-- the video is for, how many bytes of the phone's file have arrived, and
-- where the upload stands. The wallet sends the phone's file in parts,
-- and this server passes each part on to the converting server
-- (src/videos/videos.convert.js): no part is written here. When the file
-- is whole, the converting server converts it, and the timer of the
-- videos (src/videos/videos.timer.js) carries the upload to its end with
-- no request waiting for it: it writes the keeper, the post or a chat's
-- video, or refuses the upload. Before it writes a post or a chat's
-- video, it has six pictures of the video drawn again by the redraw
-- server and judged by the AI server, as the pictures of a post are
-- (src/pictures/scanner.js), and a video of which one picture is
-- stopped is refused. The row of a post's video holds the post's text
-- until the post is written: this server writes the post, so that the
-- member can close the wallet. The row of a chat's video names the
-- chat, for as long as the row is there. A row is deleted seven days
-- after its upload ended.
--
-- videos is one row for each video that is saved: whose it is, which
-- keeper or which post it is or which chat it was sent into, the name
-- of its file in the two buckets for a keeper, how long it is, what a
-- wallet needs to work out its key when it is encrypted, and for a
-- post's video and a chat's its still picture. Written once, in the
-- transaction that writes the keeper's row or the post's, and for a
-- chat's video in a transaction of its own. No route changes one. No
-- route deletes a keeper's: none deletes a keeper. A post's is deleted
-- with its post by the post's owner (/delete-site-post), in the same
-- transaction, with its pieces. When a moderator takes a post down,
-- both stay, as the post's pictures do, and no route hands them out. A
-- chat's is deleted by its sender (/delete-video), with its pieces.
--
-- video_pieces is one row for each piece of a post's video or of a
-- chat's: 1,048,576 bytes of the converted video, and what is left of
-- it in the last one. A piece of a personal site's video and of a chat's
-- is the piece's ciphertext with its tag of 16 bytes
-- (src/crypto/video-pieces.js). A player asks for a
-- video in byte ranges, and a range is read from the two pieces at the
-- most that hold its first bytes. The column is STORAGE EXTERNAL:
-- PostgreSQL does not try to compress a piece, which is video or
-- ciphertext and does not get smaller, and it reads a piece back
-- without unpacking it.
--
-- video_plays is one row for each play that is under way: a member
-- watches a video, and this server sends it, decrypting it as it sends
-- it when the video is encrypted. For an encrypted video the row holds
-- the key of that one video, which the member's wallet handed over for
-- the play. The row is the play's address: whoever names the row's 32
-- random bytes is sent the video. The row is deleted when the wallet says
-- that the play is over (/end-video-play), and by the timer five minutes
-- after the last request of the play and thirty minutes after its start,
-- whichever comes first.
--
-- video_plays is UNLOGGED, and it has to stay so. PostgreSQL writes the
-- rows of an unlogged table into no write-ahead log, so no statement
-- finds them on the other two database servers, and pgBackRest leaves
-- such a table out of every backup. After a crash of PostgreSQL, and on a
-- server that becomes the leader, the table is empty: a play that was
-- under way ends there, and the member's next tap starts a new one. Never
-- a table that has to survive a crash may be tied to it.
--
-- On the disk of the leading server there can be more than the table
-- shows. The file keeps the bytes of a deleted row until PostgreSQL
-- writes over them or cuts the file. And PostgreSQL has a second place
-- for what stands in a table: its statistics (pg_statistic), for which it
-- samples every table from time to time and keeps whole values of it.
-- That table is logged, so it reaches the other servers and the backups,
-- and it keeps the samples after the rows are gone. So the column that
-- holds the key has SET STATISTICS 0: PostgreSQL samples nothing of it.
-- And the key's column has no check: PostgreSQL writes the row that fails
-- a check into its own log. PostgreSQL's own log must not write down
-- statements with their values, because a key travels to PostgreSQL as
-- such a value: log_statement stays none, and none of
-- log_min_duration_statement, log_min_duration_sample,
-- log_transaction_sample_rate and log_parameter_max_length_on_error is
-- set. A pg_dump of the leading server takes the rows of this table
-- along, unless it is told --no-unlogged-table-data.
--
-- What the four tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. The indexes are
-- made with the tables, by the primary keys and by the UNIQUEs.
-- video_uploads (anopod_id, created_at, upload_id) is a pod's uploads,
-- and the count of the videos that a pod sent into posts and chats in
-- its last 24 hours; videos (keeper_id) is the video of a keeper, which
-- every list of keepers reads; videos (post_id) is the video of a post,
-- which every list of posts reads; videos (anopod_id, created_at, video_id) is the
-- count of a pod's video keepers of its last 24 hours; video_pieces
-- (video_id, number) is a video's pieces in their order. A chat's
-- video is read by its own id alone, which the message that names it
-- holds: no statement asks for the videos of a chat. The timer's own
-- reads go through the whole of video_uploads and video_plays, which are
-- small: an upload's row is deleted seven days after its end, a play's
-- after minutes.
--
-- The locks. /start-video-upload takes the pod's row of anopods and then
-- writes rows of video_uploads, in one transaction. The timer's write of
-- a keeper takes the pod's row of anopods, then writes the upload's row,
-- keepers, keeper_tags, videos and notifications, in one transaction, in
-- that order. The timer's write of a post writes the upload's row, the
-- video's pieces and the notification first, then takes the site's row
-- (business_pods or personal_sites) as /create-site-post does, and with
-- it held writes site_posts, site_post_texts and videos: so a site's
-- posts are committed in the order of their running numbers, whichever
-- route wrote them, and the pieces, which take the longest, are written
-- before the site's row is held. The notification comes before the
-- site's tables because a run of this file locks notifications before
-- it locks them: a write that takes them in the file's order cannot
-- wait in a ring with a run of the file (src/sites/personal.queries.js
-- says it for the sites' own writes). /delete-site-post deletes a post's
-- rows of video_plays, video_pieces and videos after it has removed the
-- post. The timer's write of a chat's video writes the upload's row,
-- the video's pieces and its row of videos, in one transaction, and
-- touches no other table. /delete-video takes the upload's row first,
-- as that write does, so the two come one after the other; then it
-- takes the video's row and deletes the rows of video_plays,
-- video_pieces and videos, and it touches no other table either. A
-- refusal writes the upload's row and then its notification, in one
-- transaction; a chat's video has no notification. Every other write
-- here is one statement. A run of this file never locks one of the four
-- tables, apart from the one run that adds
-- video_uploads.still_milliseconds, of which the block of a video
-- keeper's still picture further down tells. So no two of them wait for
-- each other in a ring.
--
-- The check on notifications.kind is widened by four kinds:
-- videoKeeperSaved tells a pod that its video is among its keepers, and
-- videoKeeperRefused tells it that its video was not saved;
-- videoPostSaved tells a pod that its video is posted on its site, and
-- videoPostRefused tells it that its video was not posted. All four are
-- written by the timer of the videos. They are also in the one
-- drop-and-add above and in the CREATE TABLE. A chat's video has no
-- kind of notification: the chat's own page shows where it stands.
--
-- The code of before this block reads none of the four tables, so it
-- runs on a database that has the block. The code of this block reads
-- videos at every list of keepers and at every list of posts, so the
-- block goes onto a database before that code runs. Stand-alone: no
-- foreign keys, to the chats' tables neither. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS video_uploads (
  upload_id      BYTEA       PRIMARY KEY CHECK (octet_length(upload_id) = 32),
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  purpose        TEXT        NOT NULL CHECK (purpose IN ('keeper', 'post', 'chat')),
  chat_room_id   BYTEA       CHECK (octet_length(chat_room_id) = 32),
  file_bytes     BIGINT      NOT NULL CHECK (file_bytes > 0),
  received_bytes BIGINT      NOT NULL DEFAULT 0 CHECK (received_bytes >= 0),
  state          TEXT        NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading', 'uploaded', 'saved', 'refused', 'ended')),
  reason         TEXT        CHECK (reason ~ '^(not a video|too long|failed|picture stopped: [a-z]{2,20})$'),
  tags           TEXT[]      NOT NULL CHECK (cardinality(tags) <= 10),
  taken_at       TIMESTAMP,
  taken_known    BOOLEAN,
  post_body      TEXT        CHECK (char_length(post_body) <= 5000),
  post_sealed    BYTEA       CHECK (octet_length(post_sealed) BETWEEN 28 AND 20028),
  key_p256       BYTEA       CHECK (octet_length(key_p256) IN (33, 65)),
  key_mlkem      BYTEA       CHECK (octet_length(key_mlkem) = 1568),
  last_part_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  files_gone     BOOLEAN     NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at       TIMESTAMPTZ,
  still_milliseconds INTEGER CHECK (still_milliseconds >= 0),
  CONSTRAINT video_uploads_received_check CHECK (received_bytes <= file_bytes),
  CONSTRAINT video_uploads_ended_check CHECK ((state IN ('saved', 'refused', 'ended')) = (ended_at IS NOT NULL)),
  CONSTRAINT video_uploads_refused_check CHECK ((state = 'refused') = (reason IS NOT NULL)),
  CONSTRAINT video_uploads_keeper_check CHECK ((purpose = 'keeper') = (taken_at IS NOT NULL) AND (taken_at IS NULL) = (taken_known IS NULL)),
  CONSTRAINT video_uploads_post_check CHECK (
    (purpose = 'post' OR (post_body IS NULL AND post_sealed IS NULL))
    AND (post_body IS NULL OR post_sealed IS NULL)
    AND (purpose <> 'post' OR (post_sealed IS NULL) = (key_p256 IS NULL))
    AND (purpose <> 'keeper' OR key_p256 IS NULL)
    AND (key_p256 IS NULL) = (key_mlkem IS NULL)
    AND (purpose <> 'post' OR ended_at IS NOT NULL OR post_body IS NOT NULL OR post_sealed IS NOT NULL)),
  CONSTRAINT video_uploads_chat_check CHECK (
    (purpose = 'chat') = (chat_room_id IS NOT NULL)
    AND (purpose <> 'chat' OR (ended_at IS NULL) = (key_p256 IS NOT NULL))),
  UNIQUE (anopod_id, created_at, upload_id)
);

COMMENT ON TABLE  video_uploads                IS 'The uploads of videos, one row per upload: a video that a member sends from their phone, from the first part of the phone''s file until the video is saved or the upload has ended. Written by /start-video-upload; /add-video-part writes how many bytes have arrived; the timer of the videos (src/videos/videos.timer.js) writes how the upload ended, and /delete-video ends the upload of a chat''s video that is still on its way. The phone''s file is not here and is written nowhere on this server: each part is passed on to the converting server, which holds the file until the video is saved or refused. /get-video hands a pod the state of its own upload, and the state of the upload of a chat''s video, and no more of it, to the other members of that chat. The timer deletes a row seven days after its upload ended. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN video_uploads.upload_id      IS 'The upload''s id: 32 random bytes that the pod''s wallet makes before it sends the first part. It is also the id of the video that the upload becomes (videos.video_id) and, for a video keeper, the keeper''s id (keepers.keeper_id), so that an upload which is started a second time makes one video. A post gets an id of its own when it is written. The converting server knows the upload by it and by nothing else.';
COMMENT ON COLUMN video_uploads.anopod_id      IS 'The pod whose upload it is: the session that sent /start-video-upload, never a value of the request. For a video keeper a personal anoPod; a business pod has no keepers. For a post''s video the pod whose site the post goes on: a business pod, or a personal anoPod that has made its site. For a chat''s video the pod that sends it, a member of the chat when the upload is started.';
COMMENT ON COLUMN video_uploads.purpose        IS 'What the video is for. keeper: a video keeper of the pod''s own. post: the video of a post on the pod''s own site. chat: a video that the pod sends into a chat.';
COMMENT ON COLUMN video_uploads.chat_room_id   IS 'For a chat''s video, the chat that the video is sent into: chat_rooms.chat_room_id of a private room that is about no listing and no attestor case and is no help chat, or of a public room. Kept for as long as the row is there, also after the upload has ended: /get-video tells the members of that chat where the video stands. Null for every other upload (video_uploads_chat_check).';
COMMENT ON COLUMN video_uploads.file_bytes     IS 'How many bytes the phone''s file has, as the wallet named it at the start.';
COMMENT ON COLUMN video_uploads.received_bytes IS 'How many bytes of the phone''s file have arrived at the converting server, as it answered the last part. The next part begins at this byte. Never more than file_bytes (video_uploads_received_check).';
COMMENT ON COLUMN video_uploads.state          IS 'Where the upload stands. uploading: parts are arriving. uploaded: the phone''s file is whole at the converting server, which converts it, and the timer carries the upload to its end. saved: the video is saved, and its row of videos is written. refused: the video was not saved, and reason says why. ended: the upload was ended before its file was whole, by a new upload of the same pod or one hour after its last part; or the upload of a chat''s video was ended by its sender''s /delete-video before the video was saved.';
COMMENT ON COLUMN video_uploads.reason         IS 'Why the video was not saved; set for a refused upload and for no other (video_uploads_refused_check). not a video: the converting server could not read the file as a video that it converts. too long: the video is longer than five minutes. failed: the conversion, or what came after it, failed in a way of its own; for a post''s video also when the post could not be written, because the business''s license is not paid any more, or the site has its posts of a day. picture stopped: and the name of a rule, a short lowercase word: the AI server stopped one of the six pictures of a post''s video or of a chat''s under that rule.';
COMMENT ON COLUMN video_uploads.tags           IS 'The member''s own tags for the video keeper, as the wallet sent them at the start, 10 at the most, in the clear: the timer writes them with the keeper (keeper_tags). Empty for a post''s video and for a chat''s.';
COMMENT ON COLUMN video_uploads.taken_at       IS 'For a video keeper, the day and time the video was filmed, with no time zone, as the wallet sent them at the start: the phone''s own day and time when the phone named none. The timer writes them with the keeper (keepers.taken_at). Null for a post''s video and for a chat''s (video_uploads_keeper_check).';
COMMENT ON COLUMN video_uploads.taken_known    IS 'For a video keeper, whether the phone named the day and time the video was filmed, as the wallet said it at the start. The timer writes it with the keeper (keepers.taken_known). Null for a post''s video and for a chat''s.';
COMMENT ON COLUMN video_uploads.post_body      IS 'For the video of a post on a business site, the post''s text as the wallet sent it at the start, in the clear, 0 to 5000 characters: the timer writes it with the post (site_posts.body). Null for every other upload, and set to null when the upload ends.';
COMMENT ON COLUMN video_uploads.post_sealed    IS 'For the video of a post on a personal site, the ciphertext of the post''s text as the owner''s wallet sent it at the start, made under a key of the site: the timer writes it with the post (site_post_texts.sealed). This server cannot read it. Null for every other upload, and set to null when the upload ends.';
COMMENT ON COLUMN video_uploads.key_p256       IS 'For the video of a post on a personal site and for a chat''s video, the P-256 half of the public key that the video is encrypted to, 33 or 65 bytes, as the wallet of the site''s owner or of the video''s sender sent it at the start: the public half of a pair that the wallet made for this one video. Null for a video keeper and for the video of a post on a business site, and set to null when the upload ends.';
COMMENT ON COLUMN video_uploads.key_mlkem      IS 'The ML-KEM-1024 half of the same public key, 1568 bytes. Set and null with key_p256 (video_uploads_post_check).';
COMMENT ON COLUMN video_uploads.last_part_at   IS 'When the last part arrived, by this server''s clock; when the upload was started, before the first part. An upload that is still uploading one hour after it is ended by the timer.';
COMMENT ON COLUMN video_uploads.due_at         IS 'From when on the timer takes the upload: the timer of the server that takes it sets the moment ahead in the same statement, so that the timers of the other two servers pass the row over, and far enough ahead for the work that it begins.';
COMMENT ON COLUMN video_uploads.files_gone     IS 'True once the converting server has answered that the upload''s files are deleted. The timer asks for that after the upload has ended, in whatever way.';
COMMENT ON COLUMN video_uploads.created_at     IS 'When the upload was started, by this server''s clock.';
COMMENT ON COLUMN video_uploads.ended_at       IS 'When the upload ended: when the video was saved or refused, or the upload was ended. Null while it is uploading or uploaded (video_uploads_ended_check). A pod sends VIDEO_OTHERS_PER_DAY videos into posts and chats in any 24 hours: a saved one is counted from here, and so is a chat''s video that its sender deleted when its file was whole and it was not saved yet.';

CREATE TABLE IF NOT EXISTS videos (
  video_id     BYTEA       PRIMARY KEY CHECK (octet_length(video_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  keeper_id    BYTEA       CHECK (octet_length(keeper_id) = 32),
  post_id      BYTEA       CHECK (octet_length(post_id) = 32),
  chat_room_id BYTEA       CHECK (octet_length(chat_room_id) = 32),
  file_name    TEXT        CHECK (file_name ~ '^[0-9a-f]{64}/[0-9a-f]{64}-[0-9a-f]{16}-video$'),
  bytes        INTEGER     NOT NULL CHECK (bytes > 0),
  piece_bytes  INTEGER     NOT NULL CHECK (piece_bytes > 0),
  milliseconds INTEGER     NOT NULL CHECK (milliseconds > 0),
  width        INTEGER     NOT NULL CHECK (width > 0),
  height       INTEGER     NOT NULL CHECK (height > 0),
  head         BYTEA       CHECK (octet_length(head) = 1601),
  key_check    BYTEA       CHECK (octet_length(key_check) = 16),
  still        BYTEA       STORAGE EXTERNAL CHECK (octet_length(still) BETWEEN 1 AND 600016),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT videos_place_check CHECK (num_nonnulls(keeper_id, post_id, chat_room_id) = 1),
  CONSTRAINT videos_file_check CHECK ((keeper_id IS NULL) = (file_name IS NULL)),
  CONSTRAINT videos_has_still_check CHECK ((keeper_id IS NULL) = (still IS NOT NULL)),
  CONSTRAINT videos_encrypted_check CHECK ((head IS NULL) = (key_check IS NULL) AND (post_id IS NOT NULL OR head IS NOT NULL)),
  UNIQUE (keeper_id),
  UNIQUE (post_id),
  UNIQUE (anopod_id, created_at, video_id)
);

COMMENT ON TABLE  videos              IS 'The videos that are saved, one row per video: a video keeper, which a member keeps on their anoPod, the video of a post on a site, or a video that a member sent into a chat. Written by the timer of the videos, in the transaction that writes the keeper''s row or the post''s, and for a chat''s video in a transaction of its own. A keeper''s video is encrypted in pieces to the pod''s own public key (src/crypto/video-pieces.js) and lies as one file in the bucket at Cloudflare and in the bucket at Google: this server reads its pieces back from Cloudflare by the file''s name, for a play. A post''s video lies in video_pieces: not encrypted for a business site, and for a personal site encrypted in pieces to a public key that the owner''s wallet made for that one video. A chat''s video lies in video_pieces too, encrypted in pieces to a public key that its sender''s wallet made for that one video. /get-video and /start-video-play hand a keeper''s video to its pod and to the pods that are at that moment in a circle which the pod shares the keeper with (the block of anoShare), a post''s video to whoever may read the post: the site''s own pod, every pod with a finished setup for a business site, and the followers for a personal site; and a chat''s video to the pods that are members of its chat at that moment. No row is ever changed. A keeper''s row is never deleted; a post''s is deleted with its post by the post''s owner (/delete-site-post), and a chat''s by its sender (/delete-video). It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN videos.video_id     IS 'The video''s id: the id of the upload that it came from (video_uploads.upload_id), 32 random bytes that the pod''s wallet made.';
COMMENT ON COLUMN videos.anopod_id    IS 'The pod whose video it is: the pod of the upload. For a post''s video that is the pod whose site the post is on, and for a chat''s video the pod that sent it, which alone deletes it.';
COMMENT ON COLUMN videos.keeper_id    IS 'For a video keeper, the keeper that the video is: keepers.keeper_id, which is the video''s own id. A keeper has one video at the most (the UNIQUE), and a keeper with no row here is a photo. Null for a post''s video and for a chat''s: a video is a keeper''s, a post''s or a chat''s, exactly one of the three (videos_place_check).';
COMMENT ON COLUMN videos.post_id      IS 'For a post''s video, the post that the video stands in: site_posts.post_id. A post has one video at the most (the UNIQUE), and a post with a video has no picture. Null for a video keeper and for a chat''s video.';
COMMENT ON COLUMN videos.chat_room_id IS 'For a chat''s video, the chat that the video was sent into: chat_rooms.chat_room_id. /get-video and /start-video-play hand the video to the pods that are members of that chat when they ask. A chat can have many videos, and no column says which message of the chat names a video: the message is ciphertext that this server cannot read, but for a message of an event room, whose key it has. Null for a video keeper and for a post''s video.';
COMMENT ON COLUMN videos.file_name    IS 'For a video keeper, the name of the video''s file, the same in both buckets: the pod''s id, a slash, the video''s id, a hyphen, 8 random bytes that this server makes at each try, all in hex, and the word video. The random bytes keep a second try from writing over a file at Google, where this server''s key can only add. The keeper''s own file, with the still picture in three sizes, is another file (keepers.file_name). Null for a post''s video and for a chat''s, whose pieces are rows of video_pieces (videos_file_check).';
COMMENT ON COLUMN videos.bytes        IS 'How many bytes the converted video has, not encrypted: what a player is told as the video''s length. An encrypted video is longer as it is stored: by its head, 1,601 bytes, and by 16 bytes for each piece.';
COMMENT ON COLUMN videos.piece_bytes  IS 'How many bytes of the video one piece holds, every piece but the last: 1,048,576. A piece is encrypted by itself, and a byte range of the video is read from the pieces that hold it.';
COMMENT ON COLUMN videos.milliseconds IS 'How long the video is, in thousandths of a second, as the converting server measured the converted file.';
COMMENT ON COLUMN videos.width        IS 'The width of the video''s picture in pixels, as a player shows it.';
COMMENT ON COLUMN videos.height       IS 'The height of the video''s picture in pixels, as a player shows it.';
COMMENT ON COLUMN videos.head         IS 'For an encrypted video, the first 1,601 bytes of its stored form: the public half of a key pair that was made for this one video''s key, and the ML-KEM ciphertext. A wallet that holds the private half of the key that the video was encrypted to works out the video''s key from them: the pod''s own key for a video keeper, for a personal site''s video the key pair that the owner''s wallet made for that video, and for a chat''s video the key pair that its sender''s wallet made for it. They are no secret. Null for a business site''s video, which is not encrypted.';
COMMENT ON COLUMN videos.key_check    IS 'For an encrypted video, the check of its key: 16 bytes that only the right key makes again, the tag of an encryption of nothing under the key. /start-video-play holds a key that a wallet hands over against them before it writes a play. Nothing of the key can be worked out from them. Null with head (videos_encrypted_check).';
COMMENT ON COLUMN videos.still        IS 'For a post''s video and for a chat''s, its still picture: the one picture that stands for the video where it is not playing, a JPEG with its longer side at 720 pixels at the most, taken from the video''s first second and drawn again by the redraw server when the image scanner is on. For a business site''s video the JPEG''s own bytes. For a personal site''s video and for a chat''s the JPEG encrypted under the video''s key, 16 bytes longer (src/crypto/video-pieces.js). /get-video hands it out. Null for a video keeper, whose still picture is the keeper''s three sizes (videos_has_still_check). Not compressed (STORAGE EXTERNAL): a JPEG and a ciphertext do not get smaller.';
COMMENT ON COLUMN videos.created_at   IS 'When the video was saved: when its row was written, by this server''s clock. Set by default, never changed. A pod saves VIDEO_KEEPERS_PER_DAY video keepers in any 24 hours, counted from here.';

CREATE TABLE IF NOT EXISTS video_pieces (
  video_id BYTEA   NOT NULL CHECK (octet_length(video_id) = 32),
  number   INTEGER NOT NULL CHECK (number >= 0),
  piece    BYTEA   STORAGE EXTERNAL NOT NULL CHECK (octet_length(piece) BETWEEN 1 AND 1048592),
  PRIMARY KEY (video_id, number)
);

COMMENT ON TABLE  video_pieces          IS 'The pieces of the videos of posts and of chats, one row per piece: a post''s video and a chat''s lie here, where a video keeper''s lies in the keepers'' two buckets. Written by the timer of the videos, in the transaction that writes the video''s row of videos, and for a post''s video the post. GET /video-play reads the two pieces at the most that hold the first bytes of the range that a player asks for. A post''s are deleted with the post by the post''s owner (/delete-site-post); when a moderator takes a post down the rows stay, and no route hands them out. A chat''s are deleted by the video''s sender (/delete-video). It has no index by a statement of its own, no trigger and no times (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN video_pieces.video_id IS 'The video that the piece is of: videos.video_id.';
COMMENT ON COLUMN video_pieces.number   IS 'The piece''s number in its video, counted from 0: the piece holds the video''s bytes from number times 1,048,576 on.';
COMMENT ON COLUMN video_pieces.piece    IS 'The piece: 1,048,576 bytes of the converted video, and in the last piece what is left of it. For a business site''s video the video''s own bytes. For a personal site''s video and for a chat''s the piece''s ciphertext under the video''s key and its tag, 16 bytes more. Not compressed (STORAGE EXTERNAL).';

CREATE UNLOGGED TABLE IF NOT EXISTS video_plays (
  play_id    BYTEA       PRIMARY KEY CHECK (octet_length(play_id) = 32),
  video_id   BYTEA       NOT NULL CHECK (octet_length(video_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  video_key  BYTEA,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No samples of the key: the block's head says why.
ALTER TABLE video_plays
  ALTER COLUMN video_key SET STATISTICS 0;

COMMENT ON TABLE  video_plays            IS 'The plays that are under way, one row per play: a member watches a video, and this server sends it, decrypting it as it sends it when the video is encrypted. Written by /start-video-play, which ends the pod''s other plays first, so that a pod has one. GET /video-play reads the row at every request of the member''s player, which names the play in a header. Deleted by /end-video-play, and by the timer of the videos five minutes after the play''s last request and thirty minutes after its start, whichever comes first; the plays of a post''s video are deleted with the post by the post''s owner, the plays of a chat''s video with the video by its sender, and a play of a shared video keeper when the pod that plays it is no longer in a circle that the keeper is shared with (the block of anoShare). UNLOGGED: on the leading database server alone, in no backup, and empty after a crash (the block''s head says more). Handed to nobody. It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN video_plays.play_id    IS 'The play''s address: 32 random bytes that this server makes for the play and hands to the wallet that started it. A request that names them is sent the video, with no other check: the player that is built into a browser can send no signature.';
COMMENT ON COLUMN video_plays.video_id   IS 'The video that is played: videos.video_id.';
COMMENT ON COLUMN video_plays.anopod_id  IS 'The pod whose wallet started the play: the session that sent /start-video-play. Only that pod ends the play with /end-video-play.';
COMMENT ON COLUMN video_plays.video_key  IS 'For an encrypted video, the key of the one video, 32 bytes, as the wallet handed it over for this play. It decrypts that video and nothing else. Null for a business site''s video, which is not encrypted. It has no check, so that PostgreSQL never writes it into its own log, and no statistics (SET STATISTICS 0).';
COMMENT ON COLUMN video_plays.started_at IS 'When the play was started, by this server''s clock. A play ends thirty minutes after it at the latest.';
COMMENT ON COLUMN video_plays.used_at    IS 'When the play was last used, by this server''s clock: when it was started, or a request of the player since, written no more often than every 30 seconds. A play ends five minutes after it.';

-- ---------------------------------------------------------------------------
-- The block of the anoStore: the tools that approved makers made, with
-- their files, and what a member's added tool saves, in eight new
-- tables. Its two ALTERs are of two of its own tables, for what CREATE
-- TABLE has no words for. It alters no table of before. The design is in
-- forclaude/anostore-plan-1.md.
--
-- A tool of the anoStore is one folder of files that an approved maker
-- made outside the wallet. scripts/anostore.js writes it, run by hand on
-- a masterpod server: one row of anostore_tools, one row of
-- anostore_files for each file, and the file's bytes as rows of
-- anostore_file_pieces, 1,048,576 bytes each, all in one transaction. No
-- route writes these three tables. The same script updates a tool that
-- was put up, in one transaction too: it changes the tool's row, and
-- writes and deletes rows of the tool's files (the block of the
-- anoStore's updates, further down). No tool of the anoStore is deleted.
-- GET /anostore-file hands a file out to anybody who asks, with no
-- login, as a sticker's picture is handed out: a tool's files are the
-- same for everybody. Everything in the three tables is in the clear.
--
-- A member adds a tool of the anoStore with /add-anostore-tool. The
-- added tool is a row of anotools, the pod's own like a tool that Joy
-- made, with the tool of the anoStore named in anotools.shop_tool_id.
-- One that is added for several people is an anoCloudTool, with its rows
-- in anocloudtools and anocloudtool_people. This block has no table for
-- an added tool.
--
-- What an added tool saves is its data store. Its data is records: a
-- record is a name and a value, and the value is any JSON. A data store
-- is open or closed, and anostore_data, one row for each data store,
-- says which. While it is open, its records are rows of
-- anostore_records, NOT ENCRYPTED, so that a tool reads and writes only
-- the records that it needs and PostgreSQL searches inside them
-- (/anostore-data). anostore_removed holds the names of the records
-- that were deleted since the data store was opened, so that the other
-- people in an anoCloudTool learn of a delete as they learn of a write.
-- When nobody has used the tool for ANOSTORE_MINUTES_OPEN minutes, the
-- timer of the anoStore (src/anostore/anostore.timer.js) closes the data
-- store, in one transaction: it encrypts all records as one blob, a row
-- of anostore_blobs with its pieces in anostore_blob_pieces, when
-- something was written since the newest blob; it deletes the oldest
-- blob when the tool then has more than ANOSTORE_BLOBS_KEPT; and it
-- deletes the rows of anostore_records and anostore_removed. A blob is
-- encrypted under a key of its own, which this server makes to a public
-- key and forgets (src/crypto/store-blob.js): the pod's own chat public
-- key for a tool of one member, and the tool's own for an anoCloudTool.
-- Only a wallet that has the private half works the key out again, from
-- the blob's head. At the next opening the wallet hands the newest
-- blob's key over in a signed request (/open-anostore-data); this
-- server decrypts the blob with it in memory, writes the records as rows
-- again, and writes the key nowhere. /restore-anostore-save puts the
-- records of an earlier blob in the place of the open ones, for the
-- tool's owner.
--
-- The five tables of a data store are ordinary tables, and that is
-- decided: the records of an open data store are in the write-ahead
-- log, on all three database servers and in the backups, in the clear,
-- where the readable copies of the anoTools (their block, further up)
-- are on the leading server alone. The rows of a closed data store are
-- deleted, and the bytes of deleted rows stay in a table's files until
-- PostgreSQL writes over them, and in the write-ahead log and the
-- backups for as long as those are kept. Two cautions of the readable
-- copies' block hold here too. PostgreSQL's statistics (pg_statistic)
-- keep whole values of a table's columns, also after the rows are gone,
-- so the name and the value of a record have SET STATISTICS 0, in both
-- tables that hold a name. With no statistics the planner takes a name
-- for one of few, so the code looks each name of a list up by the
-- primary key (byNames() in src/anostore/anostore.records.js). And
-- PostgreSQL's own log must not write down statements with their
-- values, as that block says of its settings; nor a row, so
-- anostore_records has no check on a record's name, its value or its
-- bytes, because PostgreSQL writes the row that fails a check into its
-- own log. This server checks them before it writes
-- (src/anostore/anostore.records.js).
--
-- What these tables do not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. The indexes are made
-- with the tables, by the primary keys and by the UNIQUEs. An id stands
-- last in one of the UNIQUEs, so that it refuses no row that the primary
-- key takes. anostore_tools (folder) is the tool that the address of a
-- file names; anostore_files (store_tool_id, path) is one file of a
-- tool; anostore_records (tool_id, name) is one record, and the names
-- of a tool in their order; anostore_records (tool_id, change_number)
-- and anostore_removed (tool_id, change_number) are what was written
-- and deleted since a change number; anostore_blobs (tool_id, made_at,
-- blob_id) is a tool's blobs in the order in which they were made. The
-- timer reads anostore_data whole once a minute, one narrow row for each
-- data store, and so needs no index by the moment of the last use,
-- which every write would have to keep.
--
-- The code of before this block reads none of the eight tables, so it
-- runs on a database that has the block. The code of this block reads
-- anostore_tools at /list-anotools and anostore_data at
-- /check-anopod-status, so the block goes onto a database before that
-- code runs. A tool that a member added has a row of anotools with a
-- page of one space: the code of before would hand it out as an empty
-- tool, so no step goes back to that code once a member has added a
-- tool. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anostore_tools (
  store_tool_id BYTEA       PRIMARY KEY CHECK (octet_length(store_tool_id) = 32),
  folder        TEXT        NOT NULL UNIQUE CHECK (folder ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title         TEXT        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 40),
  sentence      TEXT        NOT NULL CHECK (char_length(sentence) BETWEEN 1 AND 120),
  cloud_enabled BOOLEAN     NOT NULL,
  about         TEXT        NOT NULL CHECK (octet_length(about) <= 20000),
  files         INTEGER     NOT NULL CHECK (files >= 3),
  bytes         BIGINT      NOT NULL CHECK (bytes >= 0),
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  anostore_tools               IS 'The tools of the anoStore, one row per tool: one folder of files that an approved maker made outside the wallet, which a member adds to their anoPod. Written by scripts/anostore.js alone, which a person runs by hand on a masterpod server: its write run writes a tool''s row with the tool''s files, in one transaction, and its update run changes the row of a tool that was put up, with its files, in one transaction (the block of the anoStore''s updates). No route writes it, and no row is ever deleted: no tool of the anoStore is deleted. Everything in it is in the clear. /list-anostore and /get-anostore-tool hand it to every personal anoPod that has finished its setup; a business pod is handed nothing of the anoStore. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_tools.store_tool_id IS 'The tool''s id: 32 random bytes that the script makes. An added tool names it in anotools.shop_tool_id.';
COMMENT ON COLUMN anostore_tools.folder        IS 'The name of the tool''s folder, as it was on the computer of whoever added it: 1 to 40 small letters, digits and hyphens, with a letter or a digit first. It is the first part of the host name under which the wallet''s servers serve the tool''s files, and it says which tool a folder is: the script''s write run refuses a folder whose name a tool has, and its update run changes the tool that has the name. So no two tools have one name, and a tool keeps its name for good. For a tool that is put up new the script also refuses a name that ends with a hyphen or begins with xn--, which this column''s check takes (newFolderNameFaults in src/anostore/anostore-rules.js).';
COMMENT ON COLUMN anostore_tools.title         IS 'The tool''s title, 1 to 40 characters: the first line of the folder''s about.md, after "Title: ". An update writes the title of the updated folder. The requests that name an added tool read it here; an added tool''s row of anotools holds the title of the moment at which it was added.';
COMMENT ON COLUMN anostore_tools.sentence      IS 'One sentence about the tool, 1 to 120 characters: the second line of about.md, after "One sentence: ". The page "anoStore" shows it under the title. An update writes the sentence of the updated folder.';
COMMENT ON COLUMN anostore_tools.cloud_enabled IS 'Whether the tool''s maker made it for several people too: the third line of about.md, "Cloud enabled: yes" or "Cloud enabled: no". Only a tool that has this set can be added as an anoCloudTool (/add-anostore-tool). An update can turn it on and not off: members may have added the tool together with other people.';
COMMENT ON COLUMN anostore_tools.about         IS 'The text of the folder''s about.md, whole, with its first three lines, at most 20,000 bytes: what the tool''s maker wrote about it. The wallet shows it as plain text on the tool''s page in the anoStore. This server hands it out and does not read it. An update writes the text of the updated folder.';
COMMENT ON COLUMN anostore_tools.files         IS 'How many files the folder had when the tool was put up or last updated.';
COMMENT ON COLUMN anostore_tools.bytes         IS 'How many bytes the folder''s files had together when the tool was put up or last updated. No limit.';
COMMENT ON COLUMN anostore_tools.added_at      IS 'When the script''s write run wrote the tool, by this server''s clock. An update leaves it as it is. The page "anoStore" lists the tools by it, the newest first.';

CREATE TABLE IF NOT EXISTS anostore_files (
  file_id       BIGINT  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_tool_id BYTEA   NOT NULL CHECK (octet_length(store_tool_id) = 32),
  path          TEXT    COLLATE "C" NOT NULL CHECK (char_length(path) BETWEEN 1 AND 200),
  bytes         BIGINT  NOT NULL CHECK (bytes >= 0),
  pieces        INTEGER NOT NULL CHECK (pieces >= 0),
  UNIQUE (store_tool_id, path)
);

COMMENT ON TABLE  anostore_files               IS 'The files of the tools of the anoStore, one row per file; the file''s bytes are in anostore_file_pieces. Written by scripts/anostore.js: by its write run with the tool''s row, and by its update run for a file that is new and for a file whose bytes have changed. No row is ever changed. The update run deletes the row of a file that the updated folder no longer holds, and the row of a file whose bytes have changed, in whose place it writes a new row; nothing else deletes a row. GET /anostore-file reads the row for each request of a file: it answers a file, or a range of one, to anybody who names the tool''s folder and the file''s path, with no login, and it answers a browser that names the file''s ETag that the file has not changed. In the clear. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_files.file_id       IS 'The file''s number, which PostgreSQL gives it. The file''s pieces name it.';
COMMENT ON COLUMN anostore_files.store_tool_id IS 'The tool whose file it is: anostore_tools.store_tool_id.';
COMMENT ON COLUMN anostore_files.path          IS 'The file''s path from the folder''s top, with forward slashes, 1 to 200 characters: parts of small letters, digits, hyphens, underscores and dots, each with a letter or a digit first, as the script checks them. Compared byte by byte (COLLATE "C").';
COMMENT ON COLUMN anostore_files.bytes         IS 'How many bytes the file has. No limit. An empty file has 0 bytes and no piece.';
COMMENT ON COLUMN anostore_files.pieces        IS 'How many rows of anostore_file_pieces the file has.';

CREATE TABLE IF NOT EXISTS anostore_file_pieces (
  file_id BIGINT  NOT NULL,
  number  INTEGER NOT NULL CHECK (number >= 0),
  piece   BYTEA   STORAGE EXTERNAL NOT NULL CHECK (octet_length(piece) BETWEEN 1 AND 1048576),
  PRIMARY KEY (file_id, number)
);

COMMENT ON TABLE  anostore_file_pieces         IS 'The bytes of the files of the tools of the anoStore, one row per piece of a file, as the pieces of a site''s video are rows of video_pieces. Written by scripts/anostore.js with the file''s row, and never changed. The script''s update run deletes a file''s pieces with the file''s row, and nothing else deletes one. GET /anostore-file reads the pieces that a request needs, a few at a time, and sends each on before it reads the next; a file whose pieces an update deletes while the file is being sent breaks off. In the clear. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_file_pieces.file_id IS 'The file whose piece it is: anostore_files.file_id.';
COMMENT ON COLUMN anostore_file_pieces.number  IS 'The piece''s place in the file, from 0. The piece with the number n begins at the byte n times 1,048,576.';
COMMENT ON COLUMN anostore_file_pieces.piece   IS 'The piece''s bytes as they were in the file: 1,048,576 for every piece but a file''s last, which has what is left. Not compressed (STORAGE EXTERNAL): most files of a tool are compressed already, and PostgreSQL would try each megabyte again at the write.';

CREATE TABLE IF NOT EXISTS anostore_data (
  tool_id       BYTEA       PRIMARY KEY CHECK (octet_length(tool_id) = 32),
  open          BOOLEAN     NOT NULL DEFAULT FALSE,
  bytes         BIGINT      NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  change_number BIGINT      NOT NULL DEFAULT 0 CHECK (change_number >= 0),
  written       BOOLEAN     NOT NULL DEFAULT FALSE,
  restores      INTEGER     NOT NULL DEFAULT 0 CHECK (restores >= 0),
  used_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  anostore_data                IS 'The data stores of the added tools, one row per tool that has saved something: where the tool''s data store stands. A data store is everything that one added tool has saved, for an anoCloudTool one for everybody in it. Written by the first write of a tool (/anostore-data). Every write, the closing by the timer, an opening (/open-anostore-data) and a restore (/restore-anostore-save) lock the row first, so those run one after the other for one tool; a read takes no lock. The timer of the anoStore reads the table whole once a minute, for the data stores that are open and were not used for ANOSTORE_MINUTES_OPEN minutes. Deleted with the tool (/delete-anotool), and by the timer when it closes a data store whose tool has no blob. In the clear; it holds nothing of what a record says. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_data.tool_id        IS 'The added tool whose data store it is: anotools.tool_id of a tool that names a tool of the anoStore in shop_tool_id.';
COMMENT ON COLUMN anostore_data.open           IS 'True while the data store''s records are rows of anostore_records, which is while the tool is in use and for ANOSTORE_MINUTES_OPEN minutes after its last use. False while it has no row there and its data is inside its newest blob: a request then gets 409 data store closed, and the wallet hands that blob''s key over.';
COMMENT ON COLUMN anostore_data.bytes          IS 'How many bytes the data store holds: for each record the bytes of its name and of its value as JSON text, in UTF-8, as anostore_records.bytes has them. A write that would make it larger, and larger than ANOSTORE_MEGABYTES_PER_PERSON megabytes of 1,000,000 bytes for each person in the tool, is refused; a write that makes it no larger, and every delete, are taken. The people of an anoCloudTool are its rows of anocloudtool_people, the owner among them, and a tool of one member has one.';
COMMENT ON COLUMN anostore_data.change_number  IS 'The number of the data store''s last change: each record that is written, and each that is deleted, gets the next number. It never goes back, also not over a closing and an opening. The wallets of the people in an anoCloudTool are told it (/check-anopod-status) and ask for the names of what changed when it has grown.';
COMMENT ON COLUMN anostore_data.written        IS 'True when something was written or deleted since the newest blob was made: the closing then makes a new blob. With false it makes none and only deletes the rows. A restore sets it, so that the restored data becomes a blob of its own.';
COMMENT ON COLUMN anostore_data.restores       IS 'How often an earlier blob was restored into this data store. The wallets that have the tool open are told the number, and one that sees it grow loads the tool anew, because every record may be another.';
COMMENT ON COLUMN anostore_data.used_at        IS 'When the data store was last used, by this server''s clock: a write, an opening, a restore, or a read, for a read written no more often than once a minute. The ANOSTORE_MINUTES_OPEN minutes are counted from it.';

CREATE TABLE IF NOT EXISTS anostore_records (
  tool_id       BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  name          TEXT        COLLATE "C" NOT NULL,
  value         JSONB       NOT NULL,
  bytes         INTEGER     NOT NULL,
  change_number BIGINT      NOT NULL,
  changed_by    BYTEA       NOT NULL CHECK (octet_length(changed_by) = 32),
  changed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tool_id, name),
  UNIQUE (tool_id, change_number)
);

-- No samples of what the records say: the block's head says why.
ALTER TABLE anostore_records
  ALTER COLUMN name  SET STATISTICS 0,
  ALTER COLUMN value SET STATISTICS 0;

COMMENT ON TABLE  anostore_records               IS 'The records of the data stores that are open, one row per record, NOT ENCRYPTED: what an added tool of the anoStore has saved, readable by this server and by whoever reads this database, while the tool is in use and for ANOSTORE_MINUTES_OPEN minutes after its last use. An ordinary table, on all three database servers, in the write-ahead log and in the backups: that is decided (the block''s head). Written and read by /anostore-data, one request of a tool''s page at a time, for the pod whose tool it is and, in an anoCloudTool, for everybody in it; written by /open-anostore-data and /restore-anostore-save from a blob. The timer of the anoStore deletes a data store''s rows when it closes it, and /delete-anotool deletes them with the tool. No check on a record''s name, value or bytes, and no statistics of its name and value (the block''s head says why); this server checks them before it writes. It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_records.tool_id       IS 'The added tool whose record it is: anotools.tool_id.';
COMMENT ON COLUMN anostore_records.name          IS 'The record''s name, as the tool gave it: a text of 1 to 200 characters with no control character, which this server checks. Compared byte by byte (COLLATE "C"), so the names that begin with one text stand together in the primary key. No statistics (SET STATISTICS 0).';
COMMENT ON COLUMN anostore_records.value         IS 'The record''s value: any JSON, at most 1,000,000 bytes as JSON text, which this server checks. JSONB keeps neither the order of an object''s properties nor a property that stands twice, and cannot hold the character with the number 0 or half of a surrogate pair in a text; a value with one of those two is refused. PostgreSQL reads inside it for find and count. No statistics (SET STATISTICS 0).';
COMMENT ON COLUMN anostore_records.bytes         IS 'How many bytes the record counts toward its data store: the bytes of its name and of its value as JSON text, in UTF-8, as this server counted them at the write.';
COMMENT ON COLUMN anostore_records.change_number IS 'The number of the write that this record is from: the data store''s change number at that write. A write with `expect` is refused when a record no longer has the number that the tool''s page last saw.';
COMMENT ON COLUMN anostore_records.changed_by    IS 'The pod that wrote the record: the session that sent the write, never a value of the request. The names of what somebody else wrote are what a wallet is told as changed.';
COMMENT ON COLUMN anostore_records.changed_at    IS 'When the record was written, by this server''s clock. Kept through a closing and an opening.';

CREATE TABLE IF NOT EXISTS anostore_removed (
  tool_id       BYTEA  NOT NULL CHECK (octet_length(tool_id) = 32),
  name          TEXT   COLLATE "C" NOT NULL,
  change_number BIGINT NOT NULL,
  changed_by    BYTEA  NOT NULL CHECK (octet_length(changed_by) = 32),
  PRIMARY KEY (tool_id, name),
  UNIQUE (tool_id, change_number)
);

-- No samples of the records' names: the block's head says why.
ALTER TABLE anostore_removed
  ALTER COLUMN name SET STATISTICS 0;

COMMENT ON TABLE  anostore_removed               IS 'The names of the records that were deleted from a data store since it was opened, one row per name, NOT ENCRYPTED, as the names in anostore_records are. Written by a write of /anostore-data that deletes a record; the row goes when a record of that name is written again, and all rows of a data store go when the timer closes it and with the tool. Read with anostore_records for the names that somebody else has changed since a change number, so that the other people in an anoCloudTool learn of a delete as they learn of a write. No check on the name and no statistics of it (the block''s head says why). It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_removed.tool_id       IS 'The added tool whose record was deleted: anotools.tool_id.';
COMMENT ON COLUMN anostore_removed.name          IS 'The name of the record that was deleted. No statistics (SET STATISTICS 0).';
COMMENT ON COLUMN anostore_removed.change_number IS 'The data store''s change number at the delete.';
COMMENT ON COLUMN anostore_removed.changed_by    IS 'The pod that deleted the record: the session that sent the write.';

CREATE TABLE IF NOT EXISTS anostore_blobs (
  blob_id   BYTEA       PRIMARY KEY CHECK (octet_length(blob_id) = 32),
  tool_id   BYTEA       NOT NULL CHECK (octet_length(tool_id) = 32),
  made_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  head      BYTEA       NOT NULL CHECK (octet_length(head) = 1601),
  key_check BYTEA       NOT NULL CHECK (octet_length(key_check) = 16),
  records   BIGINT      NOT NULL CHECK (records >= 0),
  bytes     BIGINT      NOT NULL CHECK (bytes >= 0),
  pieces    INTEGER     NOT NULL CHECK (pieces >= 0),
  UNIQUE (tool_id, made_at, blob_id)
);

COMMENT ON TABLE  anostore_blobs           IS 'The blobs of the added tools, one row per blob: a blob is everything that one added tool had saved at one moment, encrypted; its bytes are in anostore_blob_pieces. Written by the timer of the anoStore when it closes a data store in which something was written since the newest blob, and by /restore-anostore-save for the open records before it replaces them. A tool keeps its newest ANOSTORE_BLOBS_KEPT blobs: whoever writes one deletes the oldest beyond that number, and /delete-anotool deletes all with the tool. This server makes a blob''s key to a public key and forgets it, so it cannot open a blob that it wrote: the wallet of the tool''s pod, or of a person in an anoCloudTool, works the key out from the head and hands it over for one request (/open-anostore-data, /restore-anostore-save). /get-anotool and a refused /anostore-data hand out the newest blob''s id and head, and /list-anostore-saves every blob''s, with its moment, to the tool''s owner. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_blobs.blob_id   IS 'The blob''s id: 32 random bytes that this server makes. It is authenticated with every piece, so a piece of another blob does not decrypt in this one''s place.';
COMMENT ON COLUMN anostore_blobs.tool_id   IS 'The added tool whose blob it is: anotools.tool_id.';
COMMENT ON COLUMN anostore_blobs.made_at   IS 'When the blob was made, by this server''s clock: what the wallet shows as the day and time of an earlier save.';
COMMENT ON COLUMN anostore_blobs.head      IS 'The blob''s head, 1,601 bytes, in the form of the head of a video keeper (src/crypto/anopod-key.js): what a wallet with the private half of the public key works the blob''s key out from. The public key is the chat public key of the tool''s pod for a tool of one member, and the tool''s own (anocloudtools.photo_key, photo_key_pq) for an anoCloudTool.';
COMMENT ON COLUMN anostore_blobs.key_check IS 'Sixteen bytes that only the blob''s key makes again (blobKeyCheck in src/crypto/store-blob.js). A key that a wallet hands over is held against them before a piece is decrypted, and a wrong one is refused.';
COMMENT ON COLUMN anostore_blobs.records   IS 'How many records the blob holds.';
COMMENT ON COLUMN anostore_blobs.bytes     IS 'How many bytes the blob holds before it is encrypted: for each record 60 bytes, its name and its value as JSON text.';
COMMENT ON COLUMN anostore_blobs.pieces    IS 'How many rows of anostore_blob_pieces the blob has; 0 for a blob of no record.';

CREATE TABLE IF NOT EXISTS anostore_blob_pieces (
  blob_id BYTEA   NOT NULL CHECK (octet_length(blob_id) = 32),
  number  INTEGER NOT NULL CHECK (number >= 0),
  piece   BYTEA   STORAGE EXTERNAL NOT NULL CHECK (octet_length(piece) BETWEEN 17 AND 1048592),
  PRIMARY KEY (blob_id, number)
);

COMMENT ON TABLE  anostore_blob_pieces         IS 'The bytes of the blobs of the added tools, one row per piece, encrypted. Written and deleted with the blob''s row. Read piece by piece at an opening and at a restore, with the key that the wallet handed over. This server cannot open a piece without that key. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anostore_blob_pieces.blob_id IS 'The blob whose piece it is: anostore_blobs.blob_id.';
COMMENT ON COLUMN anostore_blob_pieces.number  IS 'The piece''s place in the blob, from 0. It is the nonce under which the piece is encrypted.';
COMMENT ON COLUMN anostore_blob_pieces.piece   IS 'Up to 1,048,576 bytes of the blob, encrypted with AES-256-GCM under the blob''s key, with the 16 bytes of its check at the end; the label of the anoStore''s blobs and the blob''s id are authenticated with it. Not compressed (STORAGE EXTERNAL): ciphertext does not compress.';

-- ---------------------------------------------------------------------------
-- The block of a video keeper's still picture at a moment that the member
-- chose: one new column of video_uploads, still_milliseconds. The design
-- is in forclaude/video-keeper-thumbnail-and-tags-plan-1.md.
--
-- A video keeper's still picture is the one picture that stands for the
-- video among the keepers, and the one that the AI server's two models
-- work on, so that a search finds the video by it. When no moment is
-- named, the converting server takes it one second into the video. A
-- member can choose another moment in the wallet, before the upload: the
-- wallet names that moment at the start of the upload
-- (/start-video-upload), this server writes it into the upload's row and
-- names it to the converting server with every part (/add-video-part),
-- and the converting server takes the still picture at that moment.
-- Nothing else of a video's way changes.
--
-- The column is added once. An ALTER TABLE holds a table against every
-- read and write for as long as this file runs, also an ADD COLUMN IF
-- NOT EXISTS that finds the column there. So this block looks first, as
-- the block of the anoCloudTools does, and every later run leaves the
-- table alone. It stands behind every block that this file had when it
-- was added, so that the one run that adds the column holds
-- video_uploads only from here to the file's end.
-- That one run can wait in a ring with a transaction of the timer of the
-- videos that writes an upload's row and then a notification while this
-- file runs: the saving of a post's video, and the refusal of a video
-- keeper or of a post's video. This file has locked notifications far
-- above, so such a transaction waits for the file, and the file waits
-- for it here. PostgreSQL ends one of the two after a second. When it
-- is this file, the run has changed nothing and is run again; when it
-- is the timer's transaction, the timer takes the video again by
-- itself, a quarter of a minute to ten minutes later.
--
-- The column is also in the CREATE TABLE of video_uploads above, as the
-- table's last, for a fresh database; its comment is here only, after
-- the column exists on a live one.
--
-- The code of before this block names every column that it reads and
-- writes, so it runs on a database that has the block. The code of this
-- block reads the column with every upload's row, so the block goes onto
-- a database before that code runs. Idempotent.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'video_uploads'::regclass AND attname = 'still_milliseconds') THEN
    ALTER TABLE video_uploads ADD COLUMN still_milliseconds INTEGER CHECK (still_milliseconds >= 0);
  END IF;
END $$;

COMMENT ON COLUMN video_uploads.still_milliseconds IS 'For a video keeper whose member chose the moment of the still picture in the wallet, that moment in thousandths of a second from the video''s start, as the wallet sent it at the start: 0 to the longest video''s length and a second. This server names it to the converting server with every part, and the converting server takes the still picture there, or one of the video''s last pictures when the moment lies behind them. Null for a video keeper whose member chose none, whose still picture is taken one second into the video, and for a post''s video and a chat''s.';

-- ---------------------------------------------------------------------------
-- The block of the people who were taken out of a call: one new table,
-- chat_room_call_removals. The design is in
-- forclaude/call-and-live-additions-plan-1.md.
--
-- One person is in charge of a video call in a chat: the person who
-- started it (chat_room_calls.started_by), for as long as that call
-- runs. Only that person can take another person out of the call, turn
-- another person's microphone off and end the call for everybody
-- (src/calls/calls.service.js). The last two write nothing here.
--
-- chat_room_call_removals is one row for each person who was taken out
-- of a call that is running: the call and the person's anoPod, in the
-- clear, and when. /remove-chat-call-person writes it, before it has
-- LiveKit put the person out, and writes no second row for a person who
-- has one. While a pod has a row for a call, /join-chat-call and
-- /start-chat-call refuse it that call. No route hands a row out. The
-- rows of a call are deleted in the transaction that writes the call's
-- end, whoever writes it: they kept those people out of that one call,
-- and the next call in the chat is open to them. So the table holds the
-- people who were taken out of the calls that are running, and nobody
-- of a call that has ended.
--
-- What the table does not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. Its one index is the
-- primary key's, by which every read here finds its row: a pod's row
-- for a call, and a call's rows at its end.
--
-- The locks. A row is written under a lock on the call's row in
-- chat_room_calls that the write of the call's end waits for (FOR
-- SHARE): the end, which deletes the call's rows here, comes after a
-- row that is being written, and a call whose end is written gets no
-- row. The transaction that takes a person out locks the call's row
-- first and writes its row here after it, and touches no other table.
-- The transaction that writes an end writes chat_room_calls first, then
-- deletes here, and writes chat_rooms last, as the calls block says, and
-- reads no table in between. So no two of them wait for each other in a
-- ring. A run of this file locks neither table against them: it makes
-- this table once and writes its comments, which lets writers through.
--
-- The code of before this block does not read the table, so it runs on
-- a database that has the block: a person whom the new code took out is
-- then let in by a server that still runs the code of before. The code
-- of this block reads the table at every join of a call, and deletes
-- from it at every end of a call, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys. Idempotent: IF
-- NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_room_call_removals (
  call_id    BYTEA       NOT NULL CHECK (octet_length(call_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  removed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, anopod_id)
);

COMMENT ON TABLE  chat_room_call_removals            IS 'The people who were taken out of the video calls that are running, one row per call and person: written by /remove-chat-call-person, in the clear, and handed out by no route. While a pod has a row for a call, /join-chat-call and /start-chat-call refuse it that call. When a call ends, its rows are deleted in the transaction that writes the end: the table holds nobody of a call that has ended. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN chat_room_call_removals.call_id    IS 'The call: chat_room_calls.call_id of a call whose end was not written when the row was.';
COMMENT ON COLUMN chat_room_call_removals.anopod_id  IS 'The pod that was taken out of the call: the pod that the request of the person in charge named. A pod has one row for a call, however often it is taken out (the primary key).';
COMMENT ON COLUMN chat_room_call_removals.removed_at IS 'When the pod was first taken out of the call. Set by default, never changed.';

-- ---------------------------------------------------------------------------
-- The block of anoShare: a member shares keepers with their anoCircles,
-- in seven new tables and two counters, with eight new kinds of
-- notification. It alters one check of notifications and the one column
-- of its own sixth table that CREATE TABLE has no words for. It alters
-- no other table of before. The design is in
-- forclaude/anoshare-plan-1.md.
--
-- An anoCircle, a circle for short, is a list of people that belongs to
-- one member, its owner. anocircles is one row for each circle: whose it
-- is, the owner's own copy of the circle's secret, and the circle's
-- name. A circle's secret is 96 random bytes that the owner's wallet
-- makes; this server never has it. Each copy of it is encrypted by the
-- owner's wallet to one pod's chat public keys, and the name is
-- ciphertext that the owner's wallet made with a key of the owner's
-- anoPod: this server can decrypt neither.
--
-- anocircle_people is one row for each person in a circle, and for each
-- invitation to one that waits for its answer: the circle, the person's
-- anoPod, the circle's owner, and the person's copy of the circle's
-- secret. Who is in which circle, and who is invited, is in the clear
-- here. Only the owner is handed it: a person in a circle is told that
-- the owner shares with them, and a circle is named to them by its id
-- alone. A person says yes to an owner once: while they are in none of
-- the owner's circles, a new row is an invitation; once they are in
-- one, the owner puts them into further circles with no question.
--
-- shared_keepers is one row for each keeper in each circle that it is
-- shared with: the circle, the keeper, and the keeper's keys, encrypted
-- by the owner's wallet with a key that it derives from the circle's
-- secret. A shared keeper is not copied: its file stays the one file
-- that it is in the keepers' two buckets, and for a video keeper the
-- two files. This server reads a size from that file for the owner and
-- for the people in the circle, and a wallet that has the circle's
-- secret decrypts the keys and with them the size. Which keeper is
-- shared with which circle, and when, is in the clear. The row also
-- keeps the keeper's two numbers in that circle: how many like it, and
-- how many comments stand under it.
--
-- shared_keeper_likes is one row for each pod that likes a shared
-- keeper, in the clear, and shared_keeper_comments one row for each
-- comment under one: its writer and its time in the clear, and its text
-- as ciphertext that the writer's wallet made with a second key from the
-- circle's secret. Both belong to one row of shared_keepers, which is
-- one keeper in one circle: a keeper that is shared with two circles
-- has two lists of comments, and a pod is handed the list of a circle
-- that it is in.
--
-- A keeper is put through the picture check when it is first shared:
-- the owner's wallet hands this server the key of the keeper's
-- 720-pixel size in the request, and this server decrypts that size in
-- its memory and has the AI server judge it. Nothing of that is written
-- here. A video keeper's video is checked after that, by six pictures
-- from inside it, with no request waiting for it. shared_video_checks is
-- one row for each such check that is under way: the keeper, the
-- video's key as the owner's wallet handed it over, and the circles of
-- the request with the keeper's keys for each. The timer of the videos
-- (src/anoshare/anoshare.checks.js) decrypts the video with the key,
-- passes it to the converting server, which takes six pictures from it
-- with no conversion, has those pictures drawn again and judged, and
-- then deletes the row and writes the keeper's rows of shared_keepers.
--
-- shared_video_checks is UNLOGGED, and it has to stay so, for the
-- reasons that the videos block gives for video_plays: the key is on
-- the leading database server alone and in no backup. After a crash of
-- PostgreSQL, and on a server that becomes the leader, the table is
-- empty: a check that was under way ends there with nothing shared and
-- nobody told, and the owner shares the video again. The column that
-- holds the key has SET STATISTICS 0 and no check, and what the videos
-- block says of PostgreSQL's own log and of pg_dump holds for this
-- table too. Never a table that has to survive a crash may be tied to
-- it.
--
-- anoshare_numbers is one row for each pod that anoShare has touched:
-- its number of changes. Every write here raises the number of each pod
-- that the change concerns, and /check-anopod-status hands a pod its
-- number: a wallet that shows something of anoShare reads it again when
-- the number has risen. The number says that something changed, and
-- nothing of what.
--
-- What the seven tables do not have, and why: no index by a statement
-- of its own, no trigger and no updated_at. Each of those would make
-- this file lock the table against writers at every update. The indexes
-- are made with the tables, by the primary keys and by the UNIQUEs.
-- anocircles (anopod_id, created_at, circle_id) is a pod's circles in
-- the order in which they were made. anocircle_people (circle_id,
-- anopod_id) is the people of a circle, and (anopod_id, owner_id,
-- circle_id) the circles of one owner that a pod is in, and the owners
-- who share with a pod. shared_keepers (circle_id, keeper_id) keeps a
-- keeper to one row in a circle, (keeper_id, circle_id) is the circles
-- that a keeper is shared with, and (circle_id, seq) a circle's keepers
-- in the order in which they were shared. shared_keeper_likes
-- (shared_id, anopod_id) is whether a pod likes a shared keeper.
-- shared_keeper_comments (shared_id, seq) is a shared keeper's comments
-- in their order, and (anopod_id, created_at, comment_id) a writer's
-- comments of the last 24 hours. The timer's own reads go through the
-- whole of shared_video_checks, which holds the checks of this minute.
--
-- The locks. Everything that changes the circles of one owner, who is
-- in them and which keepers are shared with them takes that owner's
-- advisory lock first (lockOwner, src/anoshare/anoshare.queries.js),
-- which locks no row and no table. A like and a comment take the row of
-- shared_keepers that they belong to, and a comment takes its writer's
-- advisory lock before that. The number of every pod that a change
-- concerns is raised last, in one statement that takes the pods in the
-- order of their ids. So no two writes here wait for each other in a
-- ring. A run of this file locks notifications far above, and anopods
-- whole after that. It never locks one of the seven tables against a
-- reader or a writer: its one ALTER here, of the key's column, lets
-- both through. So a transaction here writes its own tables and
-- notifications in whatever order it needs, and none reads anopods: a
-- reader of anopods that then waited for notifications would close a
-- ring with a run of this file.
--
-- The check on notifications.kind is widened by eight kinds:
-- anoshareInvite tells a pod that a member wants to share keepers with
-- it, and anoshareAccepted and anoshareDeclined tell that member the
-- pod's answer; anoshareShared tells a pod that a member has shared new
-- keepers with it, once while it has not read that; anoshareCommented
-- tells a keeper's owner that a keeper which they shared has new
-- comments, once for a shared keeper while it has not read that; and
-- anoshareVideoShared, anoshareVideoStopped and anoshareVideoFailed tell
-- an owner how the check of a shared video ended. All eight are in the
-- one drop-and-add above and in the CREATE TABLE. The first four keep
-- the username of the member who did what is told, in
-- notifications.username.
--
-- The code of before this block reads none of the seven tables, so it
-- runs on a database that has the block. The code of this block reads
-- anoshare_numbers at every /check-anopod-status and shared_keepers at
-- every start of a play of a video keeper by another pod than its own,
-- so the block goes onto a database before that code runs. Stand-alone:
-- no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anocircles (
  circle_id  BYTEA       PRIMARY KEY CHECK (octet_length(circle_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  secret     BYTEA       NOT NULL CHECK (octet_length(secret) = 1725),
  name       BYTEA       NOT NULL CHECK (octet_length(name) BETWEEN 29 AND 188),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (anopod_id, created_at, circle_id)
);

COMMENT ON TABLE  anocircles            IS 'The anoCircles, one row per circle: a list of people that belongs to one member, who shares keepers with it. Written by /create-anocircle; /rename-anocircle writes another name; /delete-anocircle deletes the row, with the circle''s rows of anocircle_people and of shared_keepers. /list-anoshare hands a pod its own circles, and no route hands a circle''s row to anybody else: a person in a circle is told the circle''s id and nothing more of it. A pod has ANOSHARE_CIRCLES circles at the most. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocircles.circle_id  IS 'The circle''s id: 32 random bytes that its owner''s wallet makes. The wallet binds it into what it encrypts for the circle.';
COMMENT ON COLUMN anocircles.anopod_id  IS 'The pod whose circle it is, its owner: the session that sent /create-anocircle, never a value of the request. A personal anoPod; a business pod has no keepers and no circles.';
COMMENT ON COLUMN anocircles.secret     IS 'The owner''s own copy of the circle''s secret: the 96 random bytes that the owner''s wallet made for the circle, encrypted by that wallet to the owner''s own chat public keys, 1,725 bytes. This server cannot decrypt it. The owner''s wallet derives from the secret the key with which it encrypts a shared keeper''s keys for the circle, and the key of the comments.';
COMMENT ON COLUMN anocircles.name       IS 'The circle''s name, as ciphertext: iv (12), ciphertext and tag (16), made by the owner''s wallet with a key that it derives from the anoPod''s encryption key, with the circle''s id as authenticated data. A name has 1 to 40 characters, which the wallet keeps. This server cannot read it, and only the owner is handed it.';
COMMENT ON COLUMN anocircles.created_at IS 'When the circle was made, by this server''s clock. Set by default, never changed. A pod''s circles are listed in this order.';

CREATE TABLE IF NOT EXISTS anocircle_people (
  circle_id   BYTEA       NOT NULL CHECK (octet_length(circle_id) = 32),
  anopod_id   BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  owner_id    BYTEA       NOT NULL CHECK (octet_length(owner_id) = 32),
  secret      BYTEA       NOT NULL CHECK (octet_length(secret) = 1725),
  invited_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  PRIMARY KEY (circle_id, anopod_id),
  UNIQUE (anopod_id, owner_id, circle_id),
  CONSTRAINT anocircle_people_other_check CHECK (anopod_id <> owner_id)
);

COMMENT ON TABLE  anocircle_people             IS 'The people in the anoCircles and the invitations to them that wait for their answer, one row per circle and pod. Written by /invite-to-anocircle: as an invitation for a pod that is in none of the owner''s circles, and as a place in the circle at once for a pod that is in one. /answer-anocircle-invite writes a pod''s yes into every invitation of that owner to it, or deletes them at a no; /withdraw-anocircle-invite and /remove-from-anocircle delete one row, /leave-anocircles a pod''s rows in all of one owner''s circles, and /delete-anocircle a circle''s rows. In the clear: this server can read who is in which circle. /list-anocircle-people hands a circle''s rows to its owner alone. A pod is handed its own copy of a circle''s secret with what is shared with that circle, and nothing of the other people in it. A circle takes ANOSHARE_PEOPLE_PER_CIRCLE rows. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocircle_people.circle_id   IS 'The circle: anocircles.circle_id.';
COMMENT ON COLUMN anocircle_people.anopod_id   IS 'The pod that is in the circle, or is invited to it: a personal anoPod with a finished setup, never the circle''s owner (anocircle_people_other_check).';
COMMENT ON COLUMN anocircle_people.owner_id    IS 'The circle''s owner: anocircles.anopod_id of the circle, written with the row and never changed. A pod''s rows are found by it: the circles of one owner that the pod is in, and the owners who share with the pod.';
COMMENT ON COLUMN anocircle_people.secret      IS 'This pod''s copy of the circle''s secret: the circle''s 96 secret bytes, encrypted by the owner''s wallet to this pod''s chat public keys, 1,725 bytes. This server cannot decrypt it. It is handed to the pod once the pod is in the circle, with the keepers that are shared with the circle, and never while the row is an invitation. It goes with the row when the pod is taken out or leaves.';
COMMENT ON COLUMN anocircle_people.invited_at  IS 'When the owner put the pod into the circle or invited it, by this server''s clock. Set by default, never changed.';
COMMENT ON COLUMN anocircle_people.accepted_at IS 'When the pod came to be in the circle: when it said yes to the owner''s invitation, or, for a pod that was in another of the owner''s circles already, when the row was written. Null while the row is an invitation that waits for its answer.';

CREATE SEQUENCE IF NOT EXISTS shared_keeper_seq;

COMMENT ON SEQUENCE shared_keeper_seq IS 'The counter of the shared keepers of all circles. shared_keepers.seq takes its next value, by the column''s default, when a keeper is shared with a circle. No route reads the counter itself.';

CREATE TABLE IF NOT EXISTS shared_keepers (
  shared_id BYTEA       PRIMARY KEY CHECK (octet_length(shared_id) = 32),
  circle_id BYTEA       NOT NULL CHECK (octet_length(circle_id) = 32),
  keeper_id BYTEA       NOT NULL CHECK (octet_length(keeper_id) = 32),
  anopod_id BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  keys      BYTEA       NOT NULL CHECK (octet_length(keys) IN (124, 156)),
  likes     INTEGER     NOT NULL DEFAULT 0 CHECK (likes >= 0),
  comments  INTEGER     NOT NULL DEFAULT 0 CHECK (comments >= 0),
  seq       BIGINT      NOT NULL DEFAULT nextval('shared_keeper_seq'),
  shared_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (circle_id, keeper_id),
  UNIQUE (keeper_id, circle_id),
  UNIQUE (circle_id, seq)
);

COMMENT ON TABLE  shared_keepers           IS 'The shared keepers, one row per keeper and circle that it is shared with. Written by /share-keeper for a photo, once the picture check has taken the keeper''s 720-pixel size, and for a keeper that is shared with a circle already; and by the timer of the videos for a video keeper, once the check of the video has ended (src/anoshare/anoshare.checks.js). The keeper itself is not copied: its file stays where it lies among its owner''s keepers. /list-shared-keepers and /get-shared-keeper hand a row to the keeper''s owner and to the pods that are in the row''s circle at that moment, with a size of the keeper read from the owner''s own file. A like and a comment write the row''s two numbers. /unshare-keeper deletes a row, with its likes and its comments, and /delete-anocircle the rows of a circle. In the clear but for keys: this server can read which keeper is shared with which circle, and when. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN shared_keepers.shared_id IS 'The row''s id: 32 random bytes that this server makes. A like, a comment and a notification name a shared keeper by it: one keeper in one circle.';
COMMENT ON COLUMN shared_keepers.circle_id IS 'The circle that the keeper is shared with: anocircles.circle_id. A keeper has one row for a circle (the UNIQUE).';
COMMENT ON COLUMN shared_keepers.keeper_id IS 'The keeper: keepers.keeper_id, a photo or a video keeper of the circle''s owner.';
COMMENT ON COLUMN shared_keepers.anopod_id IS 'The pod whose keeper and whose circle it is: the session that sent /share-keeper.';
COMMENT ON COLUMN shared_keepers.keys      IS 'The keeper''s keys for this circle: the keys of its three sizes, 32 bytes each, in the order in which the sizes lie in the keeper''s file, and for a video keeper the video''s key behind them, encrypted by the owner''s wallet with AES-256-GCM under a key that it derives from the circle''s secret, with the circle''s id and the keeper''s id as authenticated data: iv (12), ciphertext and tag (16), 124 bytes for a photo and 156 for a video. This server cannot decrypt it. A key of a size decrypts that one size of that one keeper and nothing else.';
COMMENT ON COLUMN shared_keepers.likes     IS 'How many pods like the keeper in this circle: the row''s rows of shared_keeper_likes. Never below 0.';
COMMENT ON COLUMN shared_keepers.comments  IS 'How many comments stand under the keeper in this circle: the row''s rows of shared_keeper_comments. Never below 0.';
COMMENT ON COLUMN shared_keepers.seq       IS 'The row''s running number, from shared_keeper_seq: a list hands the shared keepers out with the highest number first, and reads on below a number.';
COMMENT ON COLUMN shared_keepers.shared_at IS 'When the keeper was shared with the circle, by this server''s clock: when the row was written. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS shared_keeper_likes (
  shared_id  BYTEA       NOT NULL CHECK (octet_length(shared_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (shared_id, anopod_id)
);

COMMENT ON TABLE  shared_keeper_likes            IS 'Who likes which shared keeper, one row per shared keeper and pod. Written by /like-shared-keeper and deleted by /unlike-shared-keeper; no route updates a row, and no route hands out who likes a shared keeper: the keeper''s owner and the people in its circle are told how many do (shared_keepers.likes) and whether they do themselves. In the clear. The rows of a shared keeper are deleted with it. A row stays when its pod is taken out of the circle. It has no index by a statement of its own and no trigger. Stand-alone; no foreign keys.';
COMMENT ON COLUMN shared_keeper_likes.shared_id  IS 'The shared keeper that is liked: shared_keepers.shared_id, one keeper in one circle.';
COMMENT ON COLUMN shared_keeper_likes.anopod_id  IS 'The pod that likes it: the keeper''s owner, or a pod that was in the circle when it liked. A pod likes a shared keeper once (the primary key).';
COMMENT ON COLUMN shared_keeper_likes.created_at IS 'When the pod liked the shared keeper. Set by default, never changed.';

CREATE SEQUENCE IF NOT EXISTS shared_keeper_comment_seq;

COMMENT ON SEQUENCE shared_keeper_comment_seq IS 'The counter of the comments under all shared keepers. shared_keeper_comments.seq takes its next value, by the column''s default, when a comment is written. No route reads the counter itself.';

CREATE TABLE IF NOT EXISTS shared_keeper_comments (
  comment_id BYTEA       PRIMARY KEY CHECK (octet_length(comment_id) = 32),
  shared_id  BYTEA       NOT NULL CHECK (octet_length(shared_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  seq        BIGINT      NOT NULL DEFAULT nextval('shared_keeper_comment_seq'),
  sealed     BYTEA       NOT NULL CHECK (octet_length(sealed) BETWEEN 29 AND 4028),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shared_id, seq),
  UNIQUE (anopod_id, created_at, comment_id)
);

COMMENT ON TABLE  shared_keeper_comments            IS 'The comments under the shared keepers, one row per comment. Written by /create-shared-keeper-comment, by the keeper''s owner or a pod in the circle that the keeper is shared with. /list-shared-keeper-comments hands a shared keeper''s comments to the keeper''s owner and to the pods that are in its circle at that moment. /delete-shared-keeper-comment deletes a row, for the comment''s writer and for the keeper''s owner; the rows of a shared keeper are deleted with it. No route changes a row. A comment has no reply. Its writer and its time are in the clear; its text is ciphertext. A pod writes 200 comments in any 24 hours at the most. It has no index by a statement of its own and no trigger. Stand-alone; no foreign keys.';
COMMENT ON COLUMN shared_keeper_comments.comment_id IS 'The comment''s id: 32 random bytes that this server makes.';
COMMENT ON COLUMN shared_keeper_comments.shared_id  IS 'The shared keeper that the comment stands under: shared_keepers.shared_id, one keeper in one circle.';
COMMENT ON COLUMN shared_keeper_comments.anopod_id  IS 'The pod that wrote the comment: the session that sent it. The keeper''s owner and the people in the circle are handed its name with the comment.';
COMMENT ON COLUMN shared_keeper_comments.seq        IS 'The comment''s running number, from shared_keeper_comment_seq: a list hands the comments out with the highest number first, and reads older ones below a number.';
COMMENT ON COLUMN shared_keeper_comments.sealed     IS 'The comment''s text, as ciphertext: iv (12), ciphertext and tag (16), made by the writer''s wallet with AES-256-GCM under a key that it derives from the circle''s secret, with the shared keeper''s id as authenticated data. The text has 1 to 1000 characters, which the wallet keeps, or is a sticker''s code. This server cannot read it: the wallets of the keeper''s owner and of the people in the circle derive the same key.';
COMMENT ON COLUMN shared_keeper_comments.created_at IS 'When the comment was written, by this server''s clock. Set by default, never changed. A pod''s comments of the last 24 hours are counted from here.';

CREATE UNLOGGED TABLE IF NOT EXISTS shared_video_checks (
  check_id   BYTEA       PRIMARY KEY CHECK (octet_length(check_id) = 32),
  keeper_id  BYTEA       NOT NULL UNIQUE CHECK (octet_length(keeper_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  username   TEXT        NOT NULL,
  video_key  BYTEA,
  circles    JSONB       NOT NULL,
  due_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No samples of the key: the block's head says why.
ALTER TABLE shared_video_checks
  ALTER COLUMN video_key SET STATISTICS 0;

COMMENT ON TABLE  shared_video_checks            IS 'The checks of shared videos that are under way, one row per video keeper that is being checked before it is shared with its first circle. Written by /share-keeper, once the video''s still picture has passed the picture check. The timer of the videos (src/anoshare/anoshare.checks.js) decrypts the video with the row''s key, passes it to the converting server, which takes six pictures from it with no conversion, has those pictures drawn again and judged, and then deletes the row and writes the keeper''s rows of shared_keepers, or writes that the video is not shared; a check that has not ended an hour after its request is given up and its row deleted. /unshare-keeper takes circles out of a row and deletes a row that is left with none. /list-keeper-circles tells the keeper''s owner that a check is under way. UNLOGGED: on the leading database server alone, in no backup, and empty after a crash (the block''s head says more). Handed to nobody. It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN shared_video_checks.check_id   IS 'The check''s id: 32 random bytes that this server makes. The converting server knows the video of this check by it and by nothing else.';
COMMENT ON COLUMN shared_video_checks.keeper_id  IS 'The video keeper that is checked: keepers.keeper_id, which is the video''s id (videos.video_id). A keeper has one check at a time (the UNIQUE).';
COMMENT ON COLUMN shared_video_checks.anopod_id  IS 'The pod whose keeper it is: the session that sent /share-keeper.';
COMMENT ON COLUMN shared_video_checks.username   IS 'That pod''s username at the request, for the notifications of the people in the circles when the keeper is shared.';
COMMENT ON COLUMN shared_video_checks.video_key  IS 'The key of the one video, 32 bytes, as the owner''s wallet handed it over for this check. It decrypts that video and nothing else. It has no check, so that PostgreSQL never writes it into its own log, and no statistics (SET STATISTICS 0). It goes with the row when the check has ended.';
COMMENT ON COLUMN shared_video_checks.circles    IS 'The circles that the keeper is shared with once the check has ended, as the request named them: a list of { circleId, keys }, both as hex, the circle''s id and the keeper''s keys as the owner''s wallet encrypted them for that circle. They become rows of shared_keepers.';
COMMENT ON COLUMN shared_video_checks.due_at     IS 'From when on the timer takes the check: the timer of the server that takes it sets the moment ahead in the same statement, so that the timers of the other two servers pass the row over, and far enough ahead for the work that it begins.';
COMMENT ON COLUMN shared_video_checks.created_at IS 'When the check was asked for, by this server''s clock. A check that has not ended an hour later is given up.';

CREATE TABLE IF NOT EXISTS anoshare_numbers (
  anopod_id BYTEA  PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  number    BIGINT NOT NULL DEFAULT 0 CHECK (number >= 0)
);

COMMENT ON TABLE  anoshare_numbers           IS 'Each pod''s number of changes in anoShare, one row per pod that anoShare has touched. Every write of the block''s tables raises the number of each pod that the change concerns, as its last statement: the owner of a circle and the people in it. /check-anopod-status hands a pod its number, 0 for a pod that has no row, and a wallet that shows something of anoShare reads it again when the number has risen. The number tells that something changed and nothing of what. It has no index by a statement of its own, no trigger and no times. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anoshare_numbers.anopod_id IS 'The pod.';
COMMENT ON COLUMN anoshare_numbers.number    IS 'How often something has changed in what the pod shares or is shown: its own circles and who is in them, an invitation to it or its answer, a keeper shared with a circle that it is in or taken out of one, and a like or a comment under a keeper that it shared or is shown. It only rises.';

-- ---------------------------------------------------------------------------
-- The anoScore block: a trust score for every anoPod, in four new tables.
-- The design is in forclaude/anoscore-plan-1.md.
--
-- An anoPod earns points when other members like a post of its site,
-- follow its site, are approved into a public room that it made, or
-- complete a marketplace transaction with it, and for a day of UTC on
-- which it wrote in a public room. Points are added to the pod's
-- anoScore 48 hours after they were earned, at most 30 for the points of
-- one day of UTC, and the anoScore gives the pod a level. Every logged-in
-- pod is handed a pod's level, in the answer to /get-anopod-profile. The
-- points and the anoScore are handed to nobody. The numbers, which are
-- how many points each thing earns, the 48 hours, the 30 and the points
-- at which each level begins, are in src/anoscore/anoscore.queries.js
-- and not here: a row holds the points that it earned when it was
-- written.
--
-- anoscore_points is one row for each thing that earned points, written
-- in the transaction that writes the thing itself, so that both rows are
-- written or neither: a like (/like-site-post), a follower (/follow-site
-- for a business site, /approve-site-follow for a personal site), a member
-- of a public room whose request the room's creator approved
-- (/approve-join), a day of chatting (the pod's first /send-message or
-- /send-chat-photo into a public room on a day of UTC), and a marketplace
-- transaction, which
-- writes two rows, one for each of its two traders (/confirm-chat-trade).
-- A like, a follower and a room member that end take their row with
-- them, in the transaction that ends them: /unlike-site-post,
-- /unfollow-site and /remove-site-follower, /leave-chat-room. A post
-- that is removed takes the rows of its likes with it (/delete-site-post,
-- /take-down-site-post). The row of a day of chatting and the rows of a
-- marketplace transaction are never deleted. Nothing earns from before
-- this block's first run: no row is written for a like, a follower or a
-- member that was there before, and a marketplace transaction earns only
-- when its row of chat_room_trades was written after anoscore_start's
-- moment. A like that is written in the very moment in which its post is
-- removed can keep its row.
--
-- anoscore_levels is one row for each pod that has, or had, points that
-- were added: its anoScore and its level. The timer of
-- src/anoscore/anoscore.timer.js works every pod's anoScore out again
-- once an hour, from all rows of anoscore_points that are older than the
-- 48 hours, and writes a row only where the anoScore or the level is
-- another. A pod with no row is at Level 1. A level goes down when rows
-- that counted are deleted.
--
-- anoscore_trades is one row for each marketplace transaction that a
-- wallet has sent /confirm-chat-trade about: when this server last took
-- it for a question to three validators, how often it did, and whether
-- it is done with the transaction. It is done once it has written the
-- transaction's points, and at once, with no validator asked and no
-- points written, for a transaction that is older than anoscore_start's
-- moment and for one that has a dispute case in escrow_disputes.
--
-- anoscore_start is one row, written once, by this block's first run on
-- a database: the moment from which a marketplace transaction can earn
-- points. The INSERT below finds the row there at every later run and
-- writes nothing. It must stay that way: a later moment would take the
-- points of transactions away that were started after the first.
--
-- What the four tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. Each table's one
-- index is its primary key's. anoscore_points' key begins with the pod
-- that earned, then the kind of thing and the thing: so a row is found
-- by its whole key, and the rows of a post's likes by the key's first
-- three columns. The timer reads the whole table.
--
-- The locks. A run of this file locks none of the four tables against a
-- reader or a writer: it makes them once, writes anoscore_start's row
-- once, and writes the comments, which lets writers through. A request
-- writes or deletes its row of anoscore_points as the last statement of
-- its transaction, so a transaction that waits for a row here holds
-- nothing that the transaction which holds the row still asks for.
-- /confirm-chat-trade writes anoscore_trades first and anoscore_points
-- after it, and no other table. The timer's one statement reads
-- anoscore_points and writes anoscore_levels in the order of the pods'
-- ids, so two runs at the same moment, on two of the three servers, do
-- not wait for each other in a ring.
--
-- The code of before this block reads none of the four tables, so it
-- runs on a database that has the block: a like, a follow or an approval
-- that it answers earns nothing, and a like or a follow that it takes
-- back leaves the row of points behind. The code of this block reads
-- anoscore_levels at every /get-anopod-profile and writes anoscore_points
-- at every like, so the block goes onto a database before that code
-- runs. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS, and one
-- INSERT that writes nothing the second time.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anoscore_points (
  anopod_id      BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  kind           TEXT        NOT NULL CHECK (kind IN ('like', 'follower', 'roomMember', 'chatDay', 'trade')),
  thing          BYTEA       NOT NULL CHECK (octet_length(thing) BETWEEN 1 AND 32),
  anopod_id_from BYTEA       NOT NULL CHECK (octet_length(anopod_id_from) = 32),
  points         SMALLINT    NOT NULL CHECK (points > 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (anopod_id, kind, thing, anopod_id_from)
);

COMMENT ON TABLE  anoscore_points                IS 'The points of the anoScores, one row for each thing that earned points: which pod earned them, what for, from which pod, how many, and when. In the clear, and handed out by no route. A row is written and deleted in the transaction that writes or ends the thing itself; the rows of a day of chatting and of a marketplace transaction are never deleted. The timer of src/anoscore/anoscore.timer.js adds the rows that are older than 48 hours up into anoscore_levels. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anoscore_points.anopod_id      IS 'The pod that earned the points: the pod whose site the liked post is on, the pod whose site is followed, the creator of the public room, the pod that chatted, and one of the two traders of the marketplace transaction.';
COMMENT ON COLUMN anoscore_points.kind           IS 'What earned the points: like, a like on a post of the pod''s site; follower, a pod that follows the pod''s site; roomMember, a pod whose request to join a public room the pod approved; chatDay, a day of UTC on which the pod wrote in a public room; trade, a marketplace transaction whose anos were released with no dispute.';
COMMENT ON COLUMN anoscore_points.thing          IS 'Which one: for a like the post (site_posts.post_id); for a follower the site, which is the pod itself; for a roomMember the room (chat_rooms.chat_room_id); for a trade the id of the trade''s transfer (chat_room_trades.transaction_id); for a chatDay the day of UTC, as the ten characters of its date, such as 2026-12-24.';
COMMENT ON COLUMN anoscore_points.anopod_id_from IS 'The pod that the points came from: the pod that likes, the pod that follows, the pod that joined, and for a trade the other trader. For a chatDay the pod itself: nobody else gives that point.';
COMMENT ON COLUMN anoscore_points.points         IS 'How many points the thing earned, by the numbers of src/anoscore/anoscore.queries.js at the moment the row was written.';
COMMENT ON COLUMN anoscore_points.created_at     IS 'When the points were earned. The points are added to the pod''s anoScore 48 hours after it, and its day of UTC is the day whose daily cap they count under. A like, a follow or an approval that comes again after it was taken back writes a new row, with a new moment.';

CREATE TABLE IF NOT EXISTS anoscore_levels (
  anopod_id  BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  score      INTEGER     NOT NULL CHECK (score >= 0),
  level      SMALLINT    NOT NULL CHECK (level >= 1),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  anoscore_levels            IS 'The anoScore and the level of each pod that has, or had, points that were added: written by the timer of src/anoscore/anoscore.timer.js alone, once an hour, from anoscore_points. In the clear. /get-anopod-profile hands a pod''s level to every pod with a session, and Level 1 for a pod that has no row; the anoScore is handed to nobody. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anoscore_levels.anopod_id  IS 'The pod.';
COMMENT ON COLUMN anoscore_levels.score      IS 'The pod''s anoScore: the points of its rows of anoscore_points that are older than 48 hours, with at most the daily cap for the rows of any one day of UTC. 0 for a pod whose rows are all gone.';
COMMENT ON COLUMN anoscore_levels.level      IS 'The pod''s level: 1 for the first level, and one more for each further level whose points the anoScore has reached.';
COMMENT ON COLUMN anoscore_levels.changed_at IS 'When the timer last wrote another anoScore or another level into the row.';

CREATE TABLE IF NOT EXISTS anoscore_trades (
  transaction_id BYTEA       PRIMARY KEY CHECK (octet_length(transaction_id) = 32),
  asked_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  asks           INTEGER     NOT NULL DEFAULT 0 CHECK (asks >= 0),
  done           BOOLEAN     NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  anoscore_trades                IS 'The marketplace transactions that a wallet has sent /confirm-chat-trade about, one row for each: when this server last took the transaction for a question to three validators, how often, and whether it is done with it. The two accounts and the amount that the wallet names are used for the question and written nowhere. In the clear, and handed out by no route. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anoscore_trades.transaction_id IS 'The id of the trade''s transfer: chat_room_trades.transaction_id.';
COMMENT ON COLUMN anoscore_trades.asked_at       IS 'When the row was last taken for a question to three validators. A row is taken once in three seconds at the most, and once it was taken twenty times, once in ten minutes at the most, however often a wallet asks.';
COMMENT ON COLUMN anoscore_trades.asks           IS 'How often the row was taken for a question to three validators. 0 for a transaction that this server was done with before it asked.';
COMMENT ON COLUMN anoscore_trades.done           IS 'True once this server is done with the transaction: it has written the transaction''s points; or the transaction earns none, because it is older than anoscore_start''s moment, it has a dispute case in escrow_disputes, or three validators wrote its transfer before its row of chat_room_trades was written. Never set back.';
COMMENT ON COLUMN anoscore_trades.created_at     IS 'When a wallet first sent /confirm-chat-trade about the transaction. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS anoscore_start (
  only_row   BOOLEAN     PRIMARY KEY DEFAULT true CHECK (only_row),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Written once. With the row there, ON CONFLICT drops the new one:
-- nothing is written.
INSERT INTO anoscore_start DEFAULT VALUES
ON CONFLICT (only_row) DO NOTHING;

COMMENT ON TABLE  anoscore_start            IS 'From when a marketplace transaction can earn points of the anoScore: one row, written once, by the first run of db/schema.sql that has this table, and never changed. /confirm-chat-trade writes no points for a transaction whose row of chat_room_trades is older than the row''s moment. Every other thing earns from the moment the code of the anoScore block runs, with no look here.';
COMMENT ON COLUMN anoscore_start.only_row   IS 'Always true, and the primary key: the table holds one row.';
COMMENT ON COLUMN anoscore_start.started_at IS 'When the row was written: the start of the run of db/schema.sql that made this table. Set by default, never changed.';

-- ---------------------------------------------------------------------------
-- The events block: events, each with an event room, in two new tables
-- and one new column, with three new kinds of notification. It alters
-- chat_rooms once, for that column, and one check of notifications. The
-- design is in forclaude/events-plan-1.md.
--
-- An event is a video call at a set moment that every member can find
-- and join. A pod makes one with a name, a description and a moment, and
-- it stands on the list of events until it is over. Each event has an
-- event room: a chat room for the people who are coming. A member gets
-- into it with one request, and nobody approves them. Only the event's
-- creator begins a video call in that room, and the event is over when
-- its first video call has ended.
--
-- events is one row for each event: who made it, its event room, that
-- room's key, its name, its description, its moment, and when it was
-- made, cancelled and over. The name, the description and the moment are
-- in the clear, and every pod with a finished setup is handed them. The
-- room's key is the key itself, as the creator's wallet sent it with
-- /create-event: this server hands it to every pod with a finished setup
-- that asks for it while the event is on the list (/get-event-room-key),
-- and that pod's wallet wraps a copy of it for its own pod and sends the
-- copy with /join-event. So this server can read what is written in an
-- event room, which it can do in no other chat, and so can whoever has
-- this database. A row is never deleted.
--
-- An event is on the list while it is not cancelled, its end is not
-- written, and either a video call is running in its room or its moment
-- is less than two hours back. Nothing is written for an event that its
-- creator never began: two hours after its moment it is on the list no
-- longer, and that is all. over_at is written with the end of the first
-- video call of the event's room, in the transaction that writes that
-- end (writeEnd in src/calls/calls.service.js), as its last statement.
--
-- chat_rooms.event_id is the event that a room is the event room of, and
-- null on every other room. chat_rooms_event_check holds that an event
-- room is a private room about no listing and no attestor case that is no
-- help chat. So every rule of such a room holds in it: a video call can
-- run in it, a video can be sent into it, and a message of it is edited
-- and deleted; nobody asks to join it; and it is in no list of public
-- rooms. The column and the check are also inline in the CREATE TABLE of
-- chat_rooms above, for a fresh database, the column as the table's
-- last; the column's comment is here only.
--
-- event_pushes is one row for each phone that is to be told that an
-- event has begun. The rows are written right after the begin of a video
-- call in an event room: one for each phone of the security alerts
-- (alert_phones) that is not being taken off, of each member of the room
-- but the creator. The alert sender (src/alerts/alert-sender.js) sends a
-- row and deletes it, and deletes a row that is ten minutes old and not
-- sent: "has begun" is of no use later.
--
-- The check on notifications.kind is widened by three kinds: eventBegun
-- tells a member of an event room that the event has begun, eventMoved
-- that its moment was changed, and eventCancelled that it was cancelled.
-- Each goes to every member of the room but the creator. All three are in
-- the one drop-and-add above and in the CREATE TABLE.
--
-- What the two tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. The indexes of
-- events are made with the table, by the primary key and by three
-- UNIQUEs: (chat_room_id) finds the event of a room; (starts_at,
-- event_id) is the events in the order of their moments, by which the
-- list reads the ones whose moment is less than two hours back; and
-- (anopod_id, event_id) is a pod's own events, which the limit of ten
-- reads. events.room_key has no check, so that PostgreSQL never writes a
-- key into its own log with a row that it refuses. event_pushes has its
-- primary key alone: the sender reads the whole table, which holds the
-- rows of the last ten minutes.
--
-- The locks. A run of this file locks neither of the two tables against
-- a reader or a writer: it makes them once and writes the comments, which
-- lets writers through. It locks chat_rooms whole once, at its first run
-- on a database, for the new column; the look in front of that ALTER
-- keeps every later run from touching the table here. The transactions
-- of the events take what a run of this file does lock in this file's
-- own order: notifications, then chat_rooms, then the other chat tables.
-- None of them reads or locks anopods: a transaction that held a row of
-- anopods while it waited for chat_rooms would hold what a run of this
-- file asks for further down, and the two would wait in a ring.
-- /create-event takes its creator's advisory lock, which locks no row
-- and no table, counts the creator's events, and writes the room, its
-- member and the event. /join-event takes the lock on chat_rooms that an
-- ordinary write takes before it writes the member
-- (lockChatRoomsForWrite in src/help/help.queries.js). /update-event and
-- /cancel-event write their notifications first, then give the room its
-- next people_seq, and write the event's row last; the members that they
-- notify are read before the transaction, so it reads no chat table. The
-- transaction that writes the end of a video call writes
-- chat_room_calls, then chat_rooms, and the event's row last, as that
-- row is last in /update-event and /cancel-event. The rows that tell the
-- members of a begin are written in a transaction of their own, right
-- after the one that writes the call: notifications first, then
-- event_pushes, and no chat table. So no two of these transactions wait
-- for each other in a ring, and none with a run of this file.
--
-- The code of before this block reads neither of the two tables, and it
-- names its columns in every statement on chat_rooms, so it runs on a
-- database that has the block: a room that it makes is no event room. An
-- event room that the code of this block made it hands out as a private
-- room with no event, and it lets every member of one start a video
-- call. The code of this block reads events at every read of a chat
-- list, so the block goes onto a database before that code runs.
-- Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS, and an ALTER
-- that runs once.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS events (
  event_id     BYTEA       PRIMARY KEY CHECK (octet_length(event_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  chat_room_id BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  room_key     BYTEA       NOT NULL,
  name         TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description  TEXT        NOT NULL CHECK (char_length(description) BETWEEN 1 AND 2000),
  starts_at    TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  over_at      TIMESTAMPTZ,
  CONSTRAINT events_chat_room_id_key UNIQUE (chat_room_id),
  CONSTRAINT events_starts_at_key UNIQUE (starts_at, event_id),
  CONSTRAINT events_anopod_id_key UNIQUE (anopod_id, event_id),
  CONSTRAINT events_cancelled_or_over_check CHECK (cancelled_at IS NULL OR over_at IS NULL)
);

COMMENT ON TABLE  events              IS 'The events, one row per event: a video call at a set moment that every member can find and join, with its event room, the chat room of the people who are coming. Written by /create-event, changed by /update-event and /cancel-event of its creator, and its end by the write of the end of its room''s first video call. The name, the description and the moment are in the clear and handed to every pod with a finished setup (/list-events, /get-event), and so is the room''s key while the event is on the list (/get-event-room-key). Never deleted. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN events.event_id     IS 'Random id, 32 raw bytes, made by this server when the event is made.';
COMMENT ON COLUMN events.anopod_id    IS 'The pod that made the event: the session that sent /create-event, never a value of the request. It alone changes and cancels the event and begins a video call in its event room. A pod has ten events on the list at the most.';
COMMENT ON COLUMN events.chat_room_id IS 'The event room: chat_rooms.chat_room_id of the private room that /create-event made with the event, whose event_id names this row. An event has one room and a room one event (events_chat_room_id_key).';
COMMENT ON COLUMN events.room_key     IS 'The event room''s key itself, 32 bytes, as the creator''s wallet sent it with /create-event: the key with which the wallets of the room''s members encrypt and decrypt what is written there, and from which they derive the key of a video call in the room. This server holds it for no other chat. /get-event-room-key hands it to every pod with a finished setup while the event is on the list. It has no check, so that PostgreSQL never writes it into its own log.';
COMMENT ON COLUMN events.name         IS 'The event''s name, 1 to 100 characters, in the clear. The wallets show it as the name of the event room too.';
COMMENT ON COLUMN events.description  IS 'What the event is about, in its creator''s words, 1 to 2000 characters, in the clear. Nothing checks its words.';
COMMENT ON COLUMN events.starts_at    IS 'The moment for which the event is set. A wallet shows it in the time zone of its own phone. The creator changes it with /update-event until the event has begun. This server does not look at it when the creator begins: it decides only until when an event that was never begun stays on the list, which is two hours after it.';
COMMENT ON COLUMN events.created_at   IS 'When the event was made. Set by default, never changed.';
COMMENT ON COLUMN events.cancelled_at IS 'When its creator cancelled the event (/cancel-event); null for an event that was not cancelled. A cancelled event is on the list no longer, nobody gets into its room any more, and no video call is begun there; the room stays a chat room for the people in it.';
COMMENT ON COLUMN events.over_at      IS 'When the event was over: when the end of the first video call of its event room was written. Null until then, also for an event that its creator never began, for which nothing is written. Never set back: a video call that the creator begins in the room afterwards does not bring the event back onto the list.';

CREATE TABLE IF NOT EXISTS event_pushes (
  push_id    BYTEA       PRIMARY KEY CHECK (octet_length(push_id) = 32),
  event_id   BYTEA       NOT NULL CHECK (octet_length(event_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  phone_id   BYTEA       NOT NULL CHECK (octet_length(phone_id) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  event_pushes            IS 'The notifications on a phone that tell that an event has begun and wait to be sent, one row per phone: written right after the begin of a video call in an event room, for each phone of the security alerts (alert_phones) that is not being taken off, of each member of the room but the creator. The alert sender (src/alerts/alert-sender.js) sends a row and deletes it; a row that could not be sent stays for the sender''s next run, and a row that is ten minutes old is deleted unsent. It holds no address: the phone''s address is read from alert_phones when the row is sent. In the clear, and handed out by no route. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN event_pushes.push_id    IS 'Random id, 32 raw bytes.';
COMMENT ON COLUMN event_pushes.event_id   IS 'The event that has begun: events.event_id. The sender reads the event''s name from that row for the phone''s notification.';
COMMENT ON COLUMN event_pushes.anopod_id  IS 'The member of the event room whose phone it is.';
COMMENT ON COLUMN event_pushes.phone_id   IS 'The phone: alert_phones.phone_id. A row whose phone is gone when the sender comes to it is deleted unsent.';
COMMENT ON COLUMN event_pushes.created_at IS 'When the row was written: right after the event''s video call began. The sender tries a row until ten minutes after it and tells the phone''s delivery service to keep the notification no longer than that.';

-- The new column of chat_rooms, added once. An ALTER TABLE holds a table
-- against every read and write for as long as this file runs, also an ADD
-- COLUMN IF NOT EXISTS that finds the column there. So this looks first,
-- and every later run leaves chat_rooms alone here.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'chat_rooms'::regclass AND attname = 'event_id') THEN
    ALTER TABLE chat_rooms
      ADD COLUMN event_id BYTEA CHECK (octet_length(event_id) = 32),
      ADD CONSTRAINT chat_rooms_event_check CHECK (event_id IS NULL
        OR (type = 'private' AND listing_id IS NULL AND case_id IS NULL AND help_request_id IS NULL));
  END IF;
END;
$$;

COMMENT ON COLUMN chat_rooms.event_id IS 'The event that the room is the event room of: events.event_id, 32 raw bytes. Null on every other room. Set by /create-event when it makes the room, and never changed. An event room is a private room about no listing and no attestor case that is no help chat (chat_rooms_event_check); its members are written by /create-event and /join-event, and nobody is invited into it.';

-- ---------------------------------------------------------------------------
-- The block of the chats' photos: a photo that a member sends into a
-- chat, in one new table. The design is in
-- forclaude/chat-photos-plan-1.md.
--
-- A member sends a photo into a chat of any kind that takes a message.
-- The photo arrives in the clear, as a JPEG that the sender's wallet
-- drew with its longer side at 720 pixels at the most. With the image
-- scanner on, the redraw server draws it again and the AI server judges
-- it, inside the request, and the redrawn JPEG is what is kept. This
-- server encrypts the kept JPEG to a public key that the sender's wallet
-- sent with the photo, and writes two rows in one transaction: the
-- photo's row here, and the row of the chat message that the photo was
-- sent with, in chat_room_messages (/send-chat-photo,
-- src/chat/chat-photos.service.js). The key pair of a photo is worked
-- out by the wallets of the chat's members, each from the room's key and
-- the photo's id. This server has no room's key but an event room's, so
-- in every other chat it cannot decrypt a photo that it encrypted.
--
-- chat_photos is one row for each photo: its id, the chat that it was
-- sent into, the message that it was sent with, the pod that sent it,
-- when, and the encrypted photo. The message's own text is ciphertext
-- and holds no id of the photo: message_id is the only tie between the
-- two, and a wallet asks for a photo by its message's id
-- (/get-chat-photo), which answers a pod that is a member of the photo's
-- chat at that moment. A row is deleted when its sender deletes the
-- message (/delete-message, in the transaction that writes the delete),
-- which no member can do in a chat about a listing, in an old
-- marketplace room, in a chat about an attestor case or in a help chat;
-- and the timer of the help chats deletes the rows of a help chat with
-- the chat. No other row is ever deleted, and none is changed.
--
-- A pod sends CHAT_PHOTOS_PER_DAY photos in any 24 hours, 50 unless the
-- setting names another number, counted by the rows here that were
-- written for it in that time: a photo whose row was deleted is not
-- counted.
--
-- What the table does not have, and why: no index by a statement of its
-- own, no trigger and no updated_at. Each of those would make this file
-- lock the table against writers at every update. Its indexes are made
-- with the table, by the primary key and by three UNIQUEs: (message_id)
-- finds the photo of a message, and holds that a message has one photo
-- at the most; (anopod_id, created_at, photo_id) is a pod's photos in
-- the order in which they were sent, which the count of its last 24
-- hours reads; and (chat_room_id, photo_id) is a chat's photos, by which
-- the timer of the help chats deletes those of a help chat.
--
-- The locks. A run of this file never locks the table against a reader
-- or a writer: it makes it once and writes the comments, which lets
-- writers through. The transaction of /send-chat-photo takes what a run
-- of this file does lock in this file's own order. In a help chat it
-- first locks the help request's row as a share, as /send-message does
-- there. Then it takes its sender's advisory lock, which locks no row
-- and no table. Then it takes the lock on chat_rooms that an ordinary
-- write takes (lockChatRoomsForWrite in src/help/help.queries.js), and
-- only then reads chat_room_members, chat_rooms with listings, and this
-- table, and writes this table, chat_room_messages, whose trigger
-- writes chat_rooms, and for a public room anoscore_points. It reads no
-- row of anopods. So it waits in no ring with a run of this file. The
-- delete of a message's photo is one statement more in the transaction
-- of /delete-message, as that transaction's last statement, and the
-- delete of a help chat's photos one statement more in the timer's
-- transaction, after its lock on chat_rooms. Neither statement can wait
-- for a run of this file, so neither adds a ring to the ones that its
-- transaction has without it. Every other statement on this table is a
-- statement of its own that names this table alone.
--
-- The code of before this block reads no row of the table, so it runs on
-- a database that has the block. The code of this block writes to the
-- table at every delete of a message, so the block goes onto a database
-- before that code runs. Stand-alone: no foreign keys, to the chats'
-- tables neither. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_photos (
  photo_id     BYTEA       PRIMARY KEY CHECK (octet_length(photo_id) = 32),
  chat_room_id BYTEA       NOT NULL CHECK (octet_length(chat_room_id) = 32),
  message_id   BYTEA       NOT NULL CHECK (octet_length(message_id) = 32),
  anopod_id    BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  photo        BYTEA       STORAGE EXTERNAL NOT NULL CHECK (octet_length(photo) BETWEEN 1630 AND 601629),
  CONSTRAINT chat_photos_message_id_key UNIQUE (message_id),
  CONSTRAINT chat_photos_anopod_id_key UNIQUE (anopod_id, created_at, photo_id),
  CONSTRAINT chat_photos_chat_room_id_key UNIQUE (chat_room_id, photo_id)
);

COMMENT ON TABLE  chat_photos              IS 'The photos of the chats, one row per photo: a photo that a member sent into a chat, encrypted, with the chat message that it was sent with. Written by /send-chat-photo, in the transaction that writes that message''s row of chat_room_messages, after the picture check. /get-chat-photo hands a photo out by its message''s id, to a pod that is a member of the photo''s chat when it asks. A row is deleted when its sender deletes the message (/delete-message), and with its chat when the timer of the help chats deletes a help chat; no row is ever changed. This server cannot decrypt a photo, but for a photo of an event room, whose key it has. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN chat_photos.photo_id     IS 'The photo''s id: 32 random bytes that the sender''s wallet made. The wallets of the chat''s members work the photo''s key pair out from the room''s key and this id, and it stands in the authenticated data of the photo''s encryption. A second request with an id that the same pod has sent into the same chat writes nothing.';
COMMENT ON COLUMN chat_photos.chat_room_id IS 'The chat that the photo was sent into: chat_rooms.chat_room_id. /get-chat-photo hands the photo to the pods that are members of that chat when they ask.';
COMMENT ON COLUMN chat_photos.message_id   IS 'The chat message that the photo was sent with: chat_room_messages.message_id of a row that was written in the same transaction. That message''s text is ciphertext that names no photo, so this column is the only tie between the two. A message has one photo at the most (chat_photos_message_id_key).';
COMMENT ON COLUMN chat_photos.anopod_id    IS 'The pod that sent the photo: the session that sent /send-chat-photo, never a value of the request. It is the sender of the photo''s message.';
COMMENT ON COLUMN chat_photos.created_at   IS 'When the photo was written: when the transaction that wrote its row began, by this server''s clock, after the picture check. Set by default, never changed. A pod sends CHAT_PHOTOS_PER_DAY photos in any 24 hours, counted from here.';
COMMENT ON COLUMN chat_photos.photo        IS 'The photo, encrypted: a JPEG of at most 720 pixels wide and high and at most 600,000 bytes, which is the JPEG that the redraw server drew from the sender''s when the image scanner is on, and the sender''s own when it is off, encrypted by this server to the public key that the sender''s wallet sent with it, as e.public (33) || ML-KEM-1024 ciphertext (1568) || iv (12) || ciphertext || tag (16), which is 1,629 bytes more than the JPEG (src/crypto/anopod-key.js). The authenticated data is the label masterpod/chat-photo/v1 and the photo''s id. Not compressed (STORAGE EXTERNAL): a ciphertext does not get smaller.';

-- ---------------------------------------------------------------------------
-- The block of the active daily users: which anoPods were active daily
-- users on which day, in one new table. The design is in
-- forclaude/analytics-page-plan-1.md.
--
-- A day is a UTC day, from 00:00:00 to 23:59:59 UTC, by the clock of the
-- machine that this server's program runs on. An anoPod is an active daily
-- user of a day when its wallet sent this server at least one signed
-- request on that day: a request that passed the eight checks of
-- src/auth/require-session.js. One signed request is left out, the
-- analytics page's own request for the numbers, /get-active-daily-users,
-- so that looking at the numbers makes nobody an active daily user. A
-- request of a recovery pod passes other checks and counts nobody.
--
-- A row says that one thing about one pod and one day. Each process of
-- this server that answers requests writes it at the first signed request
-- that it sees of a pod on a day (src/analytics/active-daily-users.js),
-- with ON CONFLICT DO NOTHING, so the first of them writes the row and
-- the others find it there. The request does not wait for that statement.
--
-- /get-active-daily-users answers three numbers to the pods that the
-- setting ANALYTICS_ANOPODS names: how many rows the current day and
-- each of the two days before it have. It hands out no row and no pod's
-- id. The timer of the analytics (src/analytics/analytics.timer.js)
-- deletes, once an hour, the rows of every day before those three. No
-- row is ever changed.
--
-- What the table does not have, and why. No created_at, which most
-- tables of this file have, and no updated_at: created_at would be the
-- time of day of a pod's first signed request of a day, and a row says
-- no more than the day. No count of requests, no page and no
-- address. No index by a statement of its own and no trigger: each of
-- those would make this file lock the table against writers at every
-- update. The index is made with the table, by its primary key: the day
-- and the pod, which is also what makes a pod count once for a day.
--
-- The locks. A run of this file never locks the table against a reader
-- or a writer: it makes it once and writes the comments, which lets
-- writers through. Every statement on this table is a statement of its
-- own that names this table alone, in no transaction with another.
--
-- The code of before this block does not read the table, so it runs on a
-- database that has the block. The code of this block writes to the
-- table at the first signed request of each pod on a day, so the block
-- goes onto a database before that code runs: without the table every
-- signed request is still answered as before, and each one leaves a line
-- in the log and closes one database connection of the process that
-- answered it. Stand-alone: no foreign keys. Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS active_daily_users (
  day       DATE  NOT NULL,
  anopod_id BYTEA NOT NULL CHECK (octet_length(anopod_id) = 32),
  PRIMARY KEY (day, anopod_id)
);

COMMENT ON TABLE  active_daily_users           IS 'The active daily users, one row per day (UTC) and pod: the pod''s wallet sent this server at least one signed request on that day. Holds no time of day, no number of requests, no page and no address. Written by every process that answers requests, at the first signed request that it sees of a pod on a day, with ON CONFLICT DO NOTHING (src/analytics/active-daily-users.js); the analytics page''s own request, /get-active-daily-users, writes none. That request answers the number of rows of the current day and of each of the two days before it to the pods of ANALYTICS_ANOPODS. In the clear; no row and no pod''s id is handed to anybody. The timer of the analytics deletes the rows of every day before those three; no row is ever changed. It has no created_at, no updated_at, no index by a statement of its own and no trigger (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN active_daily_users.day       IS 'The day, in UTC, by the clock of the machine that this server''s program runs on.';
COMMENT ON COLUMN active_daily_users.anopod_id IS 'The pod whose session keys signed a request on that day: the pod that the session check found, never a value of the request''s body.';

-- ---------------------------------------------------------------------------
-- The block of the anoStore's updates: a tool of the anoStore can be
-- updated after it was put up, and for that each file's row holds the
-- SHA-256 of the file's bytes. It adds one column to anostore_files, a
-- table of the anoStore's block, and makes no table. The design is in
-- forclaude/anostore-new-domain-and-updates-plan-1.md.
--
-- The update run of scripts/anostore.js tells by a file's SHA-256 whether
-- the file in a folder is the file that the tool has: it writes the
-- files whose bytes have changed and the new ones, deletes the rows of
-- the files that the folder no longer holds, and leaves the others
-- untouched. That run, and nothing else, deletes rows of anostore_files
-- and of anostore_file_pieces and changes a row of anostore_tools, in
-- one transaction for one update. GET /anostore-file sends the SHA-256
-- as the file's ETag: a browser that has kept a file asks with it whether
-- the file has changed, and is answered 304 with no body when it has not.
--
-- On a fresh database the block adds the column to the empty table. On
-- its first run on a live database it works out the SHA-256 of each file
-- that is there, once, from the file's pieces: one statement, which puts
-- the pieces of one file together in the database server's memory, hashes
-- them and goes on to the next file. A file of a gigabyte or more cannot
-- be put together that way: with such a file in the table the statement
-- fails, and the run of this file with it. Then the column gets NOT
-- NULL: the write run and the update run fill it for every file that
-- they write. The ALTERs hold anostore_files from their place in this
-- file to the end of its run, so a request for a file of a tool waits
-- for that long: on the first run on a database that holds tools that is
-- the time that the hashing takes, and on a later run next to nothing.
-- Idempotent: IF NOT EXISTS, an UPDATE that finds no row without a
-- SHA-256 the second time, and a SET NOT NULL that changes nothing on a
-- column that has it.
--
-- The script's write run of before this block names no SHA-256, so it
-- writes no file into a database that has the block. The block goes
-- onto a database before the code of this block runs, because that code
-- reads the column for every file that it hands out.
-- ---------------------------------------------------------------------------

ALTER TABLE anostore_files ADD COLUMN IF NOT EXISTS sha256 BYTEA CHECK (octet_length(sha256) = 32);

UPDATE anostore_files f
   SET sha256 = sha256(COALESCE((SELECT string_agg(p.piece, ''::bytea ORDER BY p.number) FROM anostore_file_pieces p WHERE p.file_id = f.file_id), ''::bytea))
 WHERE f.sha256 IS NULL;

ALTER TABLE anostore_files ALTER COLUMN sha256 SET NOT NULL;

COMMENT ON COLUMN anostore_files.sha256 IS 'The SHA-256 of the file''s bytes, 32 bytes. scripts/anostore.js works it out and writes it with the row. Its update run tells by it whether a file of a folder is the file that the tool has, and GET /anostore-file sends it as the file''s ETag, 64 hex characters in double quotes.';

-- ---------------------------------------------------------------------------
-- The block of the news: anoNews, the news as headlines, made twice a
-- day for each country in three papers, of which a reader picks one.
-- Three tables: news_editions, news and news_pictures.
--
-- The news program, a program of ours on a machine of its own, reads
-- the feeds of news sites through the day and sends a country's items to
-- POST /make-news-edition. The process of this server that gets the
-- request has OpenAI's model put the edition together from them and has
-- the pictures drawn (src/news/news.edition.js). The model chooses and
-- orders; a headline and its description are a site's own words, as its
-- feed gave them. Then that process writes the edition in the place of
-- the country's edition before, in one transaction: the country's rows
-- of news and of news_pictures are deleted, its row of news_editions is
-- written or changed, and the new rows are written. The items themselves
-- are written nowhere.
--
-- news_editions has one row a country: the date and the part of the day
-- of the edition that the two other tables hold for it. news has one
-- row for each headline that a member can see: its country and paper,
-- where it stands in the paper, its text, and its picture's id if it has
-- one. A headline that two papers hold is two rows. news_pictures has
-- one row a picture, with its bytes. Papers can share a picture, so
-- several rows of news can name one row of it. A country has 9 pictures
-- at the most.
--
-- Everything in the three tables is in the clear and the same for
-- everybody. GET /news/:country/:paper hands one paper out and GET
-- /news-picture/:id one picture, each to anybody, with nothing signed:
-- the tools anoNewsUS and anoNewsTH of the anoStore ask this server
-- directly. No other route reads the tables, and nothing of a member
-- is in them: which paper a member reads is a record of the tool's own
-- data store.
--
-- The tables have no updated_at and no trigger: a row of news and of
-- news_pictures is written once and deleted with its edition, and
-- made_at of news_editions is set by the statement that writes the
-- edition.
--
-- The locks. A run of this file never locks one of the three tables
-- against a reader or a writer: it makes each once and writes the
-- comments, which lets writers through. The transaction that writes an
-- edition takes the three tables in one order, news, news_pictures,
-- news_editions, and no other code writes them.
--
-- The code of before this block does not read the tables, so it runs on
-- a database that has the block. The code of this block reads them at
-- every request for a paper, so the block goes onto a database before
-- that code runs. Stand-alone: no foreign keys. Idempotent: IF NOT
-- EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS news_editions (
  country TEXT        PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$'),
  day     DATE        NOT NULL,
  edition TEXT        NOT NULL CHECK (edition IN ('morning', 'evening')),
  made_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  news_editions         IS 'The edition of the news that each country has, one row a country: the edition whose headlines the table news holds for it. Written by the process that makes an edition, in the transaction that writes the edition''s headlines (src/news/news.queries.js); read by GET /news/:country/:paper. In the clear and the same for everybody. A country gets its row with its first edition, and the row is changed with every later one. Stand-alone; no foreign keys.';
COMMENT ON COLUMN news_editions.country IS 'The country, as two capital letters: US, TH.';
COMMENT ON COLUMN news_editions.day     IS 'The edition''s date, by the country''s own clock at the moment at which the news program''s items arrived: for the United States California''s time, for Thailand Thailand''s.';
COMMENT ON COLUMN news_editions.edition IS 'The edition''s part of the day, by the same clock: morning when the items arrived before noon, evening from noon on.';
COMMENT ON COLUMN news_editions.made_at IS 'When the edition was written.';

CREATE TABLE IF NOT EXISTS news (
  country     TEXT        NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  paper       TEXT        NOT NULL CHECK (paper IN ('left', 'center', 'right')),
  section     TEXT        NOT NULL CHECK (section IN ('main', 'supporting', 'politics', 'top_news', 'war', 'finance', 'mixed')),
  position    SMALLINT    NOT NULL CHECK (position BETWEEN 1 AND 5),
  headline    TEXT        NOT NULL CHECK (char_length(headline) BETWEEN 1 AND 2000),
  description TEXT        NOT NULL CHECK (char_length(description) <= 5000),
  link        TEXT        NOT NULL CHECK (char_length(link) BETWEEN 1 AND 2000),
  site        TEXT        NOT NULL CHECK (char_length(site) BETWEEN 1 AND 200),
  red         BOOLEAN     NOT NULL,
  picture_id  BYTEA       CHECK (octet_length(picture_id) = 32),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (country, paper, section, position)
);

COMMENT ON TABLE  news             IS 'The news: one row for each headline that a member can see, of the edition that each country has (news_editions). A paper of a country is the rows with that country and that paper. Written by the process that makes an edition, which first deletes the country''s rows, in one transaction (src/news/news.queries.js); read by GET /news/:country/:paper. In the clear and the same for everybody. The headline, the description, the link and the site are an item of a news site''s feed as the news program sent it: this server writes no word of them. Stand-alone; no foreign keys.';
COMMENT ON COLUMN news.country     IS 'The country whose edition the headline is in, as two capital letters: US, TH.';
COMMENT ON COLUMN news.paper       IS 'The paper: left, center or right. A reader picks one of the three.';
COMMENT ON COLUMN news.section     IS 'Where in the paper the headline stands: main, the paper''s one main headline; supporting, the headlines that go with it; or one of the five topics, politics, top_news, war, finance and mixed. A paper shows its sections in that order.';
COMMENT ON COLUMN news.position    IS 'The headline''s place in its section, from 1: 1 for the main headline, 1 to 5 for a supporting headline, 1 to 4 in a topic.';
COMMENT ON COLUMN news.headline    IS 'The headline, as the site''s feed gave it, as plain text.';
COMMENT ON COLUMN news.description IS 'The feed''s own short text for the article, as plain text: what a member reads when they tap the headline. Empty where the feed gave none.';
COMMENT ON COLUMN news.link        IS 'The article''s address, which begins with http:// or https://.';
COMMENT ON COLUMN news.site        IS 'The site''s name, as the news program has it for the feed.';
COMMENT ON COLUMN news.red         IS 'True for a headline that is printed in red, really major news; false for one in black. OpenAI''s model sets it. How many headlines of a paper are red has no number in the code: the model is told to aim for 1 or 2.';
COMMENT ON COLUMN news.picture_id  IS 'The picture that the headline shows: news_pictures.picture_id. NULL for a headline without one. A paper shows 3 pictures at the most.';
COMMENT ON COLUMN news.created_at  IS 'When the row was inserted. Set by default, never changed.';

CREATE TABLE IF NOT EXISTS news_pictures (
  picture_id BYTEA       PRIMARY KEY CHECK (octet_length(picture_id) = 32),
  country    TEXT        NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  image      BYTEA       NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 4194304),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  news_pictures            IS 'The pictures of the news, one row a picture, with its bytes. OpenAI''s picture model drew each from a description that OpenAI''s model wrote for a headline; the description is kept nowhere. Written and deleted with a country''s edition, in the same transaction (src/news/news.queries.js); read by GET /news-picture/:id, which hands the bytes out to anybody. In the clear. Stand-alone; no foreign keys.';
COMMENT ON COLUMN news_pictures.picture_id IS 'The picture''s id, 32 random bytes. A picture''s bytes never change under its id: a new edition''s pictures get new ids.';
COMMENT ON COLUMN news_pictures.country    IS 'The country whose edition the picture belongs to: its rows are deleted when that country gets a new edition.';
COMMENT ON COLUMN news_pictures.image      IS 'The picture''s bytes, a JPEG, at most 4,194,304 bytes.';
COMMENT ON COLUMN news_pictures.created_at IS 'When the row was inserted. Set by default, never changed.';

-- ---------------------------------------------------------------------------
-- The block of the limits by cost: how much an anoPod can have a
-- company's AI model do, counted as what the company charges for it, in
-- one new table. It alters no table.
--
-- An anoPod has two limits. Every message in the tool maker counts
-- toward the tools limit. Everything counts toward the total limit: a
-- message in the tool maker; a message to Joy in her own chat, with its
-- web searches and its picture; a question that a button of an anoTool
-- asks a model, a new layout among them; and a sentence that a member
-- writes for an edit of anoCut, which the timer of anoCut sends to
-- Google when the editing server has read the videos. Each limit gets an
-- amount added on every day of UTC and holds an amount at the most, by
-- four settings of this server (src/config/env.js, readCostLimits):
-- what a pod does not use on one day stays for the next, up to the
-- most.
--
-- cost_limits has one row for each anoPod: what the pod has left of
-- each limit, in millionths of a US dollar, and the day of UTC up to
-- which the days' amounts are added. A pod with no row has the most of
-- both limits, and gets its row with its first request that asks a
-- model: so every pod has the most when this block comes onto a
-- database, and so has a new pod.
--
-- Right before a request goes to a company, this server adds to the
-- pod's row what the days since added_on bring, up to the most, sets
-- added_on to the current day, and reads the row
-- (src/cost-limits/cost-limits.queries.js). A pod that has nothing left
-- of a limit that the request counts toward, an amount of 0 or less, is
-- refused, and is told the moment at which the day ends. When the
-- answer has ended, what it cost is worked out from the tokens, the web
-- searches and the picture that the company counted for it, at the
-- prices of this server's settings, and taken off the row. A request's
-- cost is known only then. So a pod that has anything left has its next
-- request answered, and so has every request of the pod that arrives
-- while that one is under way: each can bring an amount below 0, by its
-- own cost, and the next days' amounts are added to the amount below 0.
--
-- A request that is stopped before the company has named its count
-- takes nothing off: a company names its count in an answer's last
-- event. That is a request whose wallet goes away during the answer,
-- at /ask-joy and at /press-anotool-button, and a request that a
-- member's stop ends in the tool maker.
--
-- Each of the two statements names the row by its key and changes it in
-- one step, so two requests of one pod at the same moment neither add a
-- day twice nor lose what one of them takes off.
--
-- The locks. /ask-tool-maker writes the pod's row inside its
-- transaction, after it took the pod's row of anopods and before it
-- writes the pod's rows of tool_maker_usage and tool_maker_messages.
-- Every other write of the table is one statement on the pod's row
-- alone. So no two of them wait for each other in a ring.
--
-- The amounts are plain numbers, in the clear, as the counts of tokens
-- in joy_usage, tool_maker_usage and anotool_usage are, from which no
-- limit is read. No route hands a row out: a pod learns of a limit only
-- when it is refused at it. No row is deleted.
--
-- What this table does not have, and why: no index by a statement of
-- its own, no trigger and no times, as anotool_usage has none, whose
-- block says why. The index is made with the table, by its primary key,
-- the pod.
--
-- The code of before this block does not read the table, so it runs on
-- a database that has the block. The code of this block writes the
-- table at every request that asks a model, so the block goes onto a
-- database before that code runs. Stand-alone: no foreign keys.
-- Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS cost_limits (
  anopod_id  BYTEA  PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  tools_left BIGINT NOT NULL,
  total_left BIGINT NOT NULL,
  added_on   DATE   NOT NULL
);

COMMENT ON TABLE  cost_limits            IS 'The two limits by cost, one row per pod: what the pod has left of its tools limit and of its total limit, in millionths of a US dollar, and the day of UTC up to which the days'' amounts are added. Written by the three routes that ask a company''s AI model, /ask-joy, /ask-tool-maker and /press-anotool-button (src/cost-limits/): the days'' amounts are added right before a request goes to a company, and what the request cost is taken off when its answer has ended. And for a sentence of anoCut: /start-anocut-edit adds the days'' amounts before it takes an edit with a sentence, and the timer of anoCut takes off what each of its requests to Google cost. A pod with no row has the most of both limits. Holds no text and nothing else of a request. In the clear; handed to nobody. No row is deleted. It has no index by a statement of its own, no trigger and no times (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN cost_limits.anopod_id  IS 'The pod: the session that sent the request, never a value of the request.';
COMMENT ON COLUMN cost_limits.tools_left IS 'What the pod has left of its tools limit, in millionths of a US dollar. Every message in the tool maker counts toward it. It can be below 0: the last message before the limit can cost more than was left, and the next days'' amounts are added to it. A message in the tool maker is refused while it is 0 or less.';
COMMENT ON COLUMN cost_limits.total_left IS 'What the pod has left of its total limit, in millionths of a US dollar. A message in the tool maker, a message to Joy in her own chat with its web searches and its picture, a question of an anoTool to a model, and a sentence of an edit of anoCut count toward it. It can be below 0, as tools_left can. Each of those requests is refused while it is 0 or less, and so is the start of an edit with a sentence.';
COMMENT ON COLUMN cost_limits.added_on   IS 'The day of UTC, by the database''s clock, up to which the days'' amounts are added to the two columns: the day of the pod''s last request that asked whether it has something left.';

-- ---------------------------------------------------------------------------
-- The block of anoCut: the wallet's video editor, in two new tables,
-- and two new kinds of notification. It alters one check of
-- notifications.
--
-- A member picks up to five videos in the wallet, clicks common edits,
-- may write one sentence for anything else, waits, and gets one edited
-- video back. The wallet sends each video as the file that the phone
-- hands its page, in parts, and this server passes each part on to the
-- editing server (src/anocut/anocut.editing.js), a machine of its own
-- that holds the files and makes the edited video. No part is written
-- here, and neither is anything of the finished video: a play reads it
-- from the editing server. Nothing of a video is encrypted there.
--
-- anocut_edits is one row for each anoPod that has an edit: a pod has
-- one edit at the most. The row says whose the edit is, the edit's id,
-- where it stands, the member's clicks and sentence, what Google's
-- model said of the sentence, and, once the video is made, the editing
-- server's own facts about it and the finished video's length. Which
-- videos an edit has, and how far each has arrived, is in no column:
-- the editing server says it at each request. All of the row is in the
-- clear. The pod is handed its own row (/get-anocut-edit), and nobody
-- else is handed anything of it.
--
-- A row is written with the first video of a pod's edit
-- (/start-anocut-video). An edit with another id takes its place, and
-- the old one's files are deleted on the editing server first.
-- /delete-anocut-edit deletes it, and the timer of anoCut
-- (src/anocut/anocut.timer.js) deletes an edit that nothing has used
-- for 24 hours and that is not being made. So the table holds the pods
-- that used anoCut in the last day, and the edits that are being made.
--
-- An edit with a sentence: when the editing server has read the videos
-- it waits, and the timer sends the sentence to Google's model Gemini,
-- with what is said in the videos, as text, and a small copy of the
-- joined video without sound. The model writes lines for the list of
-- edits, from which the editing server makes the video; no model edits
-- anything. When the lines cannot be had, the edit fails: no video is
-- made without them. Nothing of what is said in a video is written
-- into this database, and nothing of the model's lines: the two
-- sentences that the model writes about its list are (joy_did,
-- joy_could_not). What Google charges counts toward the pod's total
-- limit (the block of the limits by cost).
--
-- anocut_plays is one row for each play that is under way: a member
-- watches or downloads the finished video, and this server sends it, a
-- range at a time, as it reads it from the editing server. The row is
-- the play's address: whoever names the row's 32 random bytes is sent
-- the video. The row is deleted when the wallet says that the play is
-- over (/end-anocut-play), and by the timer five minutes after the last
-- request of the play and thirty minutes after its start, whichever
-- comes first. It is UNLOGGED, as video_plays is: an address that lets
-- a request in reaches neither the other two database servers nor a
-- backup, and after a crash of PostgreSQL the table is empty, so that a
-- play that was under way ends there and the member's next tap starts
-- a new one. Never a table that has to survive a crash may be tied to
-- it. It holds no key: a finished video is not encrypted.
--
-- What the two tables do not have, and why: no index by a statement of
-- its own, no trigger and no updated_at. Each of those would make this
-- file lock the table against writers at every update. The indexes are
-- made with the tables, by the primary keys and by one UNIQUE:
-- anocut_edits (anopod_id) is a pod's edit, and (edit_id) holds that no
-- two pods have an edit of one id: the editing server knows an edit by
-- its id alone. The timer's own reads go through the whole of
-- both tables, which are small.
--
-- The locks. Every statement on these two tables names them alone, but
-- one: the timer's write of how an edit ended takes the edit's row and
-- then writes the pod's notification, in one transaction. A run of this
-- file never locks one of the two tables against a reader or a writer:
-- it makes each once and writes the comments, which lets writers
-- through. So no two of them wait for each other in a ring, and none
-- with a run of this file.
--
-- The check on notifications.kind is widened by two kinds: anocutReady
-- tells a pod that the video of its edit is made, and anocutFailed
-- that it could not be made. Both are written by the timer of anoCut.
-- They are also in the one drop-and-add above and in the CREATE TABLE.
--
-- The code of before this block reads neither of the two tables, so it
-- runs on a database that has the block. The code of this block reads
-- anocut_edits at every request of anoCut, so the block goes onto a
-- database before that code runs. Stand-alone: no foreign keys.
-- Idempotent: IF NOT EXISTS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS anocut_edits (
  anopod_id     BYTEA       PRIMARY KEY CHECK (octet_length(anopod_id) = 32),
  edit_id       BYTEA       NOT NULL CHECK (octet_length(edit_id) = 32),
  state         TEXT        NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading', 'working', 'ready', 'failed')),
  clicks        JSONB,
  sentence      TEXT        NOT NULL DEFAULT '' CHECK (char_length(sentence) <= 1000),
  joy_did       TEXT        CHECK (char_length(joy_did) <= 1000),
  joy_could_not TEXT        CHECK (char_length(joy_could_not) <= 1000),
  lines_sent    BOOLEAN     NOT NULL DEFAULT false,
  asked_since   TIMESTAMPTZ,
  made          JSONB,
  video_bytes   BIGINT      CHECK (video_bytes > 0),
  video_ms      INTEGER     CHECK (video_ms > 0),
  video_width   INTEGER     CHECK (video_width > 0),
  video_height  INTEGER     CHECK (video_height > 0),
  why           TEXT        CHECK (why IN ('failed', 'gone')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at    TIMESTAMPTZ,
  used_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT anocut_edits_edit_id_key UNIQUE (edit_id),
  CONSTRAINT anocut_edits_ready_check CHECK ((state = 'ready') = (made IS NOT NULL) AND num_nonnulls(made, video_bytes, video_ms, video_width, video_height) IN (0, 5)),
  CONSTRAINT anocut_edits_failed_check CHECK ((state = 'failed') = (why IS NOT NULL)),
  CONSTRAINT anocut_edits_joy_check CHECK (lines_sent OR (joy_did IS NULL AND joy_could_not IS NULL)),
  CONSTRAINT anocut_edits_asked_check CHECK (asked_since IS NULL OR state = 'working')
);

COMMENT ON TABLE  anocut_edits               IS 'The edits of anoCut, the wallet''s video editor, one row per pod that has one: up to five videos that a member has edited into one. Written by /start-anocut-video with the first video; /start-anocut-edit writes the clicks and the sentence and that the edit is being made; the timer of anoCut (src/anocut/anocut.timer.js) writes what Google''s model said of the sentence and how the edit ended. No video is here and none is written anywhere on this server: each part of a phone''s file is passed on to the editing server, which holds the videos and the finished video, not encrypted, and says at each request which videos an edit has. In the clear. /get-anocut-edit hands a pod its own row, and nobody else is handed anything of it. An edit with another id takes the row''s place, /delete-anocut-edit deletes it, and the timer deletes an edit that nothing has used for 24 hours and that is not being made, each with the edit''s files on the editing server. It has no index by a statement of its own, no trigger and no updated_at (the block''s head says why). Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocut_edits.anopod_id     IS 'The pod whose edit it is: the session that sent /start-anocut-video, never a value of the request. A pod has one edit at the most (the primary key).';
COMMENT ON COLUMN anocut_edits.edit_id       IS 'The edit''s id: 32 random bytes that the pod''s wallet makes before it sends the first video. The editing server knows the edit by it and by nothing else, so no two pods have an edit of one id (anocut_edits_edit_id_key). The reference of the two notifications of anoCut.';
COMMENT ON COLUMN anocut_edits.state         IS 'Where the edit stands. uploading: videos can be sent and taken out, and the edit can be started. working: it is started and the editing server makes the video; nothing of it can be changed. ready: the video is made, and the pod can play and download it. failed: the video could not be made, and why says why. An edit that is ready or failed is uploading again when a video of it is sent or taken out, and working again when it is started anew.';
COMMENT ON COLUMN anocut_edits.clicks        IS 'The member''s clicks of the last start, as JSON: { pauses, noise, captions, music, face }, whether the pauses in the speech are cut out, whether the background noise is removed, whether what is said is shown as captions, the ids of 0 to 3 music categories of the library, and the id of a face effect of the library or null. In the clear. Null before the first start.';
COMMENT ON COLUMN anocut_edits.sentence      IS 'The member''s sentence of the last start, 0 to 1000 characters, in the clear: what the member wants done beyond the clicks, in their own words. Empty for an edit of clicks alone. The timer sends it to Google''s model when the editing server has read the videos.';
COMMENT ON COLUMN anocut_edits.joy_did       IS 'What Google''s model wrote about its list of edits for the sentence: one short sentence that says what the list does, in the language of the sentence, in the clear. Null until the lines are sent, for an edit of clicks alone, and when the model wrote none.';
COMMENT ON COLUMN anocut_edits.joy_could_not IS 'What Google''s model wrote about the part of the sentence that could not be done, and about a wanted picture that the library has nothing like: a short text in the language of the sentence, in the clear. Null when everything could be done, and where joy_did is null for the first two reasons.';
COMMENT ON COLUMN anocut_edits.lines_sent    IS 'True once the lines of the list of edits are sent to the editing server for an edit with a sentence: the two columns before this one say then what the model said. False for an edit of clicks alone, and for one whose lines could not be had. The two are null while it is false (anocut_edits_joy_check).';
COMMENT ON COLUMN anocut_edits.asked_since   IS 'From when on Google is asked about this start of the edit, by the database''s clock: written when a timer first finds that the editing server waits for the lines. A request goes out on Google''s Flex tier until ANOCUT_FLEX_MINUTES have passed since this moment, and on the standard tier from then on. Null before, and again once the lines are sent or the edit has ended (anocut_edits_asked_check).';
COMMENT ON COLUMN anocut_edits.made          IS 'The editing server''s own facts about the finished video, as JSON: how long the videos were together and how long the finished video is, how many pauses were cut out and their seconds, the stretches that were cut because of the sentence, whether the noise was removed, whether a track was found and which of the asked music categories it lacks, how many face effects, stickers, overlays, texts, captions, looks, changes of speed and changes between videos it has, and each edit that was asked for and not made, with why. Numbers and fixed words, and no word of the member''s or of a video. Set for a ready edit and for no other (anocut_edits_ready_check).';
COMMENT ON COLUMN anocut_edits.video_bytes   IS 'How many bytes the finished video has, as the editing server names it: what a player is told as the video''s length. Set and null with made.';
COMMENT ON COLUMN anocut_edits.video_ms      IS 'How long the finished video is, in thousandths of a second. Set and null with made.';
COMMENT ON COLUMN anocut_edits.video_width   IS 'The width of the finished video''s picture in pixels. Set and null with made.';
COMMENT ON COLUMN anocut_edits.video_height  IS 'The height of the finished video''s picture in pixels. Set and null with made.';
COMMENT ON COLUMN anocut_edits.why           IS 'Why the pod has no video of the edit; set for a failed edit and for no other (anocut_edits_failed_check). failed: the editing server could not make it, or the lines of the edit''s sentence could not be had. gone: the editing server has the edit''s files no more, which the timer finds for an edit that is being made, and /get-anocut and /get-anocut-edit for one that was ready.';
COMMENT ON COLUMN anocut_edits.created_at    IS 'When the row was written: when the pod sent the start of the edit''s first video, by this server''s clock. Set by default, never changed.';
COMMENT ON COLUMN anocut_edits.started_at    IS 'When the edit was last started, by this server''s clock. Null before the first start.';
COMMENT ON COLUMN anocut_edits.used_at       IS 'When the edit was last used: a signed request of the pod about the edit other than a part of a video, written no more often than once a minute, and the moment at which the timer wrote that the video is made or could not be made. The timer deletes an edit 24 hours after it, unless the edit is being made.';
COMMENT ON COLUMN anocut_edits.due_at        IS 'From when on the timer takes the edit, while it is being made: the timer of the server that takes it sets the moment ahead in the same statement, so that the timers of the other two servers pass the row over, and far enough ahead for the work that it begins.';

CREATE UNLOGGED TABLE IF NOT EXISTS anocut_plays (
  play_id    BYTEA       PRIMARY KEY CHECK (octet_length(play_id) = 32),
  edit_id    BYTEA       NOT NULL CHECK (octet_length(edit_id) = 32),
  anopod_id  BYTEA       NOT NULL CHECK (octet_length(anopod_id) = 32),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  anocut_plays            IS 'The plays of anoCut that are under way, one row per play: a member watches or downloads the finished video of their edit, and this server sends it, a range at a time, as it reads it from the editing server. Written by /start-anocut-play, which ends the pod''s other plays of an edit first, so that a pod has one. GET /anocut-play reads the row at every request of the member''s player, which names the play in a header. Deleted by /end-anocut-play, by the timer of anoCut five minutes after the play''s last request and thirty minutes after its start, whichever comes first, and with the edit when it is deleted, started anew or uploading again. UNLOGGED: on the leading database server alone, in no backup, and empty after a crash (the block''s head says more). Handed to nobody. It has no index by a statement of its own, no trigger and no updated_at. Stand-alone; no foreign keys.';
COMMENT ON COLUMN anocut_plays.play_id    IS 'The play''s address: 32 random bytes that this server makes for the play and hands to the wallet that started it. A request that names them is sent the finished video, with no other check: the player that is built into a browser can send no signature.';
COMMENT ON COLUMN anocut_plays.edit_id    IS 'The edit whose finished video is played: anocut_edits.edit_id. A play is handed nothing once that edit is not ready any more.';
COMMENT ON COLUMN anocut_plays.anopod_id  IS 'The pod whose wallet started the play: the session that sent /start-anocut-play, whose edit it is. Only that pod ends the play with /end-anocut-play.';
COMMENT ON COLUMN anocut_plays.started_at IS 'When the play was started, by this server''s clock. A play ends thirty minutes after it at the latest.';
COMMENT ON COLUMN anocut_plays.used_at    IS 'When the play was last used, by this server''s clock: when it was started, or a request of the player since, written no more often than every 30 seconds. A play ends five minutes after it.';
