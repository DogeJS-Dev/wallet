# Changelog

## 0.17.2 (2026-12-03)

### Changed
- Desktop: Home is one full-width column, with Activity under the balance, the same as on a phone.

## 0.17.1 (2026-12-03)

### Changed
- The 20 new free-services phrases are translated in all 12 languages.

## 0.17.0 (2026-12-03)

The free public services connect by themselves and back each other up. Unchanged: keys never leave the device,
every raw previous transaction must hash to its txid before use, sending stays blocked when services disagree on
the chain tip, the cryptography, the vault and storage formats, the build-time CSP, SRI, the service-worker
model, the verification worker, the locale files (the new strings below are in English until the next
translation run).

- **Automatic on mainnet.** With no server set, the wallet uses the free public services by itself, for new and
  existing wallets: no "Use this" press. A wallet whose owner chose a community server or their own server keeps
  it. New setting `freeServices` (settings saved by earlier versions read as on): Servers, "Use your own server
  only" turns it off and removes the free services if they are the current server; "Use the free services"
  turns it back on. A site's payment pop-up connects them too when the wallet has no server.
- **A pool with backups** (`@dogejs/backends` 0.4.0): SoChain and Dogechain.com read, BlockCypher reads and is the
  only one that sends, Blockchair checks the tip. A service that is over its limit or not answering is skipped
  and the next one answers; the failing one is tried again after a minute (longer if it keeps failing). The tip
  is compared between two services of different operators, as before.
- **Plain words.** BlockCypher's over-limit answers cannot be read by a page; they now read as "not answering
  from this connection" instead of a CORS problem. When no free service answers: "None of the free services is
  answering right now. Check your connection; the wallet tries again by itself." When sending is paused: "Sending
  is paused until 10:00. Your payment was not sent; you can try again then." (the payment stays ready to send
  again). The CORS hint remains for your own servers.
