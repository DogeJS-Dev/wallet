/**
 * 0.13.0: every language the wallet may be translated into (languages.json, the data), in the order of the
 * picker: English first, then the owner's list (Ceda-languages.txt). `name` is the language's own name, shown in
 * the picker exactly as written; `english` is for the translate script and the docs; `rtl` languages are drawn
 * right to left; `tall` scripts (stacked marks) get extra line height. A language appears in the app only when its
 * locale file exists and passed the build's check (docs/TRANSLATING.md).
 */
import DATA from './languages.json';

export interface LanguageInfo {
  code: string;
  name: string;
  english: string;
  rtl?: boolean;
  tall?: boolean;
}

export const LANGUAGES: readonly LanguageInfo[] = DATA as LanguageInfo[];

/** Test-only pseudo-locales (scripts/pseudo-locales.mjs, built only into a TEST build; never shipped). */
export const PSEUDO_LANGUAGES: readonly LanguageInfo[] = [
  { code: 'en-XA', name: '[Ƥşḗŭḓǿ ḗẋƥȧƞḓḗḓ]', english: 'Pseudo (accented, expanded)' },
  { code: 'ar-XB', name: 'Pseudo RTL (ar-XB)', english: 'Pseudo (right to left)', rtl: true },
];
