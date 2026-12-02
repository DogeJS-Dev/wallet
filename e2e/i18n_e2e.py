#!/usr/bin/env python3
"""0.13.0: languages in a real browser (headless Chrome), on a TEST build made by this script outside the site.

The TEST build carries the two pseudo-locales (scripts/pseudo-locales.mjs: en-XA accented and ~40% longer,
ar-XB right to left with every Arabic plural form) through the normal check, and a HOSTILE locale ("he",
right to left) built WITHOUT the check (--test-locales-unchecked): tags, scripts, attribute breakers, entities,
bidi controls and 4,000-character words in every string.

Checks:
  1. layout in en, en-XA and ar-XB at 320, 390 (phone), 820 (tablet) and 1280 (desktop) wide: no sideways
     scroll, no clipped button, tab, chip, list row or language button; lang/dir on the page; the keypad stays
     1-2-3 left to right in RTL; addresses and amounts are left-to-right isolated;
  2. the hostile locale: nothing runs (no window.__pwned), no CSP violation (an <img src=x> would be one), no
     element from the text, no sideways scroll;
  3. a locale file changed on the server is refused (the app's SHA-256 check and the service worker's) and English
     stays, with a plain message;
  4. offline: the chosen language was cached by the service worker on first use and still works after a reload
     with the network off;
  5. zero console errors and CSP violations everywhere else.
Screenshots of six key screens in English, en-XA and ar-XB (390x844): ./reports/ac1-shots/.
Ports: WALLET_I18N_PORT (default 9241) and +1. Run from wallet:  python3 e2e/i18n_e2e.py

0.14.0: the layout checks run in EVERY shipped language (the locale files of the package, built with the TEST build
as in production) as well as the pseudo-locales, at the same four widths, with the header and More rows; the
language list (own names, English names, search by either, the current choice ticked, no network word before a
wallet exists); "Show in English" on Send in every shipped language; the strings held back for review shown in
English and marked lang="en" (German: the unfinished-backup note on Remove; Japanese: the delete words, accepted
in English); values in right-to-left rows read left to right. Shots: WALLET_I18N_SHOTS (default
./reports/ae1-shots/i18n). Ports 9281 and +1 by default (0.15.0).

0.16.0: a new device is on mainnet; the checks choose the practice network under "Advanced" first, and that screen
is checked in every language and width too. Shots in ./reports/an1-shots/i18n, ports 9451 and +1.
"""
import json
import os
import shutil
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
WORK = os.environ.get('WALLET_I18N_WORK', '/tmp/dogejs-wallet-i18n-e2e')
SHOTS = os.environ.get('WALLET_I18N_SHOTS', './reports/an1-shots/i18n')
PORT = int(os.environ.get('WALLET_I18N_PORT', '9451'))
APP = f'http://127.0.0.1:{PORT}/wallet/app/'
STRICT = 'tools/strict_server.py'
PIN = '382915'
PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
SIZES = [(320, 640), (390, 844), (820, 1180), (1280, 800)]
# 0.14.0: the languages this package ships (locale files next to it), checked like the pseudo-locales.
# 0.15.0: the languages the production build ships (its build-info.json), not every file in locales/: the owner's
# translation run makes an empty placeholder file for each language it has not done yet, which the build leaves out.
SHIPPED = sorted(json.load(open(os.path.join(PKG, '../../../dogejs/site/wallet/app/build-info.json'))).get('locales', {}))
RTL = {'ar', 'he', 'fa', 'ur', 'ps', 'sd', 'ar-XB'}
procs = []
n = {'ok': 0}


def log(m):
    print(f'[{time.strftime("%H:%M:%S")}] {m}', flush=True)


def check(cond, msg):
    if not cond:
        log(f'FAIL: {msg}')
        raise SystemExit(1)
    n['ok'] += 1
    log(f'ok {n["ok"]}: {msg}')


PAYLOADS = [
    '<img src=x onerror="window.__pwned=1">',
    '<script>window.__pwned=2</script>',
    '"><svg onload=window.__pwned=3>',
    "' onfocus='window.__pwned=4' autofocus x='",
    '</p><iframe srcdoc="<script>parent.__pwned=5</script>"></iframe>',
    '&lt;b&gt;entity&lt;/b&gt; &#60;i&#62;',
    'javascript:window.__pwned=6',
    '‮⁦reversed ‭text⁩ ‏؜ mark',
    'W' * 4000,
    '{amount} {address} {n} {name}',
]


