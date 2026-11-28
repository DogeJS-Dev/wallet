/**
 * Theme logic. The app follows the system setting (prefers-color-scheme) with CSS only; this module
 * keeps the browser UI colour (meta theme-color) in step and holds the WCAG contrast maths the
 * tests use to check both palettes in app.css.
 *
 * Site palette: yellow #FDC606, ink #2F220C, soft background #FFFBEF.
 */

export const PALETTE = { yellow: '#FDC606', ink: '#2F220C', cream: '#FFFBEF' } as const;

/** theme-color for the browser bar: the app's top bar colour (soft background in light mode, dark ink in dark mode). */
export const THEME_COLORS = { light: '#FFFBEF', dark: '#16110A' } as const;

export type ThemeName = 'light' | 'dark';

/** The theme the system asks for. Light when the browser cannot tell. */
export function systemTheme(matchMedia?: (q: string) => { matches: boolean }): ThemeName {
  try {
    return matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** Sets <meta name="theme-color"> for the theme (creates it if missing). */
export function applyThemeColor(doc: Document, theme: ThemeName): void {
  let meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    doc.head.append(meta);
  }
  meta.setAttribute('content', THEME_COLORS[theme]);
  doc.documentElement.dataset.theme = theme;
}

/** Follows the system theme now and when it changes. Returns a stop function. */
export function followSystemTheme(win: Pick<Window, 'matchMedia'> & { document: Document }): () => void {
  const apply = () => applyThemeColor(win.document, systemTheme((q) => win.matchMedia(q)));
  apply();
  let mq: MediaQueryList | undefined;
  try {
    mq = win.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
  } catch {
    mq = undefined;
  }
  return () => mq?.removeEventListener('change', apply);
}

/** "#RRGGBB" -> [r, g, b] in 0..255. */
export function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new RangeError(`not a #RRGGBB colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = parseHex(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.x contrast ratio, 1..21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
