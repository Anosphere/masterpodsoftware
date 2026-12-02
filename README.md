# masterpodsoftware

The masterpod server for the anos system: an Express 5 server backed by
PostgreSQL, laid out like anossoftware so the two read alike. It keeps the
anoPods: a pod's public profile and selfie, its passkeys, its one live
session, the vouching that makes a pod trusted, the pod's encrypted key
material, the two security buckets, encrypted chat rooms, the marketplace
of listings, and, since 2026-10-26, the recovery cases of locked-out people:
their moderation, the keyholders' shares and the finish (`docs/schemas.md`
section 12), and the attestors' cases on assisted trades and disputed
escrows: the person's lookup id, the parties' encrypted evidence, the
sign-offs that are the validators' own follow-up objects (section 13), and,
since 2026-11-08, the break-glass cases: the moves a recovery's finish files
out of the accounts whose keys died with the lost passkey, into new accounts
of the same type, and the attestors' sign-offs on them (section 14).

Everything a pod keeps private reaches the server as ciphertext;
the server checks shapes, lengths, signatures and who may do what, and stores
bytes. The specification is `docs/schemas.md`; `docs/build-plan.md` is how it
was built.
Since 2026-11-28 one upload is not stored as it came when the image
scanner is on: a public room's picture, which is public, is first drawn
again and judged on two servers of their own, and the redrawn JPEG is
what is stored (`docs/schemas.md`, section 38).
Since 2026-11-30 a second kind of upload is not stored as it came
either: every picture of a post on a business site goes the same way
(`docs/schemas.md`, section 41).
Since 2026-11-29 it also keeps the business pods: an anoPod for a
business, made at the wallet's business address with a passkey that is
tied to that address's own name. No seed vouches for it: two moderators
approve it, on routes of their own beside those of the recovery cases
(`docs/schemas.md`, section 39).
Since 2026-11-29 it also keeps a business pod's license: a business pod
is active while its license is paid, one month costs 1 anos, and the
payment goes into the fund. This server answers a validator's question
before such a payment is taken, keeps the record of prices, and keeps
the date each business pod is paid until (`docs/schemas.md`, section
40).
Since 2026-11-30 it also keeps the business sites: a business pod that
has paid its license has a site, a page of its own that every anoPod
with a finished setup can read and follow. This server keeps the few
lines a business writes about itself, its posts with up to four
pictures each, who follows which site, and the reports that people
send about a business, which one moderator closes as upheld or
dismissed. A moderator can also take a single post down. The few
lines, the posts and a report's words reach this server in the clear
and are kept in the clear: the first two are public, and the third is
for the moderators (`docs/schemas.md`, section 41).
Since 2026-11-30 it also keeps the anoBox: where the posts of the sites
that a pod follows arrive. Every anoPod with a finished setup has one. A
post is still stored once, with its site, and a pod's anoBox is worked
out when it is asked for: the posts that a followed site wrote after the
pod began to follow it, the newest first. This server keeps a pod's
folders, which post the pod moved into which folder or deleted from its
anoBox, and one mark for each pod, how far it has seen its anoBox; from
that mark it counts the new posts, the number on the wallet's menu.
These three reach this server in the clear and are kept readable, not as
ciphertext: they are the pod's own, and no route hands them to anybody
else (`docs/schemas.md`, section 42).
Since 2026-12-01 it also keeps the personal sites: a personal anoPod can
make one site of its own, with one request, for nothing and with no
license, and cannot delete it. Every anoPod with a finished setup can
find it, and reads the person's name, username and picture, a few lines
that the owner wrote, and how many follow it. Its posts are for its
owner and its followers alone, and nobody follows it with one tap: a pod
asks, and the owner approves or rejects, as a chat room's creator
answers a request to join. The owner can take a follower out again. A
report and a moderator's take-down do not reach a personal site. A
post's text reaches this server as ciphertext, made by the owner's
wallet, and this server cannot read it. A post's pictures reach this
server in the clear: each goes the way of a business's picture, to the
redraw server and then to the AI server, and then this server itself
encrypts it to the site's key, a pair of X25519 and ML-KEM-1024 public
keys that the owner's wallet made, and stores only that, 1,628 bytes
more than the picture. So for these pictures the sentence above, that
everything a pod keeps private reaches the server as ciphertext, does
not hold, and here the server does more than store bytes: it encrypts.
It holds no secret half of a site's key and cannot open what it stored.
In the clear for a personal site: who has one, its few lines, who
follows it since when and who asked, when each post was written, and how
many pictures it has, with their sizes (`docs/schemas.md`, section 43).
Since 2026-12-01 it also keeps the likes and the comments under the
posts of the sites, a business's and a personal site's alike. Whoever is
handed a post can like it, once, and take the like back, and can write a
comment under it: every anoPod with a finished setup for a post of a
business's site, and the owner and the followers for a post of a
personal site. A comment is a text of 1 to 1,000 characters, or a
sticker, which is its code as the whole text. Its writer can delete it.
The site's own pod can delete every comment on its site, and it alone
replies to a comment. A moderator can also take a single comment down on
a business's site, with the replies under it, and nobody is notified.
This server keeps who likes which post, and who wrote a comment under
which post and when, in the clear, for a personal site too; no route
hands out who likes a post, only how many do. The text of a comment on a
business's site is kept in the clear, as the post's is, also after the
comment was deleted or taken down: its row stays, marked. The text of a
comment on a personal site reaches this server as ciphertext, made by
the wallet of whoever writes it, which can be a follower's, and this
server cannot read it; such a comment's row is deleted when the comment
goes away. A site's own pod is told once that a post has new comments,
and a comment's writer once that the site replied (`docs/schemas.md`,
section 44).
Since 2026-12-01 it also keeps the payments on the business sites. A pod
pays a business on the business's site, with anos: a plain transfer from
one of the payer's spending accounts to the account that the business
picked, which the payer's wallet builds and the validators write. This
server never moves anos. It keeps the account that each business picked,
the pay buttons that a business makes, each a few words and an amount,
and one row for each payment, written before the transfer is sent: who
pays which business, what for, how many and how much. The business is
handed a payment from that moment, as processing. The payment is
complete when three validators, picked by chance at each ask, all say
that the transfer is written, and that it was written after the payment
began. This server asks them when the payer's wallet says that it has
paid, and by a timer of its own once a minute, so that a payment is
recorded whoever closes which page. The business is told once that it
received a payment. A payment that is not paid leaves the business's
list after ten minutes, is asked about once an hour for seven more days,
and is deleted after them, once three validators answer that no such
transfer is written. All of it is kept in the clear: for these payments
this server knows who paid which business, how much, when and what for
(`docs/schemas.md`, section 45).

## Requirements

- Node.js 24.7.0 or newer (ML-DSA-87 is built in; since section 43 this server also uses ML-KEM-1024 through `crypto.encapsulate`, which Node has from 24.7.0 on)
- PostgreSQL 17 or newer, running locally

## Getting started

```bash
npm install
cp .env.example .env     # fill it in
npm run db:setup         # role, database, schema
npm start
```

Then open <http://localhost:3100>. The web app that drives it is
`~/Desktop/Z/test/masterpod-test-web-app` (`ng serve` on 4200).

## Scripts

| Command                   | Description                                                                 |
| ------------------------- | --------------------------------------------------------------------------- |
| `npm start`               | Run the server (loads `.env`)                                               |
| `npm run dev`             | Same, restarting on file changes                                            |
| `npm run db:setup`        | Create the role, the database and its schema (idempotent). Pass an env file to use another one. Adds new tables to a live database without a reset; since section 40 the schema file also adds one column to `business_pods` there, and writes one row, the first price of the business license, into `license_prices` while that table is empty; since section 41 it also adds a second column to `business_pods` there, `ano_check_from`, and makes a third sequence, `site_post_seq`. Since section 42 it also gives `site_follows` a fourth column there, `from_seq`, fills it once in the rows that are there, and makes the trigger that sets it at an insert, `site_follows_set_from_seq`; and it gives `site_posts` one more index, `site_posts_newest_idx`, and makes two functions for the anoBox's two reads, `anobox_count_new` and `anobox_newest`. No fourth sequence. Since section 43 it also gives `site_follows` a fifth column there, `site_key`, which stays null in the rows that are there. No fourth sequence, and no new index, function or trigger on a table of before. Since section 44 it also makes a fourth sequence there, `site_comment_seq`, the counter of the comments, beside its three new tables; still no new column, index, function or trigger on a table of before. |
| `npm run db:reset`        | Drop the database and run setup again. Local data is lost; use after a change to an existing table. |
| `npm run make-super-seed -- <id>` | Genesis: make the pod with this hex id a super seed (see below).    |
| `npm run appoint -- <id> <role>` | Appoint the pod with this hex id for a role: `moderator`, `attestor`, `validator` or `masterPod` (`docs/schemas.md` section 16; the last two only let the pod stake for that purpose, 16.7). |
| `npm run revoke -- <id>` | End the pod's appointment; the row stays on record.                   |
| `npm run small-selfies -- look` | The one-time job that makes the stored selfies small (`docs/schemas.md` section 24): `look` reads and draws every selfie and writes nothing; with `write` in its place it does the same and then writes. Its own packages are in `scripts/small-selfies/`. |
| `npm run stickers -- look <folder>` | Puts the stickers of the wallet's chat into the database (`docs/schemas.md` section 28), from a folder with `all-sets.ts`, one `.ts` file for each set and one folder of pictures for each set: `look` says what it would write, names every fault and writes nothing; with `write` in its place it does the same and then writes, all of it or nothing. Since section 44 the stickers are no longer the chat's alone: a comment under a post of a site can be a sticker too. The script and the three sticker tables are not changed. |
| `npm run joy-files -- look <folder>` | Puts Joy's files into the database (`docs/schemas.md` section 35): the two texts that Joy reads with her tool `read_file`, from a folder with `wallet.md` and `anosphere.md`, the folder `joy` of the wallet's repository. `look` says for each file whether it is new, changed or the same as the stored one, with its bytes, names every fault and writes nothing; with `write` in its place it does the same and then writes, all of it or nothing. Joy's next answer comes from the new text, with no restart. |
| `npm run license-price` | The record of prices of the business license (`docs/schemas.md` section 40): what one month costs, in anos, from which day on. With no word it prints the record, one line for each price, the one in force marked. `npm run license-price -- <first day> <anos for one month>`, such as `-- 2027-03-01 2`, writes one price and prints the record: the price holds from 00:00 UTC of that day, which must be at least 15 minutes ahead, and the same first day again replaces the price. `npm run license-price -- <first day> remove` takes a price out again while its first day is still ahead. A price whose first day has come is neither changed nor taken out. No route writes the record. |
| `npm run make-alert-push-key -- <file>` | Makes this server's key for the phones' delivery services (`docs/schemas.md` section 25): writes ONE line, `ALERT_PUSH_PRIVATE_KEY=...`, to `<file>`, which only its owner can read and which is never overwritten, and prints the public half. The line goes to the end of `.env`. |

## Who may call what

Every route is a `POST` with a JSON body, except two: `GET
/sticker-picture/<set>/<number>` (2026-11-23) and `GET
/site-post-picture/<post id>/<number>` (2026-11-30), which each answer
a picture.
Since 2026-12-01 (section 43) the second answers a picture of a personal
site's post as it is stored, encrypted to the site's key, under the type
`application/octet-stream`: bytes that only a wallet with the site's
secret turns into a picture.
Four pod levels and three more:

| Level    | Meaning                                                                                  |
| -------- | ---------------------------------------------------------------------------------------- |
| none     | Plain JSON body, no signature: `/challenge`, `/check-username`, `/get-anopod-session-keys`, `/get-anos-account`, `/check-signing-passkey`, `/get-anopod-id` (section 39), the validators' `/check-fund-payment` (section 40), the keyholders' `/receive-recovery-share/:caseId`, the validators' `/report-waiting-transfers`, whose message is signed by a validator's own key, `GET /sticker-picture/<set>/<number>`, which has no body, `GET /site-post-picture/<post id>/<number>` (section 41), which has none either; `/create-anopod`, `/unlock`, `/open-recovery-case` and `/unlock-recovery-pod` are signed by the ephemeral keys inside them, `/recover-with-backup-code` by the backup code keys inside it. |

