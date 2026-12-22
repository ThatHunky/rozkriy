// The app's texts in the chosen language (SPEC 6.5). A text stands in the code in Ukrainian, marked
// with `tr`: tr`Лист ${n}`. A translation is found by that text with its values numbered,
// «Лист {0}», in src/i18n/<code>.json; one that is missing shows in Ukrainian. The files are made and
// checked by scripts/i18n.mjs and tests/i18n.test.ts.
//
// Never glue a sentence from translated pieces: other languages order and inflect words their own
// way. Write each whole sentence out.

import { LANGUAGES, type Lang } from '../i18n/languages';
import shippedNames from '../i18n/names.json';

export interface Dictionary {
  texts: Record<string, string>;
  /** The forms of a counted noun by its plural category (Intl.PluralRules), under the Ukrainian
   *  forms joined with «|». */
  plurals: Record<string, Partial<Record<Intl.LDMLPluralRule, string>>>;
}

let current = $state.raw<{ lang: Lang; dict: Dictionary | null }>({ lang: 'uk', dict: null });

export const i18n = {
  get lang(): Lang {
    return current.lang;
  },
  get rtl(): boolean {
    return LANGUAGES.some((l) => l.code === current.lang && 'rtl' in l);
  },
};

const files = import.meta.glob<Dictionary>(['../i18n/*.json', '!../i18n/paste-words.json', '!../i18n/names.json'], { import: 'default' });

/** Loads a language and shows the app in it. Until it is loaded, or if it cannot be, the texts stay
 *  as they were. */
export async function setLang(lang: Lang): Promise<void> {
  const dict = lang === 'uk' ? null : await files[`../i18n/${lang}.json`]();
  current = { lang, dict };
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
    document.documentElement.dir = i18n.rtl ? 'rtl' : 'ltr';
  }
}

const keys = new WeakMap<TemplateStringsArray, string>();

/** A marked text as the dictionaries name it: «Лист {0}». */
function keyOf(parts: TemplateStringsArray): string {
  let k = keys.get(parts);
  if (k === undefined) {
    k = parts.reduce((a, s, i) => `${a}{${i - 1}}${s}`);
    keys.set(parts, k);
  }
  return k;
}

// By their codes: the marks themselves turn round the code they stand in.
const FIRST_STRONG = String.fromCharCode(0x2068);
const LEFT_TO_RIGHT = String.fromCharCode(0x2066);
const TO_HERE = String.fromCharCode(0x2069);
// A size already between the marks is matched whole, so that it is left as it is.
const SIZE = new RegExp(`${LEFT_TO_RIGHT}[^${TO_HERE}]*${TO_HERE}|\\d[\\d\u00a0.,]*(?: ?[×x] ?\\d[\\d\u00a0.,]*)+`, 'g');

/** A size inside a right-to-left text would be shown second number first, the width for the length:
 *  «2500 × 1250» is held together, left to right, by marks that do not show. */
export function keepSizes(text: string): string {
  return i18n.rtl ? text.replace(SIZE, (s) => (s.startsWith(LEFT_TO_RIGHT) ? s : LEFT_TO_RIGHT + s + TO_HERE)) : text;
}

/** A value inside a right-to-left text keeps its own direction: the order «1024-7» would be shown as
 *  «7-1024». Plain numbers and Arabic words need no marks. */
function isolate(value: unknown): string {
  const s = String(value);
  if (!i18n.rtl || typeof value !== 'string' || /^[\d\s.,]*$/.test(s) || !/\d|(?!\p{Script=Arabic})\p{L}/u.test(s)) return s;
  return FIRST_STRONG + s + TO_HERE;
}

/** The text in the chosen language, its values in place. */
export function tr(parts: TemplateStringsArray, ...values: unknown[]): string {
  const found = current.dict?.texts[keyOf(parts)];
  if (found === undefined) return parts.reduce((a, s, i) => `${a}${String(values[i - 1])}${s}`);
  return values.length ? keepSizes(found.replace(/\{(\d+)\}/g, (_, n: string) => isolate(values[Number(n)]))) : found;
}

/** The names of the shipped catalogue, their numbers numbered («ФК {0} мм {1}×{2}»), in every
 *  language: a job or a table from another language names its materials in that one. */
const NAMES: Record<string, Partial<Record<Lang, string>>> = shippedNames;

/** A name of the shipped catalogue (materials, their groups, bands) in a language, its numbers with
 *  that language's decimal mark. A name it does not know stays as it is. */
export function named(name: string, lang: Lang = current.lang): string {
  if (lang === 'uk') return name;
  const numbers: string[] = [];
  const found = NAMES[name.replace(/\d+(?:,\d+)?/g, (n) => `{${numbers.push(n) - 1}}`)]?.[lang];
  return found === undefined ? name : found.replace(/\{(\d+)\}/g, (_, n: string) => numbers[Number(n)].replace(',', numberMarks(lang).decimal));
}

/** A table of texts at the top of a module, read like a plain object: it is made again when the
 *  language changes, where a plain one would keep the texts of the language it was loaded in. */
export function texts<T extends object>(make: () => T): T {
  let made: { of: unknown; value: T } | null = null;
  const now = (): T => {
    if (made?.of !== current) made = { of: current, value: make() };
    return made.value;
  };
  return new Proxy({} as T, {
    get: (_, k) => Reflect.get(now(), k),
    has: (_, k) => Reflect.has(now(), k),
    ownKeys: () => Reflect.ownKeys(now()),
    getOwnPropertyDescriptor: (_, k) => ({ ...Reflect.getOwnPropertyDescriptor(now(), k), configurable: true }) as PropertyDescriptor,
  });
}

// ------------------------------------------------------------------------------------------------
// Numbers, dates and counted nouns
// ------------------------------------------------------------------------------------------------

/** What Intl is asked by: the language, with Western digits and years, as sizes are typed. */
export const localeTag = (lang: Lang = current.lang) => `${lang === 'uk' ? 'uk-UA' : lang}-u-ca-gregory-nu-latn`;

const marks = new Map<Lang, { decimal: string; group: string }>();

/** The language's decimal mark, and the mark it groups thousands with. */
export function numberMarks(lang: Lang = current.lang): { decimal: string; group: string } {
  let m = marks.get(lang);
  if (!m) {
    const parts = new Intl.NumberFormat(localeTag(lang), { useGrouping: true }).formatToParts(1234567.5);
    const of = (type: string, or: string) => parts.find((p) => p.type === type)?.value ?? or;
    m = { decimal: of('decimal', ','), group: of('group', ' ') };
    marks.set(lang, m);
  }
  return m;
}

const rules = new Map<Lang, Intl.PluralRules>();

/** The form of a counted noun in a language other than Ukrainian; undefined when it has none. */
export function pluralForm(n: number, key: string): string | undefined {
  const forms = current.dict?.plurals[key];
  if (!forms) return undefined;
  let r = rules.get(current.lang);
  if (!r) rules.set(current.lang, (r = new Intl.PluralRules(current.lang)));
  return forms[r.select(n)] ?? forms.other;
}

const collators = new Map<Lang, Intl.Collator>();

/** Orders names as the language's dictionaries do. */
export function compareNames(a: string, b: string): number {
  let c = collators.get(current.lang);
  if (!c) collators.set(current.lang, (c = new Intl.Collator(current.lang)));
  return c.compare(a, b);
}