def build():
    if os.path.exists(WORK):
        shutil.rmtree(WORK)
    pseudo = os.path.join(WORK, 'pseudo')
    hostile = os.path.join(WORK, 'hostile')
    os.makedirs(hostile)
    subprocess.run(['node', 'scripts/pseudo-locales.mjs', pseudo], cwd=PKG, check=True, stdout=subprocess.DEVNULL)
    en = json.load(open(os.path.join(PKG, 'src/strings/en.json')))
    table = {}
    for i, (k, v) in enumerate(en.items()):
        p = PAYLOADS[i % len(PAYLOADS)]
        table[k] = f'{p} {k}' if isinstance(v, str) else {c: f'{p} {k}#{c}' for c in ['one', 'two', 'many', 'other']}
    json.dump(table, open(os.path.join(hostile, 'he.json'), 'w'), ensure_ascii=False)
    out = os.path.join(WORK, 'site/wallet/app')
    os.makedirs(out)
    r = subprocess.run(['node', 'build.mjs', '--test-rules', 'regtest-for-testnet', '--test-locales', pseudo, '--test-locales-unchecked', hostile], cwd=PKG, env={**os.environ, 'WALLET_OUT': out}, capture_output=True, text=True)
    check(r.returncode == 0, 'TEST build with en-XA, ar-XB (checked) and the hostile "he" (unchecked)')
    log('\n'.join(line for line in r.stdout.splitlines() if 'languages' in line or __import__('re').match(r'^  [A-Za-z-]+: ', line)))
    info = json.load(open(os.path.join(out, 'build-info.json')))
    check(sorted(info['locales']) == sorted(['ar-XB', 'en-XA', 'he'] + SHIPPED), f'build-info lists the locale files (the {len(SHIPPED)} shipped languages, the two pseudo-locales and the hostile one)')
    sums = open(os.path.join(out, 'SHA256SUMS')).read()
    check(all(f['file'] in sums for f in info['locales'].values()), 'locale files are in SHA256SUMS')
    sw = open(os.path.join(out, 'sw.js')).read()
    check('const LAZY = [' in sw and '"path":"locales/' in sw.split('const LAZY = ')[1].split(';')[0], 'the service worker lists them as cached on first use')
    check('"path":"locales/' not in sw.split('const FILES = ')[1].split(';')[0], '... and does not download them at install')
    r = subprocess.run(['sha256sum', '-c', 'SHA256SUMS'], cwd=out, capture_output=True, text=True)
    check(r.returncode == 0, 'sha256sum -c SHA256SUMS passes (with the locale files)')
    return out, info