| session  | Signed by the pod's current ephemeral keys (the envelope below). Vouched or not.          |
| vouched  | session, and `anopods.vouched` is true.                                                  |
| setup    | vouched, and setup is complete (the pod has chat keys): every chat and marketplace route, the four anos account routes, the six wallet memory routes, `/rotate-backup-code` and `/store-break-glass-blob` after a recovery, the person's four attestation routes `/list-my-cases`, `/get-my-case`, `/share-lookup-id`, `/add-dispute-evidence`, the person's two break-glass routes `/file-break-glass-moves`, `/list-my-break-glass-moves`, the two passkey routes `/add-passkey`, `/list-passkeys`, the eight routes of a pod's security alerts, `/list-alert-settings` to `/keep-alert-phone`, `/list-stickers`, Joy's three routes `/ask-joy`, `/get-joy-memory`, `/set-joy-memory`, and, for a business pod alone, `/check-business-license` (section 40); and ten routes of the business sites (section 41): `/list-sites`, `/get-site`, `/list-site-posts`, `/follow-site`, `/unfollow-site` and `/report-business` for every pod at this level, and `/set-site-about`, `/create-site-post`, `/edit-site-post` and `/delete-site-post` for a site's own business pod. And the eight routes of the anoBox (section 42), for every pod at this level: `/list-anobox`, `/mark-anobox-seen`, `/move-anobox-post`, `/delete-anobox-post`, `/list-anobox-folders`, `/create-anobox-folder`, `/rename-anobox-folder` and `/delete-anobox-folder`. Since section 43 the last four of those ten answer a personal anoPod too, for its own personal site, `/list-site-posts` hands a personal site's posts to its owner and its followers alone, and `/follow-site` refuses a personal site. And the seven routes of the personal sites (section 43): `/create-personal-site` for a personal anoPod, `/request-site-follow` for every pod at this level, and `/list-site-follow-requests`, `/approve-site-follow`, `/reject-site-follow`, `/list-site-followers` and `/remove-site-follower` for a personal site's owner. And five routes of the likes and the comments (section 44), for whoever is handed the post, which is every pod at this level for a post of a business's site and the owner and the followers for a post of a personal site: `/like-site-post`, `/unlike-site-post`, `/list-site-comments`, `/create-site-comment` and `/delete-site-comment`. And the seven routes of paying on a business site (section 45): `/start-site-payment` and `/confirm-site-payment` for every pod at this level, as the payer, and `/set-site-pay-account`, `/create-site-pay-button`, `/edit-site-pay-button`, `/delete-site-pay-button` and `/list-site-payments` for a business pod. |
| recovery | Signed by a recovery pod's current ephemeral keys: the same envelope with `caseId` in place of `anopodId` (`src/auth/require-recovery-session.js`); `/get-recovery-pod`, `/complete-recovery-case`. |

