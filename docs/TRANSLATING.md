# Translating DogeJS Wallet

The wallet's words are in one English table, `src/strings/en.json` (about 1,520 entries, 74,000 characters),
with a note for translators on each entry in `src/strings/en.notes.json`. `scripts/translate.mjs` translates
the table with the Claude API, checks every string, asks a second, independent request to review the
safety-critical ones, and writes one file per language into `locales/`. The build puts every file that passes
its check into the app; a language without a file does not appear in the Language list. So the app is
correct before, during and after a run: nothing breaks halfway through.

English is the original. Every translation is machine-made and says so in the app, under the language list
("Translated by machine. English is the original.", with a link here for corrections). The recovery phrase,
payment and network-switch screens have a small "English" button that shows the screen in English.

## What you need

- A Mac with Node.js 20 or newer (`node --version`). Nothing to install: the script has no dependencies.
- A checkout of the code (in the development workspace the wallet is `wallet`; in the wallet repository it is the top folder).
- Your Claude API key. It is read **only** from the `ANTHROPIC_API_KEY` environment variable. The script never
  prints it, never writes it to a file, and refuses to run if it sees a key on the command line.

## Step by step (Terminal)

```sh
cd wallet   # in your checkout
```

### 1. Set the key for this Terminal window only

```sh
read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
```

Paste the key and press Return. Nothing is shown while you paste (`-s`), and because the key is typed into
`read` and not on a command line, it does not go into your shell history. The key lives only in this window
and is gone when you close it. (Do not put it in `~/.zshrc`, a `.env` file or a command such as
`ANTHROPIC_API_KEY=... node ...`.)

### 2. Dry run first (free: no network call)

```sh
node scripts/translate.mjs --dry-run --all
```

