// The languages the app speaks, each under its own name. Ukrainian is the source: its texts stand in
// the code, and `<code>.json` beside this file holds a translation of each. No Russian, by the
// owner's decision (SPEC 6.5).

export interface Language {
  code: string;
  /** What its speakers call it. */
  name: string;
  /** Written from right to left. */
  rtl?: true;
}

export const LANGUAGES = [
  { code: 'uk', name: 'Українська' },
  { code: 'en', name: 'English' },
  { code: 'id', name: 'Bahasa Indonesia' },
  { code: 'cs', name: 'Čeština' },
  { code: 'da', name: 'Dansk' },
  { code: 'de', name: 'Deutsch' },
  { code: 'et', name: 'Eesti' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'hr', name: 'Hrvatski' },
  { code: 'it', name: 'Italiano' },
  { code: 'lv', name: 'Latviešu' },
  { code: 'lt', name: 'Lietuvių' },
  { code: 'hu', name: 'Magyar' },
  { code: 'nl', name: 'Nederlands' },
  { code: 'nb', name: 'Norsk bokmål' },
  { code: 'pl', name: 'Polski' },
  { code: 'pt-BR', name: 'Português (Brasil)' },
  { code: 'ro', name: 'Română' },
  { code: 'sk', name: 'Slovenčina' },
  { code: 'sl', name: 'Slovenščina' },
  { code: 'sr-Latn', name: 'Srpski' },
  { code: 'fi', name: 'Suomi' },
  { code: 'sv', name: 'Svenska' },
  { code: 'vi', name: 'Tiếng Việt' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'el', name: 'Ελληνικά' },
  { code: 'bg', name: 'Български' },
  { code: 'ar', name: 'العربية', rtl: true },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'th', name: 'ไทย' },
  { code: 'ko', name: '한국어' },
  { code: 'ja', name: '日本語' },
  { code: 'zh-Hans', name: '简体中文' },
  { code: 'zh-Hant', name: '繁體中文' },
] as const satisfies readonly Language[];

export type Lang = (typeof LANGUAGES)[number]['code'];

export function isLang(v: unknown): v is Lang {
  return LANGUAGES.some((l) => l.code === v);
}

/** Codes a system may name a language by, where they differ from ours. A Russian system gets
 *  Ukrainian: the app has no Russian, and such computers stand in the company's own offices. */
const ALIASES: Record<string, Lang> = { no: 'nb', nn: 'nb', pt: 'pt-BR', ru: 'uk', bs: 'hr', sr: 'sr-Latn', sh: 'sr-Latn', cnr: 'sr-Latn', mo: 'ro', in: 'id', ms: 'id' };

function matchLang(tag: string): Lang | null {
  if (isLang(tag)) return tag;
  const [base, ...rest] = tag.split('-');
  if (base.toLowerCase() === 'zh') {
    return rest.some((r) => /^(hant|tw|hk|mo)$/i.test(r)) ? 'zh-Hant' : 'zh-Hans';
  }
  const b = base.toLowerCase();
  return isLang(b) ? b : (ALIASES[b] ?? null);
}

/** The language of a new installation: Ukrainian on a computer set to Ukraine's time, whatever
 *  language its Windows speaks (many offices there run an English one); else the first of the
 *  system's languages the app has; else English. */
export function systemLang(tags: readonly string[], timeZone = ''): Lang {
  if (/^Europe\/(Kyiv|Kiev|Uzhgorod|Zaporozhye|Simferopol)$/.test(timeZone)) return 'uk';
  for (const t of tags) {
    const l = matchLang(t);
    if (l) return l;
  }
  return 'en';
}