| moderator | session, and the pod holds a live appointment for the role (`appointments`, `docs/schemas.md` section 16, written by `npm run appoint`; `src/auth/require-moderator.js`; the stake is the keyholders' check); the thirteen moderator routes: the six moderation routes of the recovery (section 12), the three of a business pod's approval (section 39), where no stake is asked, and the three of the business sites (section 41), `/list-business-reports`, `/close-business-report` and `/take-down-site-post`, where none is asked either. And, since section 44, the take-down of a comment under a post of a business's site, `/take-down-site-comment`, where no stake is asked either. |
| attestor | session, and the pod holds a live appointment for the role (`appointments`, section 16; `src/auth/require-attestor.js`, the moderator rule with the other role; the stake is the validators' and the keyholders' check); the fourteen attestor routes of section 13 and the seven break-glass routes of section 14. |

Failing a level: `401` for anything wrong with the signature or the session,
`403 anopod not vouched`, `403 setup not complete`, `403 not a moderator`, `403 not an attestor`. Other errors are
`{ error: '<reason>' }` with `400` for a bad shape or value, `403` for a
caller who may not do this, `404` for a thing that does not exist, `409` for
a conflict with what is already there, `410` for a thing that can no longer
be used (a code that ran out), `429` for too many in a given time, and `503`
for a part of the server that is not set up or cannot reach what it needs.
Since section 38 also `422`, for a picture that the image scanner stopped
(`picture stopped: <rule>`).

### The request envelope

A pod has one live session: the ephemeral P-256 and ML-DSA-87 key pair on its
`anopods` row, registered by `/create-anopod` or `/unlock` and replaced by the
next unlock. A session request is

```json
{
  "payload": {
    "anopodId":  "<hex 32 bytes>",
    "path":      "/send-vouch-request",
    "timestamp": "2026-10-24T18:00:00.000Z",
    "nonce":     "<hex 16 to 32 bytes>",
    "body":      { "anopodIdTo": "<hex>" }
  },
  "signatures": { "ecdsa": "<hex 64>", "mldsa": "<hex 4627>" }
}
```

Both signatures are over the RFC 8785 canonical bytes of `payload`
(`canonicalize` on both ends). `src/auth/require-session.js` checks, in
order: the shape, the pod exists, the session has not expired
(`EPHEMERAL_KEY_HOURS`), `path` is this route, `timestamp` is within
`TIMESTAMP_WINDOW_SECONDS` of the server clock, both signatures verify, and
`nonce` is new (`401 replay` otherwise). `body` is the route's own object, an
empty object where a route has none. Who is asking always comes from the
verified signature, never from the body.

Ids are 32 random bytes, hex on the wire, `BYTEA` in the database. Byte
strings are hex (base64 accepted) except images and the WebAuthn JSON, which
are base64 / base64url as the browser produces them.

## Endpoints

| Route                           | Level   | Does                                                                                     |
| ------------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `/challenge`                    | none    | Issues a single-use WebAuthn challenge for `create`, `unlock`, `openCase`, `unlockCase`, `recover` or `addPasskey`; `create` also mints the new pod's id; `openCase` takes the anoPod id the keyholders named for the lookup id and answers its username (2026-11-08); `addPasskey` (2026-11-18) takes the pod's id, and its challenge lives `ADD_PASSKEY_CHALLENGE_SECONDS`; since 2026-11-18 `openCase` may also take the lookup id, is refused `409 case already open` when a case is open for it, and answers the credential ids of the pod's passkeys (section 20) |
| `/create-anopod`                | none    | Creates a pod: profile, selfie, passkey registration (PRF required), first session; since section 39 a payload with `business` (`kind`, `name`, `country`, `registrationNumber`) and no first and last name makes a business pod: the business's name is stored as the first name with an empty last name, the passkey is checked under `BUSINESS_RP_ID`, and the same transaction writes the pod's row in `business_pods` |
| `/unlock`                       | none    | Opens a session: passkey assertion, by the main passkey or an added one, new ephemeral keys; answers the blobs to unwrap, `identityBlob` included; `wrappedKeyBlobKey` for an added one; since section 39 the passkey is checked under the name of the pod's kind, `RP_ID` for a personal anoPod and `BUSINESS_RP_ID` for a business pod |
| `/check-username`               | none    | Lowercases the username, checks the rule, says whether it is free                        |
| `/check-anopod-status`          | session | The caller's vouched, vouchCount, setupComplete, isSeed, isSuperSeed, role (`moderator`, `attestor` or null, section 16), and its rows in each bucket (bucketOneImages, bucketTwoImages, bucketTwoInfos); since section 39 also `business`: null for a personal anoPod, and for a business pod its facts, the personal anoPod that its request names, how many of the two moderators have approved, the last decline, and, from the second approval on, `pending` for three months and `checked` after them; since section 40 a business pod's `business` also has `paidUntil` and `active`: until when its license is paid, as its row has it, and whether that moment is still ahead; since section 41 the three months start again at the moment a moderator upholds a report about the business, so a pod that read `checked` can read `pending` again; since section 42 also `anoBoxNew`, a whole number from 0 to 100: how many posts of the caller's anoBox have a running number above the caller's mark, which is how many arrived since the caller last opened its anoBox, counted to 100 at the most, and 0 for a pod that has not finished its setup |
| `/get-anopod-profile`           | session | A pod's public profile with its selfie                                                   |
| `/get-anopod-session-keys`      | none    | A pod's current session public keys and their expiry, for the keyholders' pod check      |
| `/get-anopod-id`                | none    | The id of the anoPod with a username, with no log-in (section 39): the wallet's page for a lost passkey asks it at the business address, because a business pod's public ledger id holds the id of the person's own personal anoPod |
| `/search-usernames`             | session | Any pod by exact username, with selfie and seed flags; finds a seed to ask and a pod to invite |
| `/send-vouch-request`           | session | Asks a seed to vouch for the caller; since section 39 a business pod is refused, `403 not for a business pod` |
| `/list-notifications`           | session | The caller's notifications, newest first (`unreadOnly`, `limit`); since section 34 also only the rows above a number (`since`), below one (`before`) or of some kinds (`kinds`), each row with its `seq`, and `seq`, `count` and `unread` in every answer |
| `/mark-notifications-read`      | session | Marks notifications read: the ones named by their ids, or, since section 34, every unread one up to a number (`upTo`) |
| `/list-vouch-requests`          | vouched | The open requests addressed to the caller (a seed), oldest first, each with the requester's profile (no selfie since 2026-11-08; the wallet reads it through `/get-anopod-profile`) |
| `/approve-vouch-request`        | vouched | Records the vouch; flips `vouched` on a super seed's approval or the second vouch; a super seed's approval also makes a seed; since section 39 a request that a business pod has is refused, `403 not for a business pod`, and `/approve-business-pod` flips `vouched` too, for a business pod |
| `/decline-vouch-request`        | vouched | Drops the request and notifies the requester                                             |
| `/request-business-vouch`       | session | A business pod asks the moderators (section 39): the request names the personal anoPod of the person behind the business, which must have finished its setup, and is kept on the pod's row of `business_pods`; `409` while a request is open or once the pod is vouched; nobody is notified |
| `/list-business-vouch-requests` | moderator | The open requests of business pods, the oldest first: each with the business's facts, the moment of the request, the personal anoPod it names, the first approval if there is one and the last decline if there was one; no picture |
| `/approve-business-pod`         | moderator | A moderator approves the request that the pod's id and the request's moment name: the first approval notifies the pod; the second, by another moderator, sets the pod's `vouched` and notifies it, and from then the pod is "pending anoCheck" and three months later "anoChecked" (since section 41, unless a moderator upholds a report about the business, which starts the three months again); `409 request changed` when the pod has asked again since, `403 your own business` for a request that names the caller's own anoPod; one signed session request, no stake asked |
| `/decline-business-pod`         | moderator | A moderator declines the request, named the same way: the request and its first approval are taken off the row, the decline is kept, the pod is notified and can ask again |
| `/check-business-license`       | setup   | A business pod's license, for the wallet's License page (section 40); `403 not a business pod` for a personal anoPod. This server asks a validator what each spending account of the pod paid into the fund, counts what the license payments among them bought, and writes the date the pod is paid until on its row, where it only moves on; since section 41 a pod has its site from the first such date on. It answers `checked` (false when none of the three validators that are asked answered in time: the rest then comes from the row as it was), `active`, `paidUntil`, `price` and `nextPrice`, `offers` (what can be paid now: 1 month, 2 months and so on, as many as fit, each with its amount and the date the pod would then be paid until), `canAddFrom`, and the newest 50 license `payments`, each with the months it bought |
| `/check-fund-payment`           | none    | For the validators (section 40): the question a validator asks before it takes a payment to the fund, `{ payload }`, the payment as its sender signed it. The answer is a `200` either way: `{ ok: true }`, or `{ ok: false, reason }` with a reason of 1 to 60 letters, digits and spaces, which the validator hands the wallet word for word; a body that is no `{ payload }` with an object in it is `400 bad request shape`, which a validator reads as no answer. One purpose is known, `businessLicense`: yes when the paying account is an approved business pod's, the amount is the price of the payment's own day times a whole number of months from 1 to 12, and the pod would not be paid more than 12 months ahead. Unsigned, like `/get-anos-account`; no validator is asked and nothing is written |
| `/list-sites`                   | setup   | The sites of the business pods (section 41): a business pod has a site from its first paid license on, and nothing makes one. The most followed first, then the newest pod, 50 unless `limit` says another number up to 200, from `offset` on; `search` keeps the sites whose business name or username holds the word, capital and small letters alike; with `followed: true` the sites the caller follows, the one followed last first. Each site with the business pod's id and username, the business's name, kind and country, the moment of its approval, `anoCheck` (`pending` or `checked`) and, while it is pending, the moment from which it is checked (`anoCheckedAt`), `active`, how many follow it and whether the caller does; a site in a list comes without its few lines; since section 43 with `personal: true` the personal sites in the place of the business sites, each of which its owner made by `/create-personal-site`: the most followed first, then the newest site, and `search` goes by the person's name and username; each with the personal anoPod's id and username, the person's name, `kind: "personal"`, when the site was made, how many follow it, whether the caller does (`following`) and whether the caller has asked and has no answer yet (`requested`). With `followed: true` the answer holds three lists, `sites`, `personal` and `requested`. And every answer says `ownPersonalSite`, whether the caller is a personal anoPod that has made its site |
| `/get-site`                     | setup   | One site, by the business pod's id, with the few lines the business wrote about itself (`about`); `404 site not found` for a pod that is no business pod or has never paid a license. A site does not hand out the registration number or the person behind the business; since section 43 the id can be that of a personal anoPod that has made its site: the answer is then the personal site as a list has it, with `about`, the few lines the person wrote, and `siteKey`, the caller's wrapped copy of the site's secret for the owner and for a follower, null for everybody else. `404 site not found` is then also a personal anoPod that has made no site; since section 45 a business's site also has `payTo`, the anos account that the business picked to be paid into, and `payButtons`, its pay buttons, each with its id, its words and its amount; `payTo` is null and `payButtons` is empty while nobody can pay on the site, because the business has picked no account or its license is not paid, and a personal site has neither |
| `/list-site-posts`              | setup   | A site's posts, the newest first, 20 unless `limit` says another number up to 50, and with `before` the ones older than a post's running number: each with its text, its pictures by number, width and height, when it was written and when its text was last changed. A post that its owner deleted is in nobody's list; one that a moderator took down is in its owner's list alone, marked `takenDown` and without pictures; since section 43 a personal site's posts are handed to its owner and its followers alone, `403 not a follower` for everybody else; a follower is handed the earlier posts too; each comes with an empty text and `sealed`, its text as ciphertext; since section 44 each post also comes with `likes`, how many pods like it, `comments`, how many comments stand under it, replies among them, and `liked`, whether the caller likes it |
| `/follow-site`                  | setup   | The caller follows a site from now on; nobody is asked and nobody is told. A second follow gets the same answer; `400 your own site` for a business pod's own; since section 42 the site's posts that are written after the follow arrive in the caller's anoBox: the follow's row gets `from_seq`, the running number of the site's newest standing post at that moment, from a trigger, and the route's code is as it was; since section 43 a personal site is not followed this way: `403 follow by request`, and `/request-site-follow` asks its owner, so the route's code is no longer as it was; `400 your own site` also answers a personal anoPod that names its own personal site |
| `/unfollow-site`                | setup   | The caller no longer follows the site; one who did not gets the same answer; since section 42 the site's posts are gone from the caller's anoBox with the follow's row, the ones that the caller moved into a folder stay in their folders, and a follow anew does not bring the others back; the route's code is as it was; since section 43 the route's first step finds a personal site too, so the same route ends the follow of a personal site, and the caller's wrapped copy of the site's secret is deleted with the row: from then on the caller is handed none of that site's posts, and a post of it that stays in a folder is handed out locked; since section 44 a pod that unfollowed a personal site leaves its likes and its comments behind and can no longer delete them: it still knows the ids of the posts that it was handed, and each of the five routes of the likes and the comments at this level answers it `403 not a follower`. The site's owner can delete the comments |
| `/report-business`              | setup   | A report about a business, from its site: the business pod's id and what is wrong, in the caller's own words, 1 to 2,000 characters. It goes to the moderators and nobody is notified; `409 report already open` while the caller has an open report about that business, `400 your own business` for a business pod that names itself |
| `/set-site-about`               | setup   | A site's own business pod sets the few lines about itself, 0 to 1,000 characters; `403 not a business pod` for a personal anoPod, `403 license not paid` while the pod's license is not paid; since section 43 a personal anoPod that has made its site sets the few lines of that site by the same route, with no license asked, and one that has made none is answered `403 no personal site` in the place of `403 not a business pod` |
| `/create-site-post`             | setup   | A site's own business pod writes a post: a text of 0 to 5,000 characters and 0 to 4 pictures, each at most 720 pixels wide and high and 600,000 bytes; a post has a text or a picture. With the image scanner on (section 38) the pictures are drawn again and judged, one after the other, and the redrawn JPEGs are what is stored: `422 picture <n> stopped: <rule>` for a picture that is stopped, `503 picture check unavailable` when the check gives no answer or the pictures are not through in time, and nothing is stored in either case. `403 license not paid` while the license is not paid, `429 too many posts today` at 100 posts of a site in 24 hours; since section 43 a personal anoPod writes a post on its own personal site by the same route, with `sealed`, the text's ciphertext from its wallet, 28 to 20,028 bytes as base64, in the place of the text, and with no license asked. Its pictures come in the clear, each at most 598,372 bytes, pass the same checks and the same scanner, and are then encrypted by this server to the site's key: the encrypted picture is what is stored. `403 no personal site`, `400 invalid sealed` |
| `/edit-site-post`               | setup   | A new text for a post of the caller's own site; the pictures stay. Only while the license is paid, and only a post that stands; since section 43 a personal anoPod changes a post of its own personal site by the same route, with `sealed` in the place of the text and with no license asked |
| `/delete-site-post`             | setup   | The owner deletes a post of its own site, also while its license is not paid: the row stays, marked, its pictures' rows are deleted, and no route hands the post out again; since section 43 a personal anoPod deletes a post of its own personal site the same way, and the ciphertext of the post's text is deleted with the pictures; since section 44 the delete of a personal site's post deletes the comments under it too, and the post's number of comments ends at zero. Its likes stay in their table, and so do the likes and the comments under a business's post that is deleted: no route reaches them |
| `/list-business-reports`        | moderator | The open reports about businesses, the 50 oldest, and `open`, how many there are in all: each with its words, the pod that sent it, the business with its facts, the person behind it and how many reports about it were upheld and dismissed before, and `own`, true when the caller or a business pod of the caller's sent it. A report about a business that the caller is the person behind is not handed to that caller |
| `/close-business-report`        | moderator | One moderator closes a report, as `upheld` or `dismissed`, and its sender is notified. An upheld report starts the business's three months as "pending anoCheck" again from that moment, and the business is notified; a dismissed one tells the business nothing. `403 your own report` for a report that the caller or a business pod of the caller's sent, `403 your own business` for one about the caller's own business |
| `/take-down-site-post`          | moderator | A moderator takes a single post down: no route hands it or its pictures out again, but for the owner's own list, which shows it marked; the business is notified. No route closes a whole site; since section 43 a post of a personal site is out of a moderator's reach: the route answers `404 post not found` for it, and `/report-business` answers `404 site not found` for a personal site |
| `GET /site-post-picture/:postId/:number` | none | One picture of a post that stands, the bytes with the type they are stored under and `X-Content-Type-Options: nosniff`; `404 no picture` otherwise. No login and nothing signed, as a sticker's picture: whoever holds the address can open the picture; since section 43 a picture of a personal site's post is handed out as it is stored, encrypted to the site's key, as `application/octet-stream`: whoever holds the address is handed those bytes, and only a wallet that holds the site's secret opens the picture |
| `/list-anobox`                  | setup   | The posts of the caller's anoBox (section 42): what the sites that the caller follows wrote after the caller began to follow each, the newest first over all of them, 20 unless `limit` says another number up to 50, and with `before` the ones older than a post's running number; with `folderId` the posts that the caller moved into that folder. Each post as its site's list has it, without `takenDown`, with the `site` it is on (the business pod's id and username, the business's name, `anoCheck`, and whether the caller follows it) and `canGoBack`; and `seenSeq`, the caller's mark. A post that its owner deleted or a moderator took down is in no anoBox and no folder; `404 folder not found` for a folder that is not the caller's; since section 43 the posts of the personal sites that the caller follows arrive too, from the owner's approval on: such a post's `site` has `kind: "personal"` and the person's name, and the post has `sealed` in the place of a text. The answer also has `siteKeys`, the caller's wrapped copy of the secret of each personal site among the posts, once for a site. A post in a folder whose personal site the caller no longer follows comes with `locked: true`, without `sealed` and without pictures; since section 44 each post of the anoBox and of a folder has `likes`, `comments` and `liked` too, and a post that comes `locked` has none of the three |
| `/mark-anobox-seen`             | setup   | Raises the caller's mark to `upTo`, the running number of the newest post that the caller's page shows: a mark is never lowered and never set above the highest number that a post has. Answers the mark, and `anoBoxNew`, the number of new posts above it |
| `/move-anobox-post`             | setup   | Moves a post that the caller holds, in the anoBox or in a folder, into a folder of the caller's, or with `folderId: null` back to the anoBox; `404 post not found` for a post that the caller does not hold, `409 post cannot go back` for a post in a folder whose site the caller no longer follows, or follows anew since after the post. A post that goes from the anoBox into a folder raises the caller's mark to its number first |
| `/delete-anobox-post`           | setup   | Deletes a post that the caller holds from the caller's anoBox, or from a folder: it is in no list of the caller's again, and nothing brings it back. The post stays on its site and in every other follower's anoBox, and nobody is told. A post that is deleted from the anoBox itself raises the caller's mark to its number first |
| `/list-anobox-folders`          | setup   | The caller's folders, in the order of their names, each with `posts`, how many posts it holds that stand on their sites, and `cannotGoBack`, how many of those cannot go back to the anoBox and would be gone with the folder |
| `/create-anobox-folder`         | setup   | A folder of the caller's, by its name: 1 to 40 characters once the blanks at its ends are taken off, with no control character and no line or paragraph separator, and not of blanks and format characters alone; `409 folder name taken` for a name that the caller has already, capital and small letters alike, `403 folder limit reached` at 50 folders |
| `/rename-anobox-folder`         | setup   | A new name for a folder of the caller's, as for a new folder |
| `/delete-anobox-folder`         | setup   | Deletes a folder of the caller's: each post in it is back in the caller's anoBox, and a post that cannot go back is in no list of the caller's any more |
| `/create-personal-site`         | setup   | A personal anoPod makes its site (section 43), once and for good: no route deletes one. The body holds the public halves of the site's key, `publicKey: { x25519, mlkem }`, 32 and 1,568 bytes, and `siteKey`, the site's secret wrapped to the caller's own chat key, exactly 1,725 bytes. This server tries one encryption of nothing to the two halves; `403 not a personal anopod` for a business pod, `400 invalid publicKey`, `400 invalid siteKey`, `409 site already made` |
| `/request-site-follow`          | setup   | The caller asks to follow a personal site, by its pod's id. The request carries no key, and the owner is notified. `404 site not found`, `400 your own site`, `409 already following`, `409 request already open`: one pod has one open request for one site at a time |
| `/list-site-follow-requests`    | setup   | The open requests to follow the caller's own personal site, the oldest first, at most 100, each with who asks (id, username, first and last name, and `business`, true for a business pod), and `open`, how many there are in all; a pod with no site is answered with none |
| `/approve-site-follow`          | setup   | The owner of a personal site approves a request, by its id, with `siteKey`: the site's secret wrapped to the chat key of the pod that asked, exactly 1,725 bytes. In one transaction the pod is notified, the follow is written with that copy, and the request is deleted. From then on the pod is handed the site's posts, the earlier ones too, and its anoBox gets what the site posts from then on. `404 request not found` for a request that is gone or is another site's |
| `/reject-site-follow`           | setup   | The owner of a personal site rejects a request: the pod that asked is notified and the request is deleted. It can ask again |
| `/list-site-followers`          | setup   | The pods that follow the caller's own personal site, the one approved last first, 50 unless `limit` says another number up to 200, from `offset` on, each with its id, username, first and last name, `business` and `since`; `403 no personal site`. Only a personal site's owner is handed its followers; since section 44 a follower who writes a comment under a post of the site is named to the other followers by that comment |
| `/remove-site-follower`         | setup   | The owner of a personal site takes a follower out: the follow's row is deleted, and the pod's wrapped copy of the site's secret with it. Nobody is notified, and the pod can ask again. The site's key stays as it is: this server hands that pod no post of the site any more. `404 not a follower`; since section 44 the pod leaves its likes and its comments behind and can no longer delete them, `403 not a follower` from each of the five routes of the likes and the comments at this level. The owner can delete the comments |
| `/like-site-post`               | setup   | The caller likes a post of a site (section 44), once: every pod at this level for a post of a business's site, the owner and the followers for a post of a personal site; `403 not a follower` for everybody else there, `404 post not found` for a post that does not stand. A second like gets the same answer. Answers `liked` and `likes`, how many like the post. Nobody is notified, and no route hands out who likes a post |
| `/unlike-site-post`             | setup   | The caller takes its like back; one who did not like the post gets the same answer |
| `/list-site-comments`           | setup   | The comments under a post, for whoever is handed the post: the newest comments that answer none first, 20 unless `limit` says another number up to 50, and with `before` the ones older than a comment's running number, each followed by all the replies under it, the oldest first; and `total`, how many comments stand under the post, replies among them. Each comment with its id, its running number, the comment that it answers or null, its text (`body`, or on a personal site `sealed`, the ciphertext), when it was written, and who wrote it (id, username, first and last name, and `business`). A removed comment is in no list |
| `/create-site-comment`          | setup   | A comment under a post, by whoever is handed the post: a text of 1 to 1,000 characters, or a sticker, which is its code as the whole text; on a personal site `sealed`, the text's ciphertext from the writer's wallet, 29 to 4,028 bytes as base64, in the place of the text. With `replyTo` it is a reply, which only the site's own pod writes, to a comment of the same post that answers none: `403 not your site`, `404 comment not found`. `400 empty comment` for a text in which a reader would see nothing, `403 license not paid` for a business pod on its own site while its license is not paid, `429 too many comments today` at 200 comments of one pod in 24 hours, over all sites. The site's own pod is notified of somebody else's comment, once for a post while that notification is unread, and a comment's writer of a reply, once for a site |
| `/delete-site-comment`          | setup   | A comment's writer deletes it, or the site's own pod deletes any comment on its site, also while its license is not paid; the replies under it go with it, and nobody is notified. On a business's site the rows stay, marked, and no route hands them out again; on a personal site they are deleted. `403 not your comment`; `403 not a follower` for a writer who no longer follows the personal site |
| `/take-down-site-comment`       | moderator | A moderator takes a single comment down on a business's site, with the replies under it: the rows stay, marked with the moderator's pod, and no route hands them out again. Nobody is notified. `404 comment not found` for a comment on a personal site, which is out of a moderator's reach |
| `/set-site-pay-account`         | setup   | A business pod picks the anos account that it is paid into on its site (section 45), one of its own, of any type, or takes the pick away with `null`; until it has picked, nobody can pay on its site. Also while its license is not paid. `403 not a business pod`; `404 account not found` for an account that is not the caller's |
| `/create-site-pay-button`       | setup   | A business pod whose license is paid makes a pay button: what a payment by it is for, 1 to 100 characters, and what one of it costs. A business has 20 at the most, `403 pay button limit reached`; `403 license not paid`; `400 invalid amount` also for an amount of which 99 no longer fit one transfer. Answers the new button's id and the business's buttons as they then stand |
| `/edit-site-pay-button`         | setup   | New words and a new amount for one of the caller's pay buttons, while its license is paid; `404 pay button not found`. A payment that was made by the button before keeps the words and the amount it was made with |
| `/delete-site-pay-button`       | setup   | A business pod deletes one of its pay buttons, also while its license is not paid; `404 pay button not found` |
| `/start-site-payment`           | setup   | The payer's wallet tells this server of a payment before it sends the payment's transfer: the business, the transfer's id, the account it leaves, the account it arrives in and its amount, and either a pay button with a quantity of 1 to 99 and the button's words, or words of the payer's own, which may be left out. The payer is the caller. This server writes the payment as processing and answers `ready`; only then does the wallet send the transfer. `404 site not found`, `400 your own site`, `403 business not active`, `403 not your account`, `403 not a spending account`, `409 pay account changed`, `409 pay button changed` when the button, its words or its amount are others now, `409 payment already started` for a transfer that has a row, unless it is the very same payment and still processing, and `429 too many payments this hour` at 20 payments of one pod in an hour, over all sites |
| `/confirm-site-payment`         | setup   | The payer's wallet asks whether a payment of its own is complete, once the transfer has left its account's waiting list. For a payment that is processing this server asks three validators now, picked by chance, unless the payment was asked about in the last three seconds or began more than ten minutes ago. Answers `complete` with the moment, or `processing` with `checked` and, when three validators answered, `written`: `none`, `some` or `before`. `404 payment not found` for another pod's payment and for one that is deleted |
| `/list-site-payments`           | setup   | Everything of a business pod's Payments page in one answer: the account it picked, its pay buttons, and its payments, the newest first, 20 unless `limit` says another number up to 50, and with `before` the ones below a payment's running number: the complete ones, and the ones that are processing and began less than ten minutes ago, each with who pays (id, username, first and last name, and `business`), what for, how many, the amount and the transfer's id. The payer's own words of a payment by the open Pay come only once it is complete. The read asks no validator and changes nothing; `403 not a business pod` |
| `/complete-setup`               | vouched | Stores the two encryption key blobs, the backup code keys, the chat keys and the identity blob (eight fields), once |
| `/add-passkey`                  | setup   | Adds a passkey to the caller's pod (2026-11-18, section 19): a fresh tap of a passkey the pod has, the new passkey's registration (PRF required), and the new passkey's own locked copies of the pod's encryption key and key blob key; notifies the pod; no route removes one; since section 39 both passkeys are checked under the name of the pod's kind |
| `/list-passkeys`                | setup   | The caller's passkeys by credential id: the main one, and the added ones, oldest first    |
| `/check-signing-passkey`        | none    | For the signing servers: whether a passkey answer is from a passkey of the pod that made an account and is an answer to the given challenge; writes nothing; since section 39 checked under the name of the kind of the pod that made the account |
| `/add-to-security-bucket-one`   | vouched | Stores encrypted images in bucket one, under the bucket key `keyId` names                |
| `/add-to-security-bucket-two`   | vouched | Stores encrypted images and texts in bucket two, under the bucket key `keyId` names      |
| `/list-security-records`        | vouched | Everything in both buckets for the caller, each row with its `keyId`                     |
| `/create-chat-room`             | setup   | A private or public room with the creator's own wrapped room key; a private room can be about a listing (`listingId`, 2026-11-06) or, when an attestor makes it, about an attestor case that is open or in review (`caseId`, 2026-11-11) |
| `/invite-to-chat-room`          | setup   | The creator invites a pod, carrying the room key wrapped to it; since 2026-11-11 a member of a listing chat who did not start it may invite an attestor, and a room about a case takes only a person on that case or an attestor |
| `/accept-invite`                | setup   | Joins: the wrapped key moves into `chat_hpke`                                            |
| `/decline-invite`               | setup   | Drops the invite                                                                         |
| `/request-to-join`              | setup   | Asks to join a public or marketplace room (open listing only)                            |
| `/approve-join`                 | setup   | The creator lets the requester in with the wrapped key                                   |
| `/decline-join`                 | setup   | Drops the join request                                                                   |
| `/leave-chat-room`              | setup   | Leaves a room; the creator cannot                                                        |
| `/list-chat-rooms`              | setup   | The caller's rooms (members, each with how far they have read, invited, own wrapped key, newest message, the listing a room is about with its owner, the case a room is about with its kind, and `pictureAt`, when the room's picture was last set), open invites (each with its listing and its case too), join requests on its rooms; every answer with `seq` and `counts`, and with `since` in the request only what changed after that number: a room whole, or its newest message alone (2026-11-24, section 29); since section 31 the newest message is given as it stands now, with `editPosition` and `deleted`: an edited one with its newest text, a deleted one without text; a marketplace chat, which is a private room about a listing, also carries `trades`, the transaction ids of the escrow trades that stand on it, the oldest first, and `tradeTextUntil`, the number of `chat_trade_text_cut` |
| `/list-public-chat-rooms`       | setup   | Public rooms, the ones with the most members first; `search` narrows them by name (2026-11-22); each with `pictureAt`, when its picture was last set; paged |
| `/set-chat-room-picture`        | setup   | The creator of a public room gives it a picture, or another in place of the one it has (2026-11-22, section 27): at most 320 pixels wide and high and 100,000 bytes; since section 38, with the image scanner on, the picture is drawn again and judged first and the redrawn JPEG is what is stored: `422 picture stopped: <rule>` for a picture that is stopped, `503 picture check unavailable` when the check gives no answer, and nothing is stored in either case |
| `/get-chat-room-picture`        | setup   | A public room's picture, for any pod at this level: it is as public as the room's name   |
| `/list-messages`                | setup   | A room's messages after a position, or the newest ones before a position, members only; with `seenSince` in the request also the members whose seen position rose after that number (2026-11-24, section 29); since section 31 the edits and the deletes of a message are rows among them, each row has `kind` and `targetMessageId`, and a row goes out without its ciphertext once a later row names the same message |
| `/send-message`                 | setup   | Stores a ciphertext message, members only                                                |
| `/record-chat-trade`            | setup   | The seller of a marketplace chat records that the escrow trade with this transaction id belongs to this chat, before the trade's transfer is sent: one trade stands on one chat, and a chat holds 20 at the most |
| `/edit-message`                 | setup   | A member gives a message of their own a new text, until 15 minutes after it was sent (2026-11-24, section 31): a new row that names the message, and no row is changed; off in a room about a listing, in an old marketplace room and in a room about an attestor case |
| `/delete-message`               | setup   | A member deletes a message of their own, at any time (2026-11-24, section 31): a new row that names the message, with no ciphertext, and no row is removed; off in the same three kinds of room |
| `/mark-messages-seen`           | setup   | Records how far the caller has read in a room, members only                              |
| `/get-chat-public-keys`         | setup   | The chat public keys of up to 50 pods that completed setup                               |
| `/list-stickers`                | setup   | The stickers of the wallet's chat (2026-11-23, section 28): every set in the order of the row, each with its stickers in their order, each sticker with its two-digit number and its tags; text only, no picture; since section 44 a comment under a post of a site can be a sticker too, and the wallet asks for this list also when a person first opens comments, still once for a login |
| `GET /sticker-picture/:set/:number` | none | One sticker's picture, the bytes as `image/webp`; `404` when there is no such sticker. One of the two `GET`s that hand out data, and one of the two answers that are not JSON; the other is a post's picture (section 41) |
| `/create-listing`               | setup   | A listing of anos for a fiat currency; since 2026-11-06 without a room of its own, people connect with a private room each; `403` at the limit of 10 open listings per pod |
| `/close-listing`                | setup   | Closes the owner's listing; an old listing's room stays, new join requests and new rooms about it are refused |
| `/list-listings`                | setup   | Listings filtered by side, currency, country and status (`any` allowed), the caller's own with `mine`, sorted and paged |
| `/get-listing`                  | setup   | One listing by id, open or closed, in the list's form                                    |
| `/create-anos-account`          | setup   | Records an anos account the pod made: type, the blob with both pairs and the first key blob, both under the pod's key blob key, the signed creation; `409` on a repeat, `403` at the limit of 20 new accounts in 30 days |
| `/mark-anos-account-submitted`  | setup   | Records that a validator answered the account's creation; the caller's accounts only     |
| `/list-anos-accounts`           | setup   | The caller's anos accounts, oldest first, each with one blob: its first key blob once it has one, the blob with both pairs until then (`firstKeyOnly` says which; section 22), with the creation, `submittedAt` and `breakGlassBlob` (null until a recovery stored it); `409 reload the wallet` for a page that cannot open a first key blob |
| `/store-first-key-blob`         | setup   | The first key blob of one of the caller's accounts, pair one alone; written once, `409` on a repeat |
| `/add-noted-transaction`        | setup   | Records a note on a ledger transaction of the caller's, for their tax records: the ledger's facts in the clear, the private part as a blob under the pod's encryption key; one note per transaction and account, `409` on a second |
| `/update-noted-transaction`     | setup   | Replaces a note's blob; the ledger's facts never change; the caller's notes only |
| `/remove-noted-transaction`     | setup   | Deletes a note; the caller's notes only                                                  |
| `/list-noted-transactions`      | setup   | The caller's notes in a date range, newest first, the newest 1,000 with `more` when there are older ones |
| `/get-wallet-settings`          | setup   | The caller's wallet settings blob and when it was set, null before the first set         |
| `/set-wallet-settings`          | setup   | Stores the caller's wallet settings blob whole: one row per pod, replaced in place        |
| `/ask-joy`                      | setup   | A message to Joy, the wallet's AI (2026-11-24, section 30): the conversation and the caller's opened memory file go to Anthropic's model, and the answer comes back as a stream of JSON lines; counted against the caller's messages of the day; nothing of it is stored; since section 32 Joy can search the web, the stream has a line when a search starts and the cited pages as `sources` in its last line, and the searches are counted for the caller's day; since section 33 (2026-11-25) Joy can have a picture made by OpenAI's image model, the stream has a line when she starts on one and one line with the picture, the description she wrote goes to OpenAI, and the pictures are counted for the caller's day; since section 35 (2026-11-25) Joy reads how the wallet and the anoSphere work from two files in this server's database, with her tool `read_file`, and neither the request nor the stream changes for it; since section 36 (2026-11-25) the model that answers is Anthropic's or OpenAI's, by the setting `JOY_PROVIDER`, and Anthropic's when the setting is not there: the conversation and the memory file go to that company, and neither the request nor the stream changes for it; since section 37 (2026-11-26) the caller's new message may carry one picture, `upload` as `{ contentType, image }`: it is checked as a chat room's picture is, with 1,568 pixels as the most each way (by the same two functions, `decodeImage` and `pictureProblem`; the image scanner of section 38 is for a room's picture and, since section 41, for the pictures of a post, not for this one), counted for the caller's day and refused past `JOY_DAILY_UPLOADS`, and it goes to the company that answers with that one message; no picture is stored, and the stream does not change for it |
| `/get-joy-memory`               | setup   | The caller's memory file for Joy, as the blob the wallet made, and when it was set, null before the first set |
| `/set-joy-memory`               | setup   | Stores the caller's memory file blob whole: one row per pod, replaced in place           |

