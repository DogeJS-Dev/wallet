# @dogejs/wallet

> The full reference. The short overview, screenshots and status are in the [README](../README.md).

DogeJS Wallet: an installable Dogecoin light wallet (PWA) made only of static files. Keys are made
and encrypted on your device, payments are built, checked and signed there, and confirmations are
checked in the browser against block headers and their proof of work. It is served at
<https://dogejs.com/wallet/app/> and can also run from a copy you downloaded and checked.

The wallet uses `@dogejs/core` (keys, HD derivation, transactions, fee guards, signing, transaction
files), `@dogejs/backends` (Esplora client, network check, agreement between several servers),
`@dogejs/node/verify` (merkle-proof, header and proof-of-work checks, in a Web Worker) and
`@dogejs/ledger` (hardware wallet, beta). There is no DogeJS server: you choose the server that
reads the chain. On mainnet, with no server set, the wallet uses the free public services by itself (0.17.0:
SoChain, Dogechain.com, BlockCypher and Blockchair, with automatic fall-back from one to the next); you can
choose a community server or your own at any time, or turn the free services off ("Use your own server only").

## Install

The wallet is an app, not a library. Build it from this repository (the DogeJS libraries it bundles are installed from their git tags):

```sh
npm install
npm run build       # writes dist/ (set WALLET_OUT to choose another folder)
```

To build into a checkout of the website repository instead: `SITE_DIR=../website npm run build:site` (it writes `site/wallet/app`).

The output folder is the whole app: `index.html`, one hashed script and stylesheet (with SRI), the
verification worker, the service worker, icons, `THIRD_PARTY_LICENSES.txt`, `build-info.json` and
`SHA256SUMS`. Serve it from any static host over HTTPS (or `localhost`).

## Quick example

Build, check the result, and open it:

```sh
npm run build
cd dist && sha256sum -c SHA256SUMS      # every file OK
python3 -m http.server 8000                          # then open http://localhost:8000/
```

The build is reproducible: the same sources give the same `buildHash` (printed by the build and
stored in `build-info.json`; the About screen shows it too), so you can compare a downloaded copy
with the published one. The wallet starts on the real Dogecoin network (since 0.16.0); choose a PIN and
it is ready. The test network ("Practice network (testnet)": free test coins with no value) is an option
under **Advanced** on the first screen and in More, Network.

## API overview

There is no programming interface: the package is the app. What it does, screen by screen:

- **Set up**: create a wallet by choosing a 6-digit PIN (or a password), or restore one from a 12 to
  24-word recovery phrase, or set up watch-only from a file. A new wallet is on the real Dogecoin network
  and connects the free public service by itself (0.16.0; the first screen says the service sees your
  addresses). "Advanced" on the first screen chooses the practice network instead. A **Back up your wallet** card on
  Home leads to the recovery phrase (Print, Save a copy) and a 4-word check. On mainnet, no receive
  address is shown before the backup.
- **Home**: balance (with "Hide balance" and, if you choose a currency, its value), Receive and Send,
  activity grouped by day with search, filters (All, Received, Sent) and "Download activity (CSV)",
  plain states (Pending, n of 6 confirmations, Reorganized, Dropped) and a confirmation-check badge,
  payments in progress, and a transaction detail view. Without a server, a "Connect a server" card with the community servers.
- **Receive**: QR code (tap for a full-screen code), address, Copy (the button says "Copied"), an
  optional amount and note for the payer, "Share request", "Check if paid", new address.
- **Send**: recipient (paste, scan a QR code with the browser's `BarcodeDetector`, paste a
  payment link, or tap someone under "Paid before"), amount (Send all, take the fee from the amount,
  the value in your currency if chosen), a review that reads as one sentence above every line, with
  the second fee check, then one broadcast; the payment is followed to 6 confirmations.
- **Pay many**: up to 500 payments in one transaction from pasted rows or a CSV file (the CLI's
  format), with a receipt.
- **Pop-ups for sites**: a payment request from `<doge-pay>` and a sign-in request from
  `<doge-signin>` open the wallet in a small window with its own approval sheet.
- **More**: Pay many, Sign a message, Transaction file, Watch-only export; Network (mainnet, or the
  practice network in one tap; back to mainnet behind a typed confirmation), Servers, Confirmation checks, PIN and password, Auto-lock,
  Display (hide balance, value in USD/CAD/EUR/GBP/AUD, off by default, larger text, stronger contrast), This device (where the wallet is kept and whether the browser protects it), Hardware wallet (beta); About; Remove this wallet.
- **Where is my wallet kept?**: a plain explainer (Welcome, More, This device); "Install the wallet first"
  leads the first run in an iPhone or iPad browser tab.

Layout: `src/lib/` wallet logic (no DOM; `src/lib/verify/` confirmation checks), `src/worker/` the
verification worker, `src/ui/` the app shell and one module per screen, `src/static/` the HTML
template, CSS, manifest and service-worker template, `test/` unit and jsdom tests, `e2e/` the
headless-Chrome run against fake local servers. Request protocols for sites:
[docs/PAY-REQUEST.md](PAY-REQUEST.md), [docs/SIGNIN-REQUEST.md](SIGNIN-REQUEST.md).

Words used everywhere in the app: **recovery phrase** (the 24 words), **PIN** (6 digits) and
**password** (the longer alternative; the code and the stored envelope call it `passphrase`),
**server** (an Esplora-style indexer), **practice network** / **test network** (badge "Testnet", the
only network badge) and **mainnet**,
**Pay many**.

## Features in detail

### Look and feel (0.15.0)

- **Pull to refresh** on Home and on a transaction (touch): the screen follows the finger, a round indicator
  fills, "Release to refresh", spins, then a tick and the update time or "Could not refresh.". Only a one-finger,
  mostly downward pull from the very top counts. The browser's own pull-to-refresh (it would reload, and lock,
  the wallet), sideways "back" overscroll and the bounce are off for the page (`overscroll-behavior: none`).
- Placeholders instead of "Loading…"; the activity as one card with day headings; an empty list with the Doge and
  a Receive button; the app icon on the first and lock screens and in the top bar; press states; the active tab in
  a soft yellow pill; a rounded window with two columns on Home on wide screens; the balance rolls to a new value.
  All motion is off with the system's reduced-motion setting.
- **Optional**: a short vibration on success (Android; More, Display, "Vibrate on success"); a payment on its way
  as a number on the installed app's icon (where supported) and in the page title, never while locked or with the
  balance hidden; home-screen shortcuts Receive, Send and Scan (manifest `shortcuts`, `?go=receive|send|scan`);
  after an automatic lock, unlocking returns to the open tab.

### Languages (0.13.0; 0.14.0: 13 languages shipped)

0.14.0: the owner's run made Spanish, French, Chinese (Simplified), Hindi, Arabic, Bengali, Portuguese, Russian,
Urdu, Indonesian, German and Japanese; three safety strings (pt, de, ja) wait in `locales/review/` and show in
English, marked `lang="en"`. Layout is checked in every shipped language at 320/390/820/1280 (`e2e/i18n_e2e.py`).
Right-to-left rows keep amounts left to right (`<bdi>`); hyphenation only for long Latin/Cyrillic words (never
English, Indic, Arabic-script or CJK); slightly larger small text for tall scripts; the language list shows
English names too. Four strings were added in 0.14.0 (`send.isSent`, `msg.enterTheText`, `txfile.inputLine`,
`txfile.missing`); they show in English until the next `node scripts/translate.mjs --lang ...` run.

- **Every word in one table.** All visible text (every screen, the pop-up sign-in and payment sheets, errors,
  the recovery phrase paper, receipts, screen-reader labels) is in `src/strings/en.json` under stable keys,
  with a translator note per key in `src/strings/en.notes.json` (where it appears, what each `{placeholder}`
  holds, what must not change). `t(key, { name })` fills named placeholders, picks plural forms with
  `Intl.PluralRules` (`zero/one/two/few/many/other`, so Arabic, Russian, Welsh work) and writes dates and counts
  with `Intl` in the chosen language. A test (`test/strings.test.ts`) fails on visible text written into the
  code. Stays English on purpose: the recovery words (the BIP39 English list) and their entry, the typed
  `MAINNET`, addresses, transaction ids, DOGE amounts (Latin digits and a dot in every language), `DOGE`,
  `Dogecoin`, `DogeJS`, web addresses, CSV column names, the app's name "DogeJS Wallet", and the text a site
  asks you to sign (it is part of the sign-in protocol). The technical messages of the verification worker
  and of the Ledger library are English too (the worker is kept byte-identical).
