#!/usr/bin/env python3
"""Real-browser end-to-end run of the BUILT wallet in headless Chrome (Playwright + installed Chrome).

Servers (all on 127.0.0.1; 0.9.0: ports 8930-8938 by default, set WALLET_E2E_PORT to move them;
the port numbers below are the 0.5.0 layout, add 50). 0.8.0: ledger_test (Hardware wallet beta,
simulated Ledger in the test build only). 0.9.0: paymany_test ("Pay many": paste 5 rows -> review ->
pay -> one transaction with 5 outputs + change seen by the fake server; invalid rows, duplicates,
insufficient funds; mainnet re-auth against a mainnet fake server on port +8) and the upgrade from
the built 0.8.0. 0.9.1 (polish): "password" wording, headings without full stops, upgrade from
the built 0.9.0. 0.10.0: the test build points the free public service at a local fake (port +9,
e2e/fake-public-server.mjs) so the mainnet screens show its card without the real network; the upgrade
starts from the built 0.9.1. The free-service flows themselves are in e2e/public_e2e.py. 0.11.0: the
first-run question (practise first), the update prompt's hashes behind "Check the build", upgrade from
the built 0.10.0. 0.14.0: upgrade from the built 0.13.1 (and a language chosen there survives the update).
0.13.0: upgrade from the built 0.12.0 (no language stored: English, as before; More lists
Language); the language checks themselves are in e2e/i18n_e2e.py.
  8880  the CDN-like strict server (tools/strict_server.py) for the site (serves
        site/wallet/app, the PRODUCTION 0.5.0 build); after the offline test it serves a copy of the
        OLD 0.4.0 build, upgraded in place to 0.5.0
  8881  FAKE Esplora A (e2e/fake-esplora.mjs, testnet, test only; real self-mined headers, regtest PoW)
  8882  FAKE Esplora B: an honest mirror of A that can be told to disagree
  8883  FAKE Esplora on the WRONG network (reports the mainnet genesis hash); also listed as a
        community server in the test build
  8884  the TEST build (build.mjs --test-rules regtest-for-testnet --test-community ..., written by
        this script outside the site): the main flow. It differs from production only in checking
        testnet headers against regtest PoW rules (so the fake chain really verifies in the browser)
        and in its community-server list (8886 and 8883 instead of the QED servers).
  8885  FAKE Esplora L: the lying server (verified-confirmation lies, one per payment)
  8886  FAKE Esplora C: the community server of the test build (a mirror of A that can be told to hang)

0.5.0: the recovery phrase screen's "Print" (print media and a real PDF hold only the print sheet)
and "Save a copy" (a real download, its content, the follow-up card); the 6-digit PIN on the keypad
(weak PIN refused, keyboard input, confirm, auto-submit, shake and "Wrong PIN", green check); the
stored attempt limiter (countdown after 5 wrong PINs, survives a reload); community servers (online,
not answering, wrong network, "Use this server"), "Set up later" and the "No server connected" home;
the coin mark; upgrade 0.4.0 -> 0.5.0 opens the 0.4.0 passphrase vault.

0.4.0: the same flow through the redesigned interface (bottom navigation, More list, collapsible
verification details), plus checks that no status disclaimer or playful label is on screen and that
the mainnet switch asks for the typed word MAINNET; upgrade 0.3.0 -> 0.4.0.

0.3.0 additions: in-browser verification of every confirmation (Web Worker under the strict CSP),
badges, detail view and explainer; the lying server in every way (wrong merkle root, proof for
another transaction, header that does not hash to the block, broken linkage, insufficient work,
truncated proof, oversized proof, withholding, AuxPoW stripped); the PRODUCTION build refuses the
regtest-difficulty chain (bad target) and holds those coins back; upgrade 0.2.0 -> 0.3.0 (now 0.3.0 -> 0.4.0).

Flow: create (print, save a copy) -> quiz (helpful feedback) -> PIN -> community servers -> wrong-network server refused -> server A
-> receive QR -> funded -> send (payment link, steps, review, fee check) -> exactly one valid
broadcast -> followed by txid through a fake reorg -> take-the-fee-from-the-amount send ->
watch-only export, watch-only wallet in a second context prepares an unsigned file -> the key
wallet imports, reviews and signs it -> it broadcasts -> sign message -> two servers, then they
disagree (send blocked) and agree again -> lock/unlock/reload -> CSP -> service worker -> mainnet
gate -> send max -> community servers not answering, set up later, attempt limiter -> offline ->
console check -> upgrade 0.4.0 -> 0.5.0 needs the user's acceptance and the 0.4.0 passphrase vault
unlocks in 0.5.0.

Screenshots of every main screen, light and dark, at phone size: ./reports/wallet-*.png.
Transcript: ./reports/wallet-e2e-transcript.txt. Exits non-zero on the first failed check.
Run from wallet after `npm run build`:  python3 e2e/run.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
SITE = os.path.abspath(os.path.join(os.environ.get('SITE_DIR', os.path.join(PKG, '..', 'website')), 'site'))  # a website checkout with the wallet built into it: SITE_DIR=../website npm run build:site
OLD_APP = os.environ.get('WALLET_OLD_APP', '/path/to/dogejs')
# 0.16.0: the build that was in site/wallet/app before this round (wallet 0.15.2), copied as found; the 0.15.2
# source rebuilds it byte for byte.
OLD_VER = '0.15.2'
OLD_HASH = '90328f194220e34f591087845b8a9a8370fb958e69c91597c47015dc335faf7f'
TEST_ROOT = os.environ.get('WALLET_TEST_ROOT', '/tmp/dogejs-wallet-e2e-build')
REPORTS = os.path.join(HERE, 'out')
# 0.6.0: eight ports (0.7.0: 8900-8907 by default, WALLET_E2E_PORT to move them). The upgrade copy reuses the
# site port: it starts only after the site server was stopped (offline test), in a fresh browser context.
VER = __import__('json').load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'package.json')))['version']
_P = int(os.environ.get('WALLET_E2E_PORT', '9451'))  # 0.16.0: 9451-9459 (0.15.0: 9281-9289)
SITE_PORT, A_PORT, B_PORT, WRONG_PORT, TEST_PORT, LIE_PORT, C_PORT = _P, _P + 1, _P + 2, _P + 3, _P + 4, _P + 5, _P + 6
# 0.6.0: the sign-in test page (a relying party on a DIFFERENT origin than the wallet).
RP_PORT = _P + 7
# 0.9.0: a MAINNET fake server (mainnet genesis and mainnet addresses) for the Pay many re-auth test.
MAIN_PORT = _P + 7  # 0.11.0: shares RP_PORT's number (paymany_test stops M before pay_test starts rp), so the run fits in 9 ports
# 0.10.0: the fake free public service (BlockCypher + Blockchair shapes) for the test build.
PUB_PORT = _P + 8
PUB = f'http://127.0.0.1:{PUB_PORT}'
M = f'http://127.0.0.1:{MAIN_PORT}'
RP = f'http://127.0.0.1:{RP_PORT}/'
STRICT = os.path.join(HERE, 'strict_server.py')
COPY_PORT = SITE_PORT
PROD_APP = f'http://127.0.0.1:{SITE_PORT}/wallet/app/'
APP = f'http://127.0.0.1:{TEST_PORT}/wallet/app/'
L = f'http://127.0.0.1:{LIE_PORT}'
A = f'http://127.0.0.1:{A_PORT}'
B = f'http://127.0.0.1:{B_PORT}'
WRONG = f'http://127.0.0.1:{WRONG_PORT}'
C = f'http://127.0.0.1:{C_PORT}'
PASS = 'violet tractor puzzle ember lagoon'
PIN = '382915'
W, H = 360, 780
log_lines = []
unlock_times = []
procs = {}
shots = []


def log(msg):
    line = f'[{time.strftime("%H:%M:%S")}] {msg}'
    print(line, flush=True)
    log_lines.append(line)


checks = {'n': 0}


def check(cond, msg):
    if not cond:
        log(f'FAIL: {msg}')
        raise SystemExit(1)
    checks['n'] += 1
    log(f'ok {checks["n"]}: {msg}')


def http(method, url, body=None, raw=False):
    data = (body if isinstance(body, str) else json.dumps(body)).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'content-type': 'application/json'})
    with urllib.request.urlopen(req, timeout=10) as r:
        t = r.read().decode()
        return t if raw else json.loads(t)


def start(name, args, cwd, port):
    # 0.9.0: refuse a port that is already taken (a leftover server would answer for the new one).
    import socket
    with socket.socket() as so:
        if so.connect_ex(('127.0.0.1', port)) == 0:
            raise RuntimeError(f'port {port} is already in use; stop the old server first')
    procs[name] = subprocess.Popen(args, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            urllib.request.urlopen(f'http://127.0.0.1:{port}/', timeout=1)
            return
        except urllib.error.HTTPError:
            return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError(f'{name} did not start')


def stop(name):
    p = procs.pop(name, None)
    if p:
        p.terminate()
        p.wait(timeout=10)


def fake(name, port, *extra):
    start(name, ['node', os.path.join(HERE, 'fake-esplora.mjs'), str(port), *extra], PKG, port)


def shot(page, name, dark=True):
    """Light screenshot, then the same screen in dark mode. Checks no horizontal overflow at phone width."""
    page.evaluate('() => document.querySelectorAll("#toasts .toast").forEach(t => t.remove())')
    over = page.evaluate('() => document.documentElement.scrollWidth')
    if over > W:
        wide = page.evaluate(f"""() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > {W} + 0.5).slice(0, 8).map(e => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right))""")
        log(f'overflowing elements: {wide}')
        sw = page.evaluate("() => [...document.querySelectorAll('*')].filter(e => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).slice(0, 10).map(e => e.tagName + '.' + e.className + ' ' + e.scrollWidth + '/' + e.clientWidth)")
        log(f'elements with inner overflow: {sw}')
    check(over <= W, f'{name}: no horizontal scrolling at {W}px (scrollWidth {over})')
    path = f'{REPORTS}/wallet-{name}.png'
    full = True
    page.screenshot(path=path, full_page=full)
    shots.append(path)
    if dark:
        page.emulate_media(color_scheme='dark')
        time.sleep(0.15)
        dpath = f'{REPORTS}/wallet-{name}-dark.png'
        page.screenshot(path=dpath, full_page=full)
        shots.append(dpath)
        page.emulate_media(color_scheme='light')
        time.sleep(0.1)
    log(f'screenshot {path}{" (+ dark)" if dark else ""}')


def decode_qr(png):
    jsqr = os.path.abspath(os.path.join(PKG, 'node_modules/jsqr'))
    if not os.path.isdir(jsqr):
        return None
    from PIL import Image
    im = Image.open(png).convert('RGBA')
    raw = '/tmp/dogejs-wallet-qr.rgba'
    open(raw, 'wb').write(im.tobytes())
    js = (f"const q=require({json.dumps(jsqr)});const d=new Uint8ClampedArray(require('fs').readFileSync({json.dumps(raw)}));"
          f"const r=q(d,{im.size[0]},{im.size[1]});process.stdout.write(r?r.data:'')")
    return subprocess.run(['node', '-e', js], capture_output=True, text=True, timeout=30).stdout


def wait_screen(page, name, timeout=20000):
    page.wait_for_function(f'() => document.getElementById("main").dataset.screen === "{name}"', timeout=timeout)


def main_text(page):
    return page.inner_text('#main')


def label_id(page, text, exact=True):
    sel = f'label:text-is("{text}")' if exact else f'label:has-text("{text}")'
    return '#' + page.eval_on_selector(sel, 'l => l.htmlFor')


def fill(page, text, value, exact=True):
    page.fill(label_id(page, text, exact), value)


def wait_text(page, pattern, timeout=20000, where='#main'):
    page.wait_for_function('([w, p]) => new RegExp(p).test(document.querySelector(w).textContent)', arg=[where, pattern], timeout=timeout)


def open_details(page):
    """0.4.0 collapses verification details under a summary; inner_text only sees open ones."""
    page.evaluate('() => document.querySelectorAll("#main details").forEach(d => d.open = true)')


def go_more(page, row):
    """0.4.0: secondary screens are reached through the More tab (a grouped list)."""
    page.click('#tab-more')
    wait_screen(page, 'settings')
    page.click(f'button.list-row:has-text("{row}")')


DISCLAIMERS = ['Experimental', 'experimental', 'not audited', 'Not audited', 'never tested', 'Never tested', 'no value', 'such ', 'wow', 'Do not use', 'MAINNET: real coins']


def focus_is_h1(page):
    return page.evaluate('() => document.activeElement && (document.activeElement.tagName === "H1" || document.activeElement.tagName === "H2")')


def tap_pin(page, pin):
    for d in pin:
        page.click(f'.pin-key[data-digit="{d}"]')


def type_pin(page, pin):
    """The hardware keyboard path of the keypad."""
    page.keyboard.type(pin)


def click_closing(pop, selector):
    """0.10.0: clicks a button that closes its own window; the window may close before Playwright has
    finished the click (TargetClosedError). The surrounding expect_event('close') checks that it closed."""
    try:
        pop.click(selector, no_wait_after=True)
    except Exception as e:
        if 'closed' not in str(e):
            raise


def watch_flash(page):
    """0.10.0: records in the page whether the keypad's shake and green check were shown (MutationObserver)."""
    page.evaluate('''() => { window.__okSeen = false; window.__shakeSeen = false;
        const ok = document.querySelector(".pin-ok"), dots = document.querySelector(".pin-dots");
        new MutationObserver(() => { if (ok && !ok.hidden) window.__okSeen = true; if (dots && dots.classList.contains("shake")) window.__shakeSeen = true; })
          .observe(document.getElementById("main"), { subtree: true, attributes: true, attributeFilter: ["hidden", "class"] }); }''')


def pin_unlock(page, pin=PIN, keyboard=False, timeout=60000):
    """Unlocks a PIN vault on the keypad; returns the seconds from the sixth digit to the home screen."""
    wait_screen(page, 'unlock')
    page.wait_for_selector('.pinpad:not(.off)', timeout=timeout)
    watch_flash(page)
    t0 = time.time()
    (type_pin if keyboard else tap_pin)(page, pin)
    # 0.10.0: the green check shows for about 350 ms; when the page is busy right after the unlock a poll
    # can miss it although the wallet opened, so the wallet screen counts as the end of the check too.
    page.wait_for_function('() => { const ok = document.querySelector(".pin-ok"); return (ok && !ok.hidden) || ["home", "endpoint"].includes(document.getElementById("main").dataset.screen); }', timeout=timeout)
    t_check = time.time() - t0
    page.wait_for_function('() => ["home", "endpoint"].includes(document.getElementById("main").dataset.screen)', timeout=timeout)
    t_home = time.time() - t0
    check(page.evaluate('() => window.__okSeen === true'), 'the green check was shown before the wallet opened (recorded in the page)')
    unlock_times.append(t_check)
    log(f'PIN unlock: {t_check:.2f}s from the sixth digit to the green check (key derivation, decryption, account), {t_home:.2f}s to the wallet screen')
    return t_check


def choose_pin(page, pin=PIN, keyboard=True):
    wait_screen(page, 'pin')
    (type_pin if keyboard else tap_pin)(page, pin)
    wait_text(page, 'Enter the same PIN again')
    (type_pin if keyboard else tap_pin)(page, pin)


def broadcasts():
    return http('GET', f'{A}/__fake/broadcasts')


def balance(page):
    return page.inner_text('.balance .big')