| `/get-anos-account`             | none    | For the validators' binding check and their appointment check: the pod that made an account, whether it is vouched, and its role (`moderator`, `attestor` or null) |
| `/open-recovery-case`           | none    | A locked-out person's recovery case and its recovery pod: the lookup id, a contact email and a contact phone (both required since 2026-11-12; the phone since 2026-11-11), a new passkey (PRF required) registered under the pod's id (the one the keyholders named, from `/challenge` openCase), the hybrid key the bankers encrypt shares to; `409` while a case for the lookup id is open; since section 39 the passkey is checked under the name of the kind of the pod that is recovered, `BUSINESS_RP_ID` for a business pod |
| `/unlock-recovery-pod`          | none    | Opens a recovery session on a return visit: the recovery passkey's assertion, new ephemeral keys; answers the hybrid key blob to open; since section 39 checked under the name of the kind of the pod that is recovered |
| `/get-recovery-pod`             | recovery | The person's view of their case: status, the contact email and phone, how many anos accounts the pod made up to the opening of the case (`anosAccounts`, 2026-11-11; only those since 2026-11-12), the events they may see, the shares the keyholders posted, `blob2` once the case is approved |
| `/list-recovery-cases`          | moderator | The cases by status (the four in-progress ones by default), newest first, each with the pod's names, the contact email and phone and the count of approving pods |
| `/get-recovery-case`            | moderator | One case: the row with the contact email and phone, the pod's profile and selfie, every event with the acting moderator and its details complete, the shares received, the banker packet, and `business` for a business pod: its kind, its country, its registration number and the person behind it (section 39) |
| `/list-case-security-records`   | moderator | The case's pod's rows of one bucket, ciphertext with their key ids; writes the viewed event |
| `/schedule-recovery-case`       | moderator | The video call: the `scheduled` event with the time and the https link; status `inReview` |
| `/sign-off-recovery-case`       | moderator | A verdict signed by pair one of an anos account in the caller's pod, verified against the stored creation; the second distinct approval approves the case |
| `/dismiss-recovery-case`        | moderator | Closes the case with a preset reason and a note; final |
| `/receive-recovery-share/:caseId` | none  | A keyholder's share for the case, stored as posted (a repeat is a no-op); the first one makes the case `delivering`; `409` before two approvals or after the end |
| `/recover-with-backup-code`     | none    | The finish: the backup code proof (both signatures by the keys the code derives); the recovery passkey becomes the pod's, `blob1` is replaced, the lost device's session ends, the added passkeys are deleted |
| `/complete-recovery-case`       | recovery | Closes the case; final                                                                   |
| `/rotate-backup-code`           | setup   | A new backup code's `blob2` and keys, with a proof by the current code's keys; the old code is worthless from here |
| `/store-break-glass-blob`       | setup   | A recovered break-glass seed under the encryption key, on the caller's anos account; a second call replaces it |
| `/list-attestors`               | attestor | Every attestor pod with setup complete, with its chat public keys: what a dispute case's key is wrapped for |
| `/list-anos-account-profiles`   | attestor | 1 to 200 account ids turned into people: each one's type, pod and profile with selfie; nulls for an id the masterpod does not know |
| `/list-attestor-cases`          | attestor | The trade and dispute cases by status (`open` and `inReview` by default), newest first, with the parties' names, the opener and the sign-off counts |
| `/get-trade-case`               | attestor | One trade case: the row, the sender's profile and selfie, every event with the acting pod and its details complete, and `business` for a business pod (section 39) |
| `/get-dispute-case`             | attestor | One dispute case: the row with the case key, both parties' profiles, the caller's wrapped case key, who holds one, every event, every evidence row of both sides |
| `/list-trade-case-security-records` | attestor | The sender pod's rows of one bucket, ciphertext with their key ids; writes the viewed event |
| `/open-trade-case`              | attestor | A case on an assisted trade waiting for attestations; notifies the sender's pod |
| `/open-dispute-case`            | attestor | A case on a disputed escrow with the case key's public halves and its private half wrapped to every attestor pod; notifies both parties |
| `/schedule-attestor-case`       | attestor | The video call on either kind: the `scheduled` event, status `inReview`, the parties notified |
| `/share-case-key`               | attestor | A holder of a dispute case's key wraps it for an attestor appointed after the open |
| `/sign-off-trade-case`          | attestor | An attestation, the validators' follow-up signed by two pairs of the caller's account, verified against the stored creation; the second distinct pod's decides the case and clears the lookup id |
| `/sign-off-dispute-case`        | attestor | An escrow verdict, verified the same way; the second distinct pod's of one value decides the case and removes the evidence copies and the key rows |
| `/mark-attestor-case-sent`      | attestor | Records that the stored sign-offs were posted to a validator, and the answers; a retry writes another event |
| `/dismiss-attestor-case`        | attestor | Closes either kind with a preset reason and a note, clearing as a decision does; final |
| `/list-my-cases`                | setup   | The caller's cases as a party: trades and disputes, newest first; each dispute with the attestors on it (2026-11-11) |
| `/get-my-case`                  | setup   | The person's view of one case: their subset of the events; for a dispute the attestors on it, the case key and their own evidence with `keyForMe` |
| `/share-lookup-id`              | setup   | The person hands the attestor their lookup id on a trade case |
| `/add-dispute-evidence`         | setup   | A party's evidence files, each ciphertext with its content key wrapped twice, or files of theirs supplied again under `existing` |
| `/file-break-glass-moves`       | setup   | The finish of a recovery files its break-glass moves: the recovery case's id and, per move, the old account, the new account of the same type and the `breakGlassTransfer`'s id; a second call adds moves |
| `/list-my-break-glass-moves`    | setup   | The caller's break-glass cases with their moves and the person's subset of the events: what a lost account's card shows |
| `/list-break-glass-cases`       | attestor | The break-glass cases by status (`open` and `inReview` by default), newest first, with the person's names, the moves and the sign-off counts |
| `/get-break-glass-case`         | attestor | One case: the recovery case's lookup id, status and two moderator approvals, the person's profile and selfie, the moves, every event with the acting pod and its details complete, and `business` for a business pod (section 39) |
| `/list-break-glass-case-security-records` | attestor | The person's rows of one bucket, ciphertext with their key ids; writes the viewed event |
| `/schedule-break-glass-case`    | attestor | The video call: the `scheduled` event, status `inReview`; the person is notified (`recoveryCaseScheduled`, 2026-11-11) |
| `/sign-off-break-glass-case`    | attestor | One attestation per move of the case, each the validators' follow-up signed by two pairs of the caller's account and verified against the stored creation, posted together; the second distinct pod's decides the case |
| `/mark-break-glass-case-sent`   | attestor | Records that the stored attestations, two per move, were posted to a validator, and the answers; a retry writes another event |
| `/dismiss-break-glass-case`     | attestor | Closes the case with a preset reason and a note; final; the held moves stay on the ledger until a cancel |
| `/create-dao-proposal`          | setup   | A plain-text DAO proposal, title 1 to 100 and body 1 to 5,000 characters: reads every account's DAO stake from a validator, stores the posting snapshot, counts the proposer's own weight as the first support; `503 validators unreachable` when no validator answers |
| `/support-dao-proposal`         | setup   | Supports a pending proposal with the caller's weight in the posting snapshot, once, no undo; the support that reaches `needed` opens the vote on a fresh snapshot |
| `/vote-dao-proposal`            | setup   | Votes for or against an open proposal with the caller's weight in the fresh snapshot, once, no undo |
| `/list-dao-proposals`           | setup   | The pending, open or decided proposals, newest first, paged, a date range on each, with the live sums, the caller's own part and the dials (`settings`); expired ones are never listed |
| `/get-dao-proposal`             | setup   | One proposal with its body, in the list's form; an expired one too, so an old link resolves |
| `/list-dao-votes`               | setup   | The supports or the votes of a proposal, newest first, paged: each voter's pod, username, vote, weight and time; every vote is public |
| `/list-alert-settings`          | setup   | The caller's security alerts (2026-11-21, section 25): its emails and its phones, oldest first, a phone named by the hash of its delivery address; whether email is on, and this server's public key for the phones |
| `/add-alert-email`              | setup   | An email for the caller's alerts, sent a six-digit code; a new code for one that is not confirmed yet; `403` at 3 emails, `429` at 5 codes in 24 hours or within 60 seconds of the last, `503` while email is off |
| `/confirm-alert-email`          | setup   | The code typed back: the email counts from here, and the rest of the list is told; `401` on a wrong code, `410` on one that ran out or is used up |
| `/remove-alert-email`           | setup   | "Take off": a confirmed email is set to come off a month from now and gets every alert until then; the whole list is told; one that was never confirmed goes at once |
| `/keep-alert-email`             | setup   | "Keep": an email that was set to come off stays; the whole list is told; never refused by the count of changes |
| `/add-alert-phone`              | setup   | A phone for the caller's alerts: the delivery address, the public key and the secret its browser handed over, and the kind of device; only on Apple's, Google's, Mozilla's or Microsoft's delivery service; the rest of the list is told and the phone gets a first notification; `403` at 5 phones, `503` while the phones are off |
| `/remove-alert-phone`           | setup   | "Take off": the phone is set to come off a month from now; the whole list is told |
| `/keep-alert-phone`             | setup   | "Keep": a phone that was set to come off stays; the whole list is told |
| `/report-waiting-transfers`     | none    | For the validators: the transfers that have started to wait out of a guarded, a vault or an assisted account, and a recovery's moves, in one message signed by the validator's own key; the first report of a transfer tells the pod that made the account, by email, on the phone and under the bell |