- **More, Language**, plus a small language button on the first screen and on the lock screen (someone may
  not read English at all). Each language is shown in its own name, English first, then the order of the
  owner's list; the list is searchable. The first start follows `navigator.languages` when a translation
  exists, else English; the choice is kept with the other display choices (`ui:language`). Switching
  rewrites the texts in place, without a reload: a payment being typed, reviewed or sent is never reset.
  One calm line under the list says the translation is by machine and English is the original, with a link
  for corrections. Safety screens (recovery phrase, Send, Pay many, the pop-up sheets, the network switch,
  deleting the wallet, signing) carry a small "English" button that shows that screen in English.
- **Locale files** are separate JSON files built into `locales/<code>-<hash>.json`, fetched from this site
  only when chosen, accepted only if their SHA-256 matches the map compiled into the (SRI-pinned) app, then
  checked entry by entry; anything that fails falls back to English. They are listed in `SHA256SUMS` and the
  build hash, and the service worker caches the chosen one on first use, so it works offline; an update
  brings the languages already used along. Only English is in the main bundle.
- **Right to left** (Arabic, Hebrew, Persian, Urdu, Pashto, Sindhi): `dir="rtl"` on the page, logical CSS
  properties, mirrored chevrons and back arrows, the PIN keypad stays 1-2-3 left to right, addresses,
  amounts and ids are isolated left to right, and every value inserted into a sentence is wrapped in
  Unicode isolates (FSI/PDI) so it can never reorder the sentence. Long languages (+40%) wrap instead of
  being cut off at 320 px; tall scripts (Thai, Burmese, Khmer, Devanagari …) get more line height. System
  fonts only.
- **Translations**: none are shipped by hand. `scripts/translate.mjs` (Node 20+, no dependencies) translates
  the table with the Claude API using the owner's key from `ANTHROPIC_API_KEY`, checks every string, reviews
  the safety-critical ones with a second request and keeps disagreements out of the app in a review file.
  See [docs/TRANSLATING.md](TRANSLATING.md). Translations are untrusted text: they only ever reach the
  page as text (`test/i18n-hostile.test.ts` and `e2e/i18n_e2e.py` load a hostile locale to prove it).

### Durability and daily use (0.12.0)

**Where a wallet lives, and what protects it** (the facts the screens rest on; sources below):

- The wallet is kept only on this device, in this browser's storage for this site (IndexedDB, else
  localStorage), encrypted with the PIN or password (unchanged vault). There is no account and no copy
  on a server. The recovery phrase on paper is the backup that does not depend on the device.
- Browsers keep site data "best effort": it can be cleared when the device runs low on space, and by the
  person ("Clear history and website data", "Clear site data"). `navigator.storage.persist()` asks the
  browser to keep it; Chrome and Safari decide by themselves without a prompt (Chrome looks at
  engagement, installation, bookmarks and notification permission; Safari at heuristics such as being a
  Home Screen web app); Firefox asks the person. Persistent data is only deleted when the person removes
  it. Sources: MDN "Storage quotas and eviction criteria"; web.dev "Persistent storage"; WebKit blog
  "Updates to Storage Policy" (Safari 17, iOS 17).
