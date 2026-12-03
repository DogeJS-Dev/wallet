/** More / Settings (a grouped list with detail pages), mainnet switch, watch-only export, remove, and About. */

import { isPublicUrl, pausedText, poolServiceLines, poolSummary, practiceFreeFor, publicServiceName } from '../../lib/public-service.js';
import type { BudgetStatus } from '@dogejs/backends';
import { AUTO_LOCK_CHOICES, MAINNET_CONFIRM_PHRASE, enableMainnet, useTestnet } from '../../lib/settings.js';
import { KDF_ITERATIONS, PIN_KDF_ITERATIONS } from '../../lib/vault.js';
import { GAP_LIMIT } from '../../lib/scan.js';
import type { EndpointHealth } from '../../lib/wallet.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, field, h, icon, listGroup, listRow, saveFile, setFieldError, toast } from '../dom.js';
import { timeText } from './main.js';
import { RULES_LABEL, TEST_RULES, rulesFor } from '../../lib/verify/policy.js';
import { qrSvg } from './receive.js';
import { FIAT_CURRENCIES, RATE_ORIGIN, RATE_SOURCE, readFiat } from '../../lib/display.js';
import { deviceFactsRows } from './storage.js';
import { protection } from '../../lib/durability.js';
import { chosenLocale, isEnglishFallback, languageInfo, fmtNum, lazy, t, tEn } from '../../lib/i18n.js';

/** The words typed to delete the wallet: in the chosen language; the English words are always accepted too. */
export const wipePhrase = (): string => t('more.deleteThisWallet');
const normPhrase = (x: string): string => x.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
export const isWipePhrase = (typed: string): boolean => [wipePhrase(), tEn('more.deleteThisWallet')].some((w) => normPhrase(typed) === normPhrase(w));

function healthChip(e: EndpointHealth): HTMLElement {
  switch (e.state) {
    case 'ok':
      return chip(e.lastOk ? t('more.okChecked', { time: timeText(e.lastOk) }) : 'OK', 'ok');
    case 'error':
      return chip(t('more.failing', { v: e.lastOk ? t('more.lastOk', { time: timeText(e.lastOk) }) : '' }), 'wait');
    case 'wrong-network':
      return chip(t('more.wrongNetwork', { v: e.network ? `: ${e.network}` : '' }), 'bad');
    default:
      return chip(t('more.notCheckedYet'), 'info');
  }
}

function section(id: string, title: string, ...children: (Node | null)[]): HTMLElement {
  return h('section', { class: 'card settings-sec', id: `sec-${id}`, 'aria-labelledby': `sec-${id}-h` }, h('h2', { id: `sec-${id}-h` }, title), ...children);
}

type SectionId = 'network' | 'servers' | 'verify' | 'lock' | 'security' | 'display' | 'device';
const SECTION_TITLES: Record<SectionId, string> = lazy(() => ({ network: t('ledger.network2'), servers: t('home.servers'), verify: t('more.confirmationChecks'), lock: t('more.pinAndPassword'), security: t('more.autoLock'), display: t('more.display'), device: t('more.thisDevice') }));