- **Server screen and header badge.** One status line ("Free services: SoChain, BlockCypher · sending
  available" or "· sending paused until 10:00") and one quiet line per service from the pool itself (its
  allowance, or when it is tried again): no "88 of 100 left" for a service that is not answering. The header
  badge says "Sending paused" while it is. The disclosure line ("The services see the addresses you look up;
  they cannot move your coins.") is on Home and the server screen.
- **Practice network.** When no community server answers, SoChain's test network is used for the balance and
  history by itself; Send says that sending on the practice network needs a community server.
- **Connection policy.** The runtime `connect-src` adds `https://sochain.com` and `https://dogechain.com` (mainnet)
  and `https://sochain.com` (testnet) to the free services' origins. No other new host.
- New English strings (to translate): `free.freePublicServices`, `free.servicesAnswering`, `free.noneAnsweringShort`,
  `free.sendingAvailable`, `free.sendingPausedUntil`, `free.sendingNeedsCommunity`, `free.leftToday`,
  `free.leftThisHour`, `free.answeringName`, `free.restingUntil`, `free.notAskedYet`, `free.noneAnswering`,
  `free.notAnswering`, `free.sendPausedNotSent`, `free.practiceSendingNeedsA`, `free.disclosure`,
  `free.useYourOwnServerOnly`, `free.useTheFreeServices`, `free.freeServicesAreOff`, `free.badgeSendingPaused`.
  No longer used (kept in the table for the shipped locale files): `free.freePublicServiceBlockcypher`,
  `home.theFreePublicService`, `start.blockcypher`, `start.freeNoAccountOr`, `start.ofFreeRequestsLeft`.
- Tests: 488 -> 497. Changed on purpose: the first-run and practice tests expect the automatic connection and the
  practice fallback (or turn it off for the page where they test the cards), the free card's wording, and the
  connection-policy origins.

## 0.16.2 (2026-12-03)

### Fixed
- Desktop: before a server is connected, Home showed its cards in a narrow left column with an empty right half. The cards now fill the window; the two-column layout is used only when there is activity to show.

## 0.16.1 (2026-12-02)

- Languages: the four strings added in 0.16.0 are translated in all 12 languages.

## 0.16.0 (2026-12-02)

Wallets start on the real Dogecoin network. Unchanged: cryptography, the vault and every storage format (the
settings record is the same; old data opens on the network it was saved with), the request protocols, every
safety check (backup before a receive address on mainnet, fee guards, the typed MAINNET for an existing wallet,
the PIN or password again for site payments), the KDF costs, the build-time CSP, SRI, the service-worker model,
the verification worker (byte-identical), the locale files.

- **No first-run question.** "Create a new wallet" goes straight to the PIN, "Restore from recovery phrase" to
  the phrase, and the wallet is on mainnet; outside a site's pop-up the free public service is connected once,
  as "Real Dogecoin" did. No typed word for a brand-new wallet (none existed); the network is saved before the
  first vault, watch-only file or Ledger account is written. The first screen's server line now says that the
  free service sees your addresses, never your keys.
- **Practice network (testnet) is an opt-in**: a small "Advanced" link on the first screen (only while the
  device holds no wallet), and More, Network on a mainnet wallet (one tap; the wallet locks and reloads). Back
  to mainnet still needs the typed MAINNET. The network badge in the top bar shows on testnet only.
- **A wallet left on testnet by the old default** (testnet, mainnet never turned on, and no server, no server
  answering, or nothing received yet) shows one calm card on Home: "This wallet is on the practice network."
  with "Switch to mainnet" (the typed confirmation, then the backup) and "Not now". Never on mainnet, and not
  when the practice network was chosen on purpose.
- **Practice without a server**: one calm line on Home ("Practice coins need a community server, and none is
  answering right now. Tap Check to try again, or Use your own server to add one.") instead of "No community
  server is answering" plus "There is no free public service for the test network".
- **Strings**: four new English keys (shown in English in other languages until translated): `start.advanced`,
  `start.practiceNetwork`, `home.thisWalletIsOnPractice`, `home.practiceNeedsAServer`. No existing English string
  changed. No longer used but kept, because the shipped locale files hold them (a locale key missing from the
  English table makes the build refuse that language): `start.useRealDogecoinOr`, `start.practiseFirst`,
  `start.chooseWhereTheWallet`, `start.startWithACommunity`, `more.switchBackToTestnet`. Owner:
  `node scripts/translate.mjs --lang es,fr,zh,hi,ar,bn,pt,ru,ur,id,de,ja` (dry run: 4 keys per language, about
  24 requests, about $0.16; with `--batch` about $0.08).
- Tests: new `test/ui-an.test.ts` (10); tests written for the test network start from a store whose settings say
  testnet (`testnetStore()`, the state after "Advanced"); `e2e/run.py` upgrades from the built 0.15.2 (a PIN and
  a password vault on testnet, and a "Real Dogecoin" mainnet vault) and chooses the practice network under
  "Advanced"; `public_e2e.py` follows a practice wallet switched to mainnet; `i18n_e2e.py` checks the Advanced
  screen in every language and width. Default e2e ports 9451-9459.

## 0.15.2 (2026-12-02)

- Desktop: the cards, forms and the tab bar fill the width of the window. Home uses two columns only when there is activity to show beside the balance.

## 0.15.1 (2026-11-30)

- Languages: the string added in 0.15.0 is translated in all 12 languages.
- Translation script: applying reviews no longer writes empty files for languages that are not translated yet.

## 0.15.0 (2026-11-30)

A GUI round: the wallet should feel like a finished phone app. Unchanged: cryptography, the vault and every
storage format, the request protocols and the pop-up sign-in/pay messages, every safety check, the KDF costs, the
build-time CSP, SRI, the service-worker model, the verification worker (byte-identical), the locale files.

- **Pull to refresh**, reworked after testing it by touch on Android and iPhone profiles. The browser's own
  pull-to-refresh (which reloaded the page and so locked the wallet), the sideways "go back" overscroll and the
  bounce are turned off for the page (`overscroll-behavior: none`). The screen follows the finger with resistance
  and a round indicator comes out from under the top bar: its ring fills, "Release to refresh" (with a short
  vibration where the phone has one), it spins while refreshing, then a tick and "Updated 21:14 · block …" or a
  warning and "Could not refresh.", and goes back up. Only a one-finger, mostly downward pull that starts at the
  very top counts. Also on a transaction's screen. Reduced motion: no spinning or sliding, every state still shown.
- **Loading** shows grey placeholders the size of what is coming (the balance, three activity rows) instead of a
  "Loading…" line and a spinner that made the screen jump.
- **Activity** is one card with the days as small headings inside it (was one card per day); a payment not yet in a
  block says "Not in a block yet" under its title instead of "Pending" twice. A new wallet's empty list shows the
  Doge of the app icon, one line and a Receive button.
- **The balance** card is warmer (soft yellow), and a new balance rolls from the old number to the new one in half a
  second (same decimals all the way; off under reduced motion). The refresh icon turns while it works.
- **The app icon** (the orange Doge) on the first and lock screens and in the top bar, instead of the coin mark.
  The lock screen's keypad sits on the page (no box around it); keys, buttons, tiles and rows answer the finger.
- **Bottom tabs**: the active tab's icon sits in a soft yellow pill (was a thin line on the top edge). The lock in the
  top bar is a quiet round button; More's icons are in the brand's soft yellow.
- **Desktop and tablet** (720 px and wider): the wallet is a rounded window on the soft background with the tabs at
  its bottom edge; from 1100 px Home has two columns (balance left, activity right) and other screens keep a reading
  width.
- **Small things**: screens fade in, toasts and the full-screen QR/scanner slide in; the Receive QR code is a little
  larger.
- **New, optional**: a short vibration when the wallet unlocks, a payment is sent, a pull finishes or the address is
  copied (Android; More, Display, "Vibrate on success" turns it off; iPhones have no vibration for web pages). A
  payment on its way (not in a block yet) shows as a number on the installed app's icon (where the system supports
  badges) and in front of the page title; never while locked or with the balance hidden. Home-screen shortcuts of
  the installed app: Receive, Send, Scan (`?go=receive|send|scan`; only these three words are accepted, the address
  bar is cleaned at once, the screen opens after unlock; "Scan" opens the camera where the browser can scan). After
  the wallet locked by itself (idle or hidden), unlocking returns to the tab that was open; the lock button still
  goes to Home.
- **One new English string** (shown in English in other languages until translated): `more.vibrateOnSuccess`
  ("Vibrate on success"). Owner: `node scripts/translate.mjs --lang es,fr,zh,hi,ar,bn,pt,ru,ur,id,de,ja` (dry run:
  24 requests, about $0.11). `home.translate50Px` is no longer used (a CSS value that should never have been a
  string) but stays in the table, because the shipped locale files hold it.
- Tests: new `test/ui-ae.test.ts` (10); `e2e/run.py` upgrades from the built 0.14.2 and checks the app icon in the
  top bar; default ports 9281-9289.

## 0.14.2 (2026-11-30)

- Languages: the three strings held back by the review (Portuguese, German, Japanese) were corrected and are now shown in their language.
- Translation script: `--accept-flagged` puts flagged strings in and keeps the reviewer's note in the meta file for people to check later.

## 0.14.1 (2026-11-30)

- Languages: the four strings added in 0.14.0 are now translated in all 12 languages.

## 0.14.0 (2026-11-30)

Languages polish and a small sweep. Unchanged: cryptography, the vault and every storage format, the request
protocols, every safety check, the KDF costs, the build-time CSP, SRI, the service-worker pinning and update model,
the verification worker (byte-identical), the locale files (as made by the owner's run) and the app icon.

- **Four new English strings** (shown in English in every other language until the next translation run; nothing
  else in the English table changed): `send.isSent` ("= {amount} is sent", was hard-coded English under the amount
  typed in USD), `msg.enterTheText` (was hard-coded), `txfile.inputLine` and `txfile.missing` (the transaction
  file's input line was assembled from English fragments). Owner: `node scripts/translate.mjs --lang
  es,fr,zh,hi,ar,bn,pt,ru,ur,id,de,ja` (dry run: 24 requests, about $0.14).
- **English shown in a translated page** (a string held back in `locales/review/`, or a key newer than the
  translation) is marked `lang="en"`, left to right, and the mark follows a language switch both ways. The
  delete-words field asks for no capitals, and for an English keyboard while those words are shown in English
  (Japanese today).
- **Right to left**: plain-text values of review, transaction and settings rows are `<bdi>`, so "50.00 DOGE"
  no longer reads "DOGE 50.00" in Arabic or Urdu. A shortened address ("DAtWKu…bSat") never wraps in two
  (word joiners around the ellipsis), in every language.
- **Hyphenation** only where it helps: words of 10+ letters in languages written in Latin or Cyrillic letters;
  never in English (as before 0.13.0), Hindi, Bengali, Arabic-script or CJK text ("डि-वाइस" is gone).
  Tab names are never hyphenated.
- **Tall scripts** (Hindi, Bengali and the other Indic scripts, Thai...): the smallest text (captions, chips,
  tab names, hints) is one or two pixels larger and without Latin letter spacing.
- **Settings rows**: label and value wrap as a pair (the value moves under the label) instead of two narrow
  hyphenated columns. Activity rows let a translated kind or detail wrap instead of cutting it. On a phone of
  420 px or less in a translated language, the header keeps "Server OK" as its dot (its words stay in its label)
  and the word next to the coin keeps its size, so a long network badge ("Тестовая сеть") shortens instead of
  covering it; problems keep their words.
- **Language list**: each language's English name under its own name (searchable by either), and no network
  word on the list opened from the first screen.
- **Send**: before the balance has loaded (just after unlocking), the amount step says "The balance is not loaded
  yet." instead of "You can spend at most 0.00 DOGE", and does not go on; the review shows the recipient's address
  in groups of four, as the transaction screen does.
- **Scan to pay**: the camera view closed by itself when the balance finished loading just after Send was opened
  (the form's redraw stopped the camera; seen as a rare timeout in the end-to-end run since 0.12.0). The redraw
  now waits until the camera view closes.
- **Remove this wallet**: the red "not backed up" note was drawn as three narrow columns (heading, sentence,
  button squeezed to one letter per line in German or Japanese); now one paragraph with the button under it.
- **Keyboard**: when the on-screen keyboard opens, the field being typed in is brought into view.
- Tests: new `test/ui-ad.test.ts`; `e2e/i18n_e2e.py` runs the layout checks in every shipped language at
  320/390/820/1280, checks the list (own names, English names, search, current choice), "Show in English" on
  Send in every language and the held-back strings; `e2e/run.py` upgrades from the built 0.13.1 (a language
  chosen there survives the update). Default ports 9261-9269.

## 0.13.1 (2026-11-30)

- Send: when the balance arrives while someone is typing, the form is redrawn without taking the field away: what is typed, the field in use and the cursor position are kept. Before, the cursor left the field and the next keystrokes went nowhere.
- Translation script: fixed terms and one form of address per language (chosen once, kept in the meta file, given to every request); joining spaces are kept; adaptive thinking at low effort; one test request before a batch is created.

## 0.13.0

Languages. Unchanged: cryptography, the vault and every storage format, the request protocols (the text a site
asks you to sign stays English, it is part of the protocol), every safety check, the KDF costs, the build-time
CSP (byte-identical), SRI, the service-worker pinning and update model, the verification worker
(`verify-worker-bc4ef4794f39.js`, byte-identical).

- **String table**: every visible string moved to `src/strings/en.json` (about 1,520 keys, by a one-time
  codemod adapted from the Shop's, then checked by hand) with translator notes (`en.notes.json`), a translation
  guide (protected terms, glossary, safety-critical keys) and the language list (`languages.json`: English and
  the owner's 99 languages, native names, right-to-left flags). New `src/lib/i18n.ts`: `t()` with named
  placeholders, CLDR plurals, English fallback per key, FSI/PDI isolation of inserted values in right-to-left
  languages, `Intl` dates and counts with Latin digits (counts without a thousands separator outside English).
  New `test/strings.test.ts` and `test/scan-strings.mjs` (adapted from the Shop) fail on hard-coded text,
  unknown or unused keys and keys without a note.
- Text-dependent logic made language-independent: the activity row's short state, the community-server card,
  the typed delete words (translated; the English words are always accepted), English plural hacks in
  sentences ("minute(s)", "Word(s) … is/are") replaced by plural entries, English fragments inside sentences
  ("receive"/"change", "pending", "online", "tomorrow") moved to the table.
- **More, Language** (searchable, native names, English first), a small language button on the first and lock
  screens, first choice from `navigator.languages`, the choice kept as `ui:language` (absent: as before),
  switching in place without a reload, "Translated by machine. English is the original." with a link,
  "English" button on the safety screens.
- **Build**: `locales/<code>.json` that pass the check (`scripts/i18n-check.mjs`) with at least 95% of the keys
  are built as `locales/<code>-<hash>.json`; their SHA-256 map is compiled into the app; listed in SHA256SUMS,
  build-info.json and the build hash. TEST builds only: `--test-locales DIR`, `--test-locales-unchecked DIR`.
- **Service worker**: translation files are cached on first use after a SHA-256 check (not downloaded at
  install); an update brings the languages already used along.
- **CSS**: logical properties (start/end) for right to left, mirrored arrows, keypad and data left to right,
  long words wrap, tall scripts get more line height, the header badge may shorten with an ellipsis; fixed
  two things that only showed in right to left (an over-constrained hit area, the skip link's position).
- **Scripts**: `scripts/translate.mjs` (Claude API; key only from `ANTHROPIC_API_KEY`; batches of keys with
  notes; strict JSON through structured outputs; every string checked; failed keys retried; independent review
  of the safety-critical strings into `locales/review/<code>.json`; incremental by source hash; resumable;
  `--dry-run`, `--check`, `--batch`, `--apply-reviews`), `scripts/pseudo-locales.mjs`. Owner guide:
  `docs/TRANSLATING.md`.
- **Tests**: 427 -> 459 unit/jsdom tests (new: `strings`, `i18n`, `i18n-hostile`, `translate` against a fake
  API); new `e2e/i18n_e2e.py` (218 checks); `e2e/run.py` (418 checks) upgrades from the built 0.12.0 and waits
  for Send's own redraw before typing (a timing race of the test, seen twice this round).

## 0.12.0

Durability and everyday-use round. Unchanged: cryptography, the vault and every existing storage format,
the request protocols, every safety check (fee guards, `requirePrevTx`, wrong-network refusal,
servers-disagree block, pre-broadcast re-verification, PIN limiter and KDF cost, auto-lock, typed MAINNET
for switching an existing wallet, backup before an address on mainnet, the PIN/password re-ask on
mainnet payment sheets), the build-time CSP, SRI, service-worker pinning and update model, the
verification worker. No new way to export keys; no new stored personal data.

- **Where the wallet is kept**: persistent storage asked again at every start with a wallet; More, This
  device says where it is kept, "Protected" or "Not protected", installed or not, with "Ask the browser to
  keep it"; a "Where is my wallet kept?" explainer (Welcome, More); "Install the wallet first" leads the
  first run in an iPhone/iPad browser tab (skippable, `ui:install-first-skipped`); the installed app with
  no wallet says a wallet made in Safari stays there and can be restored; on mainnet the unfinished
  backup becomes an urgent red card (the one main action) while storage is not protected or the wallet
  runs in an iPhone/iPad tab. New `src/lib/durability.ts`, `src/ui/views/storage.ts`.
- **After unlocking**: the balance and history last seen by this page show at once, "As of 10:42 ·
  updating…", from memory only (`Snapshot.asOf`); never usable to send; forgotten on removal.
- **Home**: pull to refresh; automatic refresh backs off after failures (2, 4, 8, at most 15 minutes) and
  waits for the free service's pause; refresh on coming back online or to the front.
- **Free service allowance** shown only when a quarter or less is left (or paused).
- **Receive**: note for the payer (BIP21 `message`), "Share request", "Check if paid" (on demand).
- **Send**: amount in DOGE or in the chosen currency (converted, rounded down to 0.01 DOGE; reviewed in
  DOGE). Payment progress (signed, accepted, in a block, settled) on the done and transaction screens.
- **Transaction screen**: grouped recipient address, readable date, Share receipt / Print (public chain
  data only; new `src/lib/receipt.ts`).
- **Pop-ups**: value in the chosen currency on the pay sheet; the site's window is brought forward after
  an answer; Pay refuses when the site's page was closed; a payment sent while it closed keeps the window
  open with its id.
- **One sender at a time** (Web Locks `dogejs-wallet-send`) and a line when the wallet is open in another
  tab (`BroadcastChannel`).
- **Update prompt** waits while a payment, a site's request, the backup or a PIN change is on screen.
- **Lock**: "Wrong PIN. 4 tries left." from the first miss; Auto-lock choices explained.
- **Display**: larger text, stronger contrast (and `prefers-contrast: more`).
- Tests: 401 -> 427 (new `test/ui-ab.test.ts` (22); `ui-payreq` +4; changed: `ui-polish` wrong-PIN
  wording, `ui-public` the allowance line is hidden while plenty is left). e2e: versions, ports 9231-9239,
  upgrade from the built 0.11.0; the after-print storage check looks for neighbouring phrase words (single
  words gave false alarms inside base64 and on the JSON key "network").

## 0.11.0

Everyday-use round. Unchanged: cryptography, the vault and every existing storage format, the request
protocols, every safety check (fee guards, `requirePrevTx`, wrong-network refusal, servers-disagree block,
pre-broadcast re-verification, PIN limiter, auto-lock, backup before an address on mainnet), the
build-time CSP (byte for byte), SRI, service-worker pinning, the verification worker, KDF costs.

- **First run: "Use real Dogecoin or practise first?"** instead of testnet/mainnet words. Asked only while
  no wallet of any kind exists and the wallet is on the test network, never in a site's pop-up.
  "Real Dogecoin" sets mainnet exactly as the typed confirmation does (`chooseStartNetwork`) and then
  connects the free public service once by itself, through the same checks as "Use this". Switching an
  existing wallet still needs the typed MAINNET word. No network badge on the first two screens.
- **Home**: Hide balance (balance and activity amounts; `ui:hide-balance`); optional value in USD, CAD,
  EUR, GBP or AUD (More, Display; off by default; CoinGecko via `shared/rate.ts`, never asked while off;
  `ui:fiat`); activity grouped by day, search, filters, "Download activity (CSV)"; one line explaining
  "Reported" with the free service; the free service's pause is a calm line, not an error.
- **Send**: "Paid before" (from the history; no address book is stored), "Send all" (was "Max"), the value
  under the amount, the review as one sentence above the rows, plainer fee-check words.
- **Receive**: "Offline" only when offline or the last refresh failed (it showed while loading); "Copied"
  on the button; full-screen QR code on tap.
- **Update prompt**: plain words; build hashes under "Check the build".
- **iPhone**: 16 px text in fields on touch screens (no zoom on focus), `100dvh`, safe-area padding.
- **Runtime CSP narrowing**: adds `https://api.coingecko.com` only while a currency is chosen (choosing
  one reloads the app). Build-time policy unchanged.
- New `src/lib/activity.ts`, `src/lib/display.ts`; `chooseStartNetwork` in `settings.ts`.
- Tests: 394 -> 401 (new `test/ui-aa.test.ts`; five jsdom tests now answer the first-run question;
  `ui-secrets` clicks "Send all"). e2e: the question, the update prompt's details, upgrade from the built
  0.10.0, ports 9181-9189; `public_e2e.py`: the "Real Dogecoin" path.

## 0.10.0

The free public service on mainnet. Every existing protection is kept: testnet by default, the typed
MAINNET confirmation, the network check, `requirePrevTx` and `verifyUtxo` on every coin, the review and
pre-sign/post-sign checks, one broadcast per signed transaction, the vault and every storage format.

- **"Free public service (BlockCypher)"** above the community servers on mainnet (home card and "Connect
  your server"): probed like them (chain name, tip compared with Blockchair; no address sent), selected only
  by "Use this", then checked like a typed URL. Backend: `PublicServiceBackend` from `@dogejs/backends` 0.3.0,
  one per page. Stored as an ordinary server URL (`https://api.blockcypher.com/v1/doge/main`).
- **Within the free allowance** (3/s, 100/h, 1000/day per IP, counted in `localStorage` and shared with the
  other DogeJS pages): small address gap (3 receive, 1 change) after one full scan per network (none for a
  phrase made on this device: `createFromPhrase(..., { fresh: true })` from the create path), one history
  request per address, unspent lists reused while an address is unchanged, receive watcher every 5 minutes and
  sent payments every 2 minutes; a refresh the hour cannot cover is not started. "Paused to stay within the
  free service's limits. Resumes at 3:00 PM." on Home; "N of 100 free requests left this hour." in Settings,
  Servers. Costs: fresh connect 5 BlockCypher + 1 Blockchair; refresh without news 4-5; send 1 (broadcast).
- **Confirmations** are "Reported by server" with this service (no headers): the check is shown as "Not
  available" and never runs.
- **Sending**: previous transactions are fetched again from Blockchair before signing when it can be asked
  (`crossFetchRawTransaction`), still hash- and output-checked; a disagreement between the two services
  blocks the send; the broadcast's txid must equal the one computed on the device (checked by the backend
  and by the send flow). No fee hint from the default rate.
- **Disagreement**: tips that differ (same height other hash, or more than 3 blocks apart) put the wallet in
  "Your servers disagree" (sending blocked).
- **CSP**: build-time policy unchanged. The runtime `connect-src` narrowing adds, on mainnet only, the two
  fixed origins `https://api.blockcypher.com` and `https://api.blockchair.com` (like the community origins
  since 0.5.0), and when the free service is your server both are your endpoint origins.
- **Testnet**: nothing changes; "There is no free public service for the test network." on the home card and
  "Connect your server".
- `RATE_LIMITED` errors read "Paused to stay within the free service's limits. Resumes at ...".
- Build: `--test-public FILE` (test builds only) points the free service at local fakes.
- Tests: 374 -> 394 unit and jsdom tests (new `public-service.test.ts` 18, `ui-public.test.ts` 2). New
  end-to-end `e2e/public_e2e.py` with `e2e/fake-public-server.mjs` (captured response shapes); `e2e/run.py`
  now starts from the built 0.9.1 for the upgrade test and gives its test build a fake free service.
- `@dogejs/backends` pinned to 0.3.0.

## 0.9.1

Polish round: one finished app after seven feature rounds. No new feature. Unchanged: cryptography,
the vault and every storage format, the request protocols, every safety check, the CSP (byte for
byte), SRI, service-worker pinning and the verification worker.

- **One primary action per screen.** Home: Send is the one yellow tile (Receive is secondary; with no
  server neither is, and "Use this server" is the action). The backup card's "Back up now", Pay
  many's "Add these rows" and the community card's "Use this server" on "Connect your server" are
  secondary buttons.
- **Fixed:** the "Done" button after the backup check was drawn at 32 px (a `.done-card .big` rule
  reached buttons); the sign-in sheet's address chooser was clipped at 390 px; a payment in progress
  showed its internal state ("unknown") on its detail screen; Receive without a server said
  "Offline"; the watch-only setup showed a step bar for a server step removed in 0.7.0; the bottom
  navigation disappeared on "Connect your server", "Switch to mainnet" and "Remove this wallet";
  "Sent, waiting for your server..." was cut off; long addresses wrapped with two characters on
  their own line; tabular figures on the whole page widened hyphens ("6 - digit") in some fonts;
  the strength line repeated the password error.
- **Words:** "password" everywhere on screen (the older screens said "passphrase"; the stored method
  is still `passphrase`); one wording for a wrong PIN on every screen ("Too many wrong PINs. Try
  again in 0:56."); headings without full stops ("Sent", "Paid 5 people"); no "..." on list rows;
  "Your servers disagree" as the title wherever sending is blocked by it; plainer server and
  device texts; "Offline. Balance from 10:42." when the browser is offline; About no longer says
  the phrase is "shown once".
- **Look:** icons for "Confirmation checks" (badge) and "Hardware wallet (beta)" (USB) instead of
  repeating the shield and key; a backspace key on the PIN keypad instead of the back chevron;
  44 px touch areas for small buttons, the server status, the row delete buttons and summaries
  (the look is unchanged); a 560 px column on wide screens; no empty "Activity" box under the
  server card.
- **Code:** removed `shortId`, a `.scan-box` rule, a duplicate `.scan-video` rule and an unused e2e
  helper; `focusStep` (send, Pay many) and `wrongPinText` (unlock, backup, payments, Change PIN)
  shared.
- **Repository:** LICENSE, THIRD_PARTY_LICENSES (qrcode-generator, the @dogejs/core and @dogejs/node
  notices, the coin image; the build copies it into the app instead of composing it),
  package.json metadata (repository, homepage, bugs, keywords, author, files; no status words in
  the description), README in the common order with a Status section.
- Tests: `test/ui-polish.test.ts` (6), `test/repo.test.ts` (7). Changed: wording in
  `ui-secrets`, `ui-paymany`, `ui-hardware`, `vault`, `misc` (no check removed). e2e: "Password"
  labels, headings, 0.9.1 versions, upgrade from the built 0.9.0.

## 0.9.0

Pay many (batch payouts): pay up to 500 people in one transaction. Unchanged: the CSP (byte for
byte), SRI, service-worker pinning, the verification worker (byte-identical), the vault format,
every existing send-path check.

- `lib/payout.ts`: `parsePayoutFile` (the CLI's CSV dialect), `parsePayoutPaste` (commas or tabs,
  header optional), `checkPayout` (per-row errors, duplicates, own addresses, totals in koinu,
  balance, limits), `estimatePayoutFee`, `templateCsv`, `listTemplateCsv`, `receiptCsv`, `csvEscape`.
- `lib/send.ts`: `SendRequest.payments` and `duplicatesConfirmed`, mode `batch`, `Review.payments`,
  `MAX_PAYMENTS` (500), `checkPayments`; `preSignCheck`/`postSignCheck` compare every output with
  the reviewed list (one rule for every mode); `SendFlowDeps.isOwnChange` (the wallet re-derives
  the change address before the outbox); a batch is refused with a device signer (`NOT_AVAILABLE`);
  `NON_STANDARD` from the builder becomes `TOO_LARGE` in plain words. New error codes `TOO_MANY`,
  `TOO_LARGE`, `DUPLICATE`, `NOT_AVAILABLE`.
- `OutboxEntry.payees` (count only). `HistoryEntry.paid` (outputs to others, for sends with 2+).
- UI: screen `paymany` (More > Pay many; link on Send), activity "Paid N people" with a
  disclosure, transaction detail lists the payments.
- e2e: `paymany_test`; the fake Esplora takes `--addresses mainnet`; default ports 8930-8938;
  upgrade test from the built 0.8.0.

## 0.8.0

Hardware wallet (beta): a Ledger account, OFF by default. Built to Ledger's published protocol; not
yet confirmed on a real device. Unchanged: the CSP (byte for byte), SRI, service-worker pinning, the
verification worker (byte-identical), every send-path check, the vault format.

- Settings `hardwareWallet` (default false; settings from 0.7.0 read as false). Screens `hardware`
  (toggle, the one status note, Connect Ledger, unavailable without WebHID) and `ledgercheck`
  (device check and report).
- Ledger account: stored record `dogejs-ledger-account` v1 (key `ledger`, public data only, checksum),
  path `m/44'/3'/0'` on both networks; `Wallet.setupLedger`, `hasLedger`, `hardware`,
  `signMessageOnDevice`; `AccountView` takes an optional path; `DerivedAddress.publicKey`.
- Send: `preSignCheck` / `postSignCheck` split out of `signReview` (same checks); `SendFlow` accepts
  a `deviceSigner`, a `device` state with progress, and returns to the review with `deviceError`
  when the device fails; `Review.changeKeyIndex`. The signed bytes are checked again after the
  device, whatever it returned.
- Receive "Show on your Ledger"; Send "Confirm on your Ledger" with what the device should show.
- Payment requests and sign-in requests from sites are refused politely for a Ledger account.
- Build: `--test-ledger-sim` (test builds only) bundles the simulated Ledger behind a fake
  `navigator.hid`; the production build is checked to contain none of it.
- New dependency: the workspace package `@dogejs/ledger` 0.1.0 (no third-party code).

## 0.7.0

Three features for wide adoption: shorter setup with the backup later, scan to pay, and payments
requested by other sites. Unchanged: the CSP (build-time policy byte for byte, the runtime
`connect-src` narrowing), SRI, service-worker pinning and the "Install update" model, the
verification worker (byte-identical), the PIN attempt limiter, auto-lock, testnet default, the vault
envelope header and KDF parameters, every send-path check.

- **Shorter setup.** Create = Welcome -> choose a PIN (twice) -> the wallet is ready. No phrase
  screen and no server step before the wallet opens; "Restore from recovery phrase" stays on
  Welcome. The server step became the home screen's "Connect a server" card (the same community
  servers, probe and "Use this server", plus "Use your own server"); probe results are reused for
  5 minutes.
- **Back up your wallet** (`backup` screen, a card at the top of Home and a dot on More until done):
  the phrase is shown only after the PIN or password is entered again (`Wallet.revealPhrase`, through
  the attempt limiter), then the existing phrase screen (Print, Save a copy) and the 4-word check.
  `Wallet.completeBackup` checks the answers itself against the phrase in the vault and only then
  rewrites the vault without the phrase. Rules, enforced in code and tested: on **mainnet** a wallet
  that is not backed up shows no receive address ("Back up first"), no xpub export and shares no
  address in a sign-in; on testnet everything works and the card stays; removing an un-backed-up
  wallet warns. Restored wallets and all wallets made before 0.7.0 are backed up.
- **Vault payload 0x02** (security model change): the 64-byte seed cannot give the phrase back, so
  a wallet created with "backup later" also keeps the phrase entropy (16-32 bytes) **inside the same
  AES-GCM ciphertext** (`0x02 || seed || entropy`). The envelope header is unchanged and nothing new
  is stored in the clear; the ciphertext is 32 bytes longer, which shows that the backup is not done
  (this is how the state is read, without a separate flag). After the check passes,
  `resealWithoutPhrase` rewrites it as payload 0x01 (seed only, the 0.1-0.6 format) with the same key
  and a fresh nonce, self-checked. Changing the PIN or password keeps the phrase in the new vault.
  0.6.0 cannot read a 0x02 vault (it would say "not readable"); the service worker never downgrades.
- **Scan to pay** (Send): a "Scan QR code" button opens a full-screen camera view (rear camera,
  framing guide, torch when the camera has one, Cancel, Escape) using the browser's own
  `BarcodeDetector`; no decoder is bundled. `dogecoin:` links (address, amount, label, message) and
  plain addresses are read; other schemes and addresses of the other network are refused; with an
  amount the payment goes straight to the review (which still needs the tick and "Confirm and
  send"). Camera refused or missing: "Choose a photo of the code" (BarcodeDetector on the image)
  and "Paste the payment link". Browsers without BarcodeDetector (desktop Chrome on Linux and
  Windows, Firefox, Safari): the "Paste the payment link" field. The camera stops whenever the view
  closes. No CSP change: `getUserMedia` and a MediaStream in a `<video>` are not governed by it.
- **`web+dogecoin:` links** (manifest `protocol_handlers`, `./?pay=%s`): an installed app in
  Chrome can be chosen for `web+dogecoin:` links; the link is removed from the address bar at once
  and opened in Send after unlock. Chrome does not let a website claim the plain `dogecoin:` scheme
  (it is not on the HTML safelist), so links from `<doge-pay>` still open the system's wallet app.
- **Payment requests from other sites** (docs/PAY-REQUEST.md, `src/lib/pay-request.ts`,
  `src/ui/views/payreq.ts`): the second and last request type the pop-up accepts. Validated
  (origin from `MessageEvent.origin`, address of the named network, amount a koinu digit string
  from 0.01 DOGE to MAX_MONEY, lengths, exact keys); wrong network refused without telling the site;
  one request per window, `busy` while another wallet window has one open (Web Locks). Approval
  sheet with the site large, amount, full grouped address, fee, total and balance after; Pay /
  Cancel armed after 0.7 s; mainnet asks for the PIN or password again. The payment goes through
  the normal `SendFlow` with every guard. Answers `{ txid }` or `rejected` / `refused` (reason) /
  `busy` / `failed` / `unclear`, to the opener origin only.
- Tests: 252 -> 291. New `backup.test.ts` (11), `pay-request.test.ts` (9), `ui-payreq.test.ts` (10),
  `ui-scan.test.ts` (9). Changed: `ui-secrets.test.ts` (create -> PIN -> home -> Back up now -> PIN
  again -> phrase -> check; the vault sizes before and after), `ui-onboarding.test.ts` (no server
  step; the community card on Home). e2e: the new setup and backup, scan with Chrome's fake camera,
  a shop page on another origin paying through the pop-up, upgrade from the built 0.6.0. Default e2e
  ports 8900-8907.

## 0.6.0

Sign-in requests from other sites (docs/SIGNIN-REQUEST.md). Unchanged: CSP (build-time policy byte
for byte, runtime narrowing), SRI, service-worker pinning and the "Install update" model, the
verification worker (byte-identical), vault formats, PIN limiter, auto-lock, testnet default, all
send-path checks.

- **`src/lib/signin-request.ts`**: the validator (`checkSigninRequest`), the challenge writer
  (`challengeText`, byte-identical to `@dogejs/signin` `createSignInMessage`) and a strict parser
  (`parseChallengeText`). Refuses: malformed or unknown fields (so no arbitrary text and no
  transactions), insecure or opaque origins, a domain other than the requesting origin's host, a
  URI on another origin, another network, no expiry, expired, not yet valid, expiry more than 24 h
  away, oversized requests (request 4,096; statement 512; URI 512; resources 8; text 2,048).
- **`src/ui/signin-bridge.ts`**: active only with `window.opener`. Posts `dogejs-wallet:ready`,
  accepts messages only from the opener, one request per window (`busy` after), answers once to the
  request's origin only; `pagehide` answers `rejected`. A wrong-network refusal is answered as
  `rejected` so the site does not learn the wallet's network.
- **Sign-in request screen** (`signin`): refusal in plain words (no unlock needed); "Create a wallet"
  when there is none, with a banner on the welcome screen and a return to the request after creation
  (the server step is skipped); a banner on the unlock screen; approval sheet with the site large,
  its origin, the address shared (chooser when there are several receive addresses), network,
  statement, the full text, and Sign in / Cancel armed after 0.7 s; green check, then the window
  closes. `AppEnv.closeWindow`.
- Tests: 207 -> 252 (`signin-request.test.ts` 36, `ui-signin.test.ts` 9). e2e: a relying-party page
  on another port signs in through the production build in a popup (create, unlock, cancel,
  phishing refused), and the upgrade test now starts from the built 0.5.0 with a PIN vault and a
  passphrase vault. Default e2e ports moved to 8890-8897.

## 0.5.0

Three owner requests, plus the coin mark. Unchanged: CSP (build-time policy byte for byte), SRI,
service-worker pinning and update model, the verification worker (byte-identical), network checks,
server agreement and the disagreement block, verification states, fee guards, `requirePrevTx`,
auto-lock, testnet default, the mainnet confirmation, the passphrase vault format.

- **Recovery phrase: Print and Save a copy.** Print uses a print-only sheet (title, date, network,
  24 numbered words, three instruction lines); nothing else on that screen prints. Save a copy
  downloads `dogejs-recovery-phrase.txt` from an in-memory Blob whose URL is revoked right after
  the click; a follow-up card says "File saved. Print it, then delete the file." with an optional
  checkbox. The guidance now recommends paper, then deleting any file and emptying the trash, never
  cloud storage, email, chat or photos (replaces "no photo, screenshot, file, email or chat").
  The seed-leak test now allows exactly these two sinks and also scans storage, server requests and
  the URL.
- **6-digit PIN with a keypad**, the new default (passphrase still available: "Use a password
  instead (stronger)"). Weak PINs refused. Unlock auto-submits on the sixth digit; shake and "Wrong
  PIN", green check on success. Vault envelope gains an optional, authenticated `"method":"pin"`
  (absent = passphrase: 0.1-0.4 vaults open unchanged); PIN vaults use 11,000,000 PBKDF2
  iterations (stored per vault; read bound 40,000,000). Stored attempt limiter for PIN vaults: 5
  free tries, then 1 min, 5 min, 30 min, 2 h; survives reloads; resets on success; never erases.
  More > PIN and password: Change PIN, Switch to a password, Switch to a PIN, Change password
  (`Wallet.changeLock`, `verifyLock`).
- **Community servers** (`src/lib/community-servers.ts`: QED testnet and mainnet demo instances),
  probed on "Connect your server" (network check, 8 s limit), used only after "Use this server".
  "Set up later" opens the wallet in a "No server connected" state (receive works; balance card
  "Connect a server to see your balance"; top bar "No server"); a normal unlock no longer forces the
  server screen. The runtime `connect-src` narrowing also lists the current network's built-in
  community origins. The empty-URL message appears only after trying to save.
- Coin image (`icons/coin-96.png`, `icons/coin-128.png`) as the top-bar and hero mark; PWA icons
  unchanged.
- Build: `--test-community FILE` (test builds only) replaces the community list for e2e tests.
- Tests: new `pin-lock`, `community`, `ui-onboarding`; `ui-secrets` extended; e2e 215 checks.

## 0.4.0

Interface overhaul. No change to wallet logic, cryptography, the vault format, settings format,
the CSP, SRI, the service-worker update model, network or verification behaviour, or any safety
check (fee guards, `requirePrevTx`, wrong-network refusal, servers-disagree block, failed-check
exclusion, auto-lock, testnet default, the mainnet confirmation step).

- New visual system: system fonts, 8px grid, cards with thin borders and soft shadows (16px radius),
  one accent colour (yellow) for primary actions, calm success/pending/error pills, tabular
  numbers, polished light and dark themes. Theme colour is now the top bar colour (`#FFFBEF` light,
  `#16110A` dark).
- Clean top bar instead of the yellow header: logo mark, network badge ("Testnet" / "Mainnet",
  a calm badge, no red banner), server status dot with text, lock as an icon button with a label
  for screen readers. The footer is gone.
- Bottom navigation (Home, Receive, Send, More) on the main screens; centred 480px app column on
  wide screens.
- Home: balance as the hero number (thousands grouped), pending/reserved/held lines under it,
  Receive and Send as two equal buttons, activity as one list card (icon, title, date and state,
  amount, one status pill).
- More: grouped list with chevrons; each setting opens its own page (`settings` screen with a
  `section` parameter).
- Send: slim stepper ("Step 2 of 5 · Amount"), review sheet with the total row and the details
  collapsible, calm second-check result. Transaction detail: rows, and the confirmation check as a
  one-line result with "What was checked" collapsible.
- Servers disagree, wrong network and failed confirmation checks are inline cards with an icon, one
  sentence and one action. Badge texts: "Reported", "Verified" / "Verified (weak)", "Not verified",
  "Check failed".
- Wording: removed status disclaimers and playful labels from every screen. The mainnet switch keeps
  its typed confirmation, now the word `MAINNET`.
- Tests: updated only where they read removed wording or changed markup (theme tokens, mainnet word,
  navigation through More, badge texts); all security tests unchanged and passing.

## 0.3.0

Verified confirmations. Uses `@dogejs/node` 0.2.0 (`@dogejs/node/verify`, new workspace
dependency) in addition to core 0.3.0 and backends 0.2.0. Still experimental, testnet by default,
not audited, never run against a real indexer or the real network.

- For every confirmed transaction the device checks the merkle proof, that the header is the block
  the server named, up to 6 following headers linked by hash, and scrypt proof of work (AuxPoW in
  full) for each, plus checkpoints, Core's difficulty rule inside the window and, on mainnet, a
  1/16 difficulty floor against the newest checkpoint. See README section 10 for the exact threat
  model and what is not checked.
- Scrypt runs in a Web Worker (`verify-worker-<hash>.js`), SHA-256-checked by the app before it
  starts and pinned by the service worker; CSP unchanged.
- States per transaction: Server says / Checking / Verified (N blocks) / Not verified (reason) /
  Verification FAILED. A FAILED transaction's coins are left out of the balance (shown as "Not
  counted"), cannot be spent by Send or Max, and block a transaction file that spends them.
- Badges on history rows and the transaction screen, a "Checked on this device / Not checked" list,
  a plain-language explainer screen ("What does this mean?"), a Settings toggle (on by default).
- Hard caps: 12 headers per check, 100 proofs and 300 headers per unlocked session, capped response
  sizes; cache in memory until lock.
- New settings field `verifyConfirmations` (missing = on). Vault unchanged.
- Build: `--test-rules regtest-for-testnet` for end-to-end tests only (refuses the site folder).
- Tests: 180 unit tests in 17 files (0.2.0: 143 in 14); headless-Chrome e2e extended to cover a
  lying server in every way, the production build's real testnet rules, and the 0.2.0 -> 0.3.0
  upgrade.

## 0.2.0

Uses `@dogejs/core` 0.3.0 and `@dogejs/backends` 0.2.0. Still experimental, testnet by default, not
audited, never run against a real indexer or the real network.

### Sending
- "Max" sends every confirmed coin with core's sweep (`sweepTo`); the wallet's own fee computation
  must match the builder's exactly.
- "Take the fee from the amount" (core's `subtractFeeFrom`). The review states what the recipient
  receives, the fee, what leaves the wallet and the change, and any change top-up.
- Second, independent fee check with core's `checkTransactionFee` when the review is made, right
  before signing (no key is touched if the transaction changed) and on the signed bytes.
- Send is a sequence of steps (recipient, amount, review, sending, done) with inline validation. The
  recipient field accepts a `dogecoin:` payment link (pasted, or scanned where `BarcodeDetector`
  exists). A fee speed hint appears only when the server reports fee estimates.
- Sent payments are followed by txid (`watchTransaction`) instead of watching the recipient
  address; pending, confirmed and reorganized states show on the done screen, in the activity list
  and in the new transaction detail view.

### Servers
- Network check: every server must report the wallet's network (genesis block hash) before it is
  saved and before it is used; otherwise it is refused with a plain message naming it.
- With two or more servers and agreement 2+, address histories must agree too. A disagreement shows
  a "your servers disagree" state that explains why and blocks sending until they agree.
- Per-server health from the watchers' `poll` event (last successful check), in the header (dot and
  text) and in Settings.
- History is built from listed transactions with inputs: no more raw download per history
  transaction. Coins held and spent are still verified against their previous transactions.
- Behaviour change: a server that answers a coin's raw transaction with another transaction no
  longer fails the whole refresh; that coin is left out of the balance and reported (as for any coin
  that fails verification).

### Files
- Transaction files: open `dogejs-tx` v2 and the older formats core reads, review (problems,
  warnings, which inputs are yours, outputs, fee check), sign this wallet's P2PKH inputs, save v2.
  Requires every previous transaction (file or server), checks the fee at the wallet's own rate.
- Watch-only: `dogejs-watch-only` v1 export, and watch-only wallets set up from it (no keys; they
  write unsigned transaction files).

### Interface
- Phone-first redesign: home with balance and pending shown separately, big Receive and Send,
  recent activity with readable states; progress steps in onboarding; numbered recovery-phrase grid
  with an "I have written these down" gate; quiz feedback that says whether a word is misspelled or
  in the wrong place without revealing it; large QR with Share; settings in sections; empty,
  loading, offline and error states; toasts; screen changes move focus and are announced.
- Light and dark themes follow the system setting (both checked against WCAG AA in tests);
  reduced motion respected; centred column on desktop.
- Install hint only when the browser offers installation, or a short iOS Safari explanation; never
  again once dismissed.

### Compatibility
- Vault envelope and KDF parameters unchanged (v1, PBKDF2-SHA-256 600,000). Settings v1 unchanged.
  Data written by 0.1.0 opens in 0.2.0 (tested in unit tests and in Chrome through the pinned update).
- Service worker protocol unchanged; the 0.1.0 -> 0.2.0 update still waits for "Install update".

## 0.1.0

First version: create/restore, receive, balance and history, send and sweep with an outbox, message
signing, xpub export, encrypted vault, strict CSP, SRI, pinned service worker, auto-lock.