The objects each route takes and answers are in `docs/schemas.md` section 5;
the notification kinds in section 6; what the phone computes (PRF-derived
key, blobs, backup code, chat key pair, room key wrapping, the identity
blob, the anos key blob) in section 7. The wallet's spec,
`~/Desktop/Z/web_app/docs/schemas.md` section 4, is where the 2026-10-25
changes (identity blob, key ids on the buckets, the status counts, anos
accounts) come from. Recovery is section 12: the fourteen routes above,
built in three builds on 2026-10-26 (the case and the recovery pod, the
moderation, the delivery and the finish). A moderator is a pod the
operator appointed as one (`npm run appoint`, 12.2 and section 16; until
2026-11-08 a pod named `moderator...` that a super seed vouched for); the
moderators' app is the wallet's moderator edition; the keyholders post the
bankers' shares to `/receive-recovery-share/:caseId`, and the person's
wallet combines them and finishes. Since section 39 the moderators also
approve business pods, by three routes that are no part of the recovery's
fourteen (`/list-business-vouch-requests`, `/approve-business-pod`,
`/decline-business-pod`); and `/get-anopod-id`, which the wallet's page
for a lost passkey asks at its business address, is told with them and
not as a route of the recovery. The business license is section 40: two
routes, `/check-fund-payment`, which a validator asks before it takes a
payment to the fund, and `/check-business-license`, which a business
pod's wallet asks for its License page.
The business sites are section 41: fourteen routes. Ten are for every
anoPod that has finished its setup, four of them answered to a site's
own business pod alone; three are the moderators', the list of
reports, the closing of one and the take-down of a post; and `GET
/site-post-picture/:postId/:number` hands out a post's picture with no
login.
The anoBox is section 42: eight routes, all for every anoPod that has
finished its setup: the list of the posts of the sites that the caller
follows, the mark of how far the caller has seen it, a post moved into a
folder or back, a post deleted from the caller's anoBox, and the
caller's folders listed, made, renamed and deleted. The number of new
posts for the wallet's menu has no route of its own: it is one more
field of `/check-anopod-status`.
The personal sites are section 43: seven routes, all for anoPods that
have finished their setup: a personal anoPod makes its site, any anoPod
asks to follow one, and the site's owner reads who asks, approves or
rejects a request, reads who follows, and takes a follower out. Since
that section the four routes of a site's owner, `/set-site-about`,
`/create-site-post`, `/edit-site-post` and `/delete-site-post`, answer a
personal anoPod too, for its own personal site; a personal site's posts
are handed to its owner and its followers alone; and the picture's `GET`
hands a personal site's picture out as encrypted bytes.
The likes and the comments are section 44: six routes. Five are for
anoPods that have finished their setup, for whoever is handed the post:
a like and its taking back, the comments under a post, a new comment,
and the delete of one. One is the moderators', the take-down of a
comment on a business's site. Since that section each post of
`/list-site-posts` and of `/list-anobox` comes with `likes`, `comments`
and `liked`, and the delete of a personal site's post deletes the
comments under it.
Paying on a business site is section 45: seven routes, all for anoPods
that have finished their setup. Two are the payer's: the start of a
payment, before its transfer is sent to a validator, and the question
whether it is complete, after it. Five are a business pod's own: the
pick of the account that receives, a new pay button, the change of one
and the delete of one, and the list of its payments. Since that section
`/get-site` hands out the account and the pay buttons of a business's
site that can be paid on. The validators are asked by this server alone,
three at a time, from the payer's question and from a timer that runs
once a minute.
Attestation is section 13: the eighteen
routes above, built 2026-10-26 (attestor build 2, after the validators' two
attestor reads and the keyholders' stake rule of build 1). An attestor is a
pod the operator appointed as one (13.2 and section 16; until 2026-11-08 a
pod named `attestor...` that a super seed vouched for); the attestors' app
is the wallet's attestor edition (build 3); a sign-off is the validators'
own follow-up object, verified here against the account's stored creation
and posted to a validator by the deciding attestor's app.
Break-glass moves are section 14: the nine routes above, built 2026-11-08
(step 3 of `~/Desktop/Z-TestNet/forclaude/break-glass-plan-1.md`). When a
passkey is lost the keys of the pod's anos accounts die with it; the finish
of the recovery makes a new account of the same type for each old account
that holds anos, posts a `breakGlassTransfer` for each, signed by the
account's break-glass pair, and files the moves here; two attestors check
the person against the recovery case's two moderator approvals and sign
every move of the case in one pass, and the deciding attestor's app posts
the attestations to a validator.


## Database tables

`db/schema.sql`, applied by `npm run db:setup`. No foreign keys; the services
keep the references straight. Every table and column has a `COMMENT ON`
(`\d+ <table>` in psql). Beside the tables there are five sequences.
`chat_change_seq` (2026-11-24, section 29) is the counter of the changes
of the chat lists: triggers write its values into five columns of the
chat tables, and `/record-chat-trade` writes one of the five,
`chat_rooms.people_seq`, itself. `notification_seq` (2026-11-25, section 34) is the counter
of the notifications: each new row of `notifications` takes its next
value as its `seq`. `site_post_seq` (2026-11-30, section 41) is the
counter of the posts of all sites: each new row of `site_posts` takes
its next value as its `seq`. `site_comment_seq` (2026-12-01, section 44)
is the counter of the comments under the posts of all sites: each new
row of `site_post_comments` takes its next value as its `seq`.
`site_payment_seq` (2026-12-01, section 45) is the counter of the
payments on the business sites: each new row of `site_payments` takes
its next value as its `seq`, and one more when the payment is marked
complete. No route reads a counter itself.

| Table                     | Holds                                                                  |
| ------------------------- | ---------------------------------------------------------------------- |
| `anopods`                 | One row per pod: profile, main passkey, live session, vouched, setup blobs and keys, the identity blob |
| `added_passkeys`          | One row per passkey a pod added after its first (section 19): the passkey and its own locked copies of the pod's encryption key and key blob key; deleted, all of the pod's, by the finish of a recovery |
| `public_selfies`          | One plaintext selfie per pod                                           |
| `challenges`              | Single-use WebAuthn challenges                                         |
| `nonces`                  | The replay cache of signed requests                                    |
| `vouch_requests`          | Open vouch requests                                                    |
| `vouches`                 | Approved vouches, never changed                                        |
| `seeds`, `super_seeds`    | The pods that may vouch; a business pod asks none of them, two moderators approve it (`business_pods`) |
| `business_pods`           | One row per business pod (section 39), written with the pod's `anopods` row: having a row here is what makes an anoPod a business pod; the business's kind, country and registration number, which never change, and where its approval by the moderators stands: the open request and the personal anoPod it names, the first approval, the second, whose moment starts the three months to "anoChecked", and the last decline; since section 40 also `paid_until`, the moment the pod's license is paid until, null for a pod that has bought nothing; since section 41 also `ano_check_from`, the moment the three months run from once a moderator upheld a report about the business, null for a business that no upheld report names |
| `license_prices`          | The record of prices of the business license (section 40): one row per price, what one month costs, in millionths of an anos, from which moment on. The first row is written by `db/schema.sql` itself, into an empty table: 1 anos from 2026-11-29 00:00 UTC. Later ones are written by `npm run license-price` alone, each with a first day that was still ahead |
| `sites`                   | The few lines a business writes about itself on its site (section 41): one row per site whose owner has saved them, written by the first `/set-site-about` and kept from then on, also when the lines are emptied; a business pod without a row has a site all the same; in the clear; since section 43 also the few lines of a personal site, written by the same route at its owner's first save and in the clear too; whether a personal anoPod has a site is said by `personal_sites`, not by a row here |
| `site_posts`              | One row per post of a site: its text, in the clear, and `seq`, its running number from the counter `site_post_seq`; a row is never deleted: the owner's delete and a moderator's take-down write `removed_at` and `removed_by`; since section 43 a post of a personal site is a row here too, with an empty text: its text is ciphertext in `site_post_texts`, which this server cannot read, and no moderator takes such a post down |
| `site_post_pictures`      | The pictures of the posts, at most four for a post, each at most 720 pixels wide and high and 600,000 bytes, in the clear; with the image scanner on each is the JPEG that the redraw server drew; deleted when the owner deletes the post, kept and read by no route when a moderator took it down; since section 43 the pictures of a personal site's post are rows here too, and those are not in the clear: each is stored encrypted to the site's key by this server, 1,628 bytes more than the picture and inside the 600,000 bytes, under the type, the width and the height of the picture inside, and this server cannot open it |
| `site_follows`            | Who follows which site, one row per site and follower, with the moment the pod began to follow; a follow writes a row and an unfollow deletes it; since section 42 also `from_seq`, where the follow begins for the follower's anoBox: the running number of the site's newest post that stood at the moment the follow was written, 0 for a site that had none, set by the trigger `site_follows_set_from_seq` at the insert and never changed; since section 43 also `site_key`, for a follow of a personal site: the follower's copy of the site's secret, wrapped to the follower's chat key by the owner's wallet, 1,725 bytes, which this server cannot open, and null for a follow of a business site. Such a row is written by the owner's approval of a request and deleted by an unfollow or by the owner's removal of the follower |
| `business_reports`        | The reports that people send about a business from its site: the business, the pod that sent it, its words, 1 to 2,000 characters, in the clear, and, once one moderator has closed it, the outcome, `upheld` or `dismissed`, by whom and when; one pod has one open report about one business at a time; never deleted |
| `anobox_folders`          | The folders of a pod's anoBox (section 42), one row per folder: whose it is and its name, 1 to 40 characters, in the clear; one pod has no two folders whose names differ only in capital and small letters, and at most 50 folders |
| `anobox_posts`            | What a pod did with a post of its anoBox, one row per pod and post, and only for a post that the pod moved into a folder, which the row names, or deleted from its anoBox, where the row names none; a move back to the anoBox deletes the row, and the row of a deleted post stays for good. It holds no copy of a post |
| `anobox_marks`            | How far each pod has seen its anoBox, one row per pod that has sent a mark or has moved or deleted a post: the running number up to which the pod has seen it. `/check-anopod-status` counts the posts of the pod's anoBox above it |
| `personal_sites`          | One row per personal site (section 43): the row is what makes a personal anoPod have a site, written by `/create-personal-site` and never changed or deleted. It holds the public halves of the site's key, X25519 (32 bytes) and ML-KEM-1024 (1,568), to which this server encrypts the pictures of the site's posts, and the owner's own copy of the key's secret, wrapped to the owner's chat key, 1,725 bytes, which this server cannot open |
| `site_follow_requests`    | The open requests to follow a personal site, one row per request: the site, the pod that asks and when. A request carries no key; the owner's approval or rejection deletes the row. One pod has one open request for one site at a time |
| `site_post_texts`         | The text of a personal site's post, as ciphertext that this server cannot read, one row per such post, 28 to 20,028 bytes: written with the post, replaced by an edit, deleted with the owner's delete. A post is a personal site's exactly when it has a row here |
| `site_post_likes`         | Who likes which post (section 44), one row per post and pod: written by `/like-site-post`, deleted by `/unlike-site-post`, never changed. In the clear for a personal site's post too. No route hands out who likes a post, only how many do and whether the reader does. A row stays when its post is removed |
| `site_post_comments`      | The comments under the posts of the sites, one row per comment and per reply: the post, the pod that wrote it, its running number from the counter `site_comment_seq`, and for a reply the comment that it answers. The text of a comment on a business site's post is in the clear, 1 to 1,000 characters, and its row is never deleted: a delete or a moderator's take-down marks it, with the replies under it, and no route hands a marked row out. The text of a comment on a personal site's post is ciphertext that this server cannot read, 29 to 4,028 bytes, and its row is deleted when the comment goes away |
| `site_post_counts`        | The two numbers of a post, one row per post that somebody has liked or written a comment under, and per post of a personal site that its owner deleted: how many like it, and how many comments stand under it. Changed in the transaction of the like or of the comment, so the lists of posts count nothing; the comments of one post wait at this row, so they are written one after the other |
| `site_pay_accounts`       | The account a business is paid into on its site (section 45), one row per business pod that has picked one: written and deleted by `/set-site-pay-account`. `/get-site` hands the account's id to every reader of a site that can be paid on, and a payment is taken only into this account |
| `site_pay_buttons`        | The pay buttons of the business sites, one row per button: what a payment is for, 1 to 100 characters, in the clear, and what one of it costs. Made, changed and deleted by the business itself, 20 at the most. A payment copies a button's words, so a later change of a button changes no payment |
| `site_payments`           | The payments on the business sites, one row per payment, keyed by the id of the payment's transfer and written before that transfer is sent: the business, the payer, both accounts, the amount, the pay button or none, the words, the quantity, and a running number from the counter `site_payment_seq`. Processing until three validators say that the transfer is written, and complete from then on, for good; a row whose transfer three validators place before the row itself is marked `before`, is no payment, and is kept. A row that is still processing after seven days and ten minutes is deleted when three validators say that no such transfer is written |
| `appointments`            | The pods that are moderators or attestors, and the pods that may stake for validator or masterPod: one row per appointment, revoked rows kept |
| `notifications`           | What the phone polls; read, never deleted; thirty-four kinds, the newest that of a payment on a business site, `sitePaymentReceived` (2026-12-01, section 45); `seq`, each row's running number from the counter `notification_seq` (section 34) |
| `security_images`         | Encrypted images of both buckets, each with the id of its bucket key; append-only |
| `security_info`           | Encrypted texts of bucket two, each with the id of its bucket key; append-only |
| `chat_rooms`              | Private, public and old marketplace rooms; `listing_id` when a room is about a listing, `case_id` and `case_kind` when it is about an attestor case; `message_seq` and `people_seq`, the counter's value at the room's last message, or since section 31 edit or delete of one, and at its last other change (section 29) |
| `chat_room_members`       | Who is in which room, and how far each has read; `seen_seq`, the counter's value when that last changed (section 29) |
| `chat_hpke`               | Each member's wrapped room key                                         |
| `chat_room_invites`       | Open invites, carrying the wrapped key; `change_seq`, the counter's value when the invite was written (section 29) |
| `chat_room_join_requests` | Open join requests; `change_seq`, the counter's value when the request was written (section 29) |
| `chat_room_messages`      | Ciphertext messages, numbered by `position`; since section 31 also the edits and the deletes of a message, each a row of its own with `kind` and `target_message_id`, a delete without ciphertext; no row is ever changed or removed |
| `chat_room_pictures`      | The picture of a public room (section 27): at most one per room, in the clear like the room's name, set by the room's creator |
| `chat_room_trades`        | One row per escrow trade of a marketplace chat: the id of the trade's transfer, which is the key, and the chat that the trade was started in |
| `chat_trade_text_cut`     | One row, written once: the highest message position at the first run of `db/schema.sql` that has the table, up to which a marketplace chat's trade is still found by a transaction id in a message's text |
| `sticker_sets`            | The sets of stickers of the wallet's chat (section 28), each with its place in the row of sets; written by `npm run stickers` alone; since section 44 a comment under a post of a site can be a sticker too |
| `stickers`                | One row per sticker: its set, its two-digit number, its place in the set and its picture, a WebP of at most 150,000 bytes; in the clear, the same for everybody |
| `sticker_tags`            | The tags of the stickers, one row per sticker and tag: the words that bring a sticker up while a person types; matched on the phone, never searched here |
| `listings`                | Marketplace listings; `chat_room_id` only on the old ones that got a room |
| `anos_accounts`           | One row per anos account a pod made: type, the blob with both pairs, the first key blob, the signed creation, when it was submitted, the break-glass blob after a recovery; never deleted |
| `noted_transactions`      | One row per ledger transaction a pod noted for its tax records: the ledger's facts in the clear, the private part as a blob under the pod's encryption key; one per pod and transaction; deleted when the person removes it |
| `wallet_settings`         | One row per pod: the small things its wallet remembers as one encrypted blob (the Protect your passkey answer first); replaced in place |
| `joy_memories`            | One row per pod: the member's memory file for Joy (section 30) as one encrypted blob, which this server cannot open; replaced in place |
| `joy_usage`               | One row per pod and day (UTC): the messages sent to Joy, the tokens Anthropic counted for them, since section 32 the web searches Anthropic made for them and, since section 33, the pictures OpenAI made for them; no text of a message and no picture; the daily limit of messages, the daily number of searches and the daily number of pictures are read from it; since section 36 the tokens and the web searches are those of the company that answers, Anthropic or OpenAI, in the same columns, and a row does not say which company answered; since section 37 also the pictures the pod sent Joy, and the daily number of those is read from it too |
| `joy_files`               | The files that Joy reads with her tool `read_file` (section 35), one row for each file: its name, `wallet` or `anosphere`, and its whole text, at most 100,000 bytes; in the clear, the same for every member; written by `npm run joy-files` alone, and read by this server one row at a time, each time Joy calls the tool |
| `recovery_cases`          | One row per recovery case: lookup id, the pod being recovered, contact email and phone (both on a case opened since 2026-11-12; the table's check is still at least one of the two, for a case of before), status; one open case per lookup id |
| `recovery_pods`           | One per case: the recovery passkey, the recovery session, the hybrid key and its wrapped private halves |
| `recovery_shares`         | What the keyholders posted to a case, as posted; append-only           |

| `recovery_events`         | Everything that happened to a case, append-only                        |
| `assisted_trades`         | One case per assisted trade: the trade, the sender's account and pod, the opening attestor, the lookup id the person shared (cleared at the end), the status; one open case per trade |
| `escrow_disputes`         | One case per disputed escrow: the escrow, both parties' accounts and pods, who disputed, the opening attestor, the case key's public halves, the status; one open case per escrow |
| `escrow_dispute_keys`     | A dispute case's private key wrapped to each attestor pod's chat key, as `chat_hpke`; deleted when the case ends |
| `escrow_dispute_evidence` | One row per evidence file: ciphertext, the content key under the uploader's encryption key (stays) and encrypted to the case key (nulled when the case ends) |
| `attestor_events`         | Everything that happened to a trade, dispute or break-glass case, the signed sign-offs included, append-only |
| `break_glass_cases`       | One row per recovery case whose finish filed break-glass moves: the recovery case as the attestors see it, keyed by its id; the recovered pod, the status |
| `break_glass_moves`       | One row per break-glass move: the `breakGlassTransfer`'s id, the old account, the new account of the same type, the type; append-only |
| `dao_proposals`           | One row per DAO proposal: the text, the proposer, the status, the current snapshot's total, the support needed, the stage times, the result; never deleted |
| `dao_votes`               | One row per pod per stage of a proposal: a support while pending, a vote for or against while open, each with the pod's weight at the time; append-only, public |
| `dao_snapshot_weights`    | A proposal's current snapshot, one row per pod with DAO votes; replaced when the proposal goes open, deleted when it finishes |
| `alert_emails`            | The emails a pod's security alerts go to (section 25), in plain text: the address, its language, the six-digit code until it is confirmed, the day it comes off once it was taken off |
| `alert_phones`            | The phones a pod's security alerts go to: one row per browser that allowed notifications, with its delivery address, public key and secret, and the kind of device |
| `alert_transfers`         | The waiting transfers the validators have reported: one row per report with its own facts, keyed by the hash of those facts; append-only |
| `alert_messages`          | One row per message to one email or one phone, written with the event it reports and sent by the alert sender; holds no address; kept after it is sent |

## Configuration

One env file, `.env`, holds everything the process needs. `npm start` loads
it with `node --env-file`, and `src/config/env.js` reads the variables once
at boot. Everything after `PGPASSWORD` has a default.
Since 2026-11-28 the table below has two more without one,
`PICTURE_REDRAW_URL` and `PICTURE_CHECK_URL`: with neither, the image
scanner is off.
Since 2026-11-29 it has `BUSINESS_RP_ID`, whose default is the value of
`RP_ID`.

| Variable                   | Default                 | Description                                                      |
| -------------------------- | ----------------------- | ---------------------------------------------------------------- |
| `PORT`                     | `3100`                  | Port the server listens on                                       |
| `PGHOST`                   | `127.0.0.1`             | PostgreSQL host                                                  |
| `PGPORT`                   | `5432`                  | PostgreSQL port                                                  |
| `PGDATABASE`               | required                | Database name (`masterpod` locally)                              |
| `PGUSER`                   | required                | Application role (`masterpodsoftware` locally)                   |
| `PGPASSWORD`               | required                | Application role's password                                      |
| `WEB_ORIGIN`               | `http://localhost:4200` | The web app's origins, comma-separated: the CORS allow-list and the WebAuthn expected origins (one locally; on the servers the wallet's four addresses, the business address among them since section 39) |
| `RECOVERY_POD_URL_BASE`    | `http://localhost:3100` | This server as the keyholders reach it; the banker packet's URL is built from it |
| `RP_ID`                    | `localhost`             | The WebAuthn relying party id that the passkeys of a personal anoPod are bound to |
| `BUSINESS_RP_ID`           | the value of `RP_ID`    | The relying party id that the passkeys of a business pod are bound to (`docs/schemas.md` section 39): the name of the wallet's business address, `business.wallet.anocloud.com` on the servers. Without the line a business pod's passkey is checked under `RP_ID`, as on a development machine, where both are `localhost` |
| `EPHEMERAL_KEY_HOURS`      | `12`                    | Life of a session's ephemeral keys                               |
| `CHALLENGE_SECONDS`        | `120`                   | Life of a challenge                                              |
| `ADD_PASSKEY_CHALLENGE_SECONDS` | `600`              | Life of a challenge for `/add-passkey` (ten minutes)             |
| `TIMESTAMP_WINDOW_SECONDS` | `120`                   | Allowed clock difference on a signed request, each way           |
| `MAX_IMAGE_BYTES`          | `10485760`              | Largest image, decoded                                           |
| `MAX_IMAGES_PER_REQUEST`   | `5`                     | Images per bucket request                                        |
| `VALIDATOR_URLS`           | `http://localhost:3001` to `3005` | The validators asked for the DAO stake list, comma-separated, tried in order; on the servers the doormen's URLs (the wallet's list); since section 40 the first three of the list are also asked what the spending accounts of a business pod paid into the fund; since section 45 every validator of the list can also be asked whether the transfer of a payment on a business site is written, three at a time, picked by chance at each ask, so the list has to name three or more: with fewer, all of them are asked and all have to agree, and a line in the log at the start says so |
| `DAO_PROPOSE_MIN_VOTES`    | `1`                     | The least DAO votes (whole staked anos) a pod needs in the snapshot to post a proposal |
| `DAO_PROPOSAL_PERCENT`     | `15`                    | The percent of all DAO votes a pending proposal needs in support to go to a vote; at most 100 |
| `DAO_PASS_PERCENT`         | `50`                    | For must be more than this percent of the votes cast; at most 99, so a tie fails |
| `DAO_PENDING_MINUTES`      | `10080`                 | How long a proposal may collect support (a week)                 |
| `DAO_VOTE_MINUTES`         | `20160`                 | How long an open proposal takes votes (two weeks)                |
| `RESEND_API_KEY`           | none: no email is sent  | The email company's key (security alerts, `docs/schemas.md` section 25); set together with `ALERT_EMAIL_FROM` or not at all |
| `ALERT_EMAIL_FROM`         | none                    | The sender of every email: `anoPod wallet <alerts@wallet.anocloud.com>` on the servers |
| `ALERT_PUSH_PRIVATE_KEY`   | none: no notification is sent | The private half of this server's key for the phones' delivery services, 43 characters, made by `npm run make-alert-push-key`; set together with `ALERT_PUSH_CONTACT` or not at all |
| `ALERT_PUSH_CONTACT`       | none                    | The contact the delivery services are given: `https://wallet.anocloud.com` on the servers |
| `ALERT_REMOVE_MINUTES`     | `43200`                 | How long an email or a phone that was taken off still gets every alert (a month) |
| `VALIDATOR_KEYS_FILE`      | `network/validators.json` | The validators' public keys, for their reports of waiting transfers; a path from the repo's root, or a full path |
| `ANTHROPIC_API_KEY`        | none: Joy is off        | Anthropic's API key (Joy, `docs/schemas.md` section 30); without it `/ask-joy` answers `503 joy is off`; since section 36 that holds while Anthropic's model answers, which is so unless `JOY_PROVIDER` is `openai` |
| `JOY_MODEL`                | `claude-haiku-5-5`      | The model that writes Joy's answers; since section 36, Anthropic's model, which writes them unless `JOY_PROVIDER` is `openai` |
| `JOY_EFFORT`               | `medium`                | How hard the model thinks before it answers: `low`, `medium` or `high`; since section 36 this is for Anthropic's model, and `JOY_OPENAI_EFFORT` is for OpenAI's |
| `JOY_MAX_TOKENS`           | `16000`                 | The most tokens one request to Anthropic may write, the model's thinking included |
| `JOY_DAILY_MESSAGES`       | `300`                   | How many messages one pod may send Joy in one day (UTC)          |
| `JOY_MAX_SEARCHES`         | `3`                     | The most web searches for one message to Joy (`docs/schemas.md` section 32); `0` switches web search off; since section 36, when OpenAI's model answers, it is the most steps of OpenAI's search tool for one request, where a search, a page that the tool opens and a look inside a page are one step each |
| `JOY_DAILY_SEARCHES`       | `100`                   | From how many web searches in one day (UTC) a pod's further messages go out without web search; `0` switches web search off |
| `OPENAI_API_KEY`           | none: Joy makes no picture | OpenAI's API key (Joy's pictures, `docs/schemas.md` section 33); without it Joy answers as before and tells a member that pictures are switched off; since section 36 it is also the key for her answers when `JOY_PROVIDER` is `openai`, and then `/ask-joy` answers `503 joy is off` without it |
| `JOY_PICTURE_MODEL`        | `gpt-image-2.6-flare`   | OpenAI's image model                                             |
| `JOY_PICTURE_QUALITY`      | `low`                   | The quality of a picture: `low`, `medium` or `high`              |
| `JOY_PICTURE_SIZE`         | `1024x1024`             | The width and the height of a picture, in pixels                 |
| `JOY_PICTURE_FORMAT`       | `jpeg`                  | The file format of a picture: `jpeg`, `png` or `webp`            |
| `JOY_DAILY_PICTURES`       | `30`                    | From how many pictures in one day (UTC) a pod's further messages go out without the picture tool; `0` switches pictures off |
| `JOY_PROVIDER`             | `anthropic`             | The company whose model writes Joy's answers: `anthropic` or `openai` (`docs/schemas.md` section 36); any other word stops the boot |
| `JOY_OPENAI_MODEL`         | `gpt-6.2-sol`           | OpenAI's model that writes Joy's answers when `JOY_PROVIDER` is `openai` |
| `JOY_OPENAI_EFFORT`        | `medium`                | How hard that model thinks before it answers: `low`, `medium` or `high` |
| `JOY_OPENAI_MAX_TOKENS`    | `16000`                 | The most tokens one request to OpenAI for an answer may write, the model's thinking included |
| `JOY_DAILY_UPLOADS`        | `50`                    | How many pictures one pod may send Joy in one day (UTC), one with a message (`docs/schemas.md` section 37); `0` switches uploads off: a message that carries a picture is then refused |
| `PICTURE_REDRAW_URL`       | none: the image scanner is off | Where the redraw server is called (`docs/schemas.md` section 38), such as `http://10.11.0.50:8443`: `http://` or `https://`, a host and maybe a port, no path. It goes together with `PICTURE_CHECK_URL`: both or neither, and one without the other stops the boot |
| `PICTURE_CHECK_URL`        | none: the image scanner is off | Where the AI server is called, such as `http://10.11.0.51:8443`. With both lines a public room's picture is drawn again and judged before it is stored, and since section 41 so is every picture of a post on a business site; with neither line a post's picture is stored as it came, as a room's is; since section 43, with both lines, every picture of a post on a personal site is drawn again and judged too, and is then stored encrypted to the site's key; with neither line such a picture is checked by this server alone, as a room's is, and is stored encrypted all the same |