It prints, per language, how many strings will be translated and how many requests that takes, then the total
tokens and an estimated cost. For all 99 languages from scratch (the script's estimate for this table, 2026-11-30):

| | Requests | Input tokens | Output tokens | Estimate (Claude Opus 5.5) |
|---|---|---|---|---|
| Normal | about 4,360 | about 18.5 million | about 6.4 million | **about $203** |
| With `--batch` (half price) | same | same | same | **about $101** |

These are estimates from the string sizes and the published prices (Opus 5.5: $4 / $20 per million input /
output tokens; batches: half), not a quote. The instructions part of each request is marked for prompt caching,
which usually lowers the input cost. A cheaper model can be chosen with `--model claude-sonnet-5-5` (half the
price of Opus 5.5); the default is the model the Claude documentation recommends to start with. Later runs
translate only what changed (see "After a wallet update"), so they cost a few cents to a few dollars.

### 3. Try two languages

```sh
node scripts/translate.mjs --lang es,fr
```

About 90 requests; 5 to 10 minutes. Look at the summary table at the end:

```
language  translated  reused  failed  flagged  requests
es              1520       0       0        2        46
fr              1522       0       0        0        45
```

- **translated**: new strings written to `locales/<code>.json`.
- **reused**: strings already translated and unchanged in English (nothing paid for them).
- **failed**: strings that did not pass the checks after the retries. The app shows English for them. Run the
  same command again later; only those are asked for.
- **flagged**: safety-critical strings the review did not agree with. They are **not** in the app (English is
  shown for them) until you decide; see "Review files" below.

### 4. All languages

```sh
node scripts/translate.mjs --all --batch
```

`--batch` sends the first pass as one Message Batch (half price). Batches usually finish within an hour (at
most 24 hours); the command waits and prints the batch status every 30 seconds. If you close the window, set
the key again (step 1) and run the same command: it picks up the same batch. After the batch, the few retries
and the reviews (about 99 short requests) run directly, 4 languages at a time, about 20 to 40 minutes.

Without `--batch` (`node scripts/translate.mjs --all`) everything runs directly, 4 languages at a time
(`--concurrency 8` for more if your API rate limit allows): about 4 to 8 hours for all 99, depending on the
API's speed. You can stop it at any time (Ctrl-C): everything already translated is saved, and running the same
command again continues where it stopped. On "rate limit" (429) or "overloaded" (529) answers the script waits
as the API asks and tries again; you will see "waiting … s" lines.

### 5. Check and build

```sh
node scripts/translate.mjs --check
npm run build
```

`--check` checks every locale file offline and lists any problem. `npm run build` builds the app into
`site/wallet/app` and prints one line per language, for example `es: 100.0% of keys` or, for a file it
refused, `fr: NOT BUILT (3 problem(s) …)`. A language is built when its file has no problem and covers at
least 95% of the strings (missing ones show in English). The new files are listed in `SHA256SUMS` and in
`build-info.json`, and the build hash changes; publish as usual.

What to look at before publishing: open the wallet, More, Language. Each language is listed in its own name.
Pick two or three you can judge, a right-to-left one (Arabic, Hebrew, Persian, Urdu, Pashto, Sindhi) and one
with tall letters (Thai, Burmese, Hindi): the screens should read naturally, nothing should be cut off, and
addresses and amounts must look exactly as in English.

## Review files (`locales/review/<code>.json`)

The review request translates each safety-critical string back into English and compares it with the
original (recovery phrase warnings, "anyone with these words can take your coins", payments that cannot be
undone, fees, switching to the network with real coins, deleting the wallet, phishing). When it disagrees,
the string goes into `locales/review/<code>.json` instead of the app:

```json
{ "key": "start.keepThisPaperPrivate", "english": "…", "proposed": "…", "backTranslation": "…",
  "issue": "The warning is weaker than the English.", "accept": false }
```

What to do:
1. If you or someone you trust reads the language: correct `proposed` if needed and set `"accept": true`.
2. Or delete the entry: the next run translates that string again (and reviews it again).
3. Then: `node scripts/translate.mjs --apply-reviews` and `npm run build`.

Until then the app simply shows English for that string. Nothing is accepted silently.

## After a wallet update

Run the same command again (`node scripts/translate.mjs --all`). `locales/<code>.meta.json` records, for every
string, a hash of the English it was translated from; only strings whose English changed, or that are new or
missing, are sent. The dry run shows how few.

## How a volunteer fixes one string

1. Find the string in `locales/<code>.json` (the English is under the same key in `src/strings/en.json`; the
   note in `src/strings/en.notes.json` says where it appears and what must not change).
2. Edit the text. Keep every `{placeholder}` exactly, keep `DOGE`, `Dogecoin`, `DogeJS`, `MAINNET`, numbers
   and web addresses as they are, no HTML.
3. Run `node scripts/translate.mjs --check --lang <code>`; it must say `ok`.
4. In `locales/<code>.meta.json`, set that key's `"by"` to `"volunteer"` (so it is clear it was corrected by a
   person). Open a pull request with both files. A changed English string later replaces the fix with a new
   translation, as it should.

## Rules the checks enforce

For every string: all keys present (missing ones fall back to English per key) and no unknown keys; the same
`{placeholders}`; the protected terms (`src/strings/translation-guide.json`: DOGE, Dogecoin, DogeJS, MAINNET,
BIP39, xpub, web addresses …) and every number unchanged; Latin digits only (amounts and addresses keep `0-9`
and a dot in every language); the plural forms that language uses (CLDR, from `Intl.PluralRules`, for example
six for Arabic and Welsh, four for Russian, one for Japanese); no HTML or markdown, no control, invisible or
text-direction characters; a sane length (not under 15% or over 3 times the English); and, for longer strings,
not identical to the English. The app checks the file's SHA-256 against the value compiled into it before
using it, and checks every entry again; a translation is only ever shown as text, never as HTML.

## The Shop

`scripts/translate.mjs --config <file>` works for any table in the same format. The Shop would need:
1. its table as JSON (it is `shop-mode/src/strings/en.ts` today: a JSON copy, or the TS file reading a
   JSON file as the wallet does), with the plural objects as they are;
2. a notes file and a translation guide (protected terms such as the till's currency codes, a glossary);
3. a `translate.config.json` pointing at those, at the shared `languages.json` and at `shop-mode/locales`;
4. its app to load and check locale files as the wallet does (`src/lib/i18n.ts`, build map of hashes).
No change to the script itself.

## Not verifiable here

The script was tested against a local fake of the API (success, malformed answers, missing placeholders,
rate limits, time-outs, batches, review disagreements, interrupted runs). It has not been run against the
real API from this workspace (no key here). Translation quality can only be judged by people who read each
language.