def node_json(script):
    out = subprocess.run(['node', '--input-type=module', '-e', script], cwd=PKG, capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(out.stderr)
    return json.loads(out.stdout)


def run():
    os.makedirs(REPORTS, exist_ok=True)
    for f in os.listdir(REPORTS):
        if re.match(r'^wallet-(\d\d|verify)-.*\.png$', f):
            os.remove(os.path.join(REPORTS, f))
    # The test build: regtest PoW rules for testnet, and local fakes as its community servers.
    community = os.path.join(TEST_ROOT, 'community-test.json')
    os.makedirs(os.path.join(TEST_ROOT, 'wallet/app'), exist_ok=True)
    json.dump({'testnet': [{'url': C, 'operator': 'QED'}, {'url': WRONG, 'operator': 'QED'}], 'mainnet': []}, open(community, 'w'))
    public = os.path.join(TEST_ROOT, 'public-test.json')
    json.dump({'blockcypher': f'{PUB}/v1/doge/main', 'blockchair': f'{PUB}/dogecoin'}, open(public, 'w'))
    subprocess.run(['node', 'build.mjs', '--test-rules', 'regtest-for-testnet', '--test-community', community, '--test-public', public, '--test-ledger-sim'], cwd=PKG, check=True, env={**os.environ, 'WALLET_OUT': os.path.join(TEST_ROOT, 'wallet/app')}, stdout=subprocess.DEVNULL)
    test_info = json.load(open(os.path.join(TEST_ROOT, 'wallet/app/build-info.json')))
    prod_info = json.load(open(os.path.join(SITE, 'wallet/app/build-info.json')))
    check(test_info['version'] == VER + '-test-regtest-for-testnet' and 'TEST_BUILD' in test_info and 'community' in test_info['TEST_BUILD'] and 'SIMULATED Ledger' in test_info['TEST_BUILD'], f'the main flow runs the TEST build ({test_info["version"]}, with the simulated Ledger), served from outside the site')
    check(prod_info['version'] == VER and 'TEST_BUILD' not in prod_info, f'site/wallet/app holds the production {VER} build')
    prod_js = open(os.path.join(SITE, 'wallet/app', [f for f in prod_info['files'] if f.startswith('app-') and f.endswith('.js')][0])).read()
    test_js = open(os.path.join(TEST_ROOT, 'wallet/app', [f for f in test_info['files'] if f.startswith('app-') and f.endswith('.js')][0])).read()
    sim_markers = ['SimulatedLedger', 'FakeHid', '__DOGEJS_TEST_LEDGER__', '__dogejsLedgerSim', 'DOGEJS-TEST-BUILD-SIMULATED-LEDGER']
    found = [m for m in sim_markers if m in prod_js]
    check(not found and 'DOGEJS-TEST-BUILD-SIMULATED-LEDGER' in test_js, f'grep: the Ledger simulator is absent from the PRODUCTION bundle (markers {sim_markers} not found) and present in the test bundle')
    for f in prod_info['files']:
        if f.endswith('.js') or f.endswith('.html'):
            body = open(os.path.join(SITE, 'wallet/app', f), encoding='utf-8', errors='replace').read()
            check(not [m for m in sim_markers if m in body], f'grep: no simulator marker in production file {f}')
    check('https://doge-electrs-testnet-demo.qed.me' in prod_js and '127.0.0.1:' + str(C_PORT) not in prod_js, 'the production build carries the built-in QED community servers, not the test list')
    start('site', [sys.executable, STRICT, SITE, str(SITE_PORT)], SITE, SITE_PORT)
    start('testsite', [sys.executable, STRICT, TEST_ROOT, str(TEST_PORT)], TEST_ROOT, TEST_PORT)
    fake('A', A_PORT)
    fake('C', C_PORT, '--mirror', A)
    fake('B', B_PORT, '--mirror', A)
    fake('wrong', WRONG_PORT, '--genesis', 'mainnet')
    fake('L', LIE_PORT)
    start('pub', ['node', os.path.join(HERE, 'fake-public-server.mjs'), str(PUB_PORT)], PKG, PUB_PORT)
    log(f'production site on {SITE_PORT}; test build on {TEST_PORT}; FAKE esplora A {A_PORT}, mirror B {B_PORT}, wrong-network {WRONG_PORT}, lying L {LIE_PORT}')
    console, errors = [], []
    with sync_playwright() as p:
        # 0.7.0: Chrome's fake camera (a moving test pattern) for the scan view; no real camera exists here.
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
        only = [x for x in os.environ.get('WALLET_E2E_ONLY', '').split(',') if x]
        if only:
            # Quick partial runs while developing: WALLET_E2E_ONLY=signin,upgrade
            if 'signin' in only:
                signin_test(browser)
            if 'pay' in only:
                pay_test(browser)
            if 'scan' in only:
                scan_test(browser)
            if 'ledger' in only:
                ledger_test(browser)
            if 'paymany' in only:
                paymany_test(browser)
            if 'upgrade' in only:
                stop('site')
                stop('A')
                upgrade_test(browser)
            browser.close()
            return
        ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, accept_downloads=True, color_scheme='light')
        page = ctx.new_page()
        page.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
        page.on('pageerror', lambda e: errors.append(str(e)))

        # 1. first load
        page.goto(APP)
        wait_screen(page, 'welcome')
        body = page.inner_text('body')
        check(not [d for d in DISCLAIMERS if d in body], f'welcome screen carries no status disclaimers or playful labels ({[d for d in DISCLAIMERS if d in body]})')
        page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
        time.sleep(1)
        check(not page.is_visible('#update'), 'no update prompt on the first install')
        check(not page.is_visible('#net-badge') and page.evaluate('() => document.documentElement.lang') == 'en', '0.16.0: a new device is on the real network: no network badge on the first screen')
        check(focus_is_h1(page) and page.inner_text('#status') != '', 'focus is on the screen title and the screen change was announced')
        dark_meta = None
        page.emulate_media(color_scheme='dark')
        time.sleep(0.2)
        dark_meta = page.eval_on_selector('meta[name="theme-color"]', 'm => m.content')
        dark_bg = page.evaluate('() => getComputedStyle(document.body).backgroundColor')
        page.emulate_media(color_scheme='light')
        time.sleep(0.2)
        light_bg = page.evaluate('() => getComputedStyle(document.body).backgroundColor')
        check(dark_meta == '#16110A' and dark_bg != light_bg, f'dark theme follows the system setting (theme-color {dark_meta}, body {dark_bg} vs {light_bg})')
        check(page.eval_on_selector('meta[name="theme-color"]', 'm => m.content') == '#FFFBEF', 'light theme-color is the top bar colour (#FFFBEF)')
        mark = page.eval_on_selector('.bar .brand img', 'i => ({src: i.getAttribute("src"), w: i.naturalWidth, h: i.naturalHeight})')
        check(mark['src'] == 'icons/icon-192.png' and mark['w'] == 192 and mark['h'] == 192, f'the top bar shows the app icon (0.15.0; icons/icon-192.png, loaded {mark["w"]}x{mark["h"]})')
        shot(page, '01-welcome')

        # 2. 0.7.0 create: Welcome -> choose a PIN (twice) -> the wallet is ready. No phrase yet, no server step.
        # 0.16.0: no first-run question; this run practises on the test network, chosen under "Advanced".
        check(not page.is_visible('#net-badge') and page.is_visible('#welcome-advanced'), '0.16.0: no network word on the first screen; a small "Advanced" link')
        page.click('#welcome-advanced')
        wait_screen(page, 'start')
        check(page.inner_text('h1') == 'Advanced' and page.get_attribute('#start-real', 'aria-pressed') == 'true' and 'Practice network (testnet)' in page.inner_text('#start-practice'), '0.16.0: "Advanced": Real Dogecoin is the current choice; "Practice network (testnet)" is the option')
        shot(page, '01b-advanced')
        page.click('#start-practice')
        wait_screen(page, 'welcome')
        check(page.eval_on_selector('#net-badge', 'e => e.textContent') == 'Testnet' and page.is_visible('#net-badge'), '0.16.0: the practice network chosen: the "Testnet" badge shows from the first screen on')
        page.click('button:text-is("Create a new wallet")')
        wait_screen(page, 'pin')
        check(not page.query_selector('.steps') and not page.query_selector('.seed-words'), 'create goes straight to "Choose a PIN": no phrase screen, no step bar')
        # 3. PIN on the keypad (real 11,000,000-iteration PBKDF2 in the browser)
        pt = main_text(page)
        check('A PIN keeps other people who use this device out. For stronger protection, use a password.' in pt and page.is_visible('button:text-is("Use a password instead (stronger)")'), 'PIN setup: one quiet line about strength and the "Use a password instead (stronger)" link')
        check(page.eval_on_selector_all('.pin-key', 'k => k.length') == 11 and page.eval_on_selector_all('#main input', 'i => i.length') == 0, 'keypad: 11 round keys (1-9, 0, delete), no input element holds the digits')
        tap_pin(page, '123456')
        wait_text(page, 'That PIN is easy to guess')
        check(True, 'a weak PIN (123456) is refused with a friendly inline message')
        tap_pin(page, '1212')
        check(page.eval_on_selector_all('.pin-dot.on', 'd => d.length') == 4, 'the dots fill as digits are tapped')
        page.click('.pin-key.del')
        page.keyboard.press('Backspace')
        check(page.eval_on_selector_all('.pin-dot.on', 'd => d.length') == 2, 'delete key and hardware Backspace both remove a digit')
        page.keyboard.press('Backspace')
        page.keyboard.press('Backspace')
        type_pin(page, PIN)
        wait_text(page, 'Enter the same PIN again')
        shot(page, '04-pin-setup')
        type_pin(page, '507146')
        wait_text(page, 'The two PINs were different')
        check(True, 'a different second PIN starts over')
        type_pin(page, PIN)
        wait_text(page, 'Enter the same PIN again')
        t0 = time.time()
        tap_pin(page, PIN)
        wait_screen(page, 'home', 60000)
        log(f'PIN vault: encrypt + self-check + store took {time.time() - t0:.2f}s (PBKDF2 11,000,000 twice)')
        stored = page.evaluate('''async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
            const all = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => r(q.result); }); return all.join('\\n'); }''')
        check('dogejs-wallet-vault' in stored and '"method":"pin"' in stored and '"iterations":11000000' in stored and '"v":1' in stored, 'IndexedDB holds a v1 envelope with "method":"pin" and 11,000,000 iterations')
        import base64
        vault_before = json.loads([x for x in stored.split('\n') if 'dogejs-wallet-vault' in x][0])
        check(sorted(vault_before.keys()) == ['cipher', 'ct', 'format', 'kdf', 'method', 'v'] and len(base64.b64decode(vault_before['ct'])) == 1 + 64 + 32 + 16, 'not backed up yet: the phrase entropy is inside the encrypted vault (payload 0x02, 113-byte ciphertext); the header has no new field')
        check(page.is_visible('.backup-card') and 'Back up your wallet' in page.inner_text('.backup-card') and page.query_selector('#tab-more .tab-dot') is not None, 'home: the "Back up your wallet" card at the top and a dot on More')
        check(page.query_selector('.community.no-server') is not None, 'home: the community-server card in place of the old server step')
        shot(page, '04b-home-new')
        # 0.6.0 fix: the envelope's own keys and values ("method", "pin", ...) are not phrase leaks; "method"
        # is also a BIP39 word, so a random phrase containing it made this check fail now and then.

        # 2b. 0.7.0: "Back up your wallet" from the home card: the PIN again, then the phrase
        # (numbered grid, gate, print, save a copy), then the check with helpful feedback.
        page.click('button:text-is("Back up now")')
        wait_screen(page, 'backup')
        check(not page.query_selector('.seed-words'), 'backup: no word is shown before the PIN is entered again')
        shot(page, '02a-backup-pin')
        tap_pin(page, '000001')
        wait_text(page, 'Wrong PIN', timeout=30000)
        check(not page.query_selector('.seed-words'), 'a wrong PIN on the backup screen shows nothing')
        page.wait_for_selector('.pinpad:not(.off)', timeout=30000)
        tap_pin(page, PIN)
        wait_screen(page, 'seed', 30000)
        words = page.eval_on_selector_all('.seed-words .w', 'els => els.map(e => e.textContent)')
        nums = page.eval_on_selector_all('.seed-words .i', 'els => els.map(e => e.textContent)')
        check(len(words) == 24 and nums == [str(i) for i in range(1, 25)], 'phrase: 24 words in a numbered grid')
        check(page.is_disabled('button:text-is("Continue to the check")'), 'continue is blocked until "I have written these down" is ticked')
        check('step 1 of 2' in main_text(page).lower() and page.query_selector('.steps [aria-current="step"]') is not None, 'progress steps show step 1 of 2 (phrase, check)')
        shot(page, '02-seed')  # reports only: a throwaway test phrase, never on the site
        st = main_text(page)
        check('print a paper copy. If you save a file, print it, then delete the file and empty the trash' in st and 'Never keep the words in cloud storage, email, chat or photos' in st and 'no photo, screenshot, file' not in st, 'phrase screen: guidance recommends paper, then deleting any saved file; never cloud, email, chat or photos')
        # Print: the browser's print dialog is a no-op in headless Chrome; the print layout is checked
        # with print media and a real PDF.
        page.click('#phrase-print')
        page.emulate_media(media='print')
        visible = page.evaluate('''() => [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.print-sheet') && !e.querySelector('.print-sheet')).map(e => e.tagName + '.' + e.className)''')
        sheet = page.inner_text('.print-sheet')
        check(visible == [], f'print media: nothing but the print sheet is rendered ({visible[:5]})')
        check(sheet.startswith('DogeJS Wallet recovery phrase') and 'Dogecoin testnet' in sheet and re.search(r'Created \d{4}-\d\d-\d\d', sheet) and all(f'{i + 1}.' in sheet for i in range(24)) and all(w in sheet for w in words), 'print sheet: title, date, network and the 24 numbered words')
        pdf_path = '/tmp/dogejs-e2e-phrase.pdf'
        page.pdf(path=pdf_path, format='A4')  # under print media (page.pdf follows the emulated media)
        page.emulate_media(media='null')
        pdftext = subprocess.run(['pdftotext', '-layout', pdf_path, '-'], capture_output=True, text=True).stdout if shutil.which('pdftotext') else None
        os.remove(pdf_path)
        if pdftext is None:
            log('note: pdftotext not available, PDF text not checked')
        else:
            conds = {'title': 'DogeJS Wallet recovery phrase' in pdftext, 'words': all(w in pdftext for w in words), 'no buttons': 'Continue to the check' not in pdftext and 'Save a copy' not in pdftext, 'no screen title': 'Write down your recovery phrase' not in pdftext, 'no top bar': 'Wallet\n' not in pdftext and 'Testnet' not in pdftext}
            check(all(conds.values()), f'the printed PDF holds the sheet with all 24 words and none of the screen ({conds})')
            check(pdftext.count('Keep this paper private') == 1 and 'empty the trash' in pdftext, 'the printed sheet ends with the three instruction lines')
        with page.expect_download() as pdl:
            page.click('#phrase-save')
        dl = pdl.value
        fpath = '/tmp/dogejs-e2e-recovery-phrase.txt'
        dl.save_as(fpath)
        ftext = open(fpath).read()
        os.remove(fpath)  # as the app says: delete the file
        check(dl.suggested_filename == 'dogejs-recovery-phrase.txt' and ftext.startswith('DogeJS Wallet recovery phrase\nCreated: ') and 'Network: Dogecoin testnet' in ftext and all(f'{i + 1:2d}. {w}' in ftext for i, w in enumerate(words)), 'Save a copy: dogejs-recovery-phrase.txt with the date, network and the 24 numbered words')
        check('print it, then delete the file and empty the trash. Never keep it in cloud storage, email, chat or photos.' in ftext, 'the saved file carries the same instructions')
        wait_text(page, 'File saved. Print it, then delete the file.')
        check(page.is_visible('label:text-is("I printed it and deleted the file")') and not page.is_checked('#printed-deleted') and page.is_disabled('button:text-is("Continue to the check")'), 'follow-up card: "File saved. Print it, then delete the file." with an optional checkbox')
        st_after = page.evaluate('''async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
            const all = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => r(q.result); }); return all.join('\\n') + ' ' + location.href; }''')
        # 0.12.0: single words gave false alarms (a short word inside the vault's base64, or a BIP39 word that is
        # also a JSON key such as "network"). A leaked phrase shows as consecutive words: no two neighbouring
        # phrase words may appear next to each other (any separator), and no word of 5+ letters outside base64.
        low = st_after.lower()
        pairs = [f'{words[i]} {words[i + 1]}' for i in range(len(words) - 1) if re.search(re.escape(words[i]) + r'[^a-z]{1,6}' + re.escape(words[i + 1]), low)]
        plain = re.sub(r'[A-Za-z0-9+/=_-]{16,}', ' ', st_after)
        longw = [w for w in words if len(w) >= 5 and re.search(r'(?<![A-Za-z])' + re.escape(w) + r'(?![A-Za-z])', plain) and w not in ('network', 'method', 'format', 'cipher', 'version')]
        check(not pairs and not longw, f'after Print and Save a copy nothing of the phrase is in storage or the URL ({len(pairs)} pair(s), {len(longw)} long word(s) found)')
        page.check('#wrote-it')
        page.click('button:text-is("Continue to the check")')
        wait_screen(page, 'quiz')
        labels = [(t, f) for t, f in page.eval_on_selector_all('label', 'ls => ls.map(l => [l.textContent, l.htmlFor])') if re.match(r'^Word #\d+$', t or '')]
        page.fill(f'#{labels[0][1]}', 'notaword')
        other = next(x for x in ['zoo', 'abandon', 'ability'] if x not in words)
        page.fill(f'#{labels[1][1]}', other)
        page.click('button:text-is("Check")')
        qt = main_text(page)
        check('not one of the words' in qt and 'real word, but not word' in qt, 'quiz feedback says "not a list word" vs "wrong position" without revealing the word')
        shot(page, '03-quiz', dark=False)
        for text, fid in labels:
            page.fill(f'#{fid}', words[int(text[6:]) - 1])
        page.click('button:text-is("Check")')
        wait_text(page, 'Your wallet is backed up', timeout=60000)
        check(page.is_visible('.backup-done .done-mark'), 'the check passed: green check "Your wallet is backed up"')
        shot(page, '03b-backup-done', dark=False)
        stored2 = page.evaluate('''async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
            const all = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => r(q.result); }); return all.join('\\n'); }''')
        import base64
        vault_now = json.loads([x for x in stored2.split('\n') if 'dogejs-wallet-vault' in x][0])
        check(len(base64.b64decode(vault_now['ct'])) == 1 + 64 + 16 and vault_now['kdf'] == vault_before['kdf'] and vault_now['cipher']['iv'] != vault_before['cipher']['iv'], 'after the check the vault is rewritten without the phrase (payload 0x01, same key, fresh nonce)')
        tokens2 = set((stored + stored2).split('"')) - {'format', 'dogejs-wallet-vault', 'v', 'method', 'pin', 'kdf', 'name', 'PBKDF2', 'hash', 'SHA-256', 'iterations', 'salt', 'cipher', 'AES-GCM', 'iv', 'ct'}
        _bad = [w for w in words if w in tokens2] + (['two words'] if ' '.join(words[:2]) in stored + stored2 else []) + [(stored + stored2)[max(0, i - 60):i + 20] for i in [(stored + stored2).find(PIN)] if i >= 0]
        check(not _bad, f'IndexedDB holds no phrase words and no PIN (before or after the backup) {_bad[:3]}')
        page.click('button:text-is("Done")')
        wait_screen(page, 'home')
        check(not page.query_selector('.seed-words') and not page.query_selector('.print-sheet'), 'seed words and the print sheet removed from the DOM after the check')
        check(not page.query_selector('.backup-card') and not page.query_selector('#tab-more .tab-dot'), 'backed up: the home card and the More dot are gone')

        # 3b. community servers (0.7.0: on the home screen): C online, the wrong-network one not usable
        check('Enter at least one' not in main_text(page), 'the empty-field message is not shown before saving was tried')
        page.wait_for_selector('.cs-use', timeout=30000)
        wait_text(page, 'Not usable: serves mainnet', timeout=30000)
        ct = page.inner_text('.community')
        check('Online' in ct and 'Use this server' in ct and 'Run by volunteers at QED. A server can see your addresses; it cannot move your coins.' in ct, 'community card: the online server shows "Online" and "Use this server", with the quiet line')
        check(page.eval_on_selector_all('.cs-use', 'b => b.length') == 1, 'the wrong-network community server has no "Use this server" (genesis check)')
        stats_c = http('GET', f'{C}/__fake/stats')
        check(not stats_c['addresses'], 'the community probe asked about no address')
        shot(page, '05-servers-community')
        page.click('#own-server')
        wait_screen(page, 'endpoint')

        # 4. servers: remote http refused, WRONG-network server refused, then A
        fid = label_id(page, 'Server URLs', exact=False)
        page.fill(fid, 'http://indexer.example.com')
        page.click('button:text-is("Check and save")')
        check('only allowed for localhost' in main_text(page), 'plain http to a remote host is refused')
        page.fill(fid, WRONG)
        page.click('button:text-is("Check and save")')
        wait_text(page, 'serves mainnet, but this wallet is on testnet')
        check('Nothing was saved' in main_text(page), 'a server on the wrong network (mainnet genesis hash) is refused with a plain message naming it')
        shot(page, '05-endpoint-wrong-network')
        stats_wrong = http('GET', f'{WRONG}/__fake/stats')
        check(not stats_wrong['addresses'], 'the wrong-network server was never asked about any address')
        page.fill(fid, A)
        page.click('button:text-is("Check and save")')
        wait_screen(page, 'home')
        check(not http('GET', f'{C}/__fake/stats')['addresses'], 'a community server that was only probed is never contacted for wallet data')
        page.wait_for_function('() => /Updated/.test(document.querySelector(".refresh-status").textContent)', timeout=20000)
        check('0.00 DOGE' in balance(page) and 'No activity yet' in main_text(page), 'empty wallet: 0.00 DOGE and the empty-activity state')
        wait_text(page, 'Server OK', where='#health')
        check(True, 'header shows the server health dot with text ("Server OK")')

        # 5. receive
        page.click('button.tile.receive')
        wait_screen(page, 'receive')
        addr = page.inner_text('#recv-address')
        check(addr.startswith('n'), f'receive address is a testnet P2PKH address ({addr})')
        fill(page, 'Amount to request (optional)', '42')
        check(f'dogecoin:{addr}?amount=42' in main_text(page), 'payment link includes the amount')
        shot(page, '06-receive')
        decoded = decode_qr(f'{REPORTS}/wallet-06-receive.png')
        if decoded is None:
            log('note: jsqr not available, QR image not decoded')
        else:
            check(decoded == f'dogecoin:{addr}?amount=42', f'the QR code in the screenshot decodes (jsqr) to {decoded}')
        decoded_dark = decode_qr(f'{REPORTS}/wallet-06-receive-dark.png')
        if decoded_dark is not None:
            check(decoded_dark == f'dogecoin:{addr}?amount=42', 'the QR code also decodes in the dark theme')
        page.click('button:has-text("Copy address")')
        page.wait_for_selector('.toast', timeout=5000)
        check('Address copied' in page.inner_text('#toasts'), 'copying shows a toast')
        funded = http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': '10000000000'})
        log(f'FAKE server funded {addr} with 100 DOGE in {funded["txid"]}')
        page.click('button.back')
        wait_screen(page, 'home')
        page.click('button:has-text("Refresh")')
        page.wait_for_function('() => /100\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=20000)
        check('Received' in main_text(page) and 'Confirmed' in main_text(page) or '1 of 6' in main_text(page), 'activity shows the receive with a readable state')
        page.wait_for_selector('.tx-row .vchip.verified', timeout=30000)
        check('Verified (weak)' in page.inner_text('.tx-row .vchip.verified') and '(1 block)' in page.get_attribute('.tx-row:has(.vchip.verified)', 'aria-label'), 'the receive is verified by this device in the browser: merkle proof, header, scrypt PoW (1 block)')
        wres = page.evaluate('() => performance.getEntriesByType("resource").map(e => e.name).filter(n => n.includes("verify-worker-"))')
        check(len(wres) >= 1 and re.search(r'/wallet/app/verify-worker-[0-9a-f]{12}\.js$', wres[0]) is not None, f'the verification Web Worker was loaded from the app folder ({wres[:1]})')
        st_a = http('GET', f'{A}/__fake/stats')
        check(any('merkleblock-proof' in k for k in st_a['byRoute']), 'the wallet fetched the merkle proof from the server (GET /tx/:txid/merkleblock-proof)')
        shot(page, '07-home-funded')

        # 6. send 10 DOGE through the steps; recipient from a payment link
        ext = http('GET', f'{A}/__fake/external-address')['address']
        page.click('button.tile.send')
        wait_screen(page, 'send')
        rid = label_id(page, 'Recipient address')
        page.fill(rid, 'nNotAnAddressAtAll123456789xyz')
        page.click('button:text-is("Next: amount")')
        check('not a valid Dogecoin address' in main_text(page), 'inline validation refuses a bad address')
        page.fill(rid, f'dogecoin:{ext}?amount=10&label=Test%20shop')
        wait_text(page, 'Test shop')
        check(page.input_value(rid) == ext, 'a pasted dogecoin: link fills the address and shows its label as text')
        shot(page, '08-send-recipient')
        page.click('button:text-is("Next: amount")')
        wait_text(page, 'How much')
        check(page.input_value(label_id(page, 'Amount (DOGE)')) == '10', 'the amount from the link is filled in')
        shot(page, '09-send-amount')
        page.click('button:text-is("Review payment")')
        page.wait_for_selector('.review', timeout=20000)
        open_details(page)
        rv = main_text(page)
        check('10.00 DOGE' in rv and '0.00226 DOGE' in rv and '10.00226 DOGE' in rv, 'review: recipient gets 10, fee 0.00226, 10.00226 leaves the wallet')
        check('Second fee check passed' in rv, 'review shows the independent fee check result')
        wait_text(page, 'Your server estimates', timeout=10000)
        check(True, 'a fee speed hint appears because the server reported estimates')
        shot(page, '10-review')
        check(len(broadcasts()) == 0, 'nothing broadcast before confirming')
        page.check('#ack')
        page.click('button:text-is("Confirm and send")')
        page.wait_for_selector('.done-card h2:text-is("Sent")', timeout=20000)
        txid = page.inner_text('.txid')
        b = broadcasts()
        check(len(b) == 1, 'the fake server received exactly one broadcast')
        check(b[0].get('valid') is True and b[0]['txid'] == txid, 'broadcast decodes and every signature verifies with @dogejs/core; txid matches the UI')
        outs = {o['address']: o['koinu'] for o in b[0]['outputs']}
        check(outs.get(ext) == '1000000000' and b[0]['fee'] == '226000', 'outputs: 10 DOGE to the recipient, fee 0.00226 DOGE')
        wait_text(page, 'Pending|Waiting', timeout=30000)
        shot(page, '11-sent')
        http('POST', f'{A}/__fake/mine')
        wait_text(page, '1 confirmation', timeout=60000)
        st = http('GET', f'{A}/__fake/stats')
        check(st['byRoute'].get('GET /tx/:txid', 0) > 0 and ext not in st['addresses'], 'the sent payment is followed by txid (GET /tx/:txid), not by watching the recipient address')

        # 7. fake reorg: the block is undone; the payment shows "Reorganized", then confirms again
        r = http('POST', f'{A}/__fake/reorg')
        check(txid in r['moved'], 'the fake server reorganized the block holding the payment')
        wait_text(page, 'Reorganized', timeout=60000)
        check(True, 'the done screen shows the reorg (txid tracker)')
        page.click('button:text-is("View details")')
        wait_screen(page, 'tx')
        wait_text(page, 'Reorganized|left its block', timeout=30000)
        shot(page, '12-tx-reorged')
        http('POST', f'{A}/__fake/mine')
        wait_text(page, '1 of 6 confirmations|confirmation', timeout=60000)
        check(True, 'after re-mining the transaction detail shows it confirmed again')
        wait_text(page, 'Verified by this device', timeout=60000)
        check('Verified by this device' in main_text(page), 'the payment, now in a NEW block after the reorg, is checked again and verified')
        page.click('button.back')
        wait_screen(page, 'home')
        page.wait_for_function('() => /89\\.99774 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=40000)
        check('Sent' in main_text(page), 'confirmed balance 89.99774 DOGE and the send in the activity list')

        # 8. take the fee from the amount
        page.click('button.tile.send')
        # 0.13.0: Send draws its form again when the refresh it starts finishes (as since 0.7.0); this run hit that
        # race twice (the field was replaced while the test typed), so wait for it.
        time.sleep(1.5)
        page.fill(label_id(page, 'Recipient address'), ext)
        page.click('button:text-is("Next: amount")')
        page.fill(label_id(page, 'Amount (DOGE)'), '5')
        page.check('#subtract-fee')
        page.click('button:text-is("Review payment")')
        page.wait_for_selector('.review', timeout=20000)
        open_details(page)
        rv = main_text(page)
        check('4.99774 DOGE' in rv and 'The fee is taken from the amount' in rv and re.search(r'Leaves your wallet\s*5\.00 DOGE', rv), 'review (fee from amount): recipient gets 4.99774, 5.00 leaves the wallet')
        page.check('#ack')
        page.click('button:text-is("Confirm and send")')
        page.wait_for_selector('.done-card h2:text-is("Sent")', timeout=20000)
        b = broadcasts()
        outs = {o['address']: o['koinu'] for o in b[-1]['outputs']}
        check(len(b) == 2 and b[-1]['valid'] and outs.get(ext) == '499774000' and b[-1]['fee'] == '226000', 'broadcast: the recipient output is 4.99774 DOGE, fee 0.00226')
        http('POST', f'{A}/__fake/mine')
        page.click('button:text-is("Back to wallet")')
        wait_screen(page, 'home')

        # 9. watch-only export, watch-only wallet (second context) prepares an unsigned file
        page.click('#tab-more')
        wait_screen(page, 'settings')
        shot(page, '13-settings')
        page.click('button.list-row:has-text("Watch-only export")')
        wait_screen(page, 'xpub')
        with page.expect_download() as dl:
            page.click('button:has-text("Save watch-only file")')
        wpath = '/tmp/dogejs-e2e-watch-only.json'
        dl.value.save_as(wpath)
        wtext = open(wpath).read()
        check('"format": "dogejs-watch-only"' in wtext and 'prv' not in wtext and '"xpub": "tpub' in wtext, 'watch-only file holds the tpub and no private key')
        page.click('button.back')
        ctx2 = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, accept_downloads=True)
        wp = ctx2.new_page()
        wp.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
        wp.on('pageerror', lambda e: errors.append(str(e)))
        wp.goto(APP)
        wait_screen(wp, 'welcome')
        practise_first(wp)
        wp.click('button:text-is("Set up watch-only from a file")')
        wait_screen(wp, 'watch')
        wp.set_input_files(label_id(wp, 'Watch-only file'), wpath)
        wait_screen(wp, 'home')
        wp.click('#own-server')
        wait_screen(wp, 'endpoint')
        wp.fill(label_id(wp, 'Server URLs', exact=False), A)
        wp.click('button:text-is("Check and save")')
        wait_screen(wp, 'home')
        wp.wait_for_function('() => /84\\.99774 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
        check(wp.is_visible('#watch-badge') and not wp.is_visible('#lock-btn'), 'watch-only wallet: same balance, a watch-only badge, no keys (no lock button)')
        shot(wp, '14-watch-home')
        wp.click('button.tile.send')
        wp.fill(label_id(wp, 'Recipient address'), ext)
        wp.click('button:text-is("Next: amount")')
        wp.fill(label_id(wp, 'Amount (DOGE)'), '3')
        wp.click('button:text-is("Review payment")')
        wp.wait_for_selector('.review', timeout=20000)
        wp.check('#ack')
        with wp.expect_download() as dl2:
            wp.click('button:text-is("Save unsigned transaction file")')
        upath = '/tmp/dogejs-e2e-unsigned.json'
        dl2.value.save_as(upath)
        u = json.load(open(upath))
        check(u['format'] == 'dogejs-tx' and u['version'] == 2 and u['state'] == 'unsigned' and all('prevTx' in i for i in u['inputs']), 'watch-only wallet wrote an unsigned dogejs-tx v2 file with every previous transaction')
        check(len(broadcasts()) == 2, 'the watch-only wallet broadcast nothing')
        ctx2.close()

        # 10. the key wallet imports, reviews and signs the file
        page.click('#tab-home')
        wait_screen(page, 'home')
        go_more(page, 'Transaction file')
        wait_screen(page, 'txfile')
        page.set_input_files(label_id(page, 'Transaction file'), upath)
        wait_text(page, 'Check every line', timeout=20000)
        ft = main_text(page)
        check('Yours:' in ft and 'Fee check passed' in ft and 'To someone else' in ft and 'Back to this wallet' in ft, 'file review: inputs marked yours, fee check passed, outputs labelled')
        shot(page, '15-txfile-review')
        page.check('#file-ack')
        page.click('button:has-text("Sign 1 input")')
        wait_text(page, 'Signed. Save the file')
        with page.expect_download() as dl3:
            page.click('button:has-text("Save signed file")')
        spath = '/tmp/dogejs-e2e-signed.json'
        dl3.value.save_as(spath)
        sj = json.load(open(spath))
        check(sj['state'] == 'signed' and 'prv' not in open(spath).read(), 'signed file: state "signed", no private material')
        hexout = node_json(f"import {{ parseTxFile, encodeTransactionHex, getTxid }} from '../core/dist/index.mjs'; import {{ readFileSync }} from 'node:fs'; const f = parseTxFile(readFileSync({json.dumps(spath)}, 'utf8')); console.log(JSON.stringify({{ hex: encodeTransactionHex(f.tx), txid: getTxid(f.tx) }}));")
        bt = http('POST', f'{A}/tx', hexout['hex'], raw=True)
        b = broadcasts()
        check(bt == hexout['txid'] and b[-1]['valid'] is True, 'the signed file\'s transaction is accepted by the fake server and every signature verifies')
        http('POST', f'{A}/__fake/mine')
        page.click('button:text-is("Back to wallet")')
        wait_screen(page, 'home')

        # 11. sign a message
        go_more(page, 'Sign a message')
        fill(page, 'Text to sign', 'Sign in with Doge\nDomain: example.com\nNonce: 8f3a1c')
        page.click('button:text-is("Preview")')
        page.check('#sign-ack')
        shot(page, '16-sign-preview')
        page.click('button:text-is("Sign")')
        check(len(page.input_value('textarea[aria-label="Signature"]')) == 88, 'message signed (base64, 65 bytes)')
        page.click('#tab-home')
        wait_screen(page, 'home')

        # 12. two servers (A + mirror B, 2 must agree), then they disagree
        page.click('#health')
        wait_screen(page, 'settings')
        page.click('button:text-is("Change servers")')
        wait_screen(page, 'endpoint')
        page.fill(label_id(page, 'Server URLs', exact=False), f'{A}\n{B}')
        check(page.input_value(label_id(page, 'How many servers must agree')) == '2', 'two servers: agreement count defaults to 2')
        with page.expect_navigation(timeout=30000):
            page.click('button:text-is("Check and save")')
        page.wait_for_load_state()
        # the page reloads to allow the new origin, then asks for the PIN
        wait_screen(page, 'unlock', 30000)
        secs = pin_unlock(page)
        log(f'PIN unlock (PBKDF2 11,000,000 + open) took {secs:.2f}s')
        wait_screen(page, 'home')
        wait_text(page, 'Servers OK', timeout=60000, where='#health')
        check(True, 'two agreeing servers: header shows "Servers OK"')
        page.click('#health')
        wait_screen(page, 'settings')
        wait_text(page, 'OK, checked', timeout=60000)
        check(page.inner_text('#sec-servers').count('OK, checked') == 2, 'settings show per-server health (last successful check)')
        shot(page, '17-settings-servers')
        page.click('#tab-home')
        wait_screen(page, 'home')
        http('POST', f'{B}/__fake/disagree', {'on': True})
        page.click('button:has-text("Refresh")')
        wait_text(page, 'Your servers disagree', timeout=30000)
        check('Sending is blocked' in main_text(page), 'servers disagree: a clear state that says sending is blocked and why')
        wait_text(page, 'Disagree', where='#health')
        shot(page, '18-servers-disagree')
        page.click('button.tile.send')
        wait_screen(page, 'send')
        wait_text(page, 'Sending is blocked: your servers disagree')
        check(page.query_selector('label:text-is("Recipient address")') is None, 'the send screen is blocked while servers disagree')
        n_before = len(broadcasts())
        page.click('button:text-is("Back to wallet")')
        http('POST', f'{B}/__fake/disagree', {'on': False})
        page.click('button:has-text("Refresh")')
        page.wait_for_function('() => !document.querySelector(".problem")', timeout=30000)
        check(len(broadcasts()) == n_before, 'no broadcast while the servers disagreed; the block lifted when they agreed again')

        # 13. lock / unlock / reload / wrong PIN (shake, "Wrong PIN"), right PIN (green check, auto-submit)
        page.click('#lock-btn')
        wait_screen(page, 'unlock')
        check('84' not in main_text(page) and addr not in page.content(), 'locked screen shows no balance or address')
        check(page.query_selector('.pinpad') is not None and page.query_selector('button:text-is("Unlock")') is None, 'a PIN vault unlocks on the keypad (no submit button: the sixth digit submits)')
        shot(page, '19-locked')
        page.reload()
        wait_screen(page, 'unlock')
        page.wait_for_selector('.pinpad:not(.off)')
        # 0.10.0: short states (the 450 ms shake, the 350 ms green check) are recorded by a MutationObserver in the
        # page; a Playwright poll could miss them although they were shown (seen in this round: the DOM had them).
        watch_flash(page)
        tap_pin(page, '000001')
        page.wait_for_function('() => window.__shakeSeen === true', timeout=20000)
        wait_text(page, 'Wrong PIN')
        check(True, 'a wrong PIN shakes the dots and says "Wrong PIN"')
        page.wait_for_selector('.pinpad:not(.off)')
        watch_flash(page)
        type_pin(page, PIN)
        page.wait_for_function('() => window.__okSeen === true', timeout=20000)
        check(True, 'the right PIN (hardware keyboard) shows a green check')
        wait_screen(page, 'home')
        page.wait_for_function('() => /DOGE/.test(document.querySelector(".balance .big").textContent) && !/Loading/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
        check(True, 'unlocked after reload: balance restored from the servers')

        # 14. CSP: the runtime policy only allows the configured servers
        metas = page.eval_on_selector_all('meta[http-equiv="Content-Security-Policy"]', 'ms => ms.map(m => m.content)')
        check(len(metas) == 2 and metas[1] == f"connect-src 'self' {A} {B} {C} {WRONG}", f'second CSP narrows connect-src to the servers plus the (test build\'s) built-in community servers: {metas[1] if len(metas) > 1 else None}')
        before = len(console)
        blocked = page.evaluate(f'() => fetch("{L}/blocks/tip/height").then(() => "allowed", e => "blocked: " + e.message)')
        check(blocked.startswith('blocked'), 'fetch to another origin is blocked by the policy')
        expected_violations = [c for c in console[before:] if 'Content Security Policy' in c or 'Refused to connect' in c]
        check(len(expected_violations) >= 1, 'the deliberate test fetch produced a CSP violation report (expected, excluded below)')
        before2 = len(console)
        inline = page.evaluate('''() => { try { const s = document.createElement("script"); s.textContent = "window.__inl = 1"; document.head.append(s); } catch (e) {} return window.__inl === 1 ? "ran" : "blocked"; }''')
        check(inline == 'blocked', 'an injected inline script does not run')
        expected_violations += [c for c in console[before2:] if 'Content Security Policy' in c]
        styled = page.evaluate('() => document.querySelectorAll("[style]").length')
        check(styled == 0, 'no element carries an inline style attribute')

        # 15. service worker + About
        sw = page.evaluate('() => navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null')
        check(sw and sw.endswith('/wallet/app/sw.js'), f'service worker controls the page ({sw})')
        go_more(page, 'About this wallet')
        wait_screen(page, 'about')
        about = main_text(page)
        info = test_info
        check(info['buildHash'] in about and ('Version ' + VER + '-test-regtest-for-testnet') in about and 'TEST BUILD' in about, 'About shows the test-build version, the TEST BUILD marker and the running build hash, equal to build-info.json')
        check(not [d for d in DISCLAIMERS if d in about], 'About carries no status disclaimers')
        shot(page, '20-about', dark=False)
        page.click('#tab-home')
        wait_screen(page, 'home')

        # 16. reduced motion
        page.emulate_media(reduced_motion='reduce')
        anim = page.evaluate('() => { const s = document.createElement("span"); s.className = "spinner"; document.body.append(s); const a = getComputedStyle(s).animationName; s.remove(); return a; }')
        page.emulate_media(reduced_motion='no-preference')
        check(anim == 'none', f'reduced motion turns animations off (spinner animation: {anim})')

        # 17. send max (sweep) empties the wallet
        page.click('button.tile.send')
        page.fill(label_id(page, 'Recipient address'), ext)
        page.click('button:text-is("Next: amount")')
        page.click('button.max-btn')
        check('Sends everything you can spend' in main_text(page), 'Max explains what it does')
        page.click('button:text-is("Review payment")')
        page.wait_for_selector('.review', timeout=20000)
        open_details(page)
        rv = main_text(page)
        check('Send max: every confirmed coin, no change' in rv and re.search(r'Change back to you\s*none', rv), 'max review: every coin, no change')
        page.check('#ack')
        page.click('button:text-is("Confirm and send")')
        page.wait_for_selector('.done-card h2:text-is("Sent")', timeout=20000)
        b = broadcasts()
        check(len(b[-1]['outputs']) == 1 and b[-1]['valid'], 'max broadcast: one output, valid signatures')
        log(f'max sent {b[-1]["outputs"][0]["koinu"]} koinu, fee {b[-1]["fee"]}')
        http('POST', f'{A}/__fake/mine')
        page.click('button:text-is("Back to wallet")')
        wait_screen(page, 'home')
        page.click('button:has-text("Refresh")')
        page.wait_for_function('() => /^0\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=40000)
        check(True, 'after the max send and a block the balance is 0.00 DOGE')
        shot(page, '21-home-after-max')

        # 17b. verified confirmations: detail screen, explainer, settings (screenshots light + dark)
        http('POST', f'{A}/__fake/mine', {'blocks': 6})
        page.click('button:has-text("Refresh")')
        page.wait_for_function('() => [...document.querySelectorAll(".tx-row")].some(e => e.querySelector(".vchip.verified") && /\\(6 blocks\\)/.test(e.getAttribute("aria-label")))', timeout=60000)
        check(True, 'after 6 more blocks the older payments are verified for 6 blocks ("Verified (weak)", 6 blocks in the accessible name)')
        shot(page, 'verify-01-home')
        page.click('.tx-row:has(.vchip.verified)')
        wait_screen(page, 'tx')
        wait_text(page, 'Checked on this device', timeout=30000)
        open_details(page)
        dt = main_text(page)
        check('Merkle proof' in dt and 'ok (merkle block proof)' in dt and 'the block your server listed' in dt and 'linked by hash' in dt, 'detail: merkle proof ok, header is the listed block, blocks linked by hash')
        check(re.search(r'Proof of work\s*\S*\s*6 headers, \d merged-mined \(AuxPoW checked\)', dt) is not None, f'detail: proof of work for 6 headers, merged-mined ones with the AuxPoW checked ({re.search(r"Proof of work[^\n]*\n?[^\n]*", dt).group(0) if re.search(r"Proof of work", dt) else None})')
        check('Not checked' in dt and 'chain with the most work' in dt and 'regtest proof-of-work rules (TEST BUILD' in dt, 'detail: lists what was NOT checked, and names the test-build rules')
        shot(page, 'verify-02-detail')
        page.click('button.verify-help')
        wait_screen(page, 'verify')
        et = main_text(page)
        check('can no longer invent a confirmation without doing real mining work' in et and 'What it does not prove' in et and 'TEST BUILD' in et, 'the explainer says what the check proves and does not, and marks the test build')
        shot(page, 'verify-03-explainer')
        page.click('button.back')
        wait_screen(page, 'tx')
        page.click('button.back')
        wait_screen(page, 'home')
        go_more(page, 'Confirmation checks')
        page.wait_for_selector('#verify-on')
        check(page.is_checked('#verify-on'), 'settings: "Check confirmations on this device" is on by default')
        shot(page, 'verify-04-settings', dark=False)
        page.click('#tab-home')
        wait_screen(page, 'home')

        # 17c. the lying server, one payment per lie (separate context and wallet, test build)
        lies_test(browser, console, errors)

        # 17d. the PRODUCTION build: real testnet rules refuse the regtest-difficulty chain
        production_test(browser)

        # 0.7.0: "Pay with DogeJS Wallet" from another origin through the popup (test build), and scan to pay
        pay_test(browser)
        scan_test(browser)

        # 0.6.0: "Sign in with Doge" from another origin through the popup (production build)
        signin_test(browser)

        # 0.8.0: Hardware wallet (beta): production off by default, no WebHID, simulated Ledger (test build)
        ledger_test(browser)

        # 0.9.0: Pay many (test build): paste -> review -> pay; invalid rows, duplicates, funds, mainnet re-auth
        paymany_test(browser)

        # 17e. community servers not answering, "Set up later", the attempt limiter, "Use this server"
        community_test(browser, console, errors)

        # 18. mainnet gate and banner
        go_more(page, 'Network')
        page.click('button:text-is("Switch to mainnet")')
        wait_screen(page, 'mainnet')
        mt = main_text(page)
        check('Coins here have real value. Type MAINNET to continue.' in mt and not [d for d in DISCLAIMERS if d in mt], 'the mainnet switch asks for a typed confirmation, worded neutrally')
        mid = label_id(page, 'Type MAINNET', exact=False)
        page.fill(mid, 'yes')
        page.click('button:text-is("Switch to mainnet")')
        check('Type exactly' in main_text(page), 'mainnet refuses a wrong confirmation word')
        shot(page, '22-mainnet-gate')
        page.fill(mid, 'MAINNET')
        with page.expect_navigation():
            page.click('button:text-is("Switch to mainnet")')
        wait_screen(page, 'unlock')
        check(not page.is_visible('#net-badge'), '0.16.0: after switching to mainnet (wallet relocked on network change) the network badge is gone: it marks the practice network only')
        pin_unlock(page)
        wait_screen(page, 'home')
        check('Connect a server to see your balance' in main_text(page) and 'No server' in page.inner_text('#health'), 'mainnet: no server yet (mainnet servers are separate): the calm "No server connected" home')
        # 0.10.0: on mainnet the home card offers the free public service first; "Use your own server" for the field.
        page.wait_for_selector('.free-service', timeout=30000)
        page.click('#own-server')
        wait_screen(page, 'endpoint')
        check(not page.is_visible('#net-badge') and page.query_selector('.community:not(.free-service)') is None and page.query_selector('.free-service') is not None, 'mainnet: no badge in the top bar; the free public service is offered, the test build lists no mainnet community server')
        page.fill(label_id(page, 'Server URLs', exact=False), A)
        page.click('button:text-is("Check and save")')
        # A serves testnet: the mainnet wallet refuses it before anything is saved or asked
        wait_text(page, 'serves testnet, but this wallet is on mainnet', timeout=30000)
        check('Nothing was saved' in main_text(page), 'mainnet wallet refuses a testnet server (network check)')
        shot(page, '23-mainnet-wrong-network')
        page.click('button.back')
        wait_screen(page, 'home')  # 0.7.0: "Connect a server" on Home opens the server screen, whose Back returns Home
        page.click('#tab-more')
        wait_screen(page, 'settings')
        page.click('button.list-row:has-text("Network")')
        check('Free test coins with no value' in main_text(page), '0.16.0: More, Network on mainnet offers the practice network, with what it is')
        with page.expect_navigation():
            page.click('#use-practice')
        wait_screen(page, 'unlock')
        check(page.eval_on_selector('#net-badge', 'e => e.textContent') == 'Testnet', 'back on testnet, the badge says Testnet')
        pin_unlock(page)
        wait_screen(page, 'home')

        # 19. offline: stop the site server and the fake indexers; the SW serves the pinned app
        page.click('#lock-btn')
        stop('site')
        stop('B')
        stop('C')
        stop('A')
        log('site server and FAKE servers A, B and C stopped')
        page.reload()
        wait_screen(page, 'unlock')
        check(True, 'app loads with the site server stopped (served by the service worker)')
        pin_unlock(page)
        wait_screen(page, 'home')
        page.wait_for_function('() => document.querySelector(".refresh-status.error")', timeout=60000)
        try:
            page.wait_for_function('() => /Offline/.test(document.getElementById("health").textContent)', timeout=20000)
        except Exception:
            pass
        log(f'offline: health "{page.inner_text("#health")}"; refresh status "{page.inner_text(".refresh-status")}"')
        check('Could not reach' in main_text(page) and 'Offline' in page.inner_text('#health'), 'offline: the refresh error is explained and the header says Offline')
        shot(page, '24-home-offline')
        page.click('button.tile.receive')
        check(page.inner_text('#recv-address').startswith('n'), 'offline: a receive address is shown (from the stored index)')
        page.click('button.back')
        go_more(page, 'Sign a message')
        fill(page, 'Text to sign', 'login nonce 77')
        page.click('button:text-is("Preview")')
        page.check('#sign-ack')
        page.click('button:text-is("Sign")')
        check(len(page.input_value('textarea[aria-label="Signature"]')) == 88, 'offline: message signing works')
        offline_errors = [c for c in console if c.startswith('error') and ('ERR_CONNECTION_REFUSED' in c or 'Failed to load resource' in c)]

        # A 404 from a FAKE server is the wallet asking for data the server does not have (for
        # example a proof for a payment that a reorg just moved back to the mempool, or the lying
        # server withholding): the browser logs it; the wallet treats it as "could not verify".
        fake_404 = [c for c in console if c.startswith('error') and 'status of 404' in c]
        log(f'404 answers from fake servers logged by the browser: {len(fake_404)}')
        unexpected = [c for c in console if (c.startswith('error') or c.startswith('warning')) and c not in expected_violations and c not in offline_errors and c not in fake_404]
        log(f'console messages: {len(console)} total; expected CSP test violations: {len(expected_violations)}; connection-refused while offline: {len(offline_errors)}')
        for c in console:
            log(f'  console> {c[:300]}')
        check(not errors, f'no uncaught page errors ({errors})')
        check(not unexpected, f'no unexpected console errors or warnings ({unexpected})')
        csp_other = [c for c in console if 'Content Security Policy' in c and c not in expected_violations]
        check(not csp_other, f'zero CSP violations apart from the two deliberate tests ({csp_other})')
        ctx.close()

        # 20. the real upgrade path: 0.9.1 (the build that was in site/wallet/app) -> 0.10.0
        upgrade_test(browser)
        browser.close()


def gen_phrase():
    """A throwaway testnet phrase generated now (never stored, never funded with real coins)."""
    return node_json("import { generateMnemonic } from '../core/dist/index.mjs'; console.log(JSON.stringify(generateMnemonic(128)));")


def restore_wallet(page, url, server, method='pin'):
    """Restores a fresh throwaway wallet through the UI (PIN, or the passphrase path behind "Use a
    password instead"), connects it to `server`, returns its receive address."""
    page.goto(url)
    wait_screen(page, 'welcome')
    page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
    practise_first(page)
    page.click('button:text-is("Restore from recovery phrase")')
    practise_if_asked(page)
    wait_screen(page, 'restore')
    page.fill('textarea.phrase-input', gen_phrase())
    page.click('button:text-is("Continue")')
    if method == 'pin':
        choose_pin(page)
    else:
        wait_screen(page, 'pin')
        page.click('button:text-is("Use a password instead (stronger)")')
        wait_screen(page, 'passphrase')
        fill(page, 'Password', PASS)
        fill(page, 'Type it again', PASS)
        page.click('button:text-is("Restore wallet")')
    # 0.7.0: no server step; the home screen offers the servers (0.6.0 and older: the server step).
    page.wait_for_function('() => ["home", "endpoint"].includes(document.getElementById("main").dataset.screen)', timeout=60000)
    if screen_is(page, 'home'):
        page.click('#own-server' if page.query_selector('#own-server') else 'button:text-is("Connect a server")')
        wait_screen(page, 'endpoint')
    page.fill(label_id(page, 'Server URLs', exact=False), server)
    page.click('button:text-is("Check and save")')
    wait_screen(page, 'home', 30000)
    page.click('button.tile.receive')
    wait_screen(page, 'receive')
    addr = page.inner_text('#recv-address')
    page.click('button.back')
    wait_screen(page, 'home')
    return addr


def row_sel(amount):
    return f'.tx-row[aria-label*="Received +{amount} DOGE"]'


def lies_test(browser, console, errors):
    """One payment per lie on server L. Earlier payments are first buried 6 blocks deep (their check
    no longer changes), then the lie is aimed at the next payment and the blocks above it."""
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    page = ctx.new_page()
    page.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
    page.on('pageerror', lambda e: errors.append(str(e)))
    addr = restore_wallet(page, APP, L, method='password')
    log(f'lying-server wallet restored (throwaway phrase, passphrase path), address {addr}')
    stored = page.evaluate('''async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
        const all = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => r(q.result); }); return all.join('\\n'); }''')
    check('"iterations":600000' in stored and '"method"' not in stored, '"Use a password instead (stronger)" still writes the 0.4 passphrase envelope (600,000 iterations, no method field)')
    scenarios = [
        # (lie, auxpow block?, amount, expected chip class, expected text in the detail)
        ('none', True, '1.11', 'verified', 'Verified by this device (2 blocks)'),
        ('wrong-root', False, '2.22', 'failed', 'merkle proof does not tie this transaction to the block'),
        ('other-tx', False, '3.33', 'failed', 'other transaction'),
        ('header-swap', False, '4.44', 'failed', 'hashes to'),
        ('bad-link', False, '5.55', 'failed', 'does not point back'),
        ('low-work', False, '6.66', 'failed', 'does not carry the work it claims'),
        ('truncate', False, '7.77', 'unverified', 'could not be read'),
        ('oversized', False, '8.88', 'unverified', 'larger than'),
        ('withhold', False, '9.99', 'unverified', 'did not send a merkle proof'),
        ('strip-auxpow', True, '10.10', 'unverified', 'without their AuxPoW data'),
    ]
    failed_total = 0
    for i, (mode, aux, amount, want, text) in enumerate(scenarios):
        http('POST', f'{L}/__fake/lie', {'mode': 'none'})
        http('POST', f'{L}/__fake/mine', {'blocks': 6})
        page.click('button:has-text("Refresh")')
        page.wait_for_function('() => /Updated/.test(document.querySelector(".refresh-status").textContent)', timeout=30000)
        time.sleep(0.5)
        http('POST', f'{L}/__fake/lie', {'mode': mode, 'txid': 'next'})
        koinu = str(int(round(float(amount) * 1e8)))
        f = http('POST', f'{L}/__fake/fund', {'address': addr, 'koinu': koinu, 'auxpow': aux})
        http('POST', f'{L}/__fake/mine')
        page.click('button:has-text("Refresh")')
        page.wait_for_selector(f'{row_sel(amount)} .vchip.{want}', timeout=60000)
        chip = page.inner_text(f'{row_sel(amount)} .vchip')
        page.click(row_sel(amount))
        wait_screen(page, 'tx')
        wait_text(page, 'Confirmation check', timeout=20000)
        open_details(page)
        dt = main_text(page)
        check(text in dt, f'lie "{mode}" ({"AuxPoW block" if aux else "plain block"}, {amount} DOGE): badge "{chip}", detail says "{text}"')
        if mode == 'header-swap':
            shot(page, 'verify-06-failed-detail')
        if mode == 'strip-auxpow':
            check('could not be checked (no AuxPoW data)' in dt and 'ok (merkle block proof)' in dt, 'AuxPoW stripped: merkle and links checked, proof of work reported as NOT checked, never faked')
            shot(page, 'verify-07-unverified-detail')
        if mode == 'none':
            check('merged-mined (AuxPoW checked)' in dt, 'honest server, merged-mined block: the AuxPoW proof is checked in the browser')
        if want == 'failed':
            failed_total += int(koinu)
        page.click('button.back')
        wait_screen(page, 'home')
    # after the last lie: withholding is not sticky. Bury everything, the withheld payment verifies now.
    http('POST', f'{L}/__fake/lie', {'mode': 'none'})
    http('POST', f'{L}/__fake/mine', {'blocks': 6})
    page.click('button:has-text("Refresh")')
    page.wait_for_selector(f'{row_sel("9.99")} .vchip.verified', timeout=60000)
    check(True, 'withholding is not sticky: once the server sends the data, the same payment verifies (6 blocks)')
    if page.query_selector('button:has-text("Show all")'):
        page.click('button:has-text("Show all")')
    check(page.is_visible(f'{row_sel("2.22")} .vchip.failed'), 'a FAILED check is sticky for the same block: the honest answer later does not clear it')
    held = page.inner_text('.balance .sub.held')
    want_held = f'{failed_total / 1e8:.2f}'
    check(want_held in held and 'not counted: failed confirmation checks' in held and 'cannot be spent' in held, f'balance: {want_held} DOGE from the failed payments is shown as not counted ("{held.strip()}")')
    total_all = sum(int(round(float(a) * 1e8)) for _, _, a, _, _ in scenarios)
    big = page.inner_text('.balance .big')
    check(f'{(total_all - failed_total) / 1e8:.2f}' in big.replace(',', ''), f'balance counts only the payments that were not FAILED ({big})')
    pc = main_text(page)
    check('5 payments failed the confirmation check' in pc, 'home shows a calm inline card for the 5 payments whose check failed')
    shot(page, 'verify-05-failed-home')
    # Max cannot spend held-back coins: the review total equals the counted balance minus the fee.
    page.click('button.tile.send')
    page.fill(label_id(page, 'Recipient address'), http('GET', f'{L}/__fake/external-address')['address'])
    page.click('button:text-is("Next: amount")')
    page.click('button.max-btn')
    page.click('button:text-is("Review payment")')
    page.wait_for_selector('.review', timeout=20000)
    open_details(page)
    rv = main_text(page)
    m = re.search(r'Leaves your wallet\s*([0-9.,]+) DOGE', rv)
    check(m is not None and abs(float(m.group(1).replace(',', '')) * 1e8 - (total_all - failed_total)) < 1, f'send max spends only the counted coins (leaves the wallet: {m.group(1) if m else None} DOGE)')
    ctx.close()


RP_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Test shop (relying party)</title><link rel="icon" href="data:,">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="signin.js" defer></script><script src="rp.js" defer></script></head>
<body style="font-family:system-ui;padding:24px">
<h1>Test shop</h1>
<doge-signin id="good" mode="button" network="testnet" statement="Sign in to the test shop." wallet-url="WALLET"></doge-signin>
<doge-signin id="phish" mode="button" network="testnet" domain="dogejs.com" uri="https://dogejs.com/signin/" wallet-url="WALLET" button-label="Phishing test"></doge-signin>
</body></html>
"""
RP_JS = """window.__verified = []; window.__failed = [];
document.addEventListener('doge-signin:verified', (e) => {
  // The page checks again with the sign-in library itself, as a server would.
  const r = DogeSignin.verifySignIn({ message: e.detail.message, signature: e.detail.signature,
    expected: { domain: location.host, nonce: e.target.challengeNonce, network: 'testnet', uri: location.href.split('#')[0] } });
  window.__verified.push({ id: e.target.id, address: e.detail.address, message: e.detail.message, signature: e.detail.signature, check: r.ok, checkAddress: r.address });
});
document.addEventListener('doge-signin:failed', (e) => window.__failed.push({ id: e.target.id, reason: e.detail.reason, detail: e.detail.detail }));
"""


PAY_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Test shop (payments)</title><link rel="icon" href="data:,">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="pay.js" defer></script><script src="shop.js" defer></script></head>
<body style="font-family:system-ui;padding:24px;background:#FFFBEF">
<h1 style="margin:0 0 16px">Test shop</h1>
<div style="display:flex;gap:24px;flex-wrap:wrap;align-items:flex-start">
<doge-pay id="good" address="GOOD" amount="7" label="Order 1001" network="testnet" api="API" poll="1" confirmations="1" since="1" wallet-url="WALLET"></doge-pay>
<doge-pay id="big" address="BIG" amount="100000" network="testnet" api="API" poll="2" since="1" wallet-url="WALLET"></doge-pay>
<doge-pay id="mainnet" address="DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L" amount="3" network="mainnet" wallet-url="WALLET"></doge-pay>
</div>
</body></html>
"""
PAY_JS = """window.__sent = []; window.__confirmed = []; window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective));
document.addEventListener('doge-pay:sent', (e) => window.__sent.push({ id: e.target.id, ...e.detail }));
document.addEventListener('doge-pay:confirmed', (e) => window.__confirmed.push({ id: e.target.id, ...e.detail }));
"""


def fresh_testnet_address():
    """A testnet address of a throwaway key made now (no history on the fake server)."""
    return node_json("import { HDNode, generateMnemonic, testnet } from '../core/dist/index.mjs'; console.log(JSON.stringify(HDNode.fromMnemonic(generateMnemonic(128), { network: testnet }).derive('m/0/0').toAddress()));")


def mainnet_address():
    """A mainnet address of a throwaway key made now."""
    return node_json("import { HDNode, generateMnemonic, mainnet } from '../core/dist/index.mjs'; console.log(JSON.stringify(HDNode.fromMnemonic(generateMnemonic(128), { network: mainnet }).derive('m/0/0').toAddress()));")


def no_sideways(page, what):
    over = page.evaluate('() => document.documentElement.scrollWidth')
    check(over <= W, f'{what}: no sideways scrolling at {W}px (scrollWidth {over})')


STORED_JS = """async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
    const all = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => r(q.result); }); return all.join('\\n'); }"""


def paymany_test(browser):
    """0.9.0: "Pay many" in the TEST build against FAKE server A: More > Pay many, paste 5 rows (tabs)
    -> green checks and totals -> review (every payment, fee, privacy sentence, tick) -> "Pay 5 people"
    -> the fake server sees ONE valid transaction with exactly those 5 outputs + change to the wallet;
    receipt and template downloads; the activity entry "Paid 5 people" expands to the payments.
    Invalid rows (plain messages, "Remove invalid rows"), duplicates (tick), insufficient funds.
    Mainnet: a wallet on a MAINNET fake server must enter its PIN again; a wrong PIN pays nothing."""
    console, errors = [], []
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, accept_downloads=True, color_scheme='light')
    page = ctx.new_page()
    page.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
    page.on('pageerror', lambda e: errors.append(str(e)))
    addr = restore_wallet(page, APP, A)
    http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': str(1000 * 10**8)})
    http('POST', f'{A}/__fake/mine')
    page.click('button:has-text("Refresh")')
    page.wait_for_function('() => /1,000\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=40000)
    # The way in from Send.
    page.click('button.tile.send')
    wait_screen(page, 'send')
    check(page.is_visible('#to-paymany'), 'Send has the secondary "Pay many at once" link')
    page.click('#to-paymany')
    wait_screen(page, 'paymany')
    page.click('button.back')
    wait_screen(page, 'send')
    go_more(page, 'Pay many')
    wait_screen(page, 'paymany')
    page.wait_for_selector('#pm-rows')
    no_sideways(page, 'Pay many, empty')
    shot(page, '60-paymany-empty')
    people = [fresh_testnet_address() for _ in range(5)]
    amounts = ['12.5', '7.25', '3', '0.5', '20']
    notes = ['Ana (kitchen)', 'Ben', 'Chris, bar', 'Dee tips', 'Eve']
    rows = '\n'.join(['address\tamount\tnote'] + [f'{a}\t{m}\t{n}' for a, m, n in zip(people, amounts, notes)])
    page.fill('#pm-paste', rows)
    page.click('#pm-paste-add')
    wait_text(page, 'Added 5 payments')
    check(page.eval_on_selector_all('.pm-row', 'rs => rs.length') == 5 and page.eval_on_selector_all('.pm-row .pm-ok:not([hidden])', 'rs => rs.length') == 5, 'pasted 5 rows (tabs, with a header): 5 rows in the table, each with a green check')
    tot = page.inner_text('#pm-totals')
    check(re.search(r'Recipients\s*5', tot) and re.search(r'Total to pay\s*43\.25 DOGE', tot) and 'about 0.00362 DOGE' in tot and re.search(r'Balance after\s*about 956\.74638 DOGE', tot), f'totals: 5 recipients, 43.25 DOGE to pay, about 0.00362 fee, balance after about 956.74638 ({tot!r})')
    no_sideways(page, 'Pay many, 5 rows')
    shot(page, '61-paymany-rows')
    check(page.inner_text('#pm-review') == 'Review 5 payments' and page.is_enabled('#pm-review'), 'one button: "Review 5 payments"')
    before = len(broadcasts())
    page.click('#pm-review')
    page.wait_for_selector('#pm-review-table', timeout=20000)
    open_details(page)
    rv = main_text(page)
    trs = page.eval_on_selector_all('#pm-review-table tbody tr', 'rs => rs.map(r => r.textContent)')
    check(len(trs) == 5 and all(people[i] in trs[i] and notes[i] in trs[i] for i in range(5)), 'review: a table of all 5 recipients with their notes, in order')
    check(re.search(r'Network fee\s*0\.00362 DOGE', rv) and re.search(r'Leaves your wallet\s*43\.25362 DOGE', rv) and '0.01 DOGE per 1000 bytes' in rv, 'review: exact fee 0.00362, 43.25362 leaves the wallet, the fee rate')
    check('every recipient can see the other addresses and amounts on the blockchain' in rv, 'review: the one-sentence privacy note')
    check(not page.is_enabled('#pm-pay') and page.inner_text('#pm-pay') == 'Pay 5 people', '"Pay 5 people" stays off until the tick')
    page.evaluate('() => document.querySelectorAll("#main details").forEach(d => d.open = false)')
    no_sideways(page, 'Pay many review')
    shot(page, '62-paymany-review')
    check(len(broadcasts()) == before, 'nothing broadcast before paying')
    page.check('#pm-ack')
    page.click('#pm-pay')
    page.wait_for_selector('.done-card h2:text-is("Paid 5 people")', timeout=30000)
    b = broadcasts()
    check(len(b) == before + 1, 'the fake server received exactly ONE transaction')
    tx = b[-1]
    check(tx['valid'] is True and len(tx['outputs']) == 6, f'it is valid (every signature checked by the fake server) and has 6 outputs: 5 payments + change ({len(tx["outputs"])})')
    koinu = lambda a: str(int(round(float(a) * 10**8)))
    check(all(tx['outputs'][i]['address'] == people[i] and tx['outputs'][i]['koinu'] == koinu(amounts[i]) for i in range(5)), 'outputs 1-5 pay exactly the pasted addresses and amounts, in order')
    change = tx['outputs'][5]
    check(change['address'] not in people and change['address'].startswith('n') and tx['fee'] == '362000', f'output 6 is change to a wallet address ({change["address"]}); fee 0.00362 DOGE as reviewed')
    check(page.inner_text('.txid') == tx['txid'], 'the success screen shows the txid of that transaction')
    with page.expect_download() as dl:
        page.click('#pm-receipt')
    rpath = '/tmp/dogejs-e2e-receipt.csv'
    dl.value.save_as(rpath)
    receipt = open(rpath).read().strip().split('\n')
    check(receipt[0] == 'address,amount,note,txid,date' and len(receipt) == 6 and receipt[3].startswith(f'{people[2]},3,"Chris, bar",{tx["txid"]},'), 'Download receipt: CSV address, amount, note, txid, date')
    with page.expect_download() as dl2:
        page.click('#pm-save-template')
    tpath = '/tmp/dogejs-e2e-template.csv'
    dl2.value.save_as(tpath)
    tpl = open(tpath).read().strip().split('\n')
    check(tpl[0] == 'address,amount,label' and tpl[1] == f'{people[0]},,Ana (kitchen)' and len(tpl) == 6, 'Save this list as a template: the CLI header, addresses and notes, no amounts')
    stored = page.evaluate(STORED_JS)
    check('Ana (kitchen)' not in stored and 'Dee tips' not in stored, 'the notes are not stored by the wallet')
    no_sideways(page, 'Pay many done')
    shot(page, '63-paymany-done')
    http('POST', f'{A}/__fake/mine')
    page.click('button:text-is("Back to wallet")')
    wait_screen(page, 'home')
    page.click('button:has-text("Refresh")')
    page.wait_for_selector('.tx-row:has-text("Paid 5 people")', timeout=40000)
    page.click('.tx-paid summary')
    # 0.14.0: the row can be redrawn by a refresh right after the click (seen once in a full run): wait for the list.
    try:
        page.wait_for_function('(n) => { const d = document.querySelector(".tx-paid"); if (d && !d.open) d.querySelector("summary").click(); return !!d && d.querySelectorAll(".paid-list li").length === n; }', arg=len(people), timeout=15000)
    except Exception:
        pass
    paid = page.inner_text('.tx-paid')
    check(all(a in paid for a in people) and '12.50 DOGE' in paid, f'activity: one entry "Paid 5 people" that expands to the 5 payments ({paid[:400]!r})')
    shot(page, '64-paymany-activity')

    # Invalid rows, then "Remove invalid rows".
    go_more(page, 'Pay many')
    wait_screen(page, 'paymany')
    page.wait_for_selector('#pm-rows')
    page.fill('#pm-paste', f'{fresh_testnet_address()}, 1, ok\n{mainnet_address()}, 2, wrong network\nnotanaddress, 3\n{fresh_testnet_address()}, 0.001, dust')
    page.click('#pm-paste-add')
    page.wait_for_selector('#pm-errors')
    et = page.inner_text('#pm-errors')
    check('3 rows need fixing' in et and 'Payment 2: That is a mainnet address' in et and 'Payment 3: That is not a valid Dogecoin address' in et and 'Payment 4: The smallest payment is 0.01 DOGE' in et, 'invalid rows are listed per row in plain language')
    check(not page.is_enabled('#pm-review'), 'nothing proceeds while a row is invalid')
    shot(page, '65-paymany-invalid')
    page.click('button:text-is("Remove 3 invalid rows")')
    page.wait_for_function('() => document.querySelectorAll(".pm-row").length === 1 && !document.getElementById("pm-review").disabled')
    check(page.query_selector('#pm-errors') is None, '"Remove invalid rows" leaves the one good row and Review works again')
    # Duplicates need the tick.
    dup = fresh_testnet_address()
    page.fill('#pm-paste', f'{dup},1,a\n{dup},2,b')
    page.click('#pm-paste-add')
    page.wait_for_selector('#pm-dups')
    check(not page.is_enabled('#pm-review') and 'more than once' in page.inner_text('#pm-dups'), 'a repeated address is flagged and blocks the review')
    page.check('#pm-dup')
    page.wait_for_function('() => !document.getElementById("pm-review").disabled')
    check(True, 'after "These repeated payments are intended" the review is allowed')
    shot(page, '66-paymany-duplicates', dark=False)
    # Insufficient funds.
    page.fill('#pm-paste', f'{fresh_testnet_address()},5000')
    page.click('#pm-paste-add')
    wait_text(page, 'but you can spend')
    check(not page.is_enabled('#pm-review'), 'more than the balance: explained, and the review stays off')
    n_before = len(broadcasts())
    page.click('#tab-home')
    wait_screen(page, 'home')
    check(len(broadcasts()) == n_before, 'nothing was broadcast by the refused lists')
    bad = [c for c in console if (c.startswith('error') or c.startswith('warning')) and 'status of 404' not in c]
    check(not errors and not bad, f'Pay many (testnet): no page errors, no console errors or warnings ({errors} {bad})')
    check(not [c for c in console if 'Content Security Policy' in c], 'Pay many (testnet): zero CSP violations')
    ctx.close()

    # Mainnet: the PIN again before paying.
    fake('M', MAIN_PORT, '--genesis', 'mainnet', '--addresses', 'mainnet')
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    page = ctx.new_page()
    page.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
    page.on('pageerror', lambda e: errors.append(str(e)))
    restore_wallet(page, APP, A)
    go_more(page, 'Network')
    page.click('button:text-is("Switch to mainnet")')
    wait_screen(page, 'mainnet')
    page.fill(label_id(page, 'Type MAINNET', exact=False), 'MAINNET')
    with page.expect_navigation():
        page.click('button:text-is("Switch to mainnet")')
    pin_unlock(page)
    wait_screen(page, 'home')
    # The fake chain has test-difficulty headers: real mainnet rules would hold its coins back.
    go_more(page, 'Confirmation checks')
    page.wait_for_selector('#verify-on')
    page.uncheck('#verify-on')
    page.click('button:text-is("Save")')
    page.click('#tab-home')
    wait_screen(page, 'home')
    page.wait_for_selector('.free-service', timeout=30000)
    page.click('#own-server')
    wait_screen(page, 'endpoint')
    page.fill(label_id(page, 'Server URLs', exact=False), M)
    page.click('button:text-is("Check and save")')
    wait_screen(page, 'home', 30000)
    page.click('button.tile.receive')
    wait_screen(page, 'receive')
    maddr = page.inner_text('#recv-address')
    check(maddr.startswith('D'), f'mainnet wallet on the mainnet fake server, receive address {maddr[:6]}...')
    page.click('button.back')
    http('POST', f'{M}/__fake/fund', {'address': maddr, 'koinu': str(100 * 10**8)})
    http('POST', f'{M}/__fake/mine')
    page.click('button:has-text("Refresh")')
    page.wait_for_function('() => /100\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=40000)
    go_more(page, 'Pay many')
    wait_screen(page, 'paymany')
    page.wait_for_selector('#pm-rows')
    m1, m2 = mainnet_address(), mainnet_address()
    page.fill('#pm-paste', f'{m1}, 3, A\n{m2}, 4, B')
    page.click('#pm-paste-add')
    page.wait_for_function('() => !document.getElementById("pm-review").disabled')
    page.click('#pm-review')
    page.wait_for_selector('#pm-review-table', timeout=20000)
    page.check('#pm-ack')
    page.click('#pm-pay')
    wait_text(page, 'Enter your PIN to pay 2 people')
    shot(page, '67-paymany-mainnet-pin', dark=False)
    mb = len(http('GET', f'{M}/__fake/broadcasts'))
    tap_pin(page, '000000')
    wait_text(page, 'Wrong PIN')
    check(len(http('GET', f'{M}/__fake/broadcasts')) == mb, 'mainnet: a wrong PIN pays nothing')
    page.wait_for_selector('.pinpad:not(.off)', timeout=20000)
    tap_pin(page, PIN)
    page.wait_for_selector('.done-card h2:text-is("Paid 2 people")', timeout=30000)
    mbs = http('GET', f'{M}/__fake/broadcasts')
    check(len(mbs) == mb + 1 and mbs[-1]['valid'] and [o['address'] for o in mbs[-1]['outputs'][:2]] == [m1, m2] and len(mbs[-1]['outputs']) == 3, 'mainnet: after the PIN, one valid transaction pays both + change')
    bad = [c for c in console if (c.startswith('error') or c.startswith('warning')) and 'status of 404' not in c]
    check(not errors and not bad, f'Pay many (mainnet): no page errors, no console errors or warnings ({errors} {bad})')
    check(not [c for c in console if 'Content Security Policy' in c], 'Pay many (mainnet): zero CSP violations')
    ctx.close()
    stop('M')


def pay_test(browser):
    """0.7.0: a shop page on ANOTHER origin (RP_PORT) with <doge-pay> (site/pay.js) pays through the
    TEST wallet build (TEST_PORT) in a pop-up: approve -> txid back -> the component's own detection
    reaches the green check; Cancel; network mismatch refused (the site only learns "cancelled");
    insufficient funds. Fake server A; the wallet is a fresh restored one, funded by the fake."""
    root = '/tmp/dogejs-wallet-e2e-shop'
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(root)
    good_to = fresh_testnet_address()
    big_to = fresh_testnet_address()
    open(os.path.join(root, 'index.html'), 'w').write(PAY_HTML.replace('WALLET', APP).replace('API', A).replace('GOOD', good_to).replace('BIG', big_to))
    open(os.path.join(root, 'shop.js'), 'w').write(PAY_JS)
    shutil.copy2(os.path.join(SITE, 'pay.js'), os.path.join(root, 'pay.js'))
    start('rp', [sys.executable, STRICT, root, str(RP_PORT)], root, RP_PORT)
    check(RP.split('/')[2] != APP.split('/')[2], f'the shop ({RP}) and the wallet ({APP}) are different origins')
    ctx = browser.new_context(viewport={'width': 1100, 'height': 900}, device_scale_factor=2, color_scheme='light')
    pconsole, perrors = [], []

    def watch(pg):
        pg.on('console', lambda m: pconsole.append(f'{pg.url.split("/")[2]} {m.type}: {m.text}'))
        pg.on('pageerror', lambda e: perrors.append(str(e)))
    ctx.on('page', watch)
    wpage = ctx.new_page()
    addr = restore_wallet(wpage, APP, A)
    http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': '5000000000'})
    wpage.click('button:has-text("Refresh")')
    wpage.wait_for_function('() => /50\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
    wpage.click('#lock-btn')
    wait_screen(wpage, 'unlock')
    wpage.close()
    log(f'pay test: a fresh wallet holds 50 DOGE (fake); the shop asks for 7 DOGE to {good_to}')
    page = ctx.new_page()
    page.goto(RP)
    page.wait_for_function('() => customElements.get("doge-pay") !== undefined')
    page.wait_for_selector('#good button.dogejs')
    acts = page.eval_on_selector_all('#good .actions > *', 'xs => xs.map(x => x.textContent.trim())')
    # pay 0.8.0+ (another package): one primary button; "Open in wallet app" moved under "More options".
    has_open = page.evaluate('() => /Open (in )?wallet app/.test(document.querySelector("#good").shadowRoot.textContent)')
    check(acts and acts[0] == 'Pay with DogeJS Wallet' and has_open, f'the payment window offers "Pay with DogeJS Wallet" first, "Open in wallet app" still there ({acts})')
    check(page.query_selector('#mainnet button.dogejs') is not None and page.query_selector('#good button.mydoge') is None, 'no MyDoge row without the extension; the DogeJS row is there on mainnet too')
    page.wait_for_function('() => /Waiting for (your )?payment|Pay with a wallet/.test(document.querySelector("#good").shadowRoot.textContent)', timeout=30000)
    page.screenshot(path=f'{REPORTS}/wallet-40-shop.png')

    def open_pop(card):
        with ctx.expect_page() as pi:
            page.click(f'#{card} button.dogejs')
        pop = pi.value
        pop.wait_for_load_state('domcontentloaded')
        return pop

    # 1. Approve: unlock (banner), the approval sheet, Pay -> txid -> green check.
    pop = open_pop('good')
    check(pop.url == APP, f'the pop-up opens the wallet URL with nothing added to it ({pop.url})')
    check('Approve in the wallet window' in page.inner_text('#good button.dogejs'), 'the payment window waits: "Approve in the wallet window..."')
    wait_screen(pop, 'unlock', 30000)
    pop.wait_for_selector('.signin-banner', timeout=30000)
    check(f'{RP.split("/")[2]} requests a payment. Unlock to continue.' in pop.inner_text('.signin-banner'), 'locked wallet: the unlock screen names the shop')
    pop.wait_for_selector('.pinpad:not(.off)', timeout=30000)
    tap_pin(pop, PIN)
    pop.wait_for_selector('.pay-sheet', timeout=60000)
    t = main_text(pop)
    grouped = pop.eval_on_selector_all('.pay-addr .g', 'gs => gs.map(g => g.textContent).join("")')
    check(pop.inner_text('h1') == RP.split('/')[2] and 'requests a payment' in t and pop.inner_text('.signin-origin') == RP.rstrip('/'), 'the approval sheet: the shop large, "requests a payment", its origin from the browser')
    check(pop.inner_text('.pay-amount') == '7.00 DOGE' and grouped == good_to and 'Order 1001' in t, 'the sheet: the amount large, the full address in groups, the label')
    check(re.search(r'Network fee\s*0\.00226 DOGE', t) and re.search(r'Total\s*7\.00226 DOGE', t) and re.search(r'Balance after\s*42\.99774 DOGE', t), 'the sheet: fee 0.00226, total 7.00226, balance after 42.99774 DOGE')
    check(pop.eval_on_selector('button:text-is("Pay")', 'b => b.disabled'), '"Pay" is not armed the moment the sheet appears')
    nb = len(broadcasts())
    pop.wait_for_function('() => ![...document.querySelectorAll("button")].find(b => b.textContent === "Pay").disabled', timeout=5000)
    pshot(pop, '41-pay-request')
    time.sleep(0.5)
    check(len(broadcasts()) == nb, 'nothing is paid by waiting: never auto-approved')
    with pop.expect_event('close', timeout=20000):
        click_closing(pop, 'button:text-is("Pay")')
        pop.wait_for_selector('.signin-done .done-mark', timeout=20000)
        pshot(pop, '42-pay-done')
    b = broadcasts()
    check(len(b) == nb + 1 and b[-1].get('valid') is True, 'exactly one broadcast, every signature valid')
    outs = {o['address']: o['koinu'] for o in b[-1]['outputs']}
    check(outs.get(good_to) == '700000000' and b[-1]['fee'] == '226000', 'the transaction pays exactly 7 DOGE to the shop address, fee 0.00226 DOGE (the normal send path)')
    page.wait_for_function('() => window.__sent.length === 1', timeout=10000)
    sent = page.evaluate('() => window.__sent[0]')
    check(sent['txid'] == b[-1]['txid'] and sent['amountKoinu'] == '700000000', 'the shop received the txid ({txid}) via doge-pay:sent')
    page.wait_for_function('() => /Payment sent|Payment seen|Confirming/.test(document.querySelector("#good").shadowRoot.textContent)', timeout=30000)
    check(True, 'the payment window says "Payment sent" and keeps watching')
    http('POST', f'{A}/__fake/mine')
    page.wait_for_function('() => !document.querySelector("#good").shadowRoot.querySelector(".success").hidden', timeout=60000)
    check(page.evaluate('() => window.__confirmed.length') == 1 and re.search(r'7(\.00)? DOGE', page.inner_text('#good .ssub')), 'its own detection reaches the green check: "Paid", 7 DOGE received')
    page.screenshot(path=f'{REPORTS}/wallet-43-shop-paid.png')

    # 2. Cancel in the wallet: back to the options with a plain message.
    pop = open_pop('big')
    wait_screen(pop, 'unlock', 30000)
    pop.wait_for_selector('.signin-banner', timeout=30000)
    pop.wait_for_selector('.pinpad:not(.off)', timeout=30000)
    tap_pin(pop, PIN)
    # 3. Insufficient funds (100,000 DOGE asked, 42.99 held): said plainly.
    wait_text(pop, 'Not enough DOGE', timeout=60000)
    check(re.search(r'This payment needs 100,000\.00 DOGE plus the network fee\. You can spend [0-9.]+ DOGE\.', main_text(pop)) is not None, 'insufficient funds: "Not enough DOGE" with what the payment needs and what can be spent')
    pshot(pop, '44-pay-insufficient')
    with pop.expect_event('close', timeout=10000):
        click_closing(pop, 'button:text-is("Close")')
    page.wait_for_function('() => !document.querySelector("#big").shadowRoot.querySelector(".wallet-err").hidden', timeout=10000)
    check('cancelled in the wallet' in page.inner_text('#big .wallet-err') and page.query_selector('#big button.dogejs:not([disabled])') is not None, 'the shop returns to the options with a plain message (insufficient funds is not told to the site, only "cancelled")')
    pop = open_pop('big')
    wait_screen(pop, 'unlock', 30000)
    pop.wait_for_selector('.signin-banner', timeout=30000)
    pop.close()
    page.wait_for_function('() => /window was closed|cancelled/.test(document.querySelector("#big").shadowRoot.querySelector(".wallet-err").textContent)', timeout=10000)
    check(True, 'closing the wallet window: the shop says so and offers the options again')

    # 4. Network mismatch: a mainnet request to the testnet wallet is refused before unlock.
    pop = open_pop('mainnet')
    wait_screen(pop, 'payreq', 30000)
    t = main_text(pop)
    check('Refused.' in t and 'different network' in t and pop.locator('.pin-key').count() == 0, 'network mismatch: refused at once in plain words, no unlock asked')
    pshot(pop, '45-pay-wrong-network')
    with pop.expect_event('close', timeout=10000):
        click_closing(pop, 'button:text-is("Close")')
    page.wait_for_function('() => !document.querySelector("#mainnet").shadowRoot.querySelector(".wallet-err").hidden', timeout=10000)
    check('cancelled in the wallet' in page.inner_text('#mainnet .wallet-err'), 'the shop learns only "cancelled" (not the wallet network)')
    check(len(broadcasts()) == nb + 1, 'no other payment was made')
    msgs = [c for c in pconsole if c.split(' ', 1)[1].startswith(('error', 'warning')) and 'status of 404' not in c]
    check(not perrors, f'pay flow: no page errors ({perrors})')
    check(not msgs, f'pay flow: no console errors or warnings on the shop or in the wallet pop-ups ({msgs})')
    check(not [c for c in pconsole if 'Content Security Policy' in c] and page.evaluate('() => window.__csp.length') == 0, 'pay flow: zero CSP violations (postMessage needs no CSP change)')
    ctx.close()
    stop('rp')


SCAN_INIT = """(() => {
  window.__csp = []; window.__streams = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => { window.__constraints = c; const s = await gum(c); window.__streams.push(s); return s; };
  if (FAKE) {
    // FAKE BarcodeDetector (Chrome on Linux has none): it reads the real camera frames it is given
    // and "finds" window.__qr after a few frames.
    window.BarcodeDetector = class { constructor(o) { this.o = o; } async detect(src) {
      window.__detected = (window.__detected || 0) + 1;
      if (!(src instanceof HTMLVideoElement) || src.videoWidth === 0) return [];
      return window.__detected > 4 && window.__qr ? [{ rawValue: window.__qr }] : [];
    } static async getSupportedFormats() { return ['qr_code']; } };
  }
})();"""


def scan_test(browser):
    """0.7.0: scan to pay in the TEST build with Chrome's fake camera: the camera view (rear camera
    asked for, framing guide), a payment link goes straight to the review, the camera stops; a
    bitcoin: code is refused; without BarcodeDetector (real Chrome on Linux) the paste field; zero
    CSP violations with the unchanged CSP."""
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    ctx.grant_permissions(['camera'], origin=APP.rsplit('/wallet', 1)[0])
    ctx.add_init_script(SCAN_INIT.replace('FAKE', 'true'))
    sconsole = []
    page = ctx.new_page()
    page.on('console', lambda m: sconsole.append(f'{m.type}: {m.text}'))
    addr = restore_wallet(page, APP, A)
    http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': '2000000000'})
    page.click('button:has-text("Refresh")')
    page.wait_for_function('() => /20\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
    page.click('button.tile.send')
    wait_screen(page, 'send')
    check(page.is_visible('#scan-qr') and page.inner_text('#scan-qr') == 'Scan QR code', 'Send: a prominent "Scan QR code" button')
    shot(page, '46-send-scan-button', dark=False)
    ext = fresh_testnet_address()
    page.click('#scan-qr')
    page.wait_for_selector('.scan-view .scan-frame')
    page.wait_for_function('() => /Point the camera/.test(document.querySelector(".scan-status")?.textContent)', timeout=20000)
    c = page.evaluate('() => window.__constraints')
    check(c['video']['facingMode'] == {'ideal': 'environment'} and c['audio'] is False, f'the rear camera is asked for, no microphone ({c})')
    check(page.evaluate('() => document.querySelector(".scan-video").videoWidth') > 0, 'the camera view shows the (fake) camera')
    time.sleep(0.6)
    shot(page, '47-scan-view', dark=False)
    page.evaluate(f'() => window.__qr = "bitcoin:{ext}?amount=1"')
    page.wait_for_function('() => /not a Dogecoin payment code/.test(document.querySelector(".scan-status")?.textContent)', timeout=20000)
    check(page.query_selector('.scan-view') is not None, 'a bitcoin: code is refused and scanning goes on')
    page.evaluate(f'() => window.__qr = "dogecoin:{ext}?amount=3.5&label=Coffee"')
    page.wait_for_selector('.review', timeout=30000)
    check(page.query_selector('.scan-view') is None and page.evaluate('() => window.__streams.every(s => s.getTracks().every(t => t.readyState === "ended"))'), 'a payment link was read: the camera view closed and every camera track is stopped')
    rv = main_text(page)
    check(ext in rv and '3.50 DOGE' in rv and 'Coffee' in rv and page.is_disabled('button:text-is("Confirm and send")'), 'straight to the review: address, 3.50 DOGE and the label from the link; it still needs the tick and "Confirm and send"')
    # Cancel stops the camera too.
    page.click('button:text-is("Back")')
    page.click('button.back')
    wait_screen(page, 'home')
    page.click('button.tile.send')
    page.evaluate('() => { window.__qr = ""; window.__detected = 0; }')
    page.click('#scan-qr')
    page.wait_for_function('() => /Point the camera/.test(document.querySelector(".scan-status")?.textContent)', timeout=20000)
    page.click('.scan-cancel')
    check(page.query_selector('.scan-view') is None and page.evaluate('() => window.__streams.every(s => s.getTracks().every(t => t.readyState === "ended"))'), 'Cancel closes the camera view and stops the camera')
    csp = page.evaluate('() => window.__csp')
    check(not csp and not [x for x in sconsole if 'Content Security Policy' in x], f'scan: zero CSP violations with the unchanged CSP (camera stream in a <video>: {csp})')
    check(not [x for x in sconsole if x.startswith('error')], f'scan: no console errors ({[x for x in sconsole if x.startswith("error")]})')
    ctx.close()
    # The real Chrome here (Linux) has no BarcodeDetector: the paste field instead.
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    ctx.add_init_script(SCAN_INIT.replace('FAKE', 'false'))
    page = ctx.new_page()
    addr = restore_wallet(page, APP, A)
    http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': '2000000000'})
    page.click('button:has-text("Refresh")')
    page.wait_for_function('() => /20\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
    has = page.evaluate('() => typeof window.BarcodeDetector')
    page.click('button.tile.send')
    wait_screen(page, 'send')
    if has == 'undefined':
        check(page.query_selector('#scan-qr') is None and page.inner_text('label[for="paste-link"]') == 'Paste the payment link', 'no BarcodeDetector in this Chrome: a clear "Paste the payment link" field instead of the camera')
        page.fill('#paste-link', f'dogecoin:{ext}?amount=2')
        page.wait_for_selector('.review', timeout=30000)
        check('2.00 DOGE' in main_text(page), 'a pasted payment link with an amount goes straight to the review')
    else:
        log(f'note: this Chrome has BarcodeDetector ({has}); the paste-field path is covered by the unit tests')
    ctx.close()


def pshot(pop, name):
    """Screenshot of a sign-in popup at the popup's size (420 wide window, about 400 CSS px of page)."""
    pop.set_viewport_size({'width': 400, 'height': 720})
    time.sleep(0.1)
    over = pop.evaluate('() => document.documentElement.scrollWidth - window.innerWidth')
    check(over <= 0, f'{name}: no horizontal scrolling in the popup ({over})')
    path = f'{REPORTS}/wallet-{name}.png'
    pop.screenshot(path=path, full_page=True)
    shots.append(path)


def signin_test(browser):
    """0.6.0: a relying-party page on another origin (port RP_PORT) signs in through the PRODUCTION
    wallet (site/wallet/app on SITE_PORT) in a popup: no wallet yet -> create (restore) -> back to the
    request -> green check, verified by the sign-in library; a phishing request (domain mismatch)
    refused before unlock; cancel; a second sign-in with the locked wallet. No server is connected."""
    root = '/tmp/dogejs-wallet-e2e-rp'
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(root)
    open(os.path.join(root, 'index.html'), 'w').write(RP_HTML.replace('WALLET', PROD_APP))
    open(os.path.join(root, 'rp.js'), 'w').write(RP_JS)
    shutil.copy2(os.path.join(SITE, 'signin.js'), os.path.join(root, 'signin.js'))
    start('rp', [sys.executable, STRICT, root, str(RP_PORT)], root, RP_PORT)
    rp_host = f'127.0.0.1:{RP_PORT}'
    check(RP.split('/')[2] != PROD_APP.split('/')[2], f'the relying party ({RP}) and the wallet ({PROD_APP}) are different origins')
    ctx = browser.new_context(viewport={'width': 1100, 'height': 760}, device_scale_factor=2, color_scheme='light')
    sconsole, serrors = [], []

    def watch(pg):
        pg.on('console', lambda m: sconsole.append(f'{pg.url.split("/")[2]} {m.type}: {m.text}'))
        pg.on('pageerror', lambda e: serrors.append(str(e)))
    ctx.on('page', watch)
    # 0.16.0: the test page asks for testnet; a new device is on mainnet, so this browser first chooses the
    # practice network under "Advanced" (a request for the other network is refused, as always).
    pre = ctx.new_page()
    pre.goto(PROD_APP)
    wait_screen(pre, 'welcome')
    practise_first(pre)
    pre.close()
    page = ctx.new_page()
    page.goto(RP)
    page.wait_for_function('() => customElements.get("doge-signin") !== undefined')

    def open_wallet(card):
        page.click(f'#{card} .trig')
        page.wait_for_selector(f'#{card} dialog[open]')
        with ctx.expect_page() as pi:
            page.click(f'#{card} li[data-wallet=dogejs] button')
        pop = pi.value
        pop.wait_for_load_state('domcontentloaded')
        return pop

    # 1. No wallet yet: the request screen offers "Create a wallet"; restore; back to the request.
    pop = open_wallet('good')
    check(pop.url == PROD_APP, f'the popup opens the wallet URL with nothing added to it ({pop.url})')
    check(page.inner_text('#good .wait h3') == 'Approve in the wallet window', 'the sign-in modal waits: "Approve in the wallet window"')
    wait_screen(pop, 'signin', 30000)
    check('You need a DogeJS Wallet on this device first.' in main_text(pop) and pop.inner_text('h1') == rp_host, 'no wallet yet: the request screen names the requesting site and offers "Create a wallet"')
    pop.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
    pop.click('button:text-is("Create a wallet")')
    wait_screen(pop, 'welcome')
    check(f'{rp_host} wants you to sign in. Create or restore a wallet to continue.' in pop.inner_text('.signin-banner'), 'the welcome screen keeps the request in a banner')
    practise_first(pop)
    pop.click('button:text-is("Restore from recovery phrase")')
    practise_if_asked(pop)
    wait_screen(pop, 'restore')
    pop.fill('textarea.phrase-input', gen_phrase())
    pop.click('button:text-is("Continue")')
    choose_pin(pop)
    wait_screen(pop, 'signin', 60000)
    t = main_text(pop)
    check(pop.inner_text('h1') == rp_host and 'wants you to sign in' in t and pop.inner_text('.signin-origin') == RP.rstrip('/'), 'after creating the wallet the approval sheet comes back: the site large, its origin from the browser')
    check('Sign in to the test shop.' in pop.inner_text('.signin-statement') and 'Testnet' in t and 'Address shared' in t, 'the sheet shows the statement, the network and the address that will be shared')
    pop.evaluate('() => document.querySelector(".signin-full").open = true')
    full = pop.inner_text('.signin-full pre')
    check(full.startswith(f'{rp_host} wants you to sign in with your Dogecoin address:\n') and 'Network: testnet' in full, 'the full message is the standard challenge for this site')
    check(pop.eval_on_selector('button:text-is("Sign in")', 'b => b.disabled'), '"Sign in" is not armed the moment the sheet appears')
    check(not page.evaluate('() => window.__verified.length'), 'nothing reached the site before approval')
    pop.wait_for_function('() => !document.querySelector("button.btn.primary.big").disabled', timeout=5000)
    pshot(pop, '30-signin-request')
    with pop.expect_event('close', timeout=10000):
        click_closing(pop, 'button:text-is("Sign in")')
        pop.wait_for_selector('.signin-done .done-mark', timeout=5000)
        pshot(pop, '31-signin-done')
    check(True, 'after "Sign in" the wallet shows a green check and closes its window')
    page.wait_for_selector('#good .card[data-view=success]', timeout=10000)
    v = page.evaluate('() => window.__verified')
    check(len(v) == 1 and v[0]['check'] is True and v[0]['checkAddress'] == v[0]['address'] and v[0]['message'].startswith(rp_host), f'the site shows the green check; verifySignIn of the sign-in library accepts the signature ({v[0]["address"] if v else None})')
    check(page.inner_text('#good .success h3') == 'Signed in' and v[0]['address'][:8] in page.inner_text('#good .success .who'), 'the success screen shows the shortened address')
    page.screenshot(path=f'{REPORTS}/wallet-32-signin-site-success.png')
    first_address = v[0]['address']
    page.click('#good .success button:text-is("Start over")')
    check(page.inner_text('#good .card').find('Use another wallet') >= 0, '"Start over" returns to the wallet list with a fresh challenge')
    page.click('#good button.x')

    # 2. Phishing: the page claims to be dogejs.com; the wallet refuses before any unlock.
    pop = open_wallet('phish')
    wait_screen(pop, 'signin', 30000)
    t = main_text(pop)
    check('Refused.' in t and 'different site' in t and pop.inner_text('h1') == rp_host and pop.locator('.pin-key').count() == 0, 'phishing (domain mismatch): refused at once, the real requesting site shown, no unlock asked')
    pshot(pop, '33-signin-refused')
    page.wait_for_selector('#phish .card[data-view=fail]', timeout=10000)
    check(page.inner_text('#phish .fail h3') == 'The wallet refused this request' and 'different site' in page.inner_text('#phish .fail p'), 'the site is told: "The wallet refused this request" (different site)')
    with pop.expect_event('close', timeout=10000):
        click_closing(pop, 'button:text-is("Close")')
    check(len(page.evaluate('() => window.__verified')) == 1, 'nothing was signed for the phishing request')
    page.click('#phish button.x')

    # 3. Cancel, with the wallet locked: banner on the unlock screen, PIN, sheet, Cancel.
    page.click('#good .trig')
    page.wait_for_selector('#good dialog[open]')
    with ctx.expect_page() as pi:
        page.click('#good li[data-wallet=dogejs] button')
    pop = pi.value
    wait_screen(pop, 'unlock', 30000)
    pop.wait_for_selector('.signin-banner')
    check(f'{rp_host} wants you to sign in. Unlock to continue.' in pop.inner_text('.signin-banner'), 'locked wallet: the unlock screen names the requesting site')
    pop.wait_for_selector('.pinpad:not(.off)', timeout=30000)
    tap_pin(pop, PIN)
    wait_screen(pop, 'signin', 30000)
    pop.wait_for_function('() => !document.querySelector("button.btn.primary.big").disabled', timeout=5000)
    with pop.expect_event('close', timeout=10000):
        click_closing(pop, 'button:text-is("Cancel")')
    page.wait_for_selector('#good .card[data-view=fail]', timeout=10000)
    check(page.inner_text('#good .fail h3') == 'Sign-in cancelled', 'cancel: the site shows "Sign-in cancelled" with Try again')

    # 4. Try again: unlock and sign in; the same first receive address is shared.
    with ctx.expect_page() as pi:
        page.click('#good .fail button:text-is("Try again")')
    pop = pi.value
    wait_screen(pop, 'unlock', 30000)
    pop.wait_for_selector('.pinpad:not(.off)', timeout=30000)
    tap_pin(pop, PIN)
    wait_screen(pop, 'signin', 30000)
    pop.wait_for_function('() => !document.querySelector("button.btn.primary.big").disabled', timeout=5000)
    with pop.expect_event('close', timeout=10000):
        click_closing(pop, 'button:text-is("Sign in")')
    page.wait_for_selector('#good .card[data-view=success]', timeout=10000)
    v = page.evaluate('() => window.__verified')
    check(len(v) == 2 and v[1]['check'] is True and v[1]['address'] == first_address, 'second sign-in (locked wallet, PIN, Sign in) verifies with the same address')
    msgs = [c for c in sconsole if c.split(' ', 1)[1].startswith(('error', 'warning'))]
    check(not serrors, f'sign-in flow: no page errors ({serrors})')
    check(not msgs, f'sign-in flow: no console errors or warnings on the site or in the wallet popups ({msgs})')
    check(not [c for c in sconsole if 'Content Security Policy' in c], 'sign-in flow: zero CSP violations (postMessage needs no CSP change)')
    ctx.close()
    stop('rp')


def production_test(browser):
    """The production build (site/wallet/app): its worker loads under the CSP, and with real testnet
    rules it refuses the fake server's regtest-difficulty chain."""
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    page = ctx.new_page()
    pconsole = []
    page.on('console', lambda m: pconsole.append(f'{m.type}: {m.text}'))
    addr = restore_wallet(page, PROD_APP, A)
    http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': '700000000'})
    page.click('button:has-text("Refresh")')
    page.wait_for_selector('.tx-row .vchip.failed', timeout=60000)
    page.click('.tx-row')
    wait_screen(page, 'tx')
    wait_text(page, 'Confirmation check', timeout=20000)
    open_details(page)
    dt = main_text(page)
    check('easier than the testnet limit' in dt and 'Dogecoin testnet rules' in dt, 'PRODUCTION build: testnet rules refuse a header mined at the regtest target ("easier than the testnet limit")')
    page.click('button.back')
    wait_screen(page, 'home')
    check('7.00 DOGE not counted: failed confirmation check' in main_text(page) and page.inner_text('.balance .big').startswith('0.00'), 'PRODUCTION build: the 7 DOGE are held back, balance 0.00')
    wres = page.evaluate('() => performance.getEntriesByType("resource").map(e => e.name).filter(n => n.includes("verify-worker-"))')
    info = json.load(open(os.path.join(SITE, 'wallet/app/build-info.json')))
    check(len(wres) >= 1 and wres[0].endswith(info['verifyWorker']['path']), f'PRODUCTION build: the worker {info["verifyWorker"]["path"]} was loaded')
    csp_meta = page.eval_on_selector('meta[http-equiv="Content-Security-Policy"]', 'm => m.content')
    check("worker-src 'self'" in csp_meta and "script-src 'self'" in csp_meta and 'blob:' not in csp_meta, 'PRODUCTION build: CSP is unchanged and strict (worker-src self, no blob:)')
    viol = [c for c in pconsole if 'Content Security Policy' in c]
    check(not viol, f'PRODUCTION build: zero CSP violations while the worker runs ({viol})')
    sw = open(os.path.join(SITE, 'wallet/app/sw.js')).read()
    check(info['verifyWorker']['path'] in sw and info['verifyWorker']['sha256'] in sw, 'PRODUCTION build: the worker file and its SHA-256 are pinned in sw.js')
    shot(page, 'verify-08-production-failed', dark=False)
    ctx.close()


def community_test(browser, console, errors):
    """Community servers not answering -> "Set up later" -> the "No server connected" home; the PIN
    attempt limiter (wait after 5 wrong PINs, survives a reload); then the server answers again and
    "Use this server" connects it (TEST build: its community list is C and the wrong-network fake)."""
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    page = ctx.new_page()
    page.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
    page.on('pageerror', lambda e: errors.append(str(e)))
    http('POST', f'{C}/__fake/hang', {'on': True})
    page.goto(APP)
    wait_screen(page, 'welcome')
    page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
    practise_first(page)
    page.click('button:text-is("Restore from recovery phrase")')
    practise_if_asked(page)
    page.fill('textarea.phrase-input', gen_phrase())
    page.click('button:text-is("Continue")')
    choose_pin(page, keyboard=False)
    # 0.7.0: the wallet opens at once; the community card is on the home screen.
    wait_screen(page, 'home', 60000)
    t0 = time.time()
    wait_text(page, 'Practice coins need a community server, and none is answering right now. Tap Check to try again, or Use your own server to add one.', timeout=30000)
    log(f'community probe gave up after {time.time() - t0:.1f}s (8 s limit)')
    ct = page.inner_text('.community')
    check('Not answering right now' in ct and 'Not usable: serves mainnet' in ct and page.query_selector('.cs-use') is None, 'community servers: a hanging server shows "Not answering right now", the wrong-network one "Not usable", nothing to select')
    check('Enter at least one' not in main_text(page) and page.query_selector('.field-error:not([hidden])') is None, 'no field error before the user tried to save')
    ht = main_text(page)
    check('Connect a server to see your balance' in ht and 'Could not' not in ht and page.query_selector('.refresh-status.error') is None, 'no server: the wallet shows a calm "Connect a server" card, not an error')
    check('Practice coins need a community server' in ht and 'There is no free public service' not in ht and page.query_selector('#practice-card') is None, '0.16.0: practice chosen on purpose: one calm line about community servers, no "switch to real Dogecoin" card')
    shot(page, '26-servers-none')
    check('No server' in page.inner_text('#health'), 'the top bar says "No server"')
    shot(page, '27-home-no-server')
    page.click('#tab-receive')
    wait_screen(page, 'receive')
    check(page.inner_text('#recv-address').startswith('n'), 'without a server, receive works (testnet address)')
    page.click('#tab-home')
    wait_screen(page, 'home')

    # The attempt limiter: 5 wrong PINs -> a 1-minute wait with a countdown that survives a reload.
    page.click('#lock-btn')
    wait_screen(page, 'unlock')
    for i in range(5):
        page.wait_for_selector('.pinpad:not(.off)', timeout=30000)
        tap_pin(page, '000001')
        wait_text(page, 'Wrong PIN|Too many wrong PINs', timeout=30000)
        if i == 3:
            wait_text(page, '1 try left before a 1 minute wait', timeout=10000)
            check(True, 'after 4 wrong PINs: "1 try left before a 1 minute wait"')
    wait_text(page, r'Too many wrong PINs\. Try again in [01]:\d\d\.', timeout=30000)
    check(page.is_disabled('.pin-key[data-digit="1"]'), 'after 5 wrong PINs the keypad is off and a countdown shows')
    shot(page, '28-locked-wait', dark=False)
    page.reload()
    wait_screen(page, 'unlock')
    wait_text(page, r'Too many wrong PINs\. Try again in 0:\d\d\.', timeout=10000)
    check(page.is_disabled('.pin-key[data-digit="1"]'), 'the wait survives a reload (read from storage)')
    stored = page.evaluate('''async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
        const keys = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => r(q.result); }); return keys; }''')
    check('vault' in stored and 'unlock-limiter' in stored, 'the vault is still stored (never erased on failures); the limiter is a separate key')
    page.wait_for_selector('.pinpad:not(.off)', timeout=75000)
    check('You can try again now' in main_text(page), 'when the wait ends the keypad comes back on its own')
    secs = pin_unlock(page)
    log(f'PIN unlock after the wait: {secs:.2f}s')
    wait_screen(page, 'home')
    after = page.evaluate('''async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
        return await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => r(q.result); }); }''')
    check('unlock-limiter' not in after, 'the right PIN resets the limiter')

    # The server answers again: "Check" -> Online -> "Use this server".
    http('POST', f'{C}/__fake/hang', {'on': False})
    page.click('.cs-recheck')
    page.wait_for_selector('.cs-use', timeout=30000)
    check(page.query_selector('#setup-later') is None, 'there is no "Set up later" step any more (0.7.0)')
    page.click('.cs-use')
    page.wait_for_selector('.refresh-status', timeout=30000)
    wait_screen(page, 'home', 30000)
    page.wait_for_function('() => /Updated/.test(document.querySelector(".refresh-status").textContent)', timeout=30000)
    wait_text(page, 'Server OK', where='#health', timeout=30000)
    check(True, '"Use this server": the wallet refreshes from the community server ("Server OK")')
    metas = page.eval_on_selector_all('meta[http-equiv="Content-Security-Policy"]', 'ms => ms.map(m => m.content)')
    check(len(metas) == 2 and metas[1] == f"connect-src 'self' {C}", f'"Use this server" checked, saved and narrowed connect-src to that server ({metas[1:]})')
    page.reload()
    wait_screen(page, 'unlock')
    metas = page.eval_on_selector_all('meta[http-equiv="Content-Security-Policy"]', 'ms => ms.map(m => m.content)')
    check(len(metas) == 2 and metas[1] == f"connect-src 'self' {C} {WRONG}", f'after a reload the runtime policy is the saved server plus the built-in community servers, nothing else ({metas[1:]})')
    pin_unlock(page, keyboard=True)
    page.click('#tab-more')
    wait_screen(page, 'settings')
    page.click('button.list-row:has-text("Servers")')
    page.click('button:text-is("Change servers")')
    wait_screen(page, 'endpoint')
    page.wait_for_selector('.cs-use', timeout=30000)
    check('Online' in page.inner_text('.community'), 'Settings > Servers > Change servers: the community card is probed there too (allowed by the runtime policy)')
    shot(page, '29-settings-community', dark=False)
    page.click('button.back')
    wait_screen(page, 'settings')
    page.click('button.back')
    wait_screen(page, 'settings')
    page.click('#row-lock')
    check('opens with a 6-digit PIN' in main_text(page) and page.is_visible('button:text-is("Change PIN")') and page.is_visible('button:text-is("Switch to a password")'), 'Settings: "PIN and password" offers Change PIN and Switch to a password')
    shot(page, '30-settings-lock')
    page.click('button:text-is("Change PIN")')
    wait_screen(page, 'lock')
    tap_pin(page, PIN)
    wait_text(page, 'Enter a new 6-digit PIN', timeout=30000)
    tap_pin(page, '507146')
    wait_text(page, 'Enter the new PIN again')
    tap_pin(page, '507146')
    wait_screen(page, 'settings', 60000)
    page.click('#lock-btn')
    secs = pin_unlock(page, '507146')
    check(screen_is(page, 'home'), f'Change PIN: the new PIN opens the wallet ({secs:.2f}s)')
    ctx.close()


def screen_is(page, name):
    return page.eval_on_selector('#main', 'm => m.dataset.screen') == name


def ledger_derive(mnemonic, network):
    """Independent derivation with @dogejs/core in Node (not the browser code): the Ledger account's
    first receive and change addresses at m/44'/3'/0' (both networks), and the device (mainnet) form."""
    script = (
        "import { HDNode, testnet, mainnet, p2pkhAddress, hash160, encodeAddress } from '../core/dist/index.mjs';"
        f"const net = {json.dumps(network)} === 'testnet' ? testnet : mainnet;"
        f"const a = HDNode.fromMnemonic({json.dumps(mnemonic)}, {{ network: net }}).derive(\"m/44'/3'/0'\");"
        "const out = {}; for (const [k, c, i] of [['r0', 0, 0], ['r1', 0, 1], ['c0', 1, 0]]) { const pk = a.deriveChild(c).deriveChild(i).publicKey; out[k] = p2pkhAddress(pk, net); out[k + 'd'] = encodeAddress('p2pkh', hash160(pk), mainnet); }"
        "console.log(JSON.stringify(out));"
    )
    return node_json(script)


def device_form(address):
    return node_json(f"import {{ decodeAddress, encodeAddress, mainnet }} from '../core/dist/index.mjs'; const d = decodeAddress({json.dumps(address)}); console.log(JSON.stringify(encodeAddress(d.type, d.hash, mainnet)));")


def sim_pending(page, kind, timeout=30):
    """Waits until the simulated Ledger shows a screen of `kind`, returns it."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        p = page.evaluate('() => window.__dogejsLedgerSim.pending()')
        if p and p[0]['kind'] == kind:
            return p[0]
        time.sleep(0.1)
    log(f'FAIL: the simulated Ledger never showed a {kind} screen ({page.evaluate("() => window.__dogejsLedgerSim.pending()")})')
    raise SystemExit(1)


IDB_DUMP = """async () => { const db = await new Promise((r, j) => { const q = indexedDB.open('dogejs-wallet'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
    const keys = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => r(q.result); });
    const all = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => r(q.result); }); return { keys, all: all.join('\\n') }; }"""


def ledger_test(browser):
    """0.8.0: Hardware wallet (beta). (a) PRODUCTION build: off by default, the one status note;
    (b) no WebHID (as in Firefox, Safari and phones): the option explains it is unavailable;
    (c) TEST build with the simulated Ledger injected as a fake navigator.hid (test build only):
    connect, receive + show on device, send with on-device approval (exact outputs and fee on the
    device, exactly one broadcast, decoded and compared), a rejection (nothing sent), the device check
    report. Zero console errors and CSP violations on the strict server."""
    note = "Built to Ledger's published protocol. Not yet confirmed on a real device."
    console, errors = [], []

    def hook(pg):
        pg.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
        pg.on('pageerror', lambda e: errors.append(str(e)))

    # (a) production: off by default
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    page = ctx.new_page()
    hook(page)
    page.goto(PROD_APP)
    wait_screen(page, 'welcome')
    page.click('#welcome-hardware')
    wait_screen(page, 'hardware')
    has_hid = page.evaluate('() => typeof navigator.hid === "object" && navigator.hid !== null')
    check(not page.is_checked('#hw-on') and page.query_selector('#hw-connect') is None and 'Run device check' not in main_text(page), 'production: "Hardware wallet (beta)" is OFF by default: no Connect Ledger, no device check')
    check(note in main_text(page) and main_text(page).count('Not yet confirmed') == 1, 'production: the screen carries the one short status note, once')
    check(has_hid and not page.is_disabled('#hw-on'), f'this headless Chrome has WebHID (navigator.hid), so the toggle can be turned on ({has_hid})')
    check(page.evaluate('() => !!window.__dogejsLedgerSim') is False, 'production: no simulator controls exist on the page')
    shot(page, '50-hardware-off')
    ctx.close()

    # (b) no WebHID
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    ctx.add_init_script("Object.defineProperty(Navigator.prototype, 'hid', { get: () => undefined, configurable: true });")
    page = ctx.new_page()
    hook(page)
    page.goto(PROD_APP)
    wait_screen(page, 'welcome')
    page.click('#welcome-hardware')
    wait_screen(page, 'hardware')
    check(page.is_disabled('#hw-on') and 'Not available in this browser' in main_text(page) and 'Chrome and Edge on a computer' in main_text(page), 'without WebHID the option is disabled and says why (Chrome and Edge on a computer only)')
    shot(page, '51-hardware-unavailable')
    ctx.close()

    # (c) test build + simulated Ledger
    mnemonic = node_json("import { generateMnemonic } from '../core/dist/index.mjs'; console.log(JSON.stringify(generateMnemonic(256)));")
    exp = ledger_derive(mnemonic, 'testnet')
    ctx = browser.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, color_scheme='light')
    ctx.add_init_script(f"window.__DOGEJS_TEST_LEDGER__ = {json.dumps({'mnemonic': mnemonic, 'mode': 'manual'})};")
    page = ctx.new_page()
    hook(page)
    page.goto(APP)
    wait_screen(page, 'welcome')
    page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
    check(page.evaluate('() => window.__dogejsLedgerSim && window.__dogejsLedgerSim.marker') == 'DOGEJS-TEST-BUILD-SIMULATED-LEDGER', 'test build: the simulated Ledger is installed as navigator.hid (only because the test page asked for it)')
    practise_first(page)
    page.click('#welcome-hardware')
    wait_screen(page, 'hardware')
    page.check('#hw-on')
    page.wait_for_selector('#hw-connect', timeout=10000)
    check('Run device check' in main_text(page) and 'mainnet form' in main_text(page), 'turned on: Connect Ledger, Run device check, and the testnet note about the mainnet form')
    shot(page, '52-hardware-on')
    page.click('#hw-connect')
    wait_screen(page, 'home', 30000)
    check(page.evaluate('() => window.__dogejsLedgerSim.requests()') == 1, 'Connect Ledger opened the device chooser once (requestDevice from the click)')
    check(page.eval_on_selector('#bal-h', 'e => e.textContent') == 'Balance (Ledger)' and 'keys of this account are on your Ledger' in main_text(page), 'a Ledger account opens: "Balance (Ledger)", keys on the Ledger')
    stored = page.evaluate(IDB_DUMP)
    check('vault' not in stored['keys'] and 'ledger' in stored['keys'] and 'tprv' not in stored['all'] and 'dogejs-ledger-account' in stored['all'], f'stored: a public Ledger account record, no vault, no private key ({stored["keys"]})')
    check(mnemonic not in stored['all'], 'the simulated device seed is nowhere in the wallet storage')
    page.click('#own-server' if page.query_selector('#own-server') else 'button:text-is("Connect a server")')
    wait_screen(page, 'endpoint')
    page.fill(label_id(page, 'Server URLs', exact=False), A)
    page.click('button:text-is("Check and save")')
    wait_screen(page, 'home', 30000)
    # Receive + show on device
    page.click('button.tile.receive')
    wait_screen(page, 'receive')
    addr = page.inner_text('#recv-address')
    check(addr == exp['r0'], f"the receive address is the Ledger key at m/44'/3'/0'/0/0 derived independently in Node ({addr})")
    page.click('#recv-show-device')
    p = sim_pending(page, 'address')
    check(p['address'] == exp['r0d'] and p['path'] == "m/44'/3'/0'/0/0" and exp['r0d'] in page.inner_text('#recv-device'), f'"Show on your Ledger": the device shows {p["address"]} (mainnet form), and the screen shows the same')
    shot(page, '53-receive-show-device')
    page.evaluate('() => window.__dogejsLedgerSim.approve()')
    page.wait_for_function('() => /approved this address/.test(document.getElementById("recv-device").textContent)', timeout=10000)
    check(True, 'approved on the device: "Your Ledger approved this address"')
    funded = http('POST', f'{A}/__fake/fund', {'address': addr, 'koinu': '10000000000'})
    log(f'FAKE server funded the Ledger address {addr} with 100 DOGE in {funded["txid"]}')
    page.click('button.back')
    wait_screen(page, 'home')
    page.click('button:has-text("Refresh")')
    page.wait_for_function('() => /100\\.00 DOGE/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
    # Send with the device
    ext = http('GET', f'{A}/__fake/external-address')['address']
    ext_d = device_form(ext)
    before = len(broadcasts())
    page.click('button.tile.send')
    wait_screen(page, 'send')
    page.fill(label_id(page, 'Recipient address'), ext)
    page.click('button:text-is("Next: amount")')
    page.fill(label_id(page, 'Amount (DOGE)'), '12.5')
    page.click('button:text-is("Review payment")')
    page.wait_for_selector('#device-screens', timeout=30000)
    ds = page.inner_text('#device-screens')
    rows_text = page.eval_on_selector_all('.review .rows .row', 'rs => rs.map(r => r.textContent)')
    fee_row = [r for r in rows_text if r.startswith('Network fee')][0]
    check('12.5 DOGE' in ds and ext_d in ds and 'Fees' in ds, f'review: "Your Ledger should show" lists 12.5 DOGE to {ext_d} and the fee')
    check(page.is_visible('button:text-is("Confirm on your Ledger")'), 'the confirm button says "Confirm on your Ledger"')
    shot(page, '54-send-review-ledger')
    page.check('#ack')
    page.click('button:text-is("Confirm on your Ledger")')
    o = sim_pending(page, 'output')
    check(o['amount'] == '12.5 DOGE' and o['address'] == ext_d and o['number'] == 1, f'the device shows exactly the reviewed payment: {o}')
    wait_text(page, 'Confirm on your Ledger')
    shot(page, '55-send-confirm-on-ledger')
    page.evaluate('() => window.__dogejsLedgerSim.approve()')
    f = sim_pending(page, 'fee')
    check(f['fee'] == '0.00226 DOGE' and '0.00226' in fee_row, f'the device shows the reviewed fee ({f["fee"]}; review: {fee_row}); the change output is hidden by the device')
    page.evaluate('() => window.__dogejsLedgerSim.approve()')
    page.wait_for_selector('.done-card h2:text-is("Sent")', timeout=30000)
    bc = broadcasts()
    check(len(bc) == before + 1, f'exactly one broadcast after the device signed ({len(bc) - before})')
    check(bc[-1].get('valid') is True, 'the broadcast decodes and every signature verifies with @dogejs/core on the fake server')
    tx = node_json(f"import {{ decodeTransaction, scriptToAddress, testnet }} from '../core/dist/index.mjs'; const t = decodeTransaction({json.dumps(bc[-1]['hex'])}); console.log(JSON.stringify(t.outputs.map(o => [scriptToAddress(o.script, testnet), o.value.toString()])));")
    check(len(tx) == 2 and tx[0] == [ext, '1250000000'] and tx[1][0] == exp['c0'] and bc[-1].get('fee') == '226000', f"the broadcast pays exactly 12.5 DOGE to the recipient, the change to the Ledger change address m/44'/3'/0'/1/0, fee 0.00226 ({tx})")
    shot(page, '56-send-sent-ledger', dark=False)
    # Rejection on the device (after a block, so the change is spendable)
    http('POST', f'{A}/__fake/mine')
    page.click('button:text-is("Back to wallet")')
    wait_screen(page, 'home')
    page.click('button:has-text("Refresh")')
    page.wait_for_function('() => /87\\.49/.test(document.querySelector(".balance .big").textContent)', timeout=30000)
    page.click('button.tile.send')
    wait_screen(page, 'send')
    for attempt in range(4):
        # A refresh finishing right now re-renders the form (as in the main flow): fill again if so.
        try:
            page.fill(label_id(page, 'Recipient address'), ext, timeout=5000)
            page.click('button:text-is("Next: amount")', timeout=5000)
            page.wait_for_selector('label:text-is("Amount (DOGE)")', timeout=3000)
            break
        except Exception:
            time.sleep(0.5)
    for attempt in range(4):
        # 0.9.0: the same re-render can replace the amount field between finding and filling it.
        try:
            page.fill(label_id(page, 'Amount (DOGE)'), '1', timeout=5000)
            break
        except Exception:
            time.sleep(0.5)
    for attempt in range(3):
        # A refresh finishing right now can redraw the amount step as "Review payment" is pressed.
        try:
            page.click('button:text-is("Review payment")', timeout=5000)
            page.wait_for_selector('#device-screens', timeout=10000)
            break
        except Exception:
            log(f'review not reached yet (attempt {attempt + 1}): {main_text(page)[:300]!r}')
            if page.query_selector('label:text-is("Amount (DOGE)")'):
                page.fill(label_id(page, 'Amount (DOGE)'), '1', timeout=5000)
    page.wait_for_selector('#device-screens', timeout=30000)
    page.check('#ack')
    page.click('button:text-is("Confirm on your Ledger")')
    sim_pending(page, 'output')
    page.evaluate('() => window.__dogejsLedgerSim.reject()')
    wait_text(page, 'Not signed', timeout=20000)
    check('You rejected it on your Ledger' in main_text(page) and len(broadcasts()) == before + 1, 'rejected on the device: the review comes back with "Not signed"; nothing is sent')
    shot(page, '57-send-rejected-ledger', dark=False)
    page.click('#tab-home')
    wait_screen(page, 'home')
    # Device check (auto-approve)
    page.evaluate('() => window.__dogejsLedgerSim.setMode("auto")')
    go_more(page, 'Hardware wallet (beta)')
    wait_screen(page, 'hardware')
    check('Ledger account' in main_text(page) and page.is_disabled('#hw-on'), 'with a Ledger account the toggle cannot be turned off (remove the account first)')
    page.click('button:text-is("Run device check")')
    wait_screen(page, 'ledgercheck')
    page.click('#hw-check-start')
    wait_text(page, 'Did your Ledger show exactly this address?', timeout=30000)
    check(page.inner_text('.ask .mono.address') == exp['r0d'], 'device check: asks to compare the address the device showed (mainnet form)')
    page.click('button:text-is("Yes, it matches")')
    page.wait_for_function('() => !document.querySelector(".report").closest(".card").hidden', timeout=30000)
    report = page.input_value('.report')
    for i, name in enumerate(['Connect', 'App and version', 'Address on the device', 'Sign a test message', 'Sign a test payment (not sent)']):
        check(f'Step {i + 1} {name}: OK' in report, f'device check report: step {i + 1} "{name}" OK')
    check('b0 01 00 00 lc=0 -> 9000' in report and 'e0 48 00 00' in report and 'Dogecoin app 2.4.15' in report, 'the report lists every APDU (header, length, status word) and the app version')
    check(exp['r0'] not in report and exp['r0d'] not in report and 'tpub' not in report and ' '.join(mnemonic.split()[:2]) not in report, 'the report holds no address, key or seed')
    check(len(broadcasts()) == before + 1, 'the device check sent nothing to the network')
    shot(page, '58-device-check')
    log('device check report:\n' + report)
    bad = [c for c in console if c.startswith('error') or c.startswith('warning')]
    check(not errors, f'Ledger flows: no page errors ({errors})')
    check(not bad, f'Ledger flows: no console errors or warnings ({bad})')
    check(not [c for c in console if 'Content Security Policy' in c], 'Ledger flows: zero CSP violations (WebHID needs no CSP change)')
    ctx.close()


def practise_first(page):
    """0.16.0: a new device is on mainnet; tests that run on the fake testnet servers choose the practice network
    under "Advanced" on the first screen (a no-op on older builds, which have no such link)."""
    if page.query_selector('#welcome-advanced'):
        page.click('#welcome-advanced')
        wait_screen(page, 'start')
        page.click('#start-practice')
        wait_screen(page, 'welcome')


def practise_if_asked(page):
    """0.11.0: the first-run question "Use real Dogecoin or practise first?" (testnet, no wallet yet): practise."""
    if page.evaluate('() => document.getElementById("main").dataset.screen') == 'start':
        page.click('#start-practice')


def create_wallet_070_password(page):
    """0.7.0's create path with a password: Create -> PIN screen -> "Use a password instead" -> password.
    The wallet opens at once with the backup still to do (vault payload 0x02)."""
    practise_first(page)
    page.click('button:text-is("Create a new wallet")')
    practise_if_asked(page)
    wait_screen(page, 'pin')
    page.click('button:text-is("Use a password instead (stronger)")')
    wait_screen(page, 'passphrase')
    # 0.10.0: the old app is now 0.9.1, which says "Password" and "Create wallet" (0.9.0: "Passphrase", "Encrypt and create wallet").
    old_words = page.query_selector('label:text-is("Passphrase")') is not None
    fill(page, 'Passphrase' if old_words else 'Password', PASS)
    fill(page, 'Type it again', PASS)
    page.click('button:has-text("Encrypt and create wallet")' if old_words else 'button:text-is("Create wallet")')
    wait_screen(page, 'home', 60000)


def upgrade_test(browser):
    """0.14.0: the real upgrade path from the built 0.13.1 (kept at OLD_APP; the build that was in site/wallet/app
    before this round, vault format unchanged since): a PIN vault (restored, backed up) and a password vault
    (created, backup NOT done: payload 0x02) made by the old app both need "Install update", then open in the new
    one with their saved server. The restored one shows no backup card; the other still asks for its backup.
    "Hardware wallet (beta)" reads as Off for both (old settings); no language stored: English. 0.14.0: a third
    browser chose Spanish in 0.13.1 (no wallet yet): after the update it still opens in Spanish."""
    root = '/tmp/dogejs-wallet-e2e-upgrade'
    shutil.rmtree(root, ignore_errors=True)
    old = os.path.join(root, 'wallet/app')
    shutil.copytree(OLD_APP, old)
    old_info = json.load(open(os.path.join(old, 'build-info.json')))
    new_info = json.load(open(os.path.join(SITE, 'wallet/app/build-info.json')))
    check(old_info['version'] == OLD_VER and new_info['version'] == VER, f'upgrade test starts from the {OLD_VER} build that was in site/wallet/app')
    check(old_info['buildHash'] == OLD_HASH, f'the old build is exactly the {OLD_VER} build that was published (hash {OLD_HASH[:16]}...)')
    fake('A', A_PORT)
    start('copy', [sys.executable, STRICT, root, str(COPY_PORT)], root, COPY_PORT)
    url = f'http://127.0.0.1:{COPY_PORT}/wallet/app/'
    console = []
    vaults = []
    def keep(m):
        # The 0.15.2 "Real Dogecoin" wallet tries the real free services (blocked here): those failed loads are expected.
        # 0.17.0: the pool also asks SoChain and Dogechain.com.
        if any(h in (m.location or {}).get('url', '') for h in ('blockcypher.com', 'blockchair.com', 'sochain.com', 'dogechain.com')):
            return
        console.append(f'{m.type}: {m.text}')
    for method in ('pin', 'passphrase', 'mainnet'):
        ctx = browser.new_context(viewport={'width': W, 'height': H})
        ctx.route(re.compile(r'https://(api\.blockcypher\.com|api\.blockchair\.com|sochain\.com|dogechain\.com)/.*'), lambda r: r.abort())
        page = ctx.new_page()
        page.on('console', keep)
        if method == 'pin':
            restore_wallet(page, url, A, method=method)
        elif method == 'mainnet':
            # 0.16.0: a wallet made in 0.15.2 with "Real Dogecoin" (a PIN; its backup not done).
            page.goto(url)
            wait_screen(page, 'welcome')
            page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
            page.click('button:text-is("Create a new wallet")')
            wait_screen(page, 'start')
            page.click('#start-real')
            choose_pin(page)
            wait_screen(page, 'home', 60000)
            check(page.eval_on_selector('#net-badge', 'e => e.textContent') == 'Mainnet', f'{OLD_VER}: a "Real Dogecoin" wallet (badge "Mainnet")')
        else:
            page.goto(url)
            wait_screen(page, 'welcome')
            page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
            create_wallet_070_password(page)
            page.click('#own-server' if page.query_selector('#own-server') else 'button:text-is("Connect a server")')
            wait_screen(page, 'endpoint')
            page.fill(label_id(page, 'Server URLs', exact=False), A)
            page.click('button:text-is("Check and save")')
            wait_screen(page, 'home', 30000)
            check(page.is_visible('.backup-card'), f'{OLD_VER}: the password wallet it just created asks for its backup')
        vaults.append((method, ctx, page))
        check(True, f'a {method} vault was {"restored" if method == "pin" else "created"}{"" if method == "mainnet" else " and connected"} with the {OLD_VER} app')
    old_js = [f for f in os.listdir(old) if f.startswith('app-') and f.endswith('.js')][0]
    # 0.14.0: a person who chose Spanish in the old app (before making a wallet).
    lctx = browser.new_context(viewport={'width': W, 'height': H})
    lpage = lctx.new_page()
    lpage.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
    lpage.goto(url)
    wait_screen(lpage, 'welcome')
    lpage.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
    lpage.click('#lang-btn')
    lpage.click('.lang-opt[data-lang="es"]')
    lpage.wait_for_function('() => document.documentElement.lang === "es"', timeout=10000)
    es_title = lpage.inner_text('main h1')
    check(es_title != 'Language', f'{OLD_VER}: Spanish chosen before any wallet ({es_title})')

    # Release the new build on this server: replace the folder's files.
    shutil.rmtree(old)
    shutil.copytree(os.path.join(SITE, 'wallet/app'), old)
    log(f'released {VER} ({new_info["buildHash"][:16]}...) over {OLD_VER} ({old_info["buildHash"][:16]}...)')
    for method, ctx, page in vaults:
        page.reload()
        page.wait_for_selector('#update:not([hidden])', timeout=30000)
        # The prompt is drawn by the RUNNING (old) app; from 0.12.0 on its hashes sit under "Check the build".
        if page.query_selector('#update summary'):
            page.click('#update summary')
        txt = page.inner_text('#update')
        check(new_info['buildHash'] in txt and old_info['buildHash'][:16] in txt and VER in txt, f'[{method}] update prompt shows version {VER}, its build hash and the running {OLD_VER} build')
        served = page.evaluate('() => [...document.scripts].map(s => s.src).join(" ")')
        check(old_js in served, f'[{method}] before accepting, the pinned {OLD_VER} files are still served')
        page.close()
        page = ctx.new_page()
        page.on('console', keep)
        page.goto(url)
        wait_screen(page, 'unlock')
        page.wait_for_selector('#update:not([hidden])', timeout=30000)
        served = page.evaluate('() => [...document.scripts].map(s => s.src).join(" ")')
        check(old_js in served, f'[{method}] after closing all tabs and reopening, {OLD_VER} is still served and the prompt is shown again')
        page.click('button:text-is("Install update")')
        page.wait_for_function(f'() => [...document.scripts].some(s => !s.src.includes("{old_js}") && s.src.includes("app-"))', timeout=30000)
        wait_screen(page, 'unlock')
        page.wait_for_function('() => document.getElementById("update").hidden', timeout=20000)
        if method in ('pin', 'mainnet'):
            pin_unlock(page)
        else:
            fill(page, 'Password', PASS)
            page.click('button:text-is("Unlock")')
        wait_screen(page, 'home', 30000)
        if method == 'mainnet':
            # 0.16.0: same network, no card, no badge; the backup still comes before the address.
            check(not page.is_visible('#net-badge') and page.query_selector('#practice-card') is None and page.is_visible('.backup-card'), f'[mainnet] the {OLD_VER} mainnet wallet opens on mainnet in {VER}: no badge, no practice card, its backup card')
            page.click('#tab-receive')
            wait_screen(page, 'receive')
            check('Back up first' in main_text(page) and page.query_selector('#recv-address') is None, '[mainnet] receive is still blocked until the backup is done')
            page.click('#tab-more')
            wait_screen(page, 'settings')
            check(page.inner_text('button.list-row:has-text("Network") .list-v') == 'Mainnet', '[mainnet] More shows "Network: Mainnet"')
            ctx.close()
            continue
        page.wait_for_function('() => /Updated/.test(document.querySelector(".refresh-status").textContent)', timeout=30000)
        check(True, f'[{method}] after "Install update" {VER} runs and opens the vault the {OLD_VER} app made, with its saved server')
        # 0.16.0: still on the test network, marked so; nothing received yet, so Home offers the switch to real Dogecoin.
        check(page.eval_on_selector('#net-badge', 'e => e.textContent') == 'Testnet' and page.is_visible('#net-badge'), f'[{method}] the {OLD_VER} testnet wallet is still on testnet (badge "Testnet")')
        page.wait_for_selector('#practice-card', timeout=20000)
        check('This wallet is on the practice network.' in page.inner_text('#practice-card') and page.is_visible('#practice-switch'), f'[{method}] Home shows "This wallet is on the practice network." with "Switch to mainnet"')
        if method == 'pin':
            check(page.query_selector('.backup-card') is None, '[pin] the restored wallet stays backed up: no backup card')
        else:
            check(page.is_visible('.backup-card') and page.query_selector('#tab-more .tab-dot') is not None, f'[passphrase] the {OLD_VER} wallet whose backup was not done still asks for it in {VER} (card and dot): the 0x02 vault reads the same')
        page.click('#tab-more')
        wait_screen(page, 'settings')
        want = 'PIN' if method == 'pin' else 'Password'
        check(page.inner_text('#row-lock .list-v') == want, f'[{method}] More shows "PIN and password: {want}"')
        check(page.inner_text('#row-hardware .list-v') == 'Off', f'[{method}] More shows "Hardware wallet (beta): Off": settings saved by {OLD_VER} still read as off')
        check(page.inner_text('button.list-row:has-text("Network") .list-v') == 'Testnet', f'[{method}] More shows "Network: Testnet"')
        check(page.query_selector('#row-paymany') is not None, f'[{method}] More lists "Pay many" after the upgrade')
        check(page.query_selector('#row-device') is not None, f'[{method}] More lists "This device" with its storage protection after the upgrade')
        check(page.inner_text('#row-language .list-v') == 'English' and page.evaluate('() => document.documentElement.lang') == 'en' and page.evaluate('() => document.documentElement.dir') == 'ltr', f'[{method}] More lists "Language: English"; no language stored, so English as before')
        stored = page.evaluate('''() => new Promise((res) => { const r = indexedDB.open('dogejs-wallet'); r.onsuccess = () => { try { const db = r.result; const names = [...db.objectStoreNames]; const tx = db.transaction(names, 'readonly'); const st = tx.objectStore(names[0]); const q = st.getAllKeys(); q.onsuccess = () => res(q.result.map(String)); q.onerror = () => res(['?']); } catch (e) { res(['?' + e]); } }; r.onerror = () => res(['?']); })''')
        check(not any('language' in k for k in stored), f'[{method}] no language preference was written by the upgrade ({stored})')
        page.click('#tab-home')
        wait_screen(page, 'home')
        go_more(page, 'About this wallet')
        page.wait_for_function(f'() => document.getElementById("main").textContent.includes("{new_info["buildHash"]}")', timeout=20000)
        check(f'Version {VER}' in main_text(page) and 'TEST BUILD' not in main_text(page), f'[{method}] About reports {VER} (production) and the new build hash')
        ctx.close()
    lpage.reload()
    lpage.wait_for_selector('#update:not([hidden])', timeout=30000)
    lpage.click('#update .btn.primary')
    lpage.wait_for_function(f'() => [...document.scripts].some(s => !s.src.includes("{old_js}") && s.src.includes("app-"))', timeout=30000)
    wait_screen(lpage, 'welcome')
    lpage.wait_for_function('() => document.documentElement.lang === "es"', timeout=10000)
    check(lpage.query_selector('#net-badge') is None or lpage.evaluate('document.getElementById("net-badge").hidden'), 'no network word on the first screen')
    check('billetera' in lpage.inner_text('main').lower(), f'[es] after "Install update" {VER} still opens in Spanish, the language chosen in {OLD_VER}')
    lctx.close()
    bad = [c for c in console if c.startswith('error') and 'status of 404' not in c]
    check(not bad, f'no console errors in the upgrade flow ({bad})')
    csp = [c for c in console if 'Content Security Policy' in c]
    check(not csp, f'no CSP violations in the upgrade flow ({csp})')
    stop('copy')
    stop('A')


if __name__ == '__main__':
    try:
        run()
        log(f'ALL {checks["n"]} CHECKS PASSED')
    finally:
        for n in list(procs):
            stop(n)
        open(f'{REPORTS}/wallet-e2e-transcript.txt', 'w').write('\n'.join(log_lines) + '\n')