The JSON body limit is computed from `MAX_IMAGES_PER_REQUEST` and
`MAX_IMAGE_BYTES`: `MAX_IMAGES_PER_REQUEST * MAX_IMAGE_BYTES * 1.4 + 1 MB`.

## Genesis

Nothing can be vouched until a seed exists. The first super seeds are made by
the operator: create the pod through the web app like any other, then

```bash
npm run make-super-seed -- <anopod id, hex>
```

sets `vouched = true` and inserts the `super_seeds` row with `vouched_by =
'genesis'`, in one transaction. Idempotent; there is no route for it. A pod a
super seed vouches for is vouched at once and becomes a seed; a pod two
seeds vouch for is vouched but not a seed. A business pod asks no seed:
two moderators approve it, and the second approval sets its `vouched`
(`docs/schemas.md` section 39).

Moderators and attestors are appointed the same way (`docs/schemas.md`
section 16): create the pod through the web app, then

```bash
npm run appoint -- <anopod id, hex> <moderator|attestor|validator|masterPod>
npm run revoke -- <anopod id, hex>
```

inserts the `appointments` row with `appointed_by = 'operator'`, or ends
the pod's live appointment. `validator` and `masterPod` (2026-11-10,
section 16.7) open no route: they only let the pod stake for that purpose
at the validators. A pod holds one role at a time: revoke, then appoint
again for another. Running `appoint` again for the same role changes
nothing and says so. There is no route for either.