export function settingsView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const s = w.settings;
  const sectionId = typeof ctx.params.section === 'string' && ctx.params.section in SECTION_TITLES ? (ctx.params.section as SectionId) : undefined;
  if (sectionId) return settingsSection(ctx, sectionId);
  const n = s.endpoints[s.network].length;
  const open = (section: SectionId) => () => ctx.go('settings', { section });
  append(
    ctx.main,
    screenHeader(t('app.more')),
    // 0.7.0: first, with a dot, until the backup is done.
    w.canSign && w.backupPending
      ? listGroup(null, listRow(t('home.backUpYourWallet'), () => ctx.go('backup'), { icon: 'shield', value: h('span', { class: 'row-dot', 'aria-label': t('more.notDoneYet') }), id: 'row-backup' }))
      : null,
    listGroup(
      t('more.tools'),
      // 0.9.0: batch payouts (one transaction). Shown on a Ledger too: the screen says why it is not available there.
      w.watchOnly && !w.hardware ? null : listRow(t('paymany.payMany'), () => ctx.go('paymany'), { icon: 'people', id: 'row-paymany' }),
      w.canSign ? listRow(t('more.signAMessage'), () => ctx.go('sign'), { icon: 'sign' }) : null,
      listRow(t('more.transactionFile'), () => ctx.go('txfile'), { icon: 'file' }),
      w.hardware && w.accountPath !== `m/44'/${w.network.bip44CoinType}'/0'` ? null : listRow(t('more.watchOnlyExport'), () => ctx.go('xpub'), { icon: 'eye' }),
    ),
    listGroup(
      t('more.settings'),
      listRow(t('ledger.network2'), open('network'), { icon: 'globe', value: s.network === 'mainnet' ? t('app.mainnet') : t('app.testnet') }),
      listRow(t('home.servers'), open('servers'), { icon: 'server', value: n === 0 ? t('more.none') : t('more.servers', { n }), id: 'row-servers' }),
      listRow(t('more.confirmationChecks'), open('verify'), { icon: 'badge', value: w.freeService ? t('more.notAvailable') : w.verificationAvailable && s.verifyConfirmations ? t('more.on') : t('more.off') }),
      w.canSign ? listRow(t('more.pinAndPassword'), open('lock'), { icon: 'key', value: w.lockMethod === 'pin' ? t('more.pin') : t('home.password'), id: 'row-lock' }) : null,
      w.canSign ? listRow(t('more.autoLock'), open('security'), { icon: 'lock', value: t('more.min', { autoLockMinutes: s.autoLockMinutes }) }) : null,
      // 0.13.0: Language, shown in its own name.
      listRow(t('lang.title'), () => ctx.go('language', { from: 'settings' }), { icon: 'globe', value: h('span', { lang: chosenLocale(), dir: languageInfo(chosenLocale())?.rtl ? 'rtl' : 'ltr' }, languageInfo(chosenLocale())?.name ?? 'English'), id: 'row-language' }), // i18n-ignore (a language's own name)
      listRow(t('more.display'), open('display'), { icon: 'eye', value: ctx.app.fiat ?? (ctx.app.hideBalance ? t('more.hidden') : ''), id: 'row-display' }),
      listRow(t('more.thisDevice'), open('device'), { icon: 'phone', value: protection(ctx.app.device()) === 'protected' ? t('more.protected') : protection(ctx.app.device()) === 'not-protected' ? t('more.notProtected') : '', id: 'row-device' }),
      listRow(t('ledger.hardwareWalletBeta'), () => ctx.go('hardware'), { icon: 'usb', value: s.hardwareWallet ? t('more.on') : t('more.off'), id: 'row-hardware' }),
    ),
    listGroup(null, listRow(t('home.aboutThisWallet'), () => ctx.go('about'), { icon: 'info' })),
    listGroup(null, listRow(w.hardware ? t('ledger.removeTheLedgerAccount') : w.watchOnly ? t('more.removeWatchOnlyWallet') : t('more.removeThisWallet'), () => ctx.go('wipe'), { icon: 'trash', danger: true })),
  );
}