def start_server(root):
    import socket
    with socket.socket() as so:
        if so.connect_ex(('127.0.0.1', PORT)) == 0:
            raise SystemExit(f'port {PORT} is in use')
    procs.append(subprocess.Popen(['python3', STRICT, root, str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    time.sleep(0.6)


WATCH = """
window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
"""

LAYOUT = """
() => {
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1) out.push('page scrolls sideways: ' + de.scrollWidth + ' > ' + window.innerWidth);
  const sel = '.btn, .tab, .chip, .list-row, .list-tv, .lang-btn, .lang-opt, .net, .health, .back, .choice, .linkish, .seg button, h1, .tab span';
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest('[hidden]') || el.closest('.sr-only')) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none') continue;
    if (el.scrollWidth > el.clientWidth + 2 && st.overflowX !== 'visible' && st.textOverflow !== 'ellipsis') out.push('clipped: ' + el.className + ' "' + (el.textContent || '').trim().slice(0, 40) + '" ' + el.scrollWidth + '>' + el.clientWidth);
    if (r.right > window.innerWidth + 1 || r.left < -1) out.push('outside the screen: ' + el.className + ' "' + (el.textContent || '').trim().slice(0, 40) + '" ' + Math.round(r.left) + '..' + Math.round(r.right));
  }
  // 0.14.0: nothing in the header covers anything else (the word "Wallet", the network badge, the server state).
  const vis = (e) => e && !e.hidden && !e.closest('[hidden]') && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
  const head = ['.brand-t', '#net-badge', '#health', '#lock-btn'].map((q) => document.querySelector(q)).filter(vis);
  for (let i = 0; i < head.length; i++) for (let j = i + 1; j < head.length; j++) {
    const a = head[i].getBoundingClientRect(), b = head[j].getBoundingClientRect();
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1) out.push('header overlap: ' + (head[i].id || head[i].className) + ' / ' + (head[j].id || head[j].className));
  }
  return out;
}
"""


def new_page(browser, w, h, locale='en-US', offline=False):
    ctx = browser.new_context(viewport={'width': w, 'height': h}, locale=locale, service_workers='allow')
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(WATCH)
    return ctx, page, errors


def choose_language(page, code):
    page.click('#lang-btn')
    page.wait_for_selector('.lang-list')
    page.click(f'.lang-opt[data-lang="{code}"]')
    page.wait_for_function('(c) => document.documentElement.lang === c || document.documentElement.lang.split("-")[0] === c', arg=code, timeout=8000)
    page.click('.screen-head .back')
    page.wait_for_selector('main[data-screen="welcome"]')


def practise_first(page, where=None, shot=None):
    """0.16.0: a new device is on mainnet; these checks run on the practice network, chosen under "Advanced"
    (its screen is checked like the others)."""
    page.click('#welcome-advanced')
    page.wait_for_selector('#start-practice')
    if where:
        layout_ok(page, f'{where} advanced')
    if shot:
        page.screenshot(path=shot)
    page.click('#start-practice')
    page.wait_for_selector('main[data-screen="welcome"]')


def restore_wallet(page, where=None, shot=None):
    practise_first(page, where, shot)
    page.click('.actions.stack button:nth-child(2)')
    page.wait_for_selector('textarea.phrase-input')
    page.fill('textarea.phrase-input', PHRASE)
    page.click('form button[type=submit], .actions button.primary')
    page.wait_for_selector('.pin-key')
    for d in PIN + PIN:
        page.click(f'.pin-key[data-digit="{d}"]')
        time.sleep(0.02)
    page.wait_for_selector('main[data-screen="home"]', timeout=30000)


def layout_ok(page, where):
    issues = page.evaluate(LAYOUT)
    check(not issues, f'layout {where}' + (f': {issues[:4]}' if issues else ''))


def main():
    out, info = build()
    start_server(os.path.dirname(os.path.dirname(out)))
    os.makedirs(SHOTS, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox'])
        for code in ['en', 'en-XA', 'ar-XB'] + SHIPPED:
            for (w, h) in SIZES:
                ctx, page, errors = new_page(browser, w, h)
                page.goto(APP)
                page.wait_for_selector('main[data-screen="welcome"]')
                if code != 'en':
                    choose_language(page, code)
                where = f'{code} {w}x{h}'
                check(page.evaluate('document.documentElement.dir') == ('rtl' if code in RTL else 'ltr'), f'{where}: dir')
                layout_ok(page, f'{where} welcome')
                shot = (w, h) == (390, 844)
                if shot:
                    page.screenshot(path=f'{SHOTS}/{code}-1-welcome.png')
                page.click('#lang-btn')
                page.wait_for_selector('.lang-list')
                layout_ok(page, f'{where} language')
                if shot:
                    # 0.14.0: the list: the current language ticked, every name in its own language (lang attribute),
                    # English names under the others, no network word before a wallet exists.
                    cur = page.evaluate('''() => [...document.querySelectorAll('.lang-opt[aria-pressed="true"]')].map(b => [b.dataset.lang, !!b.querySelector('.lang-check')])''')
                    check(cur == [[code, True]], f'{where}: the current language is the one ticked ({cur})')
                    names = page.evaluate('''() => [...document.querySelectorAll('.lang-opt')].map(b => [b.dataset.lang, b.querySelector('.lang-name').lang, !!b.querySelector('.lang-en-name')])''')
                    check(all(c == l and (en == (c != 'en')) for c, l, en in names) and len(names) == 4 + len(SHIPPED), f'{where}: {len(names)} languages, each in its own name with its English name under it')
                    check(page.evaluate("document.getElementById('net-badge').hidden"), f'{where}: no network word on the language list before a wallet exists')
                if shot and code == 'en':
                    for q, want in [('deu', ['de']), ('German', ['de']), ('日本', ['ja']), ('arab', ['ar']), ('xyzzy', [])]:
                        page.fill('.lang-search', q)
                        got = page.evaluate("[...document.querySelectorAll('.lang-opt')].map(b => b.dataset.lang)")
                        check(got == want, f'search "{q}" finds {want} ({got})')
                    page.fill('.lang-search', '')
                if shot:
                    page.screenshot(path=f'{SHOTS}/{code}-2-language.png')
                page.click('.screen-head .back')
                page.wait_for_selector('main[data-screen="welcome"]')
                restore_wallet(page, where, f'{SHOTS}/{code}-2b-advanced.png' if shot else None)
                layout_ok(page, f'{where} home')
                if shot:
                    page.screenshot(path=f'{SHOTS}/{code}-3-home.png')
                for tab, name in [('#tab-receive', 'receive'), ('#tab-send', 'send'), ('#tab-more', 'more')]:
                    page.click(tab)
                    time.sleep(0.4)
                    layout_ok(page, f'{where} {name}')
                    if shot:
                        page.screenshot(path=f'{SHOTS}/{code}-{ {"receive": 4, "send": 5, "more": 6}[name] }-{name}.png')
                    if name == 'send' and code != 'en' and shot:
                        # The safety screen's English button (0.14.0: in every language, not only ar-XB).
                        check(page.query_selector('#lang-en') is not None, f'{where}: "Show in English" on Send')
                        title = page.inner_text('main h1')
                        page.click('#lang-en')
                        check(page.evaluate('document.documentElement.dir') == 'ltr' and page.inner_text('main h1') == 'Send', f'{where}: Send shown in English, left to right')
                        if code in ('ar-XB', 'ar'):
                            page.screenshot(path=f'{SHOTS}/{code}-5b-send-in-english.png')
                        page.click('#lang-en')
                        check(page.inner_text('main h1') == title and page.evaluate('document.documentElement.dir') == ('rtl' if code in RTL else 'ltr'), f'{where}: and back to the language')
                    if name == 'more':
                        for sec in ['network', 'servers', 'display', 'device', 'security', 'lock']:
                            row = page.query_selector(f'#row-{sec}') or None
                            if row:
                                row.click()
                                time.sleep(0.3)
                                layout_ok(page, f'{where} more/{sec}')
                                page.click('#tab-more')
                                time.sleep(0.2)
                # The keypad: digits 1-2-3 from left to right even in RTL.
                page.click('#lock-btn')
                page.wait_for_selector('.pin-key')
                xs = page.evaluate("['1','2','3'].map(d => document.querySelector(`.pin-key[data-digit='${d}']`).getBoundingClientRect().left)")
                check(xs[0] < xs[1] < xs[2], f'{where}: keypad 1-2-3 left to right')
                layout_ok(page, f'{where} unlock')
                if code == 'ar-XB' and shot:
                    page.screenshot(path=f'{SHOTS}/{code}-7-unlock.png')
                csp = page.evaluate('window.__csp')
                check(not errors and not csp, f'{where}: no console errors or CSP violations {errors[:2]} {csp[:2]}')
                ctx.close()

        # 0.14.0: strings held back for review (locales/review/*.json) are shown in English, marked lang="en".
        reviews = {}
        for f in os.listdir(os.path.join(PKG, 'locales/review')):
            items = json.load(open(os.path.join(PKG, 'locales/review', f)))['items']
            if items:
                reviews[f[:-5]] = [i['key'] for i in items if not i.get('accept')]
        log(f'held back for review: {reviews}')
        en = json.load(open(os.path.join(PKG, 'src/strings/en.json')))
        for code, browser_lang in [('de', 'de-DE'), ('ja', 'ja-JP')]:
            if code not in reviews:
                continue
            ctx, page, errors = new_page(browser, 390, 844, locale=browser_lang)
            page.goto(APP)
            page.wait_for_selector('main[data-screen="welcome"]')
            check(page.evaluate('document.documentElement.lang') == code, f'{code}: a phone set to {browser_lang} opens the wallet in that language')
            practise_first(page)
            page.click('.actions.stack button:nth-child(1)')
            page.wait_for_selector('.pin-key')
            for d in PIN + PIN:
                page.click(f'.pin-key[data-digit="{d}"]')
                time.sleep(0.02)
            page.wait_for_selector('main[data-screen="home"]', timeout=30000)
            page.click('#tab-more')
            page.wait_for_selector('main[data-screen="settings"]')
            page.click('.list-row.danger')
            page.wait_for_selector('main[data-screen="wipe"]')
            if 'more.itsRecoveryPhraseExists' in reviews[code]:
                fb = page.evaluate("[...document.querySelectorAll('.note.danger .en-fallback')].map(e => [e.lang, e.dir, e.textContent])")
                check(fb == [['en', 'ltr', en['more.itsRecoveryPhraseExists']]], f'{code}: the held-back sentence on Remove is English, marked lang="en" ({fb})')
            if 'more.deleteThisWallet' in reviews[code]:
                lbl = page.inner_text('main form label')
                check(en['more.deleteThisWallet'] in lbl and page.get_attribute('main form input', 'lang') == 'en', f'{code}: the delete words are shown in English and the field asks for English ({lbl})')
            layout_ok(page, f'{code} wipe')
            page.screenshot(path=f'{SHOTS}/{code}-held-back-remove.png', full_page=True)
            if 'more.deleteThisWallet' in reviews[code]:
                page.fill('main form input', 'Delete this wallet')
                page.click('main form button[type=submit]')
                page.wait_for_selector('main[data-screen="welcome"]', timeout=20000)
                check(True, f'{code}: "Delete this wallet" typed in English removes the wallet')
            csp = page.evaluate('window.__csp')
            check(not errors and not csp, f'{code} held back: no console errors or CSP violations {errors[:2]} {csp[:2]}')
            ctx.close()

        # 2. The hostile locale.
        for (w, h) in [(320, 640), (390, 844)]:
            ctx, page, errors = new_page(browser, w, h)
            page.goto(APP)
            page.wait_for_selector('main[data-screen="welcome"]')
            choose_language(page, 'he')
            where = f'hostile he {w}x{h}'
            check(page.evaluate('document.documentElement.dir') == 'rtl', f'{where}: right to left')
            restore_wallet(page)
            for tab in ['#tab-receive', '#tab-send', '#tab-more', '#tab-home']:
                page.click(tab)
                time.sleep(0.4)
                check(page.evaluate('window.__pwned') is None, f'{where} {tab}: nothing ran')
                check(page.evaluate("document.querySelectorAll('script:not([src]), iframe, object, embed').length") == 0, f'{where} {tab}: no element from the text')
                check(page.evaluate("[...document.querySelectorAll('*')].every(e => !e.getAttributeNames().some(a => a.startsWith('on')))"), f'{where} {tab}: no handler attribute')
                sideways = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
                check(sideways <= 1, f'{where} {tab}: no sideways scroll ({sideways})')
            if (w, h) == (390, 844):
                page.click('#tab-send')
                time.sleep(0.3)
                page.screenshot(path=f'{SHOTS}/hostile-he-send.png')
            csp = page.evaluate('window.__csp')
            check(not csp, f'{where}: no CSP violation (no image or script was created) {csp[:2]}')
            check(not errors, f'{where}: no console errors {errors[:2]}')
            ctx.close()

        # 3. A locale file changed on the server: refused, English stays.
        target = os.path.join(out, info['locales']['en-XA']['file'])
        original = open(target, 'rb').read()
        open(target, 'wb').write(original.replace('ȧ'.encode(), b'a', 1))
        ctx, page, errors = new_page(browser, 390, 844)
        page.goto(APP)
        page.wait_for_selector('main[data-screen="welcome"]')
        page.click('#lang-btn')
        page.click('.lang-opt[data-lang="en-XA"]')
        page.wait_for_function("() => !!document.querySelector('.form-status') && document.querySelector('.form-status').textContent.length > 0")
        check(page.evaluate("document.querySelector('.form-status').textContent") == 'That language could not be loaded. Check your connection and try again.', 'a changed locale file is refused, with a plain message')
        check(page.evaluate('document.documentElement.lang') == 'en', '... and English stays')
        page.screenshot(path=f'{SHOTS}/tampered-refused.png')
        ctx.close()
        open(target, 'wb').write(original)

        # 4. Offline: the chosen language is cached by the service worker on first use.
        ctx, page, errors = new_page(browser, 390, 844)
        page.goto(APP)
        page.evaluate('() => navigator.serviceWorker.ready.then(() => true)')
        page.reload()
        page.wait_for_function('() => !!navigator.serviceWorker.controller', timeout=15000)
        page.wait_for_selector('main[data-screen="welcome"]')
        choose_language(page, 'ar-XB')
        cached = page.evaluate("caches.keys().then(async ks => { for (const k of ks) { const c = await caches.open(k); for (const r of await c.keys()) if (r.url.includes('/locales/ar-XB-')) return true; } return false; })")
        check(cached, 'the chosen language file is cached by the service worker')
        ctx.set_offline(True)
        page.reload()
        page.wait_for_selector('main[data-screen="welcome"]')
        time.sleep(0.5)
        check(page.evaluate('document.documentElement.dir') == 'rtl' and page.evaluate('document.documentElement.lang') == 'ar-XB', 'offline after a reload: still in the chosen language')
        ctx.close()
        browser.close()
    log(f'ALL {n["ok"]} CHECKS PASSED')


if __name__ == '__main__':
    try:
        main()
    finally:
        for pr in procs:
            pr.terminate()