- Safari deletes all script-written storage of a site (IndexedDB, localStorage, service worker) after
  seven days of Safari use without interaction on that site, when tracking prevention is on. Home Screen
  web apps "have their own counter of days of use" (WebKit blog "Full Third-Party Cookie Blocking and
  More", 2020, with its clarification).
- On iPhone and iPad a Home Screen web app does not share storage with Safari ("Home Screen apps are
  created as isolated entities without shared state with the browser", WebKit bug 181849, 2022): a
  wallet made in a Safari tab is not in the installed app. Not verified on a device here: whether
  removing the Home Screen icon deletes the app's data, and whether iOS 17+ copies anything across at
  install (cookies at most; this wallet uses none).
- Quotas (MDN, WebKit): about 60% of the disk per origin in Chrome and Safari; Firefox 10% (best effort).
  The wallet stores a few kilobytes.

What 0.12.0 does with this, without weakening anything and without any new way to export keys:

- With a wallet on the device, every start asks again for persistent storage (silent in Chrome and
  Safari). **More, This device** says where the wallet is kept, whether the browser promised to keep it
  ("Protected" / "Not protected"), whether it runs installed, and offers "Ask the browser to keep it".
- **"Install the wallet first"** leads the first run in an iPhone/iPad browser tab with no wallet (not
  in a site's pop-up), with one line on why; "Continue in the browser" skips it (`ui:install-first-skipped`).
  In the installed app with no wallet, Welcome says a wallet made in Safari stays there and can be
  restored here with the recovery phrase.
- **The backup cannot be missed** on mainnet while it is not done and the storage is not protected (or
  the wallet runs in an iPhone/iPad tab): the card turns red, says "this device has the only copy", and
  is the one main action (Send is not yellow while it shows). Receiving still waits for the backup.
- **Where is my wallet kept?**: a calm explainer screen (what protects it, can the browser delete it, why
  install, what if I lose my phone).

Everyday use:

- **The last balance right after unlocking**: when the wallet locks, the balance and history the page
  last saw stay in memory (never written to storage) and show at once after the same account is
  unlocked, marked "As of 10:42 · updating…", until the refresh replaces them. They cannot be used to
  send (`sendBlocker` still says NOT_LOADED; no coins are known until the refresh). Removing the wallet
  forgets them; another account never sees them.
- **Pull to refresh** on Home (touch; 0.15.0: also on a transaction, see "Look and feel"). Automatic refresh every minute, backing off to 2, 4, 8 and at most
  15 minutes after failures, waiting for the free service's pause to end, and refreshing at once when
  the browser comes back online or the app comes back to the front.
- **Free-service allowance**: out of sight until a quarter or less of the hour is left, or paused.
- **Receive**: a note for the payer (BIP21 `message`, cleaned, at most 60 characters) in the QR code and
  link; "Share request" ("Please pay 25 DOGE for Lunch: dogecoin:…"); **Check if paid** on demand (one
  refresh, then the wallet's own history: a payment of at least the amount to that address since the
  request). The request is kept in memory only.
- **Send**: with a currency chosen, type the amount in DOGE or in that currency (DOGE | USD); the typed
  value is converted, rounded down to 0.01 DOGE, and the DOGE amount is shown and reviewed. Payments are
  always in DOGE.
- **Payment progress**: Signed on this device, Accepted by the network, In a block (n confirmations),
  Settled at 6, on the done screen and the transaction screen. Transaction screen: the recipient address
  in groups of four, a readable date, **Share receipt** (share sheet or copy) and **Print** (a
  print-only receipt). A receipt holds only public chain data: amounts, fee, recipient address, date,
  confirmations, transaction id (tested: no recovery words, keys, xpub or balance).
- **Lock screen**: "Wrong PIN. 4 tries left." from the first miss. Auto-lock choices explained.
- **Display**: larger text and stronger contrast (also when the system asks for more contrast).
- **Site pop-ups**: "about $3.40 with the fee" under the amount when you chose a currency; after a
  payment or sign-in the site's window is brought forward as the pop-up closes; if the site's page was
  closed, Pay refuses (nothing signed) and a payment already sent keeps the window open with its id.
- **Reliability**: one payment at a time across wallet windows (Web Locks `dogejs-wallet-send` around
  signing and broadcasting; the other window says so and sends nothing); a line when the wallet is also
  open in another tab (`BroadcastChannel`, no data in the messages); the update prompt never appears
  during a payment, a site's request, the backup or a PIN change: it waits until that screen is left.

### Starting on the real network (0.16.0)

- **No first-run question.** "Create a new wallet" goes to the PIN and "Restore from recovery phrase" to
  the phrase, on mainnet: a device with no wallet of any kind starts there (`newDeviceSettings()`, the same
  settings record as the typed confirmation). Before the first vault, watch-only file or Ledger account is
  written, the settings record is saved, so the wallet opens on the same network later. Outside a site's
  pop-up the free public service is connected once when Home opens (as "Real Dogecoin" did in 0.11-0.15).
  Every mainnet rule applies unchanged: no receive address (nor xpub) before the backup, fee guards, the
  PIN or password again for site payments. No typed word is needed: no wallet existed yet (same reasoning
  as below).
- **Practice network (testnet)**: "Advanced" on the first screen (only while the device holds no wallet)
  chooses between Real Dogecoin and the practice network; More, Network on a mainnet wallet switches to it
  in one tap (the wallet locks and reloads). Back to mainnet always needs the typed `MAINNET`. The top
  bar's network badge shows on the practice network only ("Testnet"); mainnet has none.
- **Old data**: settings are stored as before. A wallet whose settings were never saved (earlier versions
  saved them only when you changed something) still opens on testnet, the old default; unreadable
  settings with a wallet present also mean testnet. Only an empty device starts on mainnet.
- **A wallet left on the practice network** by the old default (testnet, mainnet never turned on, a
  wallet with keys, and no server, no server answering, or nothing received yet) gets one calm card on
  Home: "This wallet is on the practice network." with "Switch to mainnet" (the typed confirmation, then
  the backup card as on any mainnet wallet) and "Not now" (remembered in `ui:practice-card`). Not shown
  when the practice network was chosen on purpose in 0.16.0 or later, or on mainnet.
- **Practice without a server**: when no community server answers, Home says "Practice coins need a
  community server, and none is answering right now. Tap Check to try again, or Use your own server to
  add one." instead of two "not answering / no free service" lines.

### Everyday use (0.11.0)

- **"Use real Dogecoin or practise first?"** (0.11.0-0.15.2; replaced in 0.16.0, see above) is asked once, after "Create a new wallet" or "Restore
  from recovery phrase", while the device holds no wallet of any kind, the wallet is still on the test
  network and the window is not a site's pop-up. "Real Dogecoin" sets mainnet exactly as the typed
  confirmation does (`chooseStartNetwork`, the same settings record) and, once the wallet is open,
  connects the free public service once by the same path as its "Use this" button (network check,
  latest block, then saved; the screen says it does). "Practise first" keeps the test network. Why the
  safety is the same: the typed MAINNET word protects an existing wallet from a switch that would hide
  its coins and history or mix networks up; before any wallet exists there is nothing to hide or mix,
  and the choice is explicit on a screen that says the coins have real value. Once a wallet exists the
  switch still needs the typed word. Every mainnet rule is unchanged (backup before an address is shown,
  PIN or password again where it was asked before).
- **Hide balance** (the eye on the balance card, or More, Display) shows dots instead of the balance and
  the activity amounts; remembered on this device (`ui:hide-balance`).
- **Value in a currency** (More, Display): off by default; while off the rate source is never asked.
  When on: "about $26.40" under the balance, under the amount on Send and in the review sentence, from
  CoinGecko's keyless price API (the same source and parser as the DogeJS shop, `shared/rate.ts`), at
  most once a minute, integer maths only. Payments are always in DOGE. Stored as `ui:fiat`.
- **Activity**: grouped by day (Today, Yesterday, Nov 27), a search over amounts, addresses and
  transaction ids, filters All / Received / Sent (from 4 entries on), and **Download activity (CSV)**
  (`date,type,amount_doge,fee_doge,status,confirmations,to,txid`, ISO 8601 UTC, formula cells
  neutralised). With the free service one line explains "Reported".
- **Send**: **Paid before** lists up to 4 addresses this wallet paid (single payments, newest first),
  read from its own history. **No address book is stored**: labels next to addresses are personal data,
  and storing them would need either a change of the encrypted vault's format (not done) or a second
  store in the clear (a privacy leak if the device is copied); the history is chain data the wallet has
  anyway. "Max" is now **Send all**. The review starts with one sentence ("You are sending 40.00 DOGE to
  DFRdNu…jWex. The network fee is 0.00226 DOGE, so 40.00226 DOGE leaves your wallet.").
- **Receive**: "Offline" only when the browser is offline or the last refresh failed (it was shown while
  the balance was loading); "Copied" on the button; tap the code for a full-screen code.
- **Free service paused**: shown as a calm line ("... Your coins are safe and receiving still works."),
  not as an error.
- **Update prompt**: plain words first; the build hashes are under "Check the build".
- **iPhone**: no zoom when a field gets focus (16 px text on touch screens), `100dvh`, safe-area padding
  at the sides and top.

### Pay many (0.9.0)

Pay staff, tips or refunds to many people in **one transaction**: More > **Pay many**, or the
"Pay many at once" link on Send.

- **Three ways in, one screen.** Paste rows (`address, amount, note` per line; commas or tabs, so
  cells copied from a spreadsheet work; the header is optional), **Open a CSV file**, or type rows
  in the table (green check on a valid address, amounts in tabular digits, optional note, add and
  remove rows). **Download a template** gives the CSV header.
- **CSV format = the CLI's** (`dogejs payout --csv`): header `address,amount` or
  `address,amount,label` (the wallet also reads `address,amount,note`), RFC 4180 quoting, LF or
  CRLF, optional BOM, amounts as plain decimal DOGE strings parsed to integer koinu. A file is read
  exactly as the CLI reads it (the tests run the CLI's own parser on the same inputs and compare
  the refused lines). Pasted text is read more kindly (tabs, spaces, blank lines, no header). The
  wallet is stricter than the CLI in two places: at most 500 payments, and notes with invisible or
  bidirectional-override characters are refused. A line whose shape cannot be read adds nothing.
- **Limit: 500 payments per batch, one transaction.** 500 P2PKH outputs are about 17 KB, far below
  the 100,000-byte standard size. Larger lists are not split by the wallet (several chained
  transactions in a browser tab cannot be resumed safely if the tab closes half-way): split the
  file, or use `dogejs payout`, which splits, plans and resumes.
- **Checks before anything is built:** every address valid for the wallet's network; amounts at
  least 0.01 DOGE and plain; the list within the spendable balance; repeated addresses flagged and
  allowed only after "These repeated payments are intended"; the wallet's own addresses flagged;
  totals (recipients, total to pay, fee, what leaves the wallet, balance after; integer koinu).
  Errors are listed per row in plain language with "Remove invalid rows". Nothing goes on while a
  row is invalid.
- **Review:** a scrollable table of every payment as it will be paid, the totals, the exact fee and
  fee rate, one sentence on privacy (recipients see each other on the chain), a required tick, and
  on mainnet the PIN or password again. Then one **Pay N people** button.
- **Sending:** the same `SendFlow` as Send: `TransactionBuilder` with `requirePrevTx`, the fee guards,
  the second fee check (`checkTransactionFee`) at review and before signing, the network,
  disagreement and wrong-network-server blocks, the outbox and a single broadcast. Payment *i* is
  output *i*; change is the last output. The builder's result, the unsigned transaction before
  signing, and the **decoded signed transaction before broadcasting** must pay exactly the
  reviewed list, in order, plus change to the reviewed change address, which the wallet re-derives
  from its own account (`isOwnChange`), with exactly the reviewed fee; any difference stops it.
- **Not available with a Ledger account** (the device would have to show and approve every output
  one by one, and that has not been tried on a real device) or a watch-only wallet: plain message.
- **After:** green check, txid, **Download receipt** (`address,amount,note,txid,date`) and **Save
  this list as a template** (`address,amount,label` with empty amounts). **The wallet keeps no list:**
  names next to addresses and amounts are sensitive, so the template is a file you keep, not data in
  the browser. Notes are never stored; the outbox keeps only the count (`payees`).
- **Activity:** the payout is one entry, "Paid 5 people", that expands to every address and amount
  (from the chain).

### Hardware wallet (beta): Ledger (0.8.0)

**Built to Ledger's published protocol. Not yet confirmed on a real device.** Off by default.

- **More > Hardware wallet (beta)** (also linked from the welcome screen): a toggle, off by default.
  Without WebHID (only Chrome and Edge on a computer have it) the option says it is unavailable.
- **Connect Ledger** (only on a device with no other wallet): reads the account public key
  `m/44'/3'/0'` from the Ledger Dogecoin app (cross-checked against the device) and opens a
  watch-style account. The keys never touch the browser; no seed, no PIN vault for it. On testnet
  it also uses coin type 3' (the Ledger app has no testnet coin type), and the Ledger shows
  addresses in their mainnet form: the wallet shows that form next to them.
- **Receive > Show on your Ledger**; **Send > Confirm on your Ledger**: the payment is built and
  checked as usual (both fee checks, `requirePrevTx`, wrong network, servers disagree), the screen
  lists what the Ledger should show (outputs, fee), the Ledger signs, and the wallet checks the
  signed bytes again (every signature, exactly the reviewed outputs and fee) before the one
  broadcast. A rejection or a device problem returns to the review; nothing is sent.
- **Run device check**: connect, app version, address on the device, a test message, and on
  testnet a test payment spending a coin that does not exist (never sent); then a copyable
  plain-text report (APDU headers and status words; no keys, addresses or signatures) for the
  DogeJS team.
- Not yet with a Ledger: payment requests and sign-in from other sites, "Sign a message", watch-only
  export on testnet.
- No CSP or Permissions-Policy change (WebHID is not a fetch). Protocol, sources and unconfirmed
  points: `ledger/docs/PROTOCOL.md`.

### Quick setup, scan to pay, pay pop-up (0.7.0)

- **Shorter setup.** Create a wallet = choose a PIN (twice); the wallet is ready. The recovery phrase
  moves to a **Back up your wallet** card at the top of Home (and a dot on More). It shows the phrase
  only after the PIN or password again, then Print / Save a copy and the 4-word check. Until the
  check passes: on **mainnet** the wallet shows no receive address ("Back up first"), so real coins
  cannot arrive in a wallet whose phrase exists only on this device; on testnet everything works.
  Section 3 says exactly what is stored. The server step is now the "Connect a server" card on Home.
- **Scan to pay.** Send has a "Scan QR code" button (camera view, framing guide, torch, Cancel) using
  the browser's own `BarcodeDetector`; where there is none, "Paste the payment link". Section 6.
- **Pay with DogeJS Wallet.** A shop page with `<doge-pay>` (`@dogejs/pay` 0.7) can open this wallet
  in a pop-up with a payment request; you approve it on the wallet's own sheet, and it is paid
  through the normal send path. Protocol and rules: [docs/PAY-REQUEST.md](PAY-REQUEST.md).

### Sign in with Doge from other sites (0.6.0)

A site that uses `<doge-signin>` (`@dogejs/signin` 0.6) can open this wallet in a pop-up window to
sign the visitor in. The wallet accepts exactly one kind of request: sign a DogeJS sign-in
challenge. It takes the requesting site from the browser (`MessageEvent.origin`), refuses a
challenge that names another site (anti-phishing), another network, an expired or never-expiring
challenge, or anything malformed or too long, and shows the site, the address it will share, the
statement and the full text before **Sign in** / **Cancel**. It never signs other text or
transactions for a site, says nothing before approval except that it loaded, and works with no
server connected. No wallet yet: "Create a wallet", then back to the request. The CSP is unchanged
(`postMessage` is not governed by CSP). Protocol and rules: [docs/SIGNIN-REQUEST.md](SIGNIN-REQUEST.md).

### PIN, saving the phrase, community servers (0.5.0)

- **6-digit PIN by default.** New wallets are locked with a PIN chosen on an on-screen keypad (also
  the hardware keyboard), entered twice; trivially weak PINs are refused. "Use a password instead
  (stronger)" keeps the password path. Unlock is the same keypad and submits on the sixth digit.
  More > PIN and password: Change PIN, Switch to a password, Switch to a PIN, Change password. See
  section 4 for what a PIN does and does not protect.
- **Print and Save a copy** on the recovery phrase screen (section 3).
- **Community servers** on "Connect your server", and "Set up later" (section 2).
- The top bar and the welcome and unlock screens use the DogeJS coin (`icons/coin-96.png`,
  `icons/coin-128.png`); the PWA icons are unchanged.

## Safety model

### 1. Mainnet for a new wallet, the typed confirmation for an existing one

Since 0.16.0 a device with no wallet starts on mainnet; until 0.15.2 new wallets started on testnet (or,
from 0.11.0, asked first). Switching an existing wallet to mainnet is unchanged: the mainnet screen says that you are switching to the main Dogecoin
network, where coins have real value, and asks you to type `MAINNET` to continue (letter case and
surrounding spaces are ignored; since 0.4.0, before that the sentence `I understand I can lose my
coins`). Since 0.16.0 the network badge in the top bar shows on testnet only ("Testnet", every screen).
Switching to testnet turns the unlock off.
Mainnet and testnet have separate endpoints, accounts and history; switching locks the wallet and
reloads the app.

### 2. No default server; what a server can and cannot do

0.17.0: on mainnet the free public services are used when you set no server yourself (see "Free public
services" below); everything else in this section applies to them as to any server.

On first use you enter the URL of an Esplora-style indexer you trust (your own electrs-doge, or one
you choose). Only `https://` is accepted, plus plain `http://` for `localhost` and `127.0.0.1`.

**Community servers (0.5.0).** `src/lib/community-servers.ts` lists free, keyless, CORS-enabled
Esplora-style servers run by volunteers: today only QED's demo instances
(`https://doge-electrs-testnet-demo.qed.me`, `https://doge-electrs-demo.qed.me`). They promise no
uptime; on 2026-11-27 both timed out. "Connect your server" (first run and Settings) shows them in a
card and probes each one when it opens: genesis block hash (`assertNetwork`) and tip height, 8 s
limit, no address sent. Each shows "Online" with "Use this server", "Not answering right now", or
"Not usable" (another network). Nothing is selected or asked for wallet data until you tap "Use this
server", which runs the same checks as a typed URL before saving it. The probe tells the server your
IP address. If none answers, "Set up later" opens the wallet without a server: receive works (the
address is made on the device), the home screen shows "Connect a server to see your balance", the top
bar says "No server", and no refresh is attempted; later unlocks open the wallet the same way.
The runtime `connect-src` narrowing (section 5) also lists the built-in community origins of the
current network, so the card can probe them after a reload; nothing else is added.

**Free public services (0.17.0: automatic, with backups).** On mainnet, when no server is set, the wallet
uses the free public services by itself (no "Use this" press), for new and existing wallets; a wallet whose
owner chose a community server or their own server keeps it. Servers, "Use your own server only" turns them
off (and removes them if they are the current server); "Use the free services" turns them back on. They are
a pool (`PublicServiceBackend` of `@dogejs/backends` 0.4) of four keyless services called straight from the
page, with automatic fall-back:

| Service | Used for | Limit (per IP address) |
| --- | --- | --- |
| SoChain `https://sochain.com/api/v3` | balances, history, unspent outputs with their whole previous transactions, the tip | 2,500 a day |
| Dogechain.com `https://dogechain.com/api/v3` | history and transaction status, the tip (read-only) | 120 a minute |
| BlockCypher `https://api.blockcypher.com/v1/doge/main` | everything, and the only one that sends | 100 an hour |
| Blockchair `https://api.blockchair.com/dogecoin` | a second view of the tip, independent copies of previous transactions | about 30 a minute |

Reads go to SoChain first, then Dogechain (history), then BlockCypher; a service that fails is skipped for a
minute (longer if it keeps failing), and one over its limit until its reset. Sending goes through BlockCypher:
when it is paused, Send says "Sending is paused until 10:00. Your payment was not sent." BlockCypher's
over-limit answers cannot be read by a page (no CORS headers): the wallet reports them as "not answering from
this connection", never as a CORS problem. The tip is compared between two services of different operators
(SoChain and Dogechain are both Block.io), and a disagreement blocks sending as before. Servers shows one line
("Free services: SoChain, BlockCypher · sending available") and one quiet line per service (its allowance, or
when it is tried again); the header badge says "Sending paused" while sending is paused. Every raw transaction
still has to hash to its txid before use, from whichever service it came. The services see the addresses you
look up and your IP address; they cannot move your coins. No other outside host is contacted.

On the practice network (testnet), when no community server answers, the wallet uses SoChain's test network
(`https://sochain.com/api/v3/DOGETEST`, stored as the server) for the balance and history; sending needs a
community server, and Send says so.

The rest of this section describes the 0.10.0 BlockCypher service, which is still part of the pool.

**Free public service (0.10.0, mainnet only).** BlockCypher's keyless Dogecoin API
(`https://api.blockcypher.com/v1/doge/main`) answers a web page directly, and Blockchair
(`https://api.blockchair.com/dogecoin`) gives a second, independent view of the tip and of raw
transactions. On mainnet "Connect your server" and the home card show "Free public service
(BlockCypher)" first, probed like the community servers (chain name, tip compared with Blockchair; no
address sent); it is used only after "Use this", through the same checks as a typed URL. It is stored as
an ordinary server URL. On the test network nothing changes: BlockCypher has no Dogecoin test network,
and the screens say "There is no free public service for the test network." What changes with it:

- **Allowance.** BlockCypher allows 3 requests a second, 100 an hour and 1000 a day per IP address. The
  wallet counts its own requests in `localStorage` (keys `dogejs.free-service.*`, request times only,
  shared with the Shop, Links and Watch pages of the same site) and never goes over: a refresh that the
  rest of the hour cannot cover is not started, and the home screen says "Paused to stay within the free
  service's limits. Resumes at 3:00 PM." Receiving, Settings and your own server keep working. HTTP 429
  pauses it as well. Settings, Servers shows "N of 100 free requests left this hour."
- **Cost** (measured against the fake services in `test/public-service.test.ts` and `e2e/public_e2e.py`):
  connecting a fresh wallet (probe, check, first refresh) 5 BlockCypher requests + 1 Blockchair; a refresh
  with no news 4-5 (one history request per address checked: the used ones, 3 receive and 1 change ahead);
  a refresh after a payment arrives about 6; a send 0 BlockCypher requests to review (the previous
  transactions come from Blockchair) and 1 to broadcast, then a refresh. A restored wallet (or one used with
  another server before) does one full scan with the usual gap of 20 on both chains once: about 43 requests
  (15 seconds at 3 per second), then the small gap. While open, the receive watcher polls every 5 minutes
  and a sent payment is followed every 2 minutes (about 12 to 40 requests an hour). Heavy use (many used
  addresses, frequent refreshes) does not fit: add your own server.
- **Address discovery.** After the one full scan, 3 receive and 1 change address past the last used one;
  "New address" stays within those 3, so a later full restore still finds every address shown.
- **Confirmations are "Reported by server".** The service sends no block headers or proofs, so the
  in-browser check cannot run; Settings says "Not available with the free public service".
- **Sending.** Each coin's previous transaction is fetched again from Blockchair before signing (when it
  can be asked) and, as always, must hash to its txid and contain that output with that value; a coin
  BlockCypher reports with 3+ confirmations that Blockchair does not know stops the send as a
  disagreement. The pre-broadcast checks are unchanged. The broadcast goes to BlockCypher, whose answer
  must name the txid computed on the device. There is no fee estimate (none is shown).
- **Disagreement.** If BlockCypher and Blockchair report the same block height with different hashes, or
  tips more than 3 blocks apart, the wallet shows "Your servers disagree" and blocks sending, as with two
  servers of your own.
- **Privacy.** "The service sees the addresses you look up" (and your IP address); Blockchair sees the
  transactions you are about to spend.

- **Network check.** Before a server is saved, and again before it is first used after every start,
  the wallet reads its genesis block hash (`GET /block-height/0`, `assertNetwork` from
  `@dogejs/backends`) and requires the wallet's network. A server on another network, one that
  reports an unknown genesis hash, or one that cannot report it is refused with a plain message that
  names it; nothing from it is used and sending is blocked. With several servers the
  `FallbackBackend` also gets `expectedNetwork`, so the check is enforced on every call. The check
  proves only what the server says about itself, not the truth.
- **A server can lie about your balance.** It can hide coins or invent them, and report wrong
  confirmations. With two or more servers the wallet uses `FallbackBackend` with an agreement
  count (default 2): UTXO lists, single outputs, transactions, the tip height **and address
  histories** (new in 0.2) must match on that many servers or the read fails instead of guessing.
  A disagreement puts the wallet in a **"your servers disagree"** state: a card on the home screen
  says which servers said what, the header shows it, and sending is blocked (also for a review made
  before the disagreement) until they agree again. This protects against one lying or lagging
  server, not against servers that collude or share an upstream. Two honest servers a block apart can
  disagree for a moment; "Check again" retries.
- **Health.** Each server has its own address watcher on the shown receive address; its `poll`
  event records the last successful check, its `error` event marks the server failing. Settings
  lists every server with its state.
- **It cannot steal coins.** Transactions are built, verified and signed on the device.
- **It cannot inflate the fee.** Every transaction is built with `requirePrevTx: true`: each coin
  comes with its full previous transaction, whose double SHA-256 must equal the txid and whose
  output must match the claimed value and script (`verifyUtxo`). UTXOs that fail this check are
  also left out of the balance and reported.
- With one server, or agreement off, history is trusted as much as that server: a dishonest server
  can hide history and stop address discovery early (hiding funds, not stealing them).
- History is built from the transactions the server lists **with their inputs** (backends 0.2), so the
  wallet no longer downloads the raw transaction of every history entry. Display only: the coins the
  wallet holds and spends are still each checked against their full previous transaction.
- The server learns which addresses you look up and your IP address.

### 3. The recovery phrase

Generated on the device (`generateMnemonic(256)`, `crypto.getRandomValues`). It is never sent, never
put in a URL, log, error message or the clipboard (there is no "copy phrase" button), and its DOM
nodes are removed when you leave the phrase screens. Phrase inputs have autocomplete, spellcheck and
autocorrect off.

**0.7.0: backup later.** A new wallet opens right after the PIN is chosen; the phrase is shown from
the "Back up your wallet" card, after the PIN or password is entered again, with the "write it
down" step and the 4-word check. Until the check passes the phrase has to be kept somewhere, and the
64-byte seed cannot give it back (a BIP39 seed is a one-way hash of the phrase). So **what changes**:
such a vault also holds the phrase entropy (16 to 32 bytes) inside the same AES-GCM ciphertext as the
seed (payload `0x02 || seed || entropy`, section 4). Nothing new is stored in the clear: the envelope
header is unchanged; only the ciphertext is 32 bytes longer, which reveals that the backup is not
done yet. Anyone who can decrypt such a vault learns the phrase; anyone who can decrypt any vault
learns the seed, which controls the same coins. When the check passes (`Wallet.completeBackup`
checks the answers itself against the vault), the vault is rewritten without the entropy (payload
`0x01`, exactly the 0.1-0.6 format; same key, fresh nonce, self-checked), and the app no longer
keeps the phrase. Rules while the backup is not done, enforced in code and tested
(`test/backup.test.ts`): on mainnet no receive address, xpub export or sign-in address is shown;
on testnet everything works; the phrase needs the PIN or password again (through the attempt
limiter); removing the wallet warns that it is not backed up. Wallets restored from a phrase, and
all wallets made before 0.7.0, are backed up.

Since 0.5.0 the phrase screen has two actions, used only when you tap them:

- **Print**: `window.print()` with a print-only layout (title, date, network, the 24 numbered words,
  three instruction lines). On that screen `@media print` hides everything else.
- **Save a copy**: downloads `dogejs-recovery-phrase.txt` (words, date, network, instructions). The
  file is made in memory as a Blob; its URL is revoked right after the download starts; the app
  keeps no copy and sends nothing. A card then says "File saved. Print it, then delete the file."
  with an optional "I printed it and deleted the file" checkbox.

The screen recommends paper (write down or print), then deleting any saved file and emptying the
trash, and never keeping the words in cloud storage, email, chat or photos. **Change to the security
model:** a saved file is outside the app's control (downloads folder, backups, sync); the guidance
is the only protection, so the file option is offered as a step towards paper.

`test/ui-secrets.test.ts` drives the whole UI and fails if phrase words or key material appear in
the DOM outside the phrase screens, in any input value, in console output, in storage (every stored
value), in any request to a server (every call and its arguments), in the URL, in the clipboard, or
in any file other than the one recovery-phrase download made on the phrase screen; it checks that
download's content and that its Blob URL is revoked at once, and that printing happened only there.

### 4. Encryption at rest

| Item | Value |
| --- | --- |
| Stored secret | 64-byte BIP39 seed (payload `0x01 || seed`); 0.7.0: until the backup check passes, `0x02 || seed || phrase entropy (16-32 bytes)`, rewritten to `0x01` after it |
| KDF | PBKDF2-HMAC-SHA-256 (WebCrypto), **600,000 iterations** (OWASP 2023), 16-byte random salt |
| Cipher | AES-256-GCM (WebCrypto), 12-byte random nonce, 128-bit tag, non-extractable key |
| Associated data | canonical JSON of the header (format, version, KDF parameters, nonce) |
| Envelope | `{"format":"dogejs-wallet-vault","v":1,"kdf":{"name":"PBKDF2","hash":"SHA-256","iterations":600000,"salt":"<b64>"},"cipher":{"name":"AES-GCM","iv":"<b64>"},"ct":"<b64 ciphertext+tag>"}` |
| Iteration bounds on read | 100,000 to 10,000,000 (password); up to 40,000,000 (PIN) |
| Password | Unicode NFKC normalized; at least 12 characters and not trivially weak |
| PIN (0.5.0) | exactly 6 digits, weak patterns refused (`src/lib/pin.ts`); KDF **11,000,000 iterations**, stored in the envelope |
| Unlock method (0.5.0) | `"method":"pin"` in the envelope for PIN vaults, part of the associated data; absent = password (stored as `passphrase`), so every 0.1-0.4 envelope is read exactly as before |

**What a PIN protects, honestly.** A 6-digit PIN has 1,000,000 values, and a web page has no secure
hardware to count guesses. The attempt limiter (`src/lib/limiter.ts`, stored next to the vault)
stops someone at the keypad: 5 free tries, then waits of 1 minute, 5 minutes, 30 minutes and 2 hours
(each later try), counted before the key derivation starts, reset by the right PIN, never erasing
anything. It does nothing against someone who copies the browser's storage: they try PINs offline.
The 11,000,000 PBKDF2 iterations make each try cost about 2 s in Chrome on the build machine
(2-core Xeon 2.1 GHz). On a GPU it is much cheaper: hashcat's published RTX 4090 benchmark for
PBKDF2-HMAC-SHA256 (mode 10900) is about 8.87 million hashes per second at 999 iterations, about
8.9 billion iterations per second, so one such GPU tries about 800 PINs per second: **all 1,000,000
in about 21 minutes** (half that on average). A password of five random words is out of reach of
that. Use a PIN against people near the device, a password against theft of the data.
**Possible later improvement (not built):** a WebAuthn passkey with the PRF extension (or
`largeBlob`) could supply key material held by the device's authenticator (Secure Enclave, TPM,
security key), which enforces its own retry limits and biometrics; the vault key would be derived
from the PRF output (optionally combined with the PIN), so a copied browser profile alone would
not be enough. Support for PRF varies by browser and platform, so it would need a fallback.

Why PBKDF2: it is the only password KDF in WebCrypto, and the package adds no dependencies. A
memory-hard KDF (scrypt, Argon2id) would resist GPU guessing better; the versioned envelope allows a
later switch. A wrong password and tampered data fail the same GCM check and give the same
message, after the same KDF work. Structural damage (not JSON, unknown version) is reported
separately: that tells an attacker nothing they cannot read in the stored text.

While unlocked, only the account node (private) is kept in memory; the seed bytes are wiped right
after derivation. Locking calls `HDNode.wipe()` and drops all derived and fetched data. JavaScript
cannot guarantee that no copy is left in memory (garbage collector copies, immutable strings such as
the phrase typed at creation): wiping is best effort. Auto-lock: after 5 minutes without activity by
default (1 to 60, configurable) and as soon as the page is hidden (configurable). Failed unlocks add a
growing delay in the page (password vaults, unchanged), which does not slow an offline attacker
with a copy of the data. PIN vaults use the stored attempt limiter instead (above).

Storage is IndexedDB (localStorage as a fallback). The app asks for persistent storage (at creation and,
0.12.0, at every start with a wallet) and shows the answer in More, This device. Browsers can still clear
site data (see "Durability and daily use"): your paper is the backup. Stored in the clear: settings, the next unused
address indexes, and signed transactions of pending payments (public once broadcast).

### 5. Web-specific risks

A web wallet trusts the server that delivers its code on every load. A compromised host, CDN or
anything in between could serve code that steals the phrase. Mitigations:

- **Content Security Policy** (meta tag): `default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; manifest-src
  'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'`. No inline
  scripts, no third-party scripts or fonts (system fonts only). `connect-src` cannot name your
  endpoints at build time, so at start-up the app adds a second, stricter policy
  `connect-src 'self' <your endpoint origins> <built-in community-server origins of this network>`
  (the community origins since 0.5.0, so "Connect your server" can probe them; no endpoint yet = no
  second policy, as before). 0.10.0: on mainnet the list also has the two fixed origins of the free
  public service, `https://api.blockcypher.com` and `https://api.blockchair.com` (both, because it reads
  from both), so its card can be probed after a reload; when the free service is your server they are
  your endpoint origins. 0.11.0: while a currency is chosen in More, Display (off by default), the list
  also has `https://api.coingecko.com` (the rate source); choosing one reloads the app. Nothing else is
  added, and the build-time policy is unchanged. Policies can only be tightened, so changing endpoints
  in Settings reloads the app. `frame-ancestors` cannot be set by a meta tag; the app refuses to run
  inside a frame instead. `<meta name="referrer" content="no-referrer">`.
- **Subresource Integrity** (sha384) on the app's own script and stylesheet, which have content-hashed
  names.
- **Pinned service worker.** On install it downloads every app file and checks its SHA-256 against
  the hash recorded at build time. It serves the files of the *pinned* build. A new build installs next
  to it but the pin only moves after you press "Install update" on a prompt that shows the new version
  and its build hash. Closing all tabs does not change the pin (tested).
- **Limits:** the browser always fetches `sw.js` itself from the network and runs whatever it gets.
  A compromised server can ship a worker that ignores this model. Pinning protects against silent
  honest updates and makes updates visible; it does not defend against a compromised host, nor
  against a malicious first install or an accepted malicious update. Browser extensions, malware on
  the device and someone using your unlocked device are out of scope.

**Verify a build:** `build-info.json` lists every file with its SHA-256 and the build hash
(SHA-256 of the sorted `sha256sum` lines of the app files). `cd wallet/app && sha256sum -c SHA256SUMS`,
then compare `buildHash` with the value published in the repository. The About screen shows the build
hash the service worker reports; that is informative only, since running code can lie about itself.

**Run from a downloaded copy:** build from source (`npm run build` in this package) or download the
`wallet/app/` folder, check it with `sha256sum -c SHA256SUMS`, then serve it locally:
`cd wallet/app && python3 -m http.server 8000 --bind 127.0.0.1` and open
`http://127.0.0.1:8000/`. A secure context (https or localhost) is required for WebCrypto and the
service worker; `file://` does not work. The local copy has its own storage: restore with your phrase.

### 6. Sending

Recipient: valid checksum and the wallet's network (a mainnet address on testnet is refused with a
clear message). A `dogecoin:` link is read strictly: a malformed amount, a repeated parameter or an
unknown `req-` parameter refuses the link; its label and message are shown as cleaned plain text.

**Scan to pay (0.7.0).** "Scan QR code" opens a full-screen camera view: the rear camera
(`facingMode: environment`, no microphone), a framing guide, a torch toggle when the camera reports
one, Cancel (and Escape). Codes are read with the browser's own `BarcodeDetector`; the app bundles no
decoder. A `dogecoin:` link or a plain address is checked (scheme, address, network) before anything
is filled in; other schemes (`bitcoin:`, `https:`, ...) and addresses of the other network are
refused and scanning goes on. A link with an amount goes straight to the review, which still needs
the tick and "Confirm and send". The camera stops whenever the view closes (code read, Cancel,
Escape, leaving Send, the page hidden). Camera refused or absent: "Choose a photo of the code"
(BarcodeDetector on the picture) and "Paste the payment link". No BarcodeDetector (desktop Chrome on
Linux and Windows, Firefox, Safari at the time of writing): the "Paste the payment link" field. The
CSP needs no change: `getUserMedia` and a camera stream in a `<video>` are not governed by it (no
`media-src` load happens); camera use is allowed by the browser's default permissions policy for the
page itself (the app sets none). Verified with zero violations in Chrome with its fake camera.

**`web+dogecoin:` links (0.7.0).** The manifest registers `protocol_handlers` for `web+dogecoin` with
`./?pay=%s`. In Chrome, an installed app can then be picked for `web+dogecoin:` links; the app takes
the link from the address bar, removes it at once and opens it in Send after unlock (it only fills
the form). What does not work: a website cannot register the plain `dogecoin:` scheme in Chrome (it is
not on the HTML safelist of schemes, and anything else needs the `web+` prefix), so `dogecoin:` links,
including those from `<doge-pay>`, still open the wallet app registered with the operating system.
The handler was not exercised in a real installed app here (headless Chrome cannot install apps).

**Payment requests from other sites (0.7.0).** See [docs/PAY-REQUEST.md](PAY-REQUEST.md). They
use this same send path with every check below; mainnet payments ask for the PIN or password again.
Amount: at least 0.01 DOGE (dust). Fee: 0.01 DOGE per 1000 bytes (Core's recommended rate); core's
fee guards stay at their defaults (absolute 100 DOGE, 10x expected fee). Only confirmed coins are
spent. Three modes, each checked against what was asked:

- **standard**: the recipient gets the amount; the fee is added on top;
- **take the fee from the amount** (`subtractFeeFrom: [0]`): the recipient gets the amount minus the
  fee; if the change would be dust it is lifted to 0.01 DOGE from the payment (`changeTopUp`, shown);
- **Max** (`sweepTo`): every confirmed coin into one output, no change; the fee is also computed by
  the wallet and must match the builder's exactly.

The review states what the recipient receives, the fee in DOGE, what leaves the wallet (everything
spent minus change), the change and its address, the fee rate, coins spent and size; you tick a box
and confirm.

**Second, independent fee check.** Every built transaction is checked with core's
`checkTransactionFee` (inputs, outputs, size and the builder's guards recomputed from the transaction
and the authenticated previous transactions, `requirePrevTx: true`): once when the review is made
(its result is on the review screen), again right before any key is touched (a transaction changed
after the review is refused without signing), and once more on the signed bytes.

After signing, every signature is verified (`verifyTransaction`) and the outputs are compared with
the review. The signed transaction is stored in an outbox **before** broadcasting, and its coins
are reserved. If the broadcast fails without a clear answer, "Try again" re-sends the same bytes
(same txid, so it cannot pay twice); a double click sends once; after a reload the pending payment
can be resumed. A node rejection shows the cleaned reason and releases the coins. "Already in
mempool/chain" counts as sent. The payment is then followed **by its txid** (`watchTransaction`):
waiting, pending, 1 to 6 confirmations, and "reorganized" when it leaves its block or moves to
another one (the done screen, the activity list and the detail view show it). Payments are also
followed after a reload, from the outbox and from recent history.

### 7. Transaction files

The wallet reads `dogejs-tx` v2 and the older formats `@dogejs/core` 0.3 reads, always for the
wallet's network, and writes v2. A file is untrusted input:

- core re-derives the summary, state and every signature from the transaction (`parseTxFile`);
- every input needs its full previous transaction, from the file or fetched from your server and
  hash-checked; a stated value or script that does not match it refuses the file (a file that
  understates an input to hide a fee cannot be signed);
- the fee is checked with `checkTransactionFee` against **this wallet's** rate, not the rate the
  file states;
- which inputs and outputs are yours is worked out from your own addresses (receive and change up to
  the next unused + 20), never from the file's "change" flag;
- the review lists problems (which block signing), warnings, every input ("Yours: receive #3" or
  "Not yours", signatures, where its previous transaction came from) and every output ("Back to this
  wallet" or "To someone else"), the fee check result and the file's note as plain text;
- only P2PKH inputs of this wallet are signed (`signP2pkhInput`), each signature is verified, the
  outputs and fee are compared with the review and the fee is checked again before the file is saved.

Saved files hold the transaction, previous outputs and transactions, public keys and signatures:
never private material (the UI test scans them). The wallet does not broadcast imported files.

### 8. Watch-only files

`dogejs-watch-only` version 1 (a wallet format; core has none yet): network, account xpub, path
`m/44'/coin'/0'`, script type `p2pkh`, gap limit 20, the address counters and a checksum (core's
canonical-JSON SHA-256, as in transaction files). The reader uses core's strict JSON parser, checks
every field and the checksum, requires a public key at account depth for the stated network, and
refuses a private key (xprv/tprv) with a warning. A watch-only wallet has no vault, cannot sign
(`WATCH_ONLY`), and ends the send flow with "Save unsigned transaction file".

### 9. Data from 0.1.0 and 0.2.0

0.2.0 keeps the vault envelope (v1, PBKDF2 600,000) and the settings (v1) unchanged and reads every
key 0.1.0 wrote. Tested: a fixed 0.1.0 envelope decrypts, a 0.1.0 store opens and refreshes, and in
Chrome a wallet created by the 0.1.0 build unlocks after the pinned update to 0.2.0. 0.3.0 adds one
settings field (`verifyConfirmations`); settings without it read as "on". In Chrome a wallet created
by the 0.2.0 build unlocks after the pinned update to 0.3.0.

### 10. Verified confirmations (0.3.0)

Up to 0.2 the wallet believed its server about whether a payment is confirmed. Now, for every
transaction the server says is confirmed, this device checks it (Settings, "Confirmation checks",
on by default):

1. **Merkle proof.** `GET /tx/:txid/merkleblock-proof` (Core `gettxoutproof` format: header plus
   partial merkle tree). Every `CPartialMerkleTree` protection is applied; the tree's root must be
   the header's merkle root and the txid must be among the matches. If that route answers 404,
   `GET /tx/:txid/merkle-proof` (electrum branch) plus the block header is used.
2. **The block the server named.** The proof's header must hash to the `block_hash` the server put
   in your history, and (electrum form) the proof's height must equal the history's height.
3. **Later headers.** For `min(claimed confirmations, 6)` blocks (extended to reach a hardcoded
   checkpoint at most 12 blocks later): `GET /block-height/<top>`, then each header by hash
   (`GET /block/:hash/header`), walking down by previous-block hash. Each must hash to the hash
   asked for; the last one must point back to the transaction's block.
4. **Proof of work, in a Web Worker** (`verifyHeaderChain` from `@dogejs/node/verify`): every
   header's scrypt hash against its own nBits; for merged-mined blocks the full AuxPoW check
   (parent scrypt, coinbase in the parent's merkle tree, merged-mining commitment, chain index);
   nBits within the network's powLimit; Core's difficulty rule (`GetNextWorkRequired`) for headers
   whose ancestors are in the window; checkpoints at their heights.
5. **Mainnet difficulty floor.** For blocks after the newest checkpoint (5,050,000), the
   checkpoint's own header is fetched once and must hash to the hardcoded hash; every checked header
   must then state at least 1/16 of its difficulty (target at most 16x). Blocks at or below the
   newest checkpoint are only "verified" when a checkpoint lies within the window after them
   (then the chain is anchored to it); otherwise "could not verify (old block)".

**Results.** "Server says" (not checked: check off, unconfirmed, or not run yet), "Checking",
"Verified: N blocks" (testnet: "Verified (weak)"), "Not verified" (could not check: withheld,
unreachable, unreadable, oversized, AuxPoW data missing, old block, session limit, worker could not
run: nothing is concluded and the coins count as in 0.2), "Verification FAILED" (the server's data
contradicts itself or lacks the claimed work: wrong merkle proof, proof for another transaction,
header not hashing to the named block, broken linkage, insufficient work, target above the limit,
below the floor, checkpoint mismatch, difficulty rule, height mismatch). A failure is treated as an
attack or a broken server: a warning card, the coins of that transaction are left out of the
balance ("Not counted"), cannot be chosen by Send or Max, and a transaction file spending them gets
a blocker. A failure is sticky for the same block during the session; a reorg to another block is
checked again.

**Threat model, exactly.**
- *What it proves:* the transaction is committed to by a block header, that header and the next
  headers (up to 6) form one chain by hash, and each carries real scrypt work (AuxPoW in full) for
  the difficulty it states. A server can still withhold data (you see "Not verified"), but it can
  no longer invent a confirmation without doing real mining work.
- *Proof of work against the header's OWN nBits* proves work was spent at that stated difficulty,
  not that it is the network's real difficulty. Core's DigiShield retarget lets the target rise at
  most 1.5x per block (`nMaxTimespan = retargetTimespan + retargetTimespan / 2`, dogecoin.cpp:56,
  clamped at :68-72, applied at :78-79). Starting from a checkpoint millions of blocks back that
  bound reaches mainnet's powLimit (2^236 - 1, chainparams.cpp:88) within a few dozen blocks, so
  consensus alone gives no useful floor for a recent block without every header in between. Hence
  the 1/16 policy floor above. Its weaknesses: it is not a consensus rule (if real difficulty ever
  fell below 1/16 of the 2024 checkpoint's, honest payments would show FAILED; turn the check off
  then), and an attacker with that much scrypt hash power can still forge headers (cost: at least
  1/16 of one real 2024 block's work per forged header).
- *Testnet:* minimum-difficulty blocks are valid by the rules (fPowAllowMinDifficultyBlocks,
  chainparams.cpp:237, :294; rule at pow.cpp:54-62 and dogecoin.cpp:26-39), so anyone can make
  passing testnet headers with a CPU in minutes. There is no floor on testnet, and the UI labels
  testnet results "weak".
- *Not checked:* that the block is on the most-work chain; that the stated difficulty is real
  (beyond the floor); transaction validity; that the server shows all your transactions;
  confirmations beyond the 6 checked; heights (the server's claim; they only select checkpoints,
  era and difficulty rule).

**What the server API gives (electrs-doge, read from source, never observed live).**
`/block/:hash/header` returns `serialize_hex` of the stored header (rest.rs:655-664). The headers
come from Dogecoin Core `getblockheader <hash> false` (daemon.rs:464-466, 587-640), which
serializes the header WITH its AuxPoW (rpc/blockchain.cpp:727-731, chain.cpp:14-36), and the
rust-dogecoin `BlockHeader` keeps it (an `aux_data` field; a commented-out memory hack that would
drop it, schema.rs:966-976). So AuxPoW data is very probably served, but the rust-dogecoin encoder
was not available to read and no live server was tried. The wallet handles both: with AuxPoW the
work is checked in full; an 80-byte header with the AuxPoW flag gives "Not verified (proof of work
of merged-mined blocks not available from this server)", never a pass. `/tx/:txid/merkleblock-proof`
serializes a `MerkleBlock` from the same header (rest.rs:930-945, schema.rs:926-937). Block hash by
height: `/block-height/:h` (rest.rs:623-631). Block status: `/block/:hash/status`
(`{in_best_chain, height, next_best}`, rest.rs:641-646, util/block.rs:263-285; not used).
`@dogejs/backends` 0.2 has no client for these routes, so `src/lib/verify/source.ts` wraps them
(strict validation, size caps) behind a `ProofSource` interface.

**Limits** (never unbounded): 12 headers per transaction; per unlocked session 100 proofs and 300
headers; response bodies capped while read (proof 200,000 characters, header 65,536, JSON 16,384,
hash 200; a larger body is cancelled, a larger Content-Length is not read); 15 s per request; 60 s
per worker job. Downloaded headers and verified proof-of-work hashes are cached in memory and
forgotten on lock.

**Worker and CSP.** The worker (`verify-worker-<hash>.js`) only computes; it has no network or
storage code (the build fails if it does). The page does every request under its own CSP. The CSP
is unchanged (`worker-src 'self'`, no `blob:`). A worker cannot carry an `integrity` attribute, so
the app (itself SRI-protected) fetches the worker file, checks its SHA-256 against the value built
into the app, and only then starts it from the same URL; `sw.js` also pins it like every app file.

**Test build.** `node build.mjs --test-rules regtest-for-testnet` (with `WALLET_OUT` outside the
site; the build refuses the site folder) checks testnet headers against regtest proof-of-work rules
so the end-to-end test can mine a real chain at an easy target. It is labelled TEST BUILD in its
version, build-info.json, About, the explainer and the detail view. Production builds cannot select
regtest rules.

## Address discovery

Gap limit 20 per chain (receive and change): addresses are checked until 20 in a row after the last
used one have no history. Any failed request fails the whole refresh (no partial balance). "New
address" never goes more than 19 past the first unused one, so a restore finds everything shown.
With the free public service (0.10.0) the gap is 20 once per network (skipped for a phrase made on this
device), then 3 (receive) and 1 (change), and "New address" stays within 2 past the first unused one.

## Development

```sh
npm test            # vitest (unit tests and jsdom tests of the real app)
npm run typecheck
npm run build       # production build (WALLET_OUT to choose the folder)
WALLET_OUT=/tmp/wallet-test/wallet/app node build.mjs --test-rules regtest-for-testnet   # TEST build, never publish
python3 e2e/run.py  # headless Chrome end-to-end run against FAKE local Esplora servers (ports 9281-9289, WALLET_E2E_PORT to move them); upgrades from the built 0.14.2 (WALLET_OLD_APP)
python3 e2e/i18n_e2e.py  # 0.13.0: languages: every shipped language (0.14.0) and the pseudo-locales at 320/390/820/1280, a hostile locale, a changed file, offline (port 9281)
node scripts/pseudo-locales.mjs DIR   # 0.13.0: en-XA (accented, +40%) and ar-XB (right to left) for TEST builds (--test-locales DIR)
node scripts/translate.mjs --dry-run --all   # 0.13.0: translation plan and cost estimate (docs/TRANSLATING.md)
python3 e2e/public_e2e.py  # 0.10.0: the free public service against a FAKE BlockCypher/Blockchair (ports 8981, 8984; WALLET_PUBLIC_E2E_PORT to move them)
python3 scripts/make-icons.py   # regenerates the plain "D" PWA icon
```

**Replacing the app icon** (0.11.0): the icons are source files in `assets/icons/`, listed with their
sizes and uses in `/path/to/dogejs`. (1) `python3 /path/to/dogejs
--app wallet NEW-ICON.png` (square, 1024 px; or an SVG) rewrites them in place under the same names;
(2) `node build.mjs` copies them into `site/wallet/app/icons/` and updates SHA256SUMS, build-info.json,
the build hash and sw.js (installed copies are offered the update); (3) `sha256sum -c SHA256SUMS` in
`site/wallet/app`, and a second build gives the same hash. Never copy icons into `site/wallet/app/` by
hand. `icon-180.png` (Apple) is opaque and full bleed; `coin-96/128.png` are the coin mark (0.15.0: the top bar, first and lock screens show `icon-192.png`, the app icon).

A test build checks testnet block headers against regtest proof-of-work rules so a fake server can
mine a real chain; the build refuses to write it into the site folder and marks it everywhere.

## Status

Version 0.16.0, not published to npm (the package is private: the app is served as static files).
Not audited. Tested with unit and jsdom tests and in headless Chrome against fake local servers;
it has not been used against a real Esplora or electrs-doge server or the real Dogecoin network
(the free public service was built from responses captured from BlockCypher and Blockchair, read
endpoints only; no real payment has been sent through it),
on real phones, or with a real Ledger (the hardware wallet support is a beta built to Ledger's
published protocol). A new wallet is on the real Dogecoin network (0.16.0); the test network is under "Advanced" and in More, Network; switching an existing wallet to mainnet needs a typed confirmation.
0.14.0: 13 languages (English and the twelve made by the owner's run of `scripts/translate.mjs`). They are
machine translations with a machine back-translation review of the safety texts; none has been read by a
native speaker yet, and they have been looked at here only in headless Chrome, not on real phones.

## Licence

MIT, see [LICENSE](../LICENSE). DogeJS is an independent community project and is not affiliated with
the Dogecoin Foundation. The built app bundles the software listed in
[THIRD_PARTY_LICENSES](../THIRD_PARTY_LICENSES) (copied into the app as `THIRD_PARTY_LICENSES.txt`).