function settingsSection(ctx: ViewCtx, id: SectionId): void {
  const w = ctx.wallet;
  const s = w.settings;
  const back = { label: t('app.more'), onClick: () => ctx.go('settings') };
  const body: (Node | null)[] = [];
  if (id === 'network') {
    // 0.16.0: the real network is the normal case; the practice network (testnet) is an option under it.
    // To mainnet: the typed MAINNET confirmation (an existing wallet). To testnet: one tap, as before.
    const toPractice = async () => {
      await w.saveSettings(useTestnet(w.settings));
      await ctx.app.practiceCardDone();
      ctx.env.reload();
    };
    body.push(
      h('p', {}, s.network === 'mainnet' ? t('more.thisWalletUsesThe2') : t('more.thisWalletUsesThe')),
      h('p', { class: 'small muted' }, t('more.eachNetworkHasIts')),
      s.network === 'testnet'
        ? h('div', { class: 'actions' }, button(t('start.switchToMainnet'), () => ctx.go('mainnet'), 'btn primary'))
        : h(
            'div',
            { class: 'practice-opt' },
            h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'use-practice', onclick: () => void toPractice() }, icon('flask'), h('span', {}, t('start.practiceNetwork')))),
            h('p', { class: 'small muted' }, t('start.freeTestCoinsWith')),
          ),
    );
  } else if (id === 'servers') {
    const n = s.endpoints[s.network].length;
    const serverList = h('ul', { class: 'server-list' });
    // 0.17.0: the free services: one status line (which answer, whether sending works) and one quiet line each.
    const poolLine = h('p', { class: 'small', id: 'free-pool-line' });
    const poolList = h('ul', { class: 'small muted free-pool-list' });
    const drawServers = () => {
      clear(serverList);
      const eps: EndpointHealth[] = w.snapshot.endpoints.length ? w.snapshot.endpoints : s.endpoints[s.network].map((url, i) => ({ url, label: t('more.server', { v: i + 1 }), state: 'unknown' as const }));
      for (const e of eps) {
        const free = isPublicUrl(e.url);
        serverList.append(h('li', {}, h('span', { class: `srv-dot ${e.state}`, 'aria-hidden': 'true' }), h('div', { class: 'srv-main' }, free ? h('span', { class: 'srv-name' }, publicServiceName()) : null, free ? null : h('span', { class: 'mono small srv-url' }, e.url), healthChip(e), e.lastError ? h('p', { class: 'small muted' }, e.lastError) : null)));
      }
      const pool = w.publicStatus();
      poolLine.textContent = pool ? poolSummary(pool) : '';
      clear(poolList);
      if (pool) for (const line of poolServiceLines(pool)) poolList.append(h('li', {}, line));
      // 0.10.0: BlockCypher's hourly allowance, quietly, when it runs low (0.17.0: only while it is not paused or failing).
      const b = w.publicBudget();
      const bc = pool?.services.find((x) => x.id === 'blockcypher');
      budgetLine.textContent = b && (!bc || bc.state === 'ok' || bc.state === 'unused') ? budgetText(b) : '';
    };
    const budgetLine = h('p', { class: 'small muted', id: 'free-budget-line' });
    drawServers();
    ctx.onLeave(w.subscribe(drawServers));
    const freeToggle = s.network === 'mainnet' || practiceFreeFor(s.network)
      ? s.freeServices
        ? w.freeService || n === 0
          ? button(t('free.useYourOwnServerOnly'), async () => {
              await w.setFreeServices(false);
              ctx.go('endpoint');
            }, 'btn small ghost')
          : null
        : button(t('free.useTheFreeServices'), async () => {
            await w.setFreeServices(true);
            if (await ctx.app.connectFreeServices()) ctx.go('home');
            else ctx.go('settings', { section: 'servers' });
          }, 'btn small ghost')
      : null;
    body.push(
      n ? serverList : h('p', {}, t('more.noServerYetThe')),
      w.freeService ? poolLine : null,
      w.freeService ? poolList : null,
      n > 1 ? h('p', { class: 'small muted' }, s.quorum[s.network] >= 2 ? t('more.ofMustAgreeOn', { v: s.quorum[s.network], num: n }) : t('more.agreementIsOffThe')) : null,
      h('p', { class: 'small muted' }, t('more.eachServerIsChecked')),
      w.freeService && s.network === 'testnet' ? h('p', { class: 'small muted' }, t('free.practiceSendingNeedsA')) : null,
      w.freeService ? h('p', { class: 'small muted' }, t('more.theServiceSeesThe')) : null,
      !s.freeServices && (s.network === 'mainnet' || practiceFreeFor(s.network)) ? h('p', { class: 'small muted', id: 'free-off' }, t('free.freeServicesAreOff')) : null,
      budgetLine,
      h('div', { class: 'actions' }, button(n ? t('home.changeServers') : t('paymany.addAServer'), () => ctx.go('endpoint'), 'btn'), freeToggle),
    );
  } else if (id === 'verify') {
    const verifyBox = h('input', { type: 'checkbox', id: 'verify-on' }) as HTMLInputElement;
    verifyBox.checked = s.verifyConfirmations;
    body.push(
      h('p', {}, t('more.whenYourServerReports')),
      w.freeService
        ? h('p', { class: 'small', id: 'verify-free' }, t('more.notAvailableWithThe'))
        : w.verificationAvailable
          ? h('div', { class: 'check' }, verifyBox, h('label', { for: 'verify-on' }, t('more.checkConfirmationsOnThis')))
          : h('p', { class: 'small' }, t('more.thisBrowserCannotRun')),
      h('p', { class: 'small muted' }, t('more.rulesAFewBlock', { v: RULES_LABEL[rulesFor(s.network)] })),
      h(
        'div',
        { class: 'actions' },
        w.verificationAvailable && !w.freeService
          ? button(t('more.save'), async () => {
              await w.saveSettings({ ...w.settings, verifyConfirmations: verifyBox.checked });
              toast(verifyBox.checked ? t('more.confirmationChecksAreOn') : t('more.confirmationChecksAreOff'));
              if (verifyBox.checked && w.unlocked) void w.refresh();
            }, 'btn primary')
          : null,
        h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('verify') }, t('more.howItWorks')),
      ),
    );
  } else if (id === 'lock') {
    const pin = w.lockMethod === 'pin';
    body.push(
      h('p', {}, pin ? t('more.theWalletOpensWith2') : t('more.theWalletOpensWith')),
      h(
        'div',
        { class: 'actions' },
        pin ? button(t('lock.changePin'), () => ctx.go('lock', { action: 'change-pin' }), 'btn') : button(t('lock.switchToAPin'), () => ctx.go('lock', { action: 'to-pin' }), 'btn'),
        pin ? button(t('lock.switchToAPassword'), () => ctx.go('lock', { action: 'to-password' }), 'btn') : button(t('lock.changePassword'), () => ctx.go('lock', { action: 'change-password' }), 'btn'),
      ),
      h('p', { class: 'small muted' }, pin
        ? t('more.aPinKeepsOther')
        : t('more.aLongPasswordProtects')),
    );
  } else if (id === 'display') {
    // 0.11.0: "Hide balance" and the optional value in a currency (off until chosen).
    const hideBox = h('input', { type: 'checkbox', id: 'hide-bal-set' }) as HTMLInputElement;
    hideBox.checked = ctx.app.hideBalance;
    const curSel = h('select', { id: 'fiat-sel' }) as HTMLSelectElement;
    curSel.append(h('option', { value: '' }, t('more.off')), ...FIAT_CURRENCIES.map((c) => h('option', { value: c }, c)));
    curSel.value = ctx.app.fiat ?? '';
    const curField = field(t('more.showTheValueIn'), curSel, t('more.offByDefaultWhen', { RATE_SOURCE }));
    const bigBox = h('input', { type: 'checkbox', id: 'text-large-set' }) as HTMLInputElement;
    bigBox.checked = ctx.app.textLarge;
    const conBox = h('input', { type: 'checkbox', id: 'contrast-set' }) as HTMLInputElement;
    conBox.checked = ctx.app.contrastMore;
    // 0.15.0: only where the device can vibrate (Android); iPhones have no vibration for web pages.
    const buzzBox = ctx.env.vibrate ? (h('input', { type: 'checkbox', id: 'haptics-set' }) as HTMLInputElement) : null;
    if (buzzBox) buzzBox.checked = ctx.app.haptics;
    // Shown at once, so the person can see the effect before saving.
    const preview = () => {
      ctx.app.doc.documentElement.classList.toggle('text-large', bigBox.checked);
      ctx.app.doc.documentElement.classList.toggle('contrast-more', conBox.checked);
    };
    bigBox.addEventListener('change', preview);
    conBox.addEventListener('change', preview);
    ctx.onLeave(() => ctx.app.applyDisplay());
    body.push(
      h('div', { class: 'check' }, hideBox, h('label', { for: 'hide-bal-set' }, t('more.hideTheBalanceOn'))),
      curField.wrap,
      h('div', { class: 'check' }, bigBox, h('label', { for: 'text-large-set' }, t('more.largerText'))),
      h('div', { class: 'check' }, conBox, h('label', { for: 'contrast-set' }, t('more.strongerContrastDarkerText'))),
      buzzBox ? h('div', { class: 'check' }, buzzBox, h('label', { for: 'haptics-set' }, t('more.vibrateOnSuccess'))) : null,
      h('div', { class: 'actions' }, button(t('more.save'), async () => {
        await ctx.app.setDisplayOptions({ textLarge: bigBox.checked, contrastMore: conBox.checked });
        await ctx.app.setHideBalance(hideBox.checked);
        if (buzzBox) await ctx.app.setHaptics(buzzBox.checked);
        const cur = readFiat(curSel.value);
        await ctx.app.setFiat(cur);
        // The page's connection list was fixed at start; adding the rate source needs a reload.
        if (cur && !ctx.env.canConnect([RATE_ORIGIN])) {
          toast(t('more.savedTheAppReloads'));
          ctx.env.reload();
          return;
        }
        toast(t('more.displaySaved'));
        ctx.go('settings');
      }, 'btn primary')),
      h('p', { class: 'small muted' }, t('more.theAppFollowsYour')),
    );
  } else if (id === 'security') {
    const lockSel = h('select', {}) as HTMLSelectElement;
    for (const m of AUTO_LOCK_CHOICES) lockSel.append(h('option', { value: String(m) }, t('more.minutes', { n: m })));
    lockSel.value = String(s.autoLockMinutes);
    const lockField = field(t('more.lockAfterNoActivity'), lockSel);
    const hide = h('input', { type: 'checkbox', id: 'lock-hide' }) as HTMLInputElement;
    hide.checked = s.lockOnHide;
    body.push(
      h('p', {}, t('more.lockingClearsTheKeys')),
      lockField.wrap,
      h('div', { class: 'check' }, hide, h('label', { for: 'lock-hide' }, t('more.lockAsSoonAs'))),
      h('p', { class: 'small muted' }, t('more.shorterIsSaferIf')),
      h('div', { class: 'actions' }, button(t('more.save'), async () => {
        await w.saveSettings({ ...w.settings, autoLockMinutes: Number(lockSel.value), lockOnHide: hide.checked });
        ctx.app.reconfigureAutoLock();
        toast(t('more.autoLockSaved'));
      }, 'btn primary')),
    );
  } else {
    // 0.12.0: where the wallet is kept and whether the browser promised to keep it, in plain words.
    const factsBox = h('div', {}, deviceFactsRows(ctx));
    const again = button(t('more.askTheBrowserTo'), async () => {
      again.disabled = true;
      await ctx.app.checkStorage();
      factsBox.replaceChildren(deviceFactsRows(ctx));
      again.disabled = false;
      toast(ctx.app.storagePersisted ? t('more.theBrowserWillKeep') : t('more.theBrowserDidNot'), ctx.app.storagePersisted ? 'ok' : 'warn');
    }, 'btn small');
    again.id = 'storage-ask';
    body.push(
      factsBox,
      h('div', { class: 'actions' }, ctx.app.storagePersisted ? null : again, h('button', { type: 'button', class: 'linkish', id: 'storage-explain', onclick: () => ctx.go('storage') }, t('start.whereIsMyWallet'))),
      h('p', { class: 'small muted' }, t('more.yourRecoveryPhraseIs2')),
    );
  }
  append(ctx.main, screenHeader(SECTION_TITLES[id], undefined, back), section(id, SECTION_TITLES[id], ...body));
  ctx.main.querySelector(`#sec-${id}-h`)?.classList.add('sr-only');
}

