// Builds the static wallet app into the site folder and writes build-info.json + SHA256SUMS.
//
// Output (default dist/; WALLET_OUT overrides; `SITE_DIR=../website npm run build:site` writes site/wallet/app in a website checkout):
//   index.html, app-<hash>.js, app-<hash>.css, verify-worker-<hash>.js (0.3.0), manifest.webmanifest,
//   sw.js, icons/*, THIRD_PARTY_LICENSES.txt, build-info.json, SHA256SUMS,
//   0.13.0: locales/<code>-<hash>.json for every locales/<code>.json of the package that passes the
//   translation check (scripts/i18n-check.mjs) with at least 95% of the keys. Their names and SHA-256 are
//   compiled into the app, which checks a file before using it; they are listed in SHA256SUMS and in the build
//   hash, and the service worker caches one only when it is first used (it is not downloaded at install).
//
// Test build (end-to-end tests only):  node build.mjs --test-rules regtest-for-testnet
//   The testnet wallet then checks block headers against REGTEST proof-of-work rules, so a test
//   server can mine a real chain at an easy target. The build refuses to write such a build into
//   the site folder, marks it in build-info.json, the version string and the About screen.
//
// The build is reproducible (no timestamps). The build hash is the SHA-256 of the sorted
// `sha256sum`-style lines ("<sha256>  <path>\n") of every app file except sw.js, build-info.json
// and SHA256SUMS. sw.js embeds it, so a changed app file always produces a changed worker.

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLocale, loadProject } from './scripts/i18n-check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// Default: dist/ only. `SITE_DIR=../website npm run build:site` writes into a checkout of the website repository (site/wallet/app).
const siteTarget = process.argv.includes('--site') ? resolve(process.env.SITE_DIR ?? (() => { throw new Error('--site needs SITE_DIR=<checkout of the website repository>'); })(), 'site/wallet/app') : null;
const OUT = resolve(process.env.WALLET_OUT ?? siteTarget ?? join(here, 'dist'));
const SITE = process.env.SITE_DIR ? resolve(process.env.SITE_DIR, 'site') : '/nonexistent-site-folder';
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const argv = process.argv.slice(2);
const testRulesArg = argv.includes('--test-rules') ? argv[argv.indexOf('--test-rules') + 1] : '';
if (testRulesArg && testRulesArg !== 'regtest-for-testnet') throw new Error(`unknown --test-rules ${testRulesArg}`);
if (testRulesArg && (OUT === SITE || OUT.startsWith(SITE + '/'))) throw new Error('A test-rules build must never be written into the site folder. Set WALLET_OUT to a folder outside it.');
const VERSION = testRulesArg ? `${pkg.version}-test-${testRulesArg}` : pkg.version;
// 0.5.0, TEST builds only: --test-community FILE replaces the built-in community-server list (a JSON
// file {"testnet":[{"url","operator"}],"mainnet":[...]}) so the end-to-end test can use local fakes.
const testCommunityArg = argv.includes('--test-community') ? argv[argv.indexOf('--test-community') + 1] : '';
if (testCommunityArg && !testRulesArg) throw new Error('--test-community is only allowed in a --test-rules build');
const testCommunity = testCommunityArg ? JSON.stringify(JSON.parse(readFileSync(resolve(testCommunityArg), 'utf8'))) : '';
// 0.10.0, TEST builds only: --test-public FILE ({"blockcypher": url, "blockchair": url}) points the free
// public service at local fakes. The production build always uses the real BlockCypher and Blockchair URLs.
const testPublicArg = argv.includes('--test-public') ? argv[argv.indexOf('--test-public') + 1] : '';
if (testPublicArg && !testRulesArg) throw new Error('--test-public is only allowed in a --test-rules build');
const testPublic = testPublicArg ? JSON.stringify(JSON.parse(readFileSync(resolve(testPublicArg), 'utf8'))) : '';
// 0.8.0, TEST builds only: --test-ledger-sim bundles a simulated Ledger (src/ui/ledger-sim-hook.test-build.ts,
// @dogejs/ledger/simulator) behind a fake navigator.hid, active only when the test page sets
// window.__DOGEJS_TEST_LEDGER__. The production build uses src/ui/ledger-sim-hook.ts (no simulator) and is
// checked below to contain none of it.
const testLedgerSim = argv.includes('--test-ledger-sim');
if (testLedgerSim && !testRulesArg) throw new Error('--test-ledger-sim is only allowed in a --test-rules build');
const SIM_MARKERS = /SimulatedLedger|FakeHid|__DOGEJS_TEST_LEDGER__|__dogejsLedgerSim|DOGEJS-TEST-BUILD-SIMULATED-LEDGER|ledger-sim-hook\.test-build/;
const simPlugin = {
  name: 'ledger-sim-hook',
  setup(b) {
    b.onResolve({ filter: /\/ledger-sim-hook\.js$/ }, (args) => ({ path: join(args.resolveDir, testLedgerSim ? 'ledger-sim-hook.test-build.ts' : 'ledger-sim-hook.ts') }));
  },
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// 0.13.0: the locale files. TEST builds only: --test-locales DIR adds the files of DIR (pseudo-locales from
// scripts/pseudo-locales.mjs), checked like any other; --test-locales-unchecked DIR adds them WITHOUT the check
// (the hostile-locale test: the app must stay safe even if a bad file got past every check).
const MIN_COVERAGE = 0.95;
const testLocalesArg = argv.includes('--test-locales') ? argv[argv.indexOf('--test-locales') + 1] : '';
const testUncheckedArg = argv.includes('--test-locales-unchecked') ? argv[argv.indexOf('--test-locales-unchecked') + 1] : '';
if ((testLocalesArg || testUncheckedArg) && !testRulesArg) throw new Error('--test-locales is only allowed in a --test-rules build');
const project = loadProject(join(here, 'translate.config.json'));
const localeSources = [];
for (const [dir, checked] of [[project.outDir, true], [testLocalesArg && resolve(testLocalesArg), true], [testUncheckedArg && resolve(testUncheckedArg), false]]) {
  if (!dir || !existsSync(dir)) continue;
  for (const f of readdirSync(dir).sort()) {
    const m = /^([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?)\.json$/.exec(f);
    if (m) localeSources.push({ code: m[1], path: join(dir, f), checked });
  }
}
const localeFiles = new Map(); // code -> { name, bytes, coverage }
const localeReport = [];
for (const src of localeSources) {
  let table;
  try {
    table = JSON.parse(readFileSync(src.path, 'utf8'));
  } catch {
    localeReport.push(`  ${src.code}: NOT BUILT (not valid JSON)`);
    continue;
  }
  if (src.checked) {
    const r = checkLocale(src.code, table, project);
    if (r.problems.length || r.coverage < MIN_COVERAGE) {
      localeReport.push(`  ${src.code}: NOT BUILT (${r.problems.length} problem(s), ${(r.coverage * 100).toFixed(1)}% of keys; run: node scripts/translate.mjs --check --lang ${src.code})`);
      continue;
    }
    localeReport.push(`  ${src.code}: ${(r.coverage * 100).toFixed(1)}% of keys`);
  } else localeReport.push(`  ${src.code}: UNCHECKED (test build only)`);
  // Canonical form: only keys of the English table (unchecked test files are kept as they are), sorted.
  const keys = Object.keys(table).filter((k) => !src.checked || k in project.en).sort();
  const bytes = Buffer.from(JSON.stringify(Object.fromEntries(keys.map((k) => [k, table[k]]))));
  localeFiles.set(src.code, { name: `locales/${src.code}-${sha256(bytes).slice(0, 12)}.json`, bytes, coverage: src.checked ? Number((1 - Object.keys(project.en).filter((k) => !(k in table)).length / Object.keys(project.en).length).toFixed(4)) : null });
}
const LOCALES_DEFINE = Object.fromEntries([...localeFiles].map(([code, f]) => [code, { file: f.name.slice('locales/'.length), sha256: sha256(f.bytes) }]));
const sri = (buf) => `sha384-${createHash('sha384').update(buf).digest('base64')}`;

// Content-Security-Policy for the app page (meta tag). connect-src cannot list the user's
// endpoints at build time, so it allows any https origin plus local http; at start-up the app adds
// a second, stricter policy limited to the configured endpoint origins (see src/ui/main.ts).
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

// The verification worker first: the app embeds its file name and SHA-256 and checks it before
// starting it.
const worker = await build({
  entryPoints: [join(here, 'src/worker/verify-worker.ts')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  write: false,
  logLevel: 'warning',
});
const workerBytes = Buffer.from(worker.outputFiles[0].contents);
if (/\bfetch\(|XMLHttpRequest|WebSocket|importScripts|indexedDB|localStorage/.test(workerBytes.toString('utf8'))) throw new Error('the verification worker must not contain network or storage code');
const workerName = `verify-worker-${sha256(workerBytes).slice(0, 12)}.js`;

const js = await build({
  entryPoints: [join(here, 'src/ui/main.ts')],
  bundle: true,
  plugins: [simPlugin],
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  write: false,
  define: {
    __APP_VERSION__: JSON.stringify(VERSION),
    __VERIFY_WORKER__: JSON.stringify({ path: workerName, sha256: sha256(workerBytes) }),
    __DOGEJS_TEST_RULES__: JSON.stringify(testRulesArg),
    __DOGEJS_TEST_COMMUNITY__: JSON.stringify(testCommunity),
    __DOGEJS_TEST_PUBLIC__: JSON.stringify(testPublic),
    __LOCALES__: JSON.stringify(LOCALES_DEFINE),
  },
  logLevel: 'warning',
});
const jsBytes = Buffer.from(js.outputFiles[0].contents);
if (!testLedgerSim && SIM_MARKERS.test(jsBytes.toString('utf8'))) throw new Error('the production bundle must not contain the Ledger simulator');
if (testLedgerSim && !SIM_MARKERS.test(jsBytes.toString('utf8'))) throw new Error('--test-ledger-sim: the simulator did not get into the test bundle');
const css = await build({ entryPoints: [join(here, 'src/static/app.css')], bundle: true, minify: true, write: false, loader: { '.css': 'css' }, logLevel: 'warning' });
const cssBytes = Buffer.from(css.outputFiles[0].contents);

const jsName = `app-${sha256(jsBytes).slice(0, 12)}.js`;
const cssName = `app-${sha256(cssBytes).slice(0, 12)}.css`;

// Fresh output folder contents (only files this build owns).
mkdirSync(join(OUT, 'icons'), { recursive: true });
if (localeFiles.size) mkdirSync(join(OUT, 'locales'), { recursive: true });
for (const f of readdirSync(OUT)) if (/^(app|verify-worker)-[0-9a-f]{12}\.(js|css)$/.test(f)) rmSync(join(OUT, f));

const files = new Map(); // path -> Buffer
for (const f of localeFiles.values()) files.set(f.name, f.bytes);
files.set(jsName, jsBytes);
files.set(cssName, cssBytes);
files.set(workerName, workerBytes);
const html = readFileSync(join(here, 'src/static/index.html'), 'utf8')
  .replace('{{CSP}}', CSP)
  .replace('{{APP_JS}}', jsName)
  .replace('{{APP_JS_SRI}}', sri(jsBytes))
  .replace('{{APP_CSS}}', cssName)
  .replace('{{APP_CSS_SRI}}', sri(cssBytes));
if (/\{\{/.test(html)) throw new Error('unreplaced placeholder in index.html');
files.set('index.html', Buffer.from(html));
files.set('manifest.webmanifest', readFileSync(join(here, 'src/static/manifest.webmanifest')));
for (const f of readdirSync(join(here, 'assets/icons')).sort()) files.set(`icons/${f}`, readFileSync(join(here, 'assets/icons', f)));
// The package's THIRD_PARTY_LICENSES (qrcode-generator, @dogejs/core's and @dogejs/node's lists, the coin image).
files.set('THIRD_PARTY_LICENSES.txt', readFileSync(join(here, 'THIRD_PARTY_LICENSES')));

const paths = [...files.keys()].sort();
const sumLines = paths.map((p) => `${sha256(files.get(p))}  ${p}\n`).join('');
const buildHash = sha256(Buffer.from(sumLines));

const swFiles = paths.filter((p) => p !== 'THIRD_PARTY_LICENSES.txt' && !p.startsWith('locales/')).map((p) => ({ path: p, sha256: sha256(files.get(p)) }));
// 0.13.0: locale files are cached on first use (checked against this hash), not downloaded at install.
const swLazy = paths.filter((p) => p.startsWith('locales/')).map((p) => ({ path: p, sha256: sha256(files.get(p)) }));
const sw = readFileSync(join(here, 'src/static/sw.js'), 'utf8')
  .replace("'__BUILD_HASH__'", JSON.stringify(buildHash))
  .replace("'__APP_VERSION__'", JSON.stringify(VERSION))
  .replace('__FILES__', JSON.stringify(swFiles))
  .replace('__LAZY__', JSON.stringify(swLazy));
if (/__[A-Z_]+__/.test(sw.replace(/__pinned-build/, ''))) throw new Error('unreplaced placeholder in sw.js');
const swBytes = Buffer.from(sw);

for (const [p, b] of files) writeFileSync(join(OUT, p), b);
writeFileSync(join(OUT, 'sw.js'), swBytes);
const allSums = [...paths, 'sw.js'].sort().map((p) => `${sha256(p === 'sw.js' ? swBytes : files.get(p))}  ${p}\n`).join('');
writeFileSync(join(OUT, 'SHA256SUMS'), allSums);

const info = {
  name: pkg.name,
  version: VERSION,
  ...(testRulesArg ? { TEST_BUILD: `--test-rules ${testRulesArg}: testnet headers are checked against regtest proof-of-work rules.${testCommunity ? ' Community-server list replaced by --test-community.' : ''}${testPublic ? ' Free public service pointed at local fakes by --test-public.' : ''}${testLedgerSim ? ' Includes a SIMULATED Ledger (--test-ledger-sim).' : ''} For end-to-end tests only. Never publish.` } : {}),
  buildHash,
  buildHashRule:
    'SHA-256 of the sorted lines "<sha256>  <path>\\n" (sha256sum format) for every file listed in "files". sw.js, SHA256SUMS and build-info.json are not included; sw.js embeds buildHash.',
  verify: 'cd wallet/app && sha256sum -c SHA256SUMS   (then compare buildHash with the value published in the DogeJS repository)',
  files: Object.fromEntries(paths.map((p) => [p, { bytes: files.get(p).length, sha256: sha256(files.get(p)) }])),
  'sw.js': { bytes: swBytes.length, sha256: sha256(swBytes) },
  subresourceIntegrity: { [jsName]: sri(jsBytes), [cssName]: sri(cssBytes) },
  verifyWorker: { path: workerName, sha256: sha256(workerBytes), note: 'Started with new Worker() only after the app checked this SHA-256 (no SRI attribute exists for workers); also pinned by sw.js.' },
  contentSecurityPolicy: CSP,
  locales: Object.fromEntries([...localeFiles].map(([code, f]) => [code, { file: f.name, sha256: sha256(f.bytes), coverage: f.coverage }])),
  localesNote: 'Translations (0.13.0): fetched only when chosen, from this site; the app accepts a file only if its SHA-256 matches the value compiled into app-*.js, and the service worker caches it on first use.',
};
writeFileSync(join(OUT, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');

// Remove icons and locale files no longer produced.
for (const f of readdirSync(join(OUT, 'icons'))) if (!files.has(`icons/${f}`)) rmSync(join(OUT, 'icons', f));
if (existsSync(join(OUT, 'locales'))) {
  for (const f of readdirSync(join(OUT, 'locales'))) if (!files.has(`locales/${f}`)) rmSync(join(OUT, 'locales', f));
  if (!readdirSync(join(OUT, 'locales')).length) rmSync(join(OUT, 'locales'), { recursive: true });
}
if (!existsSync(join(OUT, 'index.html'))) throw new Error('build failed');

console.log(`DogeJS Wallet ${VERSION} -> ${OUT}${testRulesArg ? '   (TEST BUILD: never publish)' : ''}`);
console.log(`build hash ${buildHash}`);
console.log(`languages: en (built in)${localeReport.length ? '\n' + localeReport.join('\n') : ', no other locale files'}`);
for (const p of [...paths, 'sw.js']) {
  const b = p === 'sw.js' ? swBytes : files.get(p);
  console.log(`  ${sha256(b)}  ${String(b.length).padStart(7)} B  ${p}`);
}
console.log(`  SRI ${jsName}: ${sri(jsBytes)}`);
console.log(`  SRI ${cssName}: ${sri(cssBytes)}`);