## Layout

```
src/
  server.js          boots: checks the database, listens, shuts down cleanly; after it listens it starts three timers, the DAO clock (dao/), the alert sender (alerts/) and, since section 45, the payment clock (site-payments/), and before that one it writes one line into the log that says how payments on business sites are confirmed: how many validators one ask goes to, and among how many they are picked
  app.js             builds the Express app: CORS, JSON limit, mounts the routers
  config/env.js      reads and validates the environment once
  db/pool.js         the shared pg pool, query() and closePool()
  db/transaction.js  withTransaction(fn) and the unique-violation check
  crypto/            bytes, canonical JSON, SHA-256, P-256 and ML-DSA-87 (copies of anossoftware's); hybrid.js, this server's own encryption to a pair of X25519 and ML-KEM-1024 public keys (section 43), with Node's own crypto
  util/              ids, images, is-object, the ok/refuse/answer result shape
  auth/              /challenge; requireSession, requireVouched, requireSetup, requireModerator, requireAttestor, requireRecoverySession; challenges, nonces, the signed envelope, WebAuthn under the name of the pod's kind (section 39)
  anopods/           /create-anopod, /unlock, /check-username, /check-anopod-status, /get-anopod-profile, /get-anopod-id (section 39), /complete-setup
  passkeys/          /add-passkey, /list-passkeys (section 19), /check-signing-passkey (section 22); the added_passkeys table's queries
  alerts/            the security alerts (section 25): the eight routes of a pod's list, /list-alert-settings to /keep-alert-phone, and the validators' /report-waiting-transfers; the four alert tables' queries; alert-events.js, raiseAlert() for the bell's row and the messages; alert-words.js, the emails in English and Thai; email.js, the call to the email company; push.js, the scrambling of a notification for one phone; alert-sender.js, the sending and what comes off after its month, every minute; validator-keys.js, the validators' public keys
  vouching/          /search-usernames, /send-vouch-request, /list-vouch-requests, /approve-vouch-request, /decline-vouch-request
  business/          the business pods (section 39): a business pod's /request-business-vouch and the moderators' /list-business-vouch-requests, /approve-business-pod, /decline-business-pod; the checks of a business's facts for /create-anopod and the business of /check-anopod-status; the business_pods table's queries, with findCaseFacts, what a case page is told of a business pod
  license/           the business license (section 40): the validators' /check-fund-payment and a business pod's /check-business-license; license-count.js, the arithmetic alone: a calendar month, the price of a day, how many months fit, what a pod's payments bought; fund-payments.client.js, the second of the three outbound calls to the validators (what an anos account paid into the fund); the license_prices table's queries, the read of a pod's spending accounts and the write of business_pods.paid_until
  sites/             the business sites (section 41), fourteen routes: sites.service.js, /list-sites, /get-site, /set-site-about, /follow-site and /unfollow-site; posts.service.js, /list-site-posts, /create-site-post with the pictures' checks and the image scanner, /edit-site-post, /delete-site-post and GET /site-post-picture/:postId/:number; reports.service.js, /report-business and the moderators' /list-business-reports, /close-business-report and /take-down-site-post; the five site tables' queries, in three files; since section 43 also the personal sites, seven routes more, twenty-one in all: personal.service.js, /create-personal-site, /request-site-follow, /list-site-follow-requests, /approve-site-follow, /reject-site-follow, /list-site-followers and /remove-site-follower; personal.queries.js, the queries of personal_sites, of site_follow_requests and of the follows of a personal site; and the four routes of an owner, the lists and the picture's GET serve both kinds of site; since section 44 also the likes and the comments, six routes more, twenty-seven in all: feedback.service.js, /like-site-post, /unlike-site-post, /list-site-comments, /create-site-comment, /delete-site-comment and the moderators' /take-down-site-comment; feedback.queries.js, the queries of the three tables of the likes and the comments
  site-payments/     paying on a business site (section 45), seven routes: site-payments.service.js, the routes' checks, /set-site-pay-account, /create-site-pay-button, /edit-site-pay-button, /delete-site-pay-button, /start-site-payment, /confirm-site-payment and /list-site-payments, and settle, which asks the validators about one payment and acts on what they say; confirm.client.js, the third outbound call to the validators, the ask of three validators that chance picks (/confirm-transaction); payment-clock.js, the payment clock, which ticks once a minute; site-payments.queries.js, the three payment tables' queries
  anobox/            the anoBox (section 42), eight routes: anobox.service.js, the routes' checks, /list-anobox to /delete-anobox-folder, and countNewPosts, the sixth read of /check-anopod-status (anopods/), for anoBoxNew; anobox.queries.js, the three anoBox tables' queries and the calls of the two functions of the database, anobox_count_new and anobox_newest, whose statements stand in db/schema.sql
  appointments/      the appointments table's queries (section 16): who holds a live appointment as a moderator or an attestor, or as a pod that may stake for validator or masterPod; written only by scripts/appoint.js and scripts/revoke.js
  notifications/     /list-notifications, /mark-notifications-read; notify() for every feature, and since section 44 notifyOnce(), which writes none while the pod has an unread one of that kind about the same thing
  security/          the three bucket routes
  chat/              the nineteen chat routes
  pictures/          scanner.js, the image scanner (section 38): the call to the redraw server and the call to the AI server, made by /set-chat-room-picture and, since section 41, by /create-site-post (sites/) for each picture of a post, when both of its settings are there
  stickers/          /list-stickers and GET /sticker-picture/:set/:number (section 28); the three sticker tables' queries, the reads of the routes and the reads and writes of scripts/stickers.js; sticker-rules.js, the form of a set's name and of a sticker's number and the limits of a picture and of a tag
  marketplace/       /create-listing, /close-listing, /list-listings
  anos-accounts/     /create-anos-account, /mark-anos-account-submitted, /list-anos-accounts, /store-first-key-blob, /get-anos-account
  wallet-memory/     the six wallet memory routes, /add-noted-transaction to /set-wallet-settings; the two tables' queries
  joy/               Joy, the wallet's AI (section 30): /ask-joy, /get-joy-memory, /set-joy-memory; the three Joy tables' queries; joy.answer.js, the one place that picks the company whose model writes her answers (section 36); joy.anthropic.js, the call to Anthropic through its own package; joy.openai.js, the call to OpenAI's Responses API with fetch, and the cut of the cited places out of her text; joy.common.js, what Joy is told whoever answers; joy.memory.js, the memory file's text and Joy's two memory tools; joy.pictures.js, her tool make_picture and the one request to OpenAI that makes a picture (section 33); joy.files.js, the names of her two files, her tool read_file and the read of a file's row (section 35)
  recovery/          /open-recovery-case, /unlock-recovery-pod, /get-recovery-pod, the recovery's six moderator routes, /receive-recovery-share/:caseId, /recover-with-backup-code, /complete-recovery-case, /rotate-backup-code, /store-break-glass-blob; the four recovery tables' queries
  attesting/         the fourteen attestor routes, /list-attestors to /dismiss-attestor-case, and the person's /list-my-cases, /get-my-case, /share-lookup-id, /add-dispute-evidence; the five attestation tables' queries; account-signatures.js, the validators' any-two-pairs rule
  break-glass/       the nine break-glass routes, the person's /file-break-glass-moves and /list-my-break-glass-moves and the attestors' /list-break-glass-cases to /dismiss-break-glass-case; the two break-glass tables' queries
  dao/               the six DAO voting routes, /create-dao-proposal to /list-dao-votes; the three DAO tables' queries; validators.client.js, the first of the three outbound calls to the validators (the DAO stake read; the second is in license/, the third in site-payments/); snapshot.js, one weight per pod; dao-clock.js, the expiry, the flip and the close every minute

  health/            GET /health: status, uptime, database round trip
  middleware/        404 and the central error handler
db/
  schema.sql         the whole schema, built from nothing
joy/
  shared-memory.md   what every request for an answer begins with, to Anthropic or to OpenAI, the same for every member: who Joy is, where she lives, how she answers and when she reads one of her two files (sections 30 and 35)
network/
  validators.json    the id and the public key of each validator, from the validators' registry: who may report a waiting transfer (section 25)
scripts/
  setup-db.sh        role, database, schema (idempotent)
  reset-db.sh        drop and set up again
  find-psql.sh       finds Homebrew's keg-only psql
  make-super-seed.js genesis
  appoint.js         appoint a pod as a moderator or an attestor, or to stake for validator or masterPod (section 16)
  revoke.js          end a pod's appointment
  small-selfies/     the one-time job that makes the stored selfies small (section 24): small-selfies.js, with a package.json and a package-lock.json of its own for sharp
  stickers.js        puts the stickers of the wallet's chat into the database, with a look run that writes nothing and a write run (section 28); since section 44 a sticker can also be a comment under a post of a site
  joy-files.js       puts Joy's two files into the database, with a look run that writes nothing and a write run (section 35)
  license-price.js   prints the record of prices of the business license, writes one price whose first day is still ahead, or takes such a price out again (section 40)
  make-alert-push-key.js  makes this server's key for the phones' delivery services (section 25)
docs/
  schemas.md         the specification: tables, routes, objects, client crypto, variables
  build-plan.md      how it was built

```