export function mainnetView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const input = field(t('more.type2', { MAINNET_CONFIRM_PHRASE }), h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters' }) as HTMLInputElement);
  const backTo = () => (w.unlocked ? (ctx.params.from === 'home' ? ctx.go('home') : ctx.go('settings', { section: 'network' })) : ctx.go(w.hasVault ? 'unlock' : 'watch'));
  append(
    ctx.main,
    screenHeader(t('start.switchToMainnet'), undefined, { label: t('ledger.back'), onClick: backTo }),
    h('p', { class: 'lead' }, t('more.youAreSwitchingTo', { MAINNET_CONFIRM_PHRASE })),
    h('p', { class: 'help-line' }, t('more.mainnetHasItsOwn')),
    h(
      'form',
      {
        novalidate: true,
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const r = enableMainnet(w.settings, input.control.value);
          if (!r.ok) return setFieldError(input, r.reason);
          await w.saveSettings(r.settings);
          ctx.env.reload();
        },
      },
      input.wrap,
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, t('start.switchToMainnet'))),
    ),
  );
}

export function xpubView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  // 0.7.0: the xpub gives every receive address, so on mainnet it waits for the backup too.
  if (w.receiveBlocked) {
    append(
      ctx.main,
      screenHeader(t('more.watchOnlyExport'), undefined, { label: t('app.more'), onClick: () => ctx.go('settings') }),
      h('div', { class: 'card' }, h('h2', {}, t('receive.backUpFirst')), h('p', {}, t('more.onMainnetThisWallet')), h('div', { class: 'actions' }, button(t('home.backUpNow'), () => ctx.go('backup'), 'btn primary'))),
    );
    return;
  }
  const xpub = w.xpub();
  append(
    ctx.main,
    screenHeader(t('more.watchOnlyExport'), undefined, { label: t('app.more'), onClick: () => ctx.go('settings') }),
    h('p', { class: 'lead' }, t('more.shareThePublicPart')),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, t('start.watchOnlyFile')),
      h('p', { class: 'small muted' }, t('more.forAnotherCopyOf')),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => {
        const name = `dogejs-watch-only-${w.settings.network}.json`;
        toast(saveFile(name, w.exportWatchOnly()) ? t('home.saved', { name }) : t('home.theFileCouldNot'));
      } }, icon('file'), t('more.saveWatchOnlyFile'))),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, t('more.accountXpub')),
      h('p', { class: 'small muted' }, t('more.pathP2pkhAddressesReceive', { path: w.account.path, GAP_LIMIT })),
      h('div', { class: 'qr-box' }, qrSvg(xpub, t('more.qrCodeOfThe'))),
      h('p', { class: 'mono xpub' }, xpub),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: async () => toast((await copyText(xpub)) ? t('more.xpubCopied') : t('home.copyFailed')) }, icon('copy'), t('more.copyXpub'))),
    ),
    h('p', { class: 'help-line' }, t('more.anyoneWithThisKey')),
  );
}

