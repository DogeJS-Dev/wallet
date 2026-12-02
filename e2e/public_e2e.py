#!/usr/bin/env python3
"""0.10.0 end-to-end run of the free public service in the BUILT wallet (headless Chrome, strict server).

Servers (127.0.0.1; WALLET_PUBLIC_E2E_PORT moves them, default 8980):
  +1  e2e/fake-public-server.mjs: BlockCypher under /v1/doge/main and Blockchair under /dogecoin, with the
      response shapes captured from the real services (backends/test/fake-public.mjs); test only.
  +4  the TEST build (build.mjs --test-rules regtest-for-testnet --test-community <empty> --test-public <the fake>),
      written outside the site, on the CDN-like strict server.

Flow (0.16.0): a practice wallet (Advanced) switches to mainnet (typed MAINNET) -> the free service card is first, probed,
"Use this" connects it with one tap -> requests counted -> backup -> funded -> balance -> send (Blockchair copy of
the previous transaction, one broadcast, txid equal to the local one) -> tampered answers refused -> the two
services disagreeing blocks sending -> HTTP 429 and a used-up allowance pause it with the plain sentence, while
Receive still works -> Settings show the allowance and "Not available" for confirmation checks -> testnet keeps
"no free service" -> zero console errors and CSP violations.
Run from wallet:  python3 e2e/public_e2e.py
"""
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import run as R  # noqa: E402  (helpers only; run.py's flow runs only as a script)
from playwright.sync_api import sync_playwright  # noqa: E402

_P = int(os.environ.get('WALLET_PUBLIC_E2E_PORT', '8980'))
FAKE_PORT, TEST_PORT = _P + 1, _P + 4
FAKE = f'http://127.0.0.1:{FAKE_PORT}'
APP = f'http://127.0.0.1:{TEST_PORT}/wallet/app/'
ROOT = os.environ.get('WALLET_PUBLIC_TEST_ROOT', '/tmp/dogejs-wallet-public-test-build')
check, log, http, wait_screen, tap_pin, main_text, label_id = R.check, R.log, R.http, R.wait_screen, R.tap_pin, R.main_text, R.label_id
PIN = R.PIN
_page_ref = {}


def unlock(page):
    wait_screen(page, 'unlock', 30000)
    page.wait_for_selector('.pinpad:not(.off)', timeout=60000)
    tap_pin(page, PIN)
    page.wait_for_function('() => ["home", "endpoint"].includes(document.getElementById("main").dataset.screen)', timeout=60000)


def wait_text(page, pattern, timeout=20000, where='#main'):
    try:
        R.wait_text(page, pattern, timeout, where)
    except Exception:
        log('WAITED FOR ' + pattern + ' TEXT: ' + repr(main_text(page)[:600]))
        raise


def stats():
    return http('GET', f'{FAKE}/__fake/stats')


def bc():
    return stats()['counts']['blockcypher']