Each feature folder owns its router (the paths and their levels), its
handlers (HTTP in and out only), its service (the checks in the spec's order,
returning `ok(status, body)` or `refuse(status, reason)`) and its queries
(the SQL). Every multi-row write is one transaction through
`db/transaction.js`.

## Deferred, by decision

- Inside recovery (`docs/schemas.md` section 12.9): one approval and one
  rejection on a case; revoking a moderator; the meeting link by email;
  limits on opening cases; notifications for case events (moving anos
  with the recovered break-glass seeds was built 2026-11-08, section 14).
- Inside attestation (section 13.9): revoking an attestor, an attestor's
  history of cases; a party deleting or replacing their evidence, other
  content types or larger files; a time limit on open cases, a case on a
  trade whose accounts the masterpod does not know; the meeting link by
  email; notifications for bucket views and key shares; paging on the
  lists. The attestors' app is the wallet's attestor edition (build 3).
- Inside break-glass moves (section 14.9): notifications to the attestors
  when moves are filed, and to the person when the case is decided or
  dismissed (the one for the video call was built 2026-11-11, section 18);
  a move filed after a cancel on the ledger; a dismissal with an effect on
  the ledger; the owner's dispute path, forwarding and a repeat sweep for
  money that lands in an old account after the move.

- Several live sessions per pod.
- Purging pods that never got vouched, and their usernames.
- Removing a member from a room and rotating the room key.
- Editing a listing, a profile or a selfie.
- Push delivery of notifications and messages; the phone polls. (Since
  2026-11-21, `docs/schemas.md` section 25, the four kinds of the
  security alerts also go to the phone and by email. Every other
  notification and every chat message is still polled.)
- Generic encrypted object storage, anoSphere, the anos interface.
- Anti-abuse limits on `/challenge` and `/create-anopod`.
- Removing one passkey; a cap on a pod's passkeys; a name or a date for the
  main passkey (`docs/schemas.md` section 19).
- A route that hands out an account's blob with both pairs, for the screen
  where a person asks for their second key; signing servers that keep
  their own list of passkeys; a limit on how often `/check-signing-passkey`
  may be asked; the masterpod's own passkey check at a moderator's sign-off
  (section 22).