export function wipeView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  // 0.14.0: no capital letter forced by the phone; when the words are shown in English (their translation is
  // waiting for review), the field asks for an English keyboard where the phone supports it.
  const input = field(t('more.type', { phrase: wipePhrase() }), h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', lang: isEnglishFallback(wipePhrase()) ? 'en' : undefined }) as HTMLInputElement);
  append(
    ctx.main,
    screenHeader(w.hasVault ? t('more.removeThisWallet') : w.hasLedger ? t('ledger.removeTheLedgerAccount') : t('more.removeTheWatchOnly'), undefined, { label: t('ledger.back'), onClick: () => ctx.go(w.unlocked ? 'settings' : 'unlock') }),
    h('p', { class: 'lead' }, t('more.thisRemovesTheWallet')),
    w.hasLedger ? h('p', { class: 'help-line' }, t('more.yourKeysStayOn')) : null,
    w.hasVault ? h('p', { class: 'help-line' }, t('more.yourRecoveryPhraseIs')) : null,
    // 0.7.0: a wallet whose phrase was never written down cannot be restored after removal.
    w.backupPending && w.canSign
      ? // 0.14.0: one text block with the button under it (the note is a flex row: before, the heading, the sentence
        // and the button were drawn as three narrow columns).
        h('div', { class: 'note danger', role: 'note' }, h('div', { class: 'note-body' }, h('p', {}, h('strong', {}, t('more.thisWalletIsNot')), t('more.itsRecoveryPhraseExists')), button(t('receive.backUpFirst'), () => ctx.go('backup'), 'btn small')))
      : null,
    h(
      'form',
      {
        novalidate: true,
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          if (!isWipePhrase(input.control.value)) return setFieldError(input, t('more.typeExactly', { phrase: wipePhrase() }));
          await w.wipe();
          ctx.env.reload();
        },
      },
      input.wrap,
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn danger big' }, t('more.removeWallet'))),
    ),
  );
}