def main():
    os.makedirs(os.path.join(ROOT, 'wallet/app'), exist_ok=True)
    comm = os.path.join(ROOT, 'community-empty.json')
    pub = os.path.join(ROOT, 'public-test.json')
    json.dump({'testnet': [], 'mainnet': []}, open(comm, 'w'))
    json.dump({'blockcypher': f'{FAKE}/v1/doge/main', 'blockchair': f'{FAKE}/dogecoin'}, open(pub, 'w'))
    subprocess.run(['node', 'build.mjs', '--test-rules', 'regtest-for-testnet', '--test-community', comm, '--test-public', pub], cwd=R.PKG, check=True,
                   env={**os.environ, 'WALLET_OUT': os.path.join(ROOT, 'wallet/app')}, stdout=subprocess.DEVNULL)
    info = json.load(open(os.path.join(ROOT, 'wallet/app/build-info.json')))
    check('Free public service pointed at local fakes' in info.get('TEST_BUILD', ''), f'test build {info["version"]} points the free service at the local fake')
    prod = json.load(open(os.path.join(R.SITE, 'wallet/app/build-info.json')))
    prod_js = open(os.path.join(R.SITE, 'wallet/app', [f for f in prod['files'] if f.startswith('app-') and f.endswith('.js')][0])).read()
    check('https://api.blockcypher.com/v1/doge/main' in prod_js and 'https://api.blockchair.com/dogecoin' in prod_js and f'127.0.0.1:{FAKE_PORT}' not in prod_js and 'TEST_BUILD' not in prod,
          f'the production build {prod["version"]} carries the real BlockCypher and Blockchair URLs, not the fake')
    R.start('fakepub', ['node', os.path.join(HERE, 'fake-public-server.mjs'), str(FAKE_PORT)], R.PKG, FAKE_PORT)
    R.start('testsite', [sys.executable, R.STRICT, ROOT, str(TEST_PORT)], ROOT, TEST_PORT)
    console, errors = [], []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox'])
            ctx = browser.new_context(viewport={'width': R.W, 'height': R.H}, device_scale_factor=2, color_scheme='light')
            page = ctx.new_page()
            page.on('console', lambda m: console.append(f'{m.type}: {m.text}'))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(APP)
            wait_screen(page, 'welcome')
            page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
            check(stats()['counts'] == {'blockcypher': 0, 'blockchair': 0}, 'opening the wallet contacts neither service')

            # 0.16.0: the owner's path. A wallet made on the practice network (chosen under "Advanced"), then switched
            # to mainnet in More, Network: the typed confirmation stays. Mainnet has no server yet, so Home offers the
            # free service, used only after "Use this".
            R.practise_first(page)
            page.click('button:text-is("Create a new wallet")')
            R.choose_pin(page)
            wait_screen(page, 'home', 60000)
            page.click('#tab-more')
            wait_screen(page, 'settings')
            page.click('button.list-row:has-text("Network")')
            page.click('button:text-is("Switch to mainnet")')
            wait_screen(page, 'mainnet')
            page.fill(label_id(page, 'Type MAINNET', exact=False), 'mainnet please')
            page.click('button:text-is("Switch to mainnet")')
            wait_text(page, 'Type exactly')
            check(True, 'the mainnet switch still needs the exact typed word')
            page.fill(label_id(page, 'Type MAINNET', exact=False), 'MAINNET')
            with page.expect_navigation():
                page.click('button:text-is("Switch to mainnet")')
            wait_screen(page, 'unlock')
            R.pin_unlock(page)
            wait_screen(page, 'home', 60000)
            check(not [l for l in stats()['log'] if '/addrs/' in l] and not page.is_visible('#net-badge'), 'on mainnet now (no badge); no address was sent to the free service')

            # The free service card: first, probed (network + tip only), "Use this" is the main action.
            page.wait_for_selector('.free-service .cs-use', timeout=30000)
            card = page.inner_text('.free-service')
            check('Free public service (BlockCypher)' in card and 'Online' in card and 'The service sees the addresses you look up' in card, 'home (mainnet, no server): the free public service card, online, with the privacy line')
            check(re.search(r'\d+ of 100 free requests left this hour\.', card) is not None, f'the card shows the hourly allowance quietly ({re.search(r"[0-9]+ of 100[^.]*", card).group(0)})')
            check(page.eval_on_selector('.free-service .cs-use', 'b => b.textContent + "|" + b.classList.contains("primary")') == 'Use this|true', '"Use this" is the main button')
            st = stats()
            check(not [l for l in st['log'] if '/addrs/' in l], f'the probe sent no address ({st["counts"]})')
            check(R.screen_is(page, 'home') and page.is_visible('.backup-card'), 'nothing is selected before the tap; the backup card is still there')
            before = st['counts']['blockcypher']
            page.click('.free-service .cs-use')
            wait_text(page, r'0\.00', timeout=40000)
            after = bc()
            check(after - before <= 6, f'one tap connects and loads the fresh wallet: {after - before} BlockCypher requests after the probe ({after} in all), Blockchair {stats()["counts"]["blockchair"]}')
            R.shot(page, 'free-01-home-connected', dark=False)

            # Backup (mainnet shows the receive address only after it), then a payment arrives.
            page.click('button:text-is("Back up now")')
            wait_screen(page, 'backup')
            tap_pin(page, PIN)
            wait_screen(page, 'seed', 60000)
            words = page.eval_on_selector_all('.seed-words .w', 'els => els.map(e => e.textContent)')
            page.check('#wrote-it')
            page.click('button:text-is("Continue to the check")')
            wait_screen(page, 'quiz')
            labels = [(t, f) for t, f in page.eval_on_selector_all('label', 'ls => ls.map(l => [l.textContent, l.htmlFor])') if re.match(r'^Word #\d+$', t or '')]
            for text, fid in labels:
                page.fill(f'#{fid}', words[int(text[6:]) - 1])
            page.click('button:text-is("Check")')
            wait_text(page, 'Your wallet is backed up', timeout=60000)
            page.click('button:text-is("Done")')
            wait_screen(page, 'home')
            page.click('button.tile.receive')
            wait_screen(page, 'receive')
            addr = page.inner_text('#recv-address')
            check(addr.startswith('D'), f'mainnet receive address {addr[:6]}... made on this device')
            page.click('button.back')
            wait_screen(page, 'home')
            fund = http('POST', f'{FAKE}/__fake/fund', {'address': addr, 'koinu': str(25 * 10**8), 'confirmations': 6})
            n0 = bc()
            time.sleep(9)  # past the wallet's 8 s answer cache
            page.click('button:has-text("Refresh")')
            page.wait_for_function('() => /25\\.00/.test(document.querySelector(".balance .big").textContent)', timeout=40000)
            n1 = bc()
            check(n1 - n0 <= 8, f'a refresh after a payment: {n1 - n0} BlockCypher requests')
            check('Reported' in main_text(page), 'the confirmation shows "Reported" (not checked: the service sends no headers)')

            # Send: previous transaction from Blockchair, one broadcast, the txid is the local one.
            ext = R.mainnet_address()
            page.click('button.tile.send')
            wait_screen(page, 'send')
            page.fill(label_id(page, 'Recipient address'), ext)
            page.click('button:text-is("Next: amount")')
            wait_text(page, 'How much')
            page.fill(label_id(page, 'Amount (DOGE)'), '10')
            ch0, b0 = stats()['counts']['blockchair'], bc()
            page.click('button:text-is("Review payment")')
            page.wait_for_selector('.review', timeout=30000)
            log_now = stats()
            check(any(f'/raw/transaction/{fund["txid"]}' in l for l in log_now['log']) and log_now['counts']['blockcypher'] == b0, 'review: the previous transaction came from Blockchair; no BlockCypher request')
            check('Your server estimates' not in main_text(page), 'no fee hint from a default rate (the service gives none)')
            page.check('#ack')
            page.click('button:text-is("Confirm and send")')
            try:
                page.wait_for_selector('.pinpad:not(.off)', timeout=8000)
                tap_pin(page, PIN)
            except Exception:
                pass
            page.wait_for_selector('.done-card h2:text-is("Sent")', timeout=40000)
            txid = page.inner_text('.txid').strip()
            pushes = stats()['pushes']
            check(len(pushes) == 1 and pushes[0]['txid'] == txid, 'exactly one broadcast reached BlockCypher, its txid equals the one shown (computed on this device)')
            R.shot(page, 'free-02-sent', dark=False)

            # Tampering: a coin with another script is refused.
            page.click('#tab-home')
            wait_screen(page, 'home')
            http('POST', f'{FAKE}/__fake/tamper', {'utxoScript': '76a914' + '00' * 20 + '88ac'})
            # A new payment, so the unspent list is read again (an unchanged history reuses it).
            http('POST', f'{FAKE}/__fake/fund', {'address': addr, 'koinu': str(3 * 10**8), 'confirmations': 2})
            time.sleep(9)  # past the 8 s answer cache
            page.click('button:has-text("Refresh")')
            try:
                wait_text(page, 'does not check out|faulty or dishonest', timeout=40000)
            except Exception:
                log('TEXT: ' + repr(main_text(page)[:700]) + ' LOG: ' + ' | '.join(stats()['log'][-14:]))
                raise
            check(True, 'an unspent output with another script: "The server sent data that does not check out"')
            http('POST', f'{FAKE}/__fake/tamper', {'blockchairTipHash': 'ab' * 32})
            # The tip is cross-checked before first use (and every 2 minutes): reload to start again.
            page.reload()
            unlock(page)
            wait_text(page, 'Your servers disagree', timeout=60000)
            page.click('button.tile.send')
            wait_text(page, 'disagree', timeout=20000)
            check(True, 'the two services disagreeing on the tip: sending is blocked (servers disagree)')
            http('POST', f'{FAKE}/__fake/tamper', {})
            page.click('#tab-home')
            wait_screen(page, 'home')

            # HTTP 429: paused with the plain sentence; Receive still works.
            http('POST', f'{FAKE}/__fake/429', {'on': True})
            time.sleep(62)  # past the 60 s tip cache and the 30 s Blockchair cache from the disagreement
            page.click('button:has-text("Refresh")')
            wait_text(page, r"Paused to stay within the free service's limits\. Resumes at", timeout=40000)
            check(True, 'HTTP 429: "Paused to stay within the free service\'s limits. Resumes at ..."')
            n429 = bc()
            page.click('button:has-text("Refresh")')
            time.sleep(1.5)
            check(bc() == n429, 'while paused, a refresh sends nothing')
            page.click('button.tile.receive')
            wait_screen(page, 'receive')
            check(page.inner_text('#recv-address').startswith('D'), 'Receive still works while paused')
            R.shot(page, 'free-03-paused', dark=False)
            page.click('button.back')
            wait_screen(page, 'home')
            R.go_more(page, 'Servers')
            sv = main_text(page)
            check('Free public service (BlockCypher)' in sv and 'Paused to stay within' in sv, 'Settings, Servers: the service by name and the paused allowance line')
            R.shot(page, 'free-04-servers', dark=False)
            page.click('#tab-more')
            R.go_more(page, 'Confirmation checks')
            check('Not available with the free public service' in main_text(page), 'Confirmation checks: not available with this service, said plainly')
            http('POST', f'{FAKE}/__fake/429', {'on': False})

            # CSP after a reload: narrowed to the configured origins, the free service's included.
            page.reload()
            unlock(page)
            metas = page.eval_on_selector_all('meta[http-equiv="Content-Security-Policy"]', 'ms => ms.map(m => m.content)')
            check(any(m.startswith("connect-src 'self'") and f'http://127.0.0.1:{FAKE_PORT}' in m for m in metas), f'after a reload the second policy allows only the configured service origins ({metas[-1]})')
            ok = page.evaluate("async () => { try { await fetch('https://example.com/'); return 'allowed'; } catch (e) { return 'blocked'; } }")
            check(ok == 'blocked', 'any other origin is blocked by the narrowed connect-src')

            bad = [c for c in console if (c.startswith('error') or c.startswith('warning')) and 'status of 4' not in c and 'example.com' not in c]
            csp = [c for c in console if 'Content Security Policy' in c and 'example.com' not in c]
            check(not errors and not bad, f'no page errors and no console errors besides the deliberate 4xx answers ({errors[:2]} {bad[:3]})')
            check(not csp, f'zero CSP violations besides the deliberate example.com probe ({csp[:2]})')
            ctx.close()

            # 0.16.0: no first-run question: Create -> PIN -> a mainnet wallet with the free service connected by itself.
            ctx = browser.new_context(viewport={'width': R.W, 'height': R.H}, color_scheme='light')
            page = ctx.new_page()
            msgs = []
            page.on('console', lambda m: msgs.append(f'{m.type}: {m.text}'))
            page.goto(APP)
            wait_screen(page, 'welcome')
            page.wait_for_function('() => navigator.serviceWorker.controller !== null', timeout=20000)
            check(not page.is_visible('#net-badge'), 'a new device is on the real network: no badge on the first screen')
            before = bc()
            page.click('button:text-is("Create a new wallet")')
            wait_screen(page, 'pin')
            R.shot(page, 'free-00-pin', dark=False)
            check(not page.is_visible('#net-badge') and bc() == before, 'Create goes straight to the PIN on mainnet (no question, no typed word: no wallet existed yet); nothing sent yet')
            R.choose_pin(page)
            wait_screen(page, 'home', 60000)
            wait_text(page, r'0\.00', timeout=40000)
            check(page.query_selector('.free-service') is None and page.is_visible('.backup-card'), 'the free public service connected by itself after the PIN; the backup card is there')
            check(bc() - before <= 6, f'connecting cost {bc() - before} BlockCypher requests (fresh wallet, no full scan)')
            page.click('#tab-receive')
            wait_screen(page, 'receive')
            check('Back up first' in R.main_text(page) and page.query_selector('#recv-address') is None, 'mainnet rule unchanged: no address before the backup')
            bad = [m for m in msgs if m.startswith('error') or 'Content Security Policy' in m]
            check(not bad, f'new mainnet wallet: no console errors, no CSP violations ({bad[:2]})')
            ctx.close()

            # Testnet (0.16.0: chosen under "Advanced"): no free service, the screens say so calmly.
            ctx = browser.new_context(viewport={'width': R.W, 'height': R.H}, color_scheme='light')
            page = ctx.new_page()
            page.goto(APP)
            wait_screen(page, 'welcome')
            R.practise_first(page)
            page.click('button:text-is("Restore from recovery phrase")')
            R.practise_if_asked(page)
            wait_screen(page, 'restore')
            page.fill('textarea.phrase-input', R.gen_phrase())
            page.click('button:text-is("Continue")')
            R.choose_pin(page)
            wait_screen(page, 'home', 60000)
            check(page.query_selector('.free-service') is None and page.query_selector('#practice-card') is None, 'testnet home: no free card; practice chosen on purpose, so no "switch to real Dogecoin" card')
            if page.query_selector('#own-server'):
                page.click('#own-server')
            else:
                page.click('button:text-is("Connect a server")')
            wait_screen(page, 'endpoint')
            check(page.is_visible('#no-free'), 'Connect your server (testnet): the same plain line, with the manual field')
            ctx.close()
            browser.close()
    finally:
        R.stop('testsite')
        R.stop('fakepub')
    log(f'PUBLIC E2E PASSED: {R.checks["n"]} checks')
    open(os.environ.get('WALLET_PUBLIC_E2E_LOG', './reports/wallet-e2e-public-s1.log'), 'w').write('\n'.join(R.log_lines) + '\n')


if __name__ == '__main__':
    main()
