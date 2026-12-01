/**
 * 0.13.0: Language (More, Language; also the small language button on the first screen and the lock screen,
 * for someone who may not read English at all). Each language is shown in its own name, English first, then
 * the list order; only languages whose translation is in this build appear. Choosing one re-draws the app in
 * place, without a reload; it is remembered with the other display choices on this device.
 */
import { availableLanguages, chosenLocale, TRANSLATION_REPO_URL, t, type StringKey } from '../../lib/i18n.js';
import type { LanguageInfo } from '../../strings/languages.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, h, icon } from '../dom.js';
import type { Screen } from './index.js';

/** Lower case without accents, for the search box. */
const fold = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();

/** Where "Back" goes: the screen the picker was opened from (only screens without state to lose). */
const RETURN_TO: readonly Screen[] = ['settings', 'welcome', 'unlock'];

export function languageView(ctx: ViewCtx): void {
  const from: Screen = RETURN_TO.includes(ctx.params.from as Screen) ? (ctx.params.from as Screen) : ctx.wallet.unlocked ? 'settings' : ctx.wallet.hasVault || ctx.wallet.hasWatchOnly ? 'unlock' : 'welcome';
  const langs = availableLanguages();
  const current = chosenLocale();
  const list = h('ul', { class: 'lang-list', role: 'list' });
  const status = h('p', { class: 'form-status', role: 'status' });
  const draw = (q: string) => {
    list.replaceChildren();
    const f = fold(q.trim());
    const shown = f ? langs.filter((l) => fold(`${l.name} ${l.english} ${l.code}`).includes(f)) : langs;
    for (const l of shown) list.append(option(l));
    if (!shown.length) list.append(h('li', { class: 'muted small lang-none' }, t('lang.noMatch')));
  };
  const option = (l: LanguageInfo): HTMLElement => {
    const on = l.code === current;
    return h(
      'li',
      {},
      h(
        'button',
        {
          type: 'button',
          class: `lang-opt${on ? ' on' : ''}`,
          'aria-pressed': on ? 'true' : 'false',
          'data-lang': l.code,
          onclick: async () => {
            if (on) return ctx.go(from);
            status.textContent = '';
            const ok = await ctx.app.chooseLanguage(l.code);
            if (!ok) status.textContent = t('lang.couldNotLoad');
            else ctx.go('language', { from });
          },
        },
        // The name in its own language and direction, whatever the page's direction is; 0.14.0: with its English
        // name under it (for someone helping, or a phone set to a language that is not in the list).
        h(
          'span',
          { class: 'lang-names' },
          h('span', { class: 'lang-name', lang: l.code, dir: l.rtl ? 'rtl' : 'ltr' }, l.name),
          l.code !== 'en' && l.english !== l.name ? h('span', { class: 'lang-en-name', lang: 'en', dir: 'ltr', translate: 'no' }, l.english) : null,
        ),
        on ? icon('check', 'ic lang-check') : null,
      ),
    );
  };
  const search = langs.length > 8 ? (h('input', { type: 'search', class: 'lang-search', placeholder: t('lang.search'), 'aria-label': t('lang.search'), autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement) : null;
  search?.addEventListener('input', () => draw(search.value));
  draw('');
  append(
    ctx.main,
    screenHeader(t('lang.title'), undefined, { label: t(backLabel(from)), onClick: () => ctx.go(from) }),
    search ? h('div', { class: 'field lang-search-wrap' }, search) : null,
    list,
    status,
    langs.length > 1
      ? h('p', { class: 'help-line lang-note' }, t('lang.machineNote'), ' ', h('a', { href: TRANSLATION_REPO_URL, target: '_blank', rel: 'noopener noreferrer' }, t('lang.suggest')))
      : null,
  );
}

function backLabel(from: Screen): StringKey {
  return from === 'settings' ? 'app.more' : 'ledger.back';
}