export function aboutView(ctx: ViewCtx): void {
  const sec = (title: string, ...items: (string | HTMLElement)[]) => h('section', { class: 'card' }, h('h2', {}, title), ...items.map((tq) => (typeof tq === 'string' ? h('p', {}, tq) : tq)));
  append(
    ctx.main,
    screenHeader(t('home.aboutThisWallet'), undefined, { label: t('ledger.back'), onClick: () => ctx.go(ctx.wallet.unlocked ? 'settings' : ctx.wallet.hasVault || ctx.wallet.hasWatchOnly ? 'unlock' : 'welcome') }),
    TEST_RULES ? h('p', { class: 'test-build' }, t('more.testBuildBuiltWith', { TEST_RULES })) : null,
    sec(
      t('more.yourKeys'),
      t('more.your24WordRecovery'),
      ctx.wallet.lockMethod === 'pin'
        ? t('more.theSeedIsEncrypted2', { iterations: fmtNum(PIN_KDF_ITERATIONS) })
        : t('more.theSeedIsEncrypted', { iterations: fmtNum(KDF_ITERATIONS) }),
      t('more.whileTheWalletIs'),
      t('more.nothingSecretIsSent'),
    ),
    sec(
      t('more.yourServers'),
      t('more.balancesAndHistoryCome'),
      t('more.communityServersRunBy'),
      t('more.withTwoOrMore'),
      t('more.paymentsAreBuiltChecked'),
      t('more.confirmationChecksForA'),
      h('p', {}, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('verify') }, t('more.howConfirmationChecksWork'))),
    ),
    sec(
      t('more.updates'),
      t('more.theAppRunsUnder'),
      t('more.aServiceWorkerKeeps'),
      t('more.youCanCompareThe'),
    ),
    sec(
      t('more.thisBuild'),
      h('p', { class: 'mono' }, t('more.version', { version: ctx.env.version })),
      h('p', { class: 'mono build-hash' }, t('more.build', { buildHash: ctx.env.buildHash })),
    ),
  );
}

/** "87 of 100 free requests left this hour.", or the paused sentence. */
export function budgetText(b: BudgetStatus, now = Date.now()): string {
  if (b.nextAt > now + 2000) return pausedText(b.nextAt);
  const hour = b.windows.find((x) => x.label === 'hour');
  // 0.12.0: the allowance stays out of sight until it runs low (a quarter left).
  return hour && hour.remaining * 4 <= hour.max ? t('more.ofFreeRequestsLeft', { remaining: hour.remaining, max: hour.max }) : '';
}
