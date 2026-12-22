// Pasting part rows from Excel (SPEC 6.4): columns are matched by header name only, in any order;
// a paste without a header row is accepted only as 3 or 4 columns (length, width, quantity,
// grain); anything wider goes to the column-mapping dialog. Stock rows are pasted the same way
// (parseStockClipboard), headerless as length, width, quantity.

import type { Lang } from '../i18n/languages';
import pasteWords from '../i18n/paste-words.json';
import { number, quoted } from './format';
import { i18n, numberMarks, texts, tr } from './i18n.svelte';
import { type Grain, type MaterialDef, type Sides, type StockRowDef, type Trim4, MAX_MM, MAX_QTY, emptySides, lengthIsLong, newId } from './model';
import { sameItem } from './shipped';

export type Field =
  | 'length'
  | 'width'
  | 'qty'
  | 'material'
  | 'grain'
  | 'turn'
  | 'band'
  | 'sides'
  | 'order'
  | 'client'
  | 'note';

export const FIELD_LABELS = texts<Record<Field, string>>(() => ({
  length: tr`Довжина`,
  width: tr`Ширина`,
  qty: tr`Кількість`,
  material: tr`Матеріал`,
  grain: tr`Волокно`,
  turn: tr`Поворот (так/ні)`,
  band: tr`Кромка`,
  // As the parts table names the column; a header «Кромки» is still read as this field (HEADERS).
  sides: tr`Сторони`,
  order: tr`Замовлення`,
  client: tr`Клієнт`,
  note: tr`Примітка`,
}));

/** Header words per field, normalised (lower case, letters and digits only). Ukrainian first,
 *  English synonyms accepted, plus the Russian spellings people often type. The other
 *  languages' words are in src/i18n/paste-words.json. */
const HEADERS: Record<Field, string[]> = {
  length: ['довжина', 'довж', 'длина', 'length', 'len', 'l'],
  width: ['ширина', 'шир', 'width', 'w'],
  qty: ['кількість', 'кількістьшт', 'ксть', 'кть', 'шт', 'количество', 'колво', 'qty', 'quantity', 'count', 'pcs'],
  material: ['матеріал', 'материал', 'material'],
  grain: ['волокно', 'напрямволокна', 'текстура', 'grain'],
  // «Can it be turned?» — yes means the grain does not matter, the opposite of «Волокно: так».
  turn: ['поворот', 'повертати', 'обертання', 'поворачивать', 'rotation', 'rotate', 'turn'],
  band: ['кромка', 'типкромки', 'band', 'edge', 'edgeband'],
  sides: ['кромки', 'сторони', 'сторонікромки', 'сторони кромки', 'edges', 'sides', 'bandsides'],
  order: ['замовлення', 'номерзамовлення', 'замовлення№', 'заказ', 'order', 'orderno'],
  client: ['клієнт', 'замовник', 'клиент', 'client', 'customer'],
  note: ['примітка', 'коментар', 'примечание', 'note', 'notes', 'comment'],
};

export function normalizeHeader(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’'`ʼ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The words of the other languages (src/i18n/paste-words.json), by what they name. */
const WORDS: Record<string, Record<string, string[]>> = pasteWords;
/** A word another language lends a table: not a short one («l», «nr»: too many meanings), nor a
 *  Cyrillic one, which the Ukrainian words below settle. */
const LENDS = /^(?:[^\u0400-\u04ff]{3,}|[\u0e00-\uffff]{2,})$/u;

/** What each word means in a table written in `lang` (tableLangs): first as that language uses it,
 *  then as Ukrainian and English do (`base`), then as the chosen language, then as the others do,
 *  where they agree. So a table from abroad is read whatever language the app speaks. */
function wordIndex<F extends string>(base: Record<F, string[]>): (lang: Lang) => Map<string, F> {
  const fields = Object.keys(base) as F[];
  const made = new Map<string, Map<string, F>>();
  return (lang) => {
    const kept = made.get(`${lang} ${i18n.lang}`);
    if (kept) return kept;
    const index = new Map<string, F>();
    const unsure = new Set<string>();
    for (const words of Object.values(WORDS)) {
      for (const f of fields) {
        for (const w of (words[f] ?? []).map(normalizeHeader)) {
          if (!LENDS.test(w)) continue;
          if ((index.get(w) ?? f) !== f) unsure.add(w);
          index.set(w, f);
        }
      }
    }
    for (const w of unsure) index.delete(w);
    for (const words of [WORDS[i18n.lang] ?? {}, base, WORDS[lang] ?? {}] as Partial<Record<F, string[]>>[]) {
      for (const f of fields) for (const w of words[f] ?? []) index.set(normalizeHeader(w), f);
    }
    made.set(`${lang} ${i18n.lang}`, index);
    return index;
  };
}

const headerIndex = wordIndex(HEADERS);

const LANGS = ['uk', ...Object.keys(WORDS)] as Lang[];

/** The languages a table's headings are written in: those whose own words name the most of them.
 *  The chosen one, when it is among them; then Ukrainian and English. Several are left only where
 *  they cannot be told apart. Side letters and short words mean different things in different
 *  languages («L» is a long side in German, a short one in Finnish), so they are read in these. */
function tableLangs<F extends string>(base: Record<F, string[]>): (cells: string[]) => Lang[] {
  const own = new Map<Lang, Map<string, F>>();
  const wordsOf = (lang: Lang) => {
    let index = own.get(lang);
    if (!index) {
      own.set(lang, (index = new Map()));
      for (const words of [lang === 'uk' || lang === 'en' ? base : {}, WORDS[lang] ?? {}] as Partial<Record<F, string[]>>[]) {
        for (const f of Object.keys(base) as F[]) for (const w of words[f] ?? []) index.set(normalizeHeader(w), f);
      }
    }
    return index;
  };
  return (cells) => {
    const named = LANGS.map((lang) => cells.filter((c) => matchHeader(c, wordsOf(lang)) !== null).length);
    const most = Math.max(...named);
    const best = LANGS.filter((_, i) => named[i] === most);
    if (most === 0) return [i18n.lang];
    const first = ([i18n.lang, 'uk', 'en'] as Lang[]).find((l) => best.includes(l));
    return first ? [first] : best;
  };
}

const headerLangs = tableLangs(HEADERS);

/** The units a size column's heading may name, in mm. */
const UNITS: [number, string[]][] = [
  [1, ['мм', 'mm', 'міліметри', 'міліметрів', 'millimeters', 'millimetres', '毫米', '公釐', 'ミリ', 'ミリメートル', '밀리미터', 'มม', 'مم', 'ملم', 'मिमी', 'χιλ', 'χλστ']],
  [10, ['см', 'cm', 'сантиметри', 'сантиметрів', 'centimeters', 'centimetres', '厘米', '公分', 'センチ', 'センチメートル', '센티미터', 'ซม', 'سم', 'सेमी', 'εκ', 'εκατ']],
  [1000, ['м', 'm', 'метри', 'метрів', 'meters', 'metres', '米', '公尺', 'メートル', '미터', 'เมตร', 'متر', 'मीटर', 'μ']],
];
const UNIT_MM = new Map(UNITS.flatMap(([mm, words]) => words.map((w) => [normalizeHeader(w), mm] as const)));
/** Inches only where nothing metric is named, and as the last word: «Length in mm» is in mm. */
const INCHES = new Set(['in', 'inch', 'inches', 'дюйм', 'дюйми', 'дюймів']);

/** A unit written with no space after the name («Довжинасм», «长度厘米»); a lone Latin, Cyrillic or
 *  Greek letter is a unit only when it stands apart. */
const JOINED_UNITS = [...UNIT_MM.keys()].filter((u) => u.length > 1 || u > '\u2fff');
const JOINED_UNIT = new RegExp(`(${JOINED_UNITS.join('|')})$`, 'u');

/** Units written after a header: «Довжина, мм», «Ширина (мм)», «Кількість шт». */
const UNIT_SUFFIX = new RegExp(
  `(${[...JOINED_UNITS, 'шт', 'pcs', ...Object.values(WORDS).flatMap((w) => (w.pieces ?? []).map(normalizeHeader)).filter((w) => w.length > 1 || w > '\u2fff')].join('|')})$`,
  'u',
);

/** A header cell as one line: a cell wrapped with Alt+Enter («Ширина,↵мм») reads as «Ширина, мм». */
export function flattenCell(cell: string): string {
  // The apostrophe our copy puts before a text that Excel would take for a formula (cells.ts).
  // The marks that hold a size left to right in a right-to-left text do not belong to it.
  return cell.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().replace(/^'(?=[=+\-@])/, '');
}

/** How many millimetres one unit of a size column is, by the unit its header names: 10 for
 *  «Довжина, см» or «Ширина (см)», 1000 for «Довжина, м», 25.4 for inches, 1 for mm or no unit. */
export function headerUnit(cell: string): number {
  // Split where neither a letter nor its marks stand: the vowels of Hindi and Thai are marks.
  const words = flattenCell(cell).normalize('NFKC').split(/[^\p{L}\p{M}\p{N}]+/u).map(normalizeHeader).filter((w) => w !== '');
  for (const w of words) {
    const unit = UNIT_MM.get(w) ?? UNIT_MM.get(JOINED_UNIT.exec(w)?.[0] ?? '');
    if (unit) return unit;
  }
  return words.length > 1 && INCHES.has(words[words.length - 1]) ? 25.4 : 1;
}

/** The size columns whose header names another unit than mm, as the message lists them. */
function convertedColumns(header: string[], mapping: readonly unknown[], sizes: ReadonlySet<unknown>): string[] {
  return header.filter((h, i) => sizes.has(mapping[i]) && headerUnit(h) !== 1).map((h) => quoted(flattenCell(h)));
}

const PART_SIZES: ReadonlySet<unknown> = new Set<Field>(['length', 'width']);

function matchHeader<F>(cell: string, index: Map<string, F>): F | null {
  const flat = flattenCell(cell);
  const firstLine = cell.trim().split(/\r?\n|\r/)[0];
  const candidates: string[] = [];
  for (const s of [flat, flat.split(/[,(\[（［]/)[0], firstLine, firstLine.split(/[,(\[（［]/)[0]]) {
    const t = normalizeHeader(s);
    // «Довжина м»: a lone letter is a unit only when it stands apart from the name.
    candidates.push(t, t.replace(UNIT_SUFFIX, ''), normalizeHeader(s.replace(/[\s.,([]+[мm][\s.)\]]*$/iu, '')));
  }
  for (const t of candidates) {
    const f = t ? index.get(t) : undefined;
    if (f) return f;
  }
  return null;
}

export function headerField(cell: string, lang: Lang = i18n.lang): Field | null {
  return matchHeader(cell, headerIndex(lang));
}

export type Separator = '\t' | ';' | ',';

/** The separator of clipboard or CSV text, looked for outside quoted cells: tab (Excel,
 *  LibreOffice, Google Sheets), else semicolon. Comma is also the decimal mark («1220,5» is one
 *  cell), so it separates only a CSV whose first row is a header row of known column names. */
export function detectSeparator(text: string): Separator {
  const bare = text.replace(/"(?:[^"]|"")*"/g, '');
  if (bare.includes('\t')) return '\t';
  if (bare.includes(';')) return ';';
  if (bare.includes(',')) {
    const first = splitClipboard(text, ',').find((r) => r.some((c) => c !== ''));
    if (first && first.length > 1 && (headerMapping(first) !== null || stockHeaderRow(first, stockLangs(first)[0]))) return ',';
  }
  return '\t';
}

/** Splits clipboard or CSV text into rows of cells (RFC 4180 style). A cell that starts with a
 *  quote is quoted: it may hold the separator, line breaks (Alt+Enter in Excel) and doubled quotes
 *  `""` for one quote. Rows end at CRLF, LF or a lone CR. A quote that never closes is read as
 *  plain text, so one stray quote cannot swallow the rest of the paste. Cells are trimmed; blank
 *  rows at the end are dropped, blank rows in between are kept (problems name the pasted row). */
export function splitClipboard(text: string, sep: Separator = detectSeparator(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  const n = text.length;
  let i = 0;
  const isEnd = (c: string) => c === sep || c === '\n' || c === '\r';
  for (;;) {
    let cell: string | null = null;
    let j = i;
    while (j < n && text[j] === ' ') j++;
    if (j < n && text[j] === '"') {
      let k = j + 1;
      let v = '';
      let closed = false;
      while (k < n) {
        if (text[k] === '"') {
          if (text[k + 1] === '"') {
            v += '"';
            k += 2;
            continue;
          }
          closed = true;
          k++;
          break;
        }
        v += text[k++];
      }
      // Quoted only when the closing quote ends the cell: «"А" фасад» is plain text.
      while (closed && k < n && text[k] === ' ') k++;
      if (closed && (k >= n || isEnd(text[k]))) {
        cell = v.replace(/\r\n?/g, '\n');
        i = k;
      }
    }
    if (cell === null) {
      let k = i;
      while (k < n && !isEnd(text[k])) k++;
      cell = text.slice(i, k);
      i = k;
    }
    row.push(cell.trim());
    if (i >= n) break;
    if (text[i] === sep) {
      i++;
      continue;
    }
    // A line break ends the row; a break at the very end adds no empty row.
    rows.push(row);
    row = [];
    i += text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1;
    if (i >= n) break;
  }
  if (row.length) rows.push(row);
  while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return rows;
}

/** Whether pasted text is table data (more than one cell), not a single value for one cell. */
export function isTableText(text: string): boolean {
  const rows = splitClipboard(text);
  if (rows.length > 1) return true;
  // One line: a table only with a tab. «Шафа; кухня» or «зверху, знизу» typed into a note is text.
  return splitClipboard(text, '\t')[0]?.length > 1;
}

/** A size above MAX_MM, said in the column's words. */
function tooBig(label: string, raw: string): string {
  return tr`«${label}»: завелике — щонайбільше ${number(MAX_MM)} мм, а не «${flattenCell(raw)}»`;
}

/** A count above MAX_QTY, of parts or of sheets. */
function tooMany(raw: string): string {
  return tr`«Кількість»: забагато — щонайбільше ${number(MAX_QTY)} шт, а не «${flattenCell(raw)}»`;
}

/** A size in the column's unit as mm. The product is rounded to 0.001 mm, so 1.1 m is 1100 mm. */
function scaled(n: number | null, unit: number): number | null {
  return n === null || unit === 1 ? n : Math.round(n * unit * 1000) / 1000;
}

/** The zeros of the digits Arabic, Persian, Hindi and Thai keyboards type. */
const ZEROS = [0x0660, 0x06f0, 0x0966, 0x0e50];

/** A number as typed: comma or dot decimals, spaces as thousands separators. Where the chosen
 *  language groups thousands with a dot or a comma, so does Excel there: «1.250» is 1250 in
 *  German, «1,250» in English; «0,125» is a decimal everywhere. */
export function parseNumber(s: string): number | null {
  let t = s
    .normalize('NFKC')
    .replace(/\p{Nd}/gu, (d) => {
      const c = d.codePointAt(0)!;
      const zero = ZEROS.find((z) => c >= z && c <= z + 9);
      return zero === undefined ? d : String(c - zero);
    })
    .replace(/[\s\u00a0\u202f\u066c\u200e\u200f\u061c]/g, '')
    .replace(/[\u066b\u3002]/g, '.')
    .replace(/\u3001/g, ',');
  const { decimal, group } = numberMarks();
  if ((group === '.' || group === ',') && new RegExp(`^[+-]?[1-9]\\d{0,2}(?:\\${group}\\d{3})+(?:\\${decimal}\\d+)?$`).test(t)) {
    t = t.replaceAll(group, '');
  }
  t = t.replace(',', '.');
  if (t === '') return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const GRAIN_WORDS: Record<Grain, string[]> = {
  along: ['вздовж', 'вдовж', 'уздовж', 'вздовжволокна', 'вдоль', 'along', 'locked', 'так', 'да', 'yes', '1', 'є', 'фікс', 'фіксоване'],
  any: ['байдуже', 'будьяк', 'любое', 'всеравно', 'any', 'free', 'ні', 'нет', 'no', '0', 'вільно', 'немає'],
  group: ['група', 'группа', 'group', 'разом'],
};

/** The word index of a yes/no column: its own words, and the languages' (`yes`/`no` mean `on`/`off`). */
function choiceIndex(base: Record<Grain, string[]>, yes: Grain, no: Grain): (lang: Lang) => Map<string, Grain> {
  const of = wordIndex<Grain | 'yes' | 'no'>({ ...base, yes: [], no: [] });
  const made = new WeakMap<object, Map<string, Grain>>();
  return (lang) => {
    const words = of(lang);
    let index = made.get(words);
    if (!index) made.set(words, (index = new Map([...words].map(([w, k]) => [w, k === 'yes' ? yes : k === 'no' ? no : k]))));
    return index;
  };
}

const grainIndex = choiceIndex(GRAIN_WORDS, 'along', 'any');

/** «Волокно»: whether the grain must run along the length (yes), does not matter (no), or the
 *  rows turn together (group). */
export function parseGrain(s: string, lang: Lang = i18n.lang): Grain | null {
  return grainIndex(lang).get(normalizeHeader(s)) ?? null;
}

const TURN_WORDS: Record<Grain, string[]> = {
  any: ['так', 'да', 'yes', '1', 'можна', 'можно', 'вільно', 'free', 'any', 'байдуже'],
  along: ['ні', 'нет', 'no', '0', 'неможна', 'нельзя', 'вздовж', 'along', 'locked'],
  group: ['група', 'группа', 'group', 'разом'],
};

const turnIndex = choiceIndex(TURN_WORDS, 'any', 'along');

/** «Поворот»: whether the part may be turned — the same choice as «Волокно», worded the other way. */
export function parseTurn(s: string, lang: Lang = i18n.lang): Grain | null {
  return turnIndex(lang).get(normalizeHeader(s)) ?? null;
}

/** How many of a part's two long and two short sides are banded. */
export interface SideCounts {
  long: number;
  short: number;
}

const LONG_LETTERS = new Set(['Д', 'L']);
const SHORT_LETTERS = new Set(['Ш', 'К', 'W', 'K', 'S']);

/** Which side a letter names: as the table's language writes them (as the app's own table, Excel file
 *  and printout do in it), else by the letters above. Null too where the languages the table may be
 *  in do not agree: a wrong side is worse than one asked about. */
function sideOf(ch: string, langs: readonly Lang[]): 'long' | 'short' | null {
  const sides = langs.map((lang) => {
    if (ch === (lang === 'uk' ? 'Д' : WORDS[lang].long[0])) return 'long';
    if (ch === (lang === 'uk' ? 'К' : WORDS[lang].short[0])) return 'short';
    return LONG_LETTERS.has(ch) ? 'long' : SHORT_LETTERS.has(ch) ? 'short' : null;
  });
  return sides.every((s) => s === sides[0]) ? sides[0] : null;
}

/** «Кромки» as typed (SPEC 6.4): letters name the LONG and SHORT sides, not the length and width
 *  columns: «Д» (довга, or «L») is a long side, «К» (коротка), «Ш», «S» or «W» a short one, so
 *  «Д Д К К» is all four. A digit before a letter counts it: «2Д 2К», as the sheet card and the
 *  printout write it. A digit «0»…«4» alone is that many sides, longest first: 1 is one long side,
 *  2 both long ones, 3 both long and one short, 4 all. More than two of a kind is not a side.
 *  `langs`: the languages the letters may be in, as a rule one. */
export function parseSideCounts(s: string, langs: readonly Lang[] = [i18n.lang]): SideCounts | null {
  const t = s.toUpperCase().replace(/\s+/g, '');
  if (t === '') return { long: 0, short: 0 };
  if (/^[0-4]$/.test(t)) {
    const n = Number(t);
    return { long: Math.min(n, 2), short: Math.max(0, n - 2) };
  }
  let long = 0;
  let short = 0;
  const chars = [...t];
  for (let i = 0; i < chars.length; i++) {
    let ch = chars[i];
    let times = 1;
    if (ch === '1' || ch === '2') {
      // «2Д»: a count of the letter right after it; a digit before nothing is not a side.
      const next = chars[i + 1];
      if (next === undefined || !sideOf(next, langs)) return null;
      times = Number(ch);
      ch = next;
      i++;
    }
    const side = sideOf(ch, langs);
    if (side === 'long') long += times;
    else if (side === 'short') short += times;
    else if (ch === ',' || ch === '+' || ch === '/' || ch === '-') continue;
    else return null;
  }
  return long > 2 || short > 2 ? null : { long, short };
}

/** Whether a «Кромка» cell is side letters rather than a band's name: it reads as sides and names
 *  at least one by a letter (a bare «2» or «-» is not taken for sides). */
function isSideLetters(s: string, langs: readonly Lang[]): boolean {
  const c = parseSideCounts(s, langs);
  return c !== null && c.long + c.short > 0 && [...s.toUpperCase()].some((ch) => sideOf(ch, langs) !== null);
}

/** The engine sides for counted long/short sides, by the row's own sizes: the long sides are the
 *  sides of «Довжина» (l1, l2) when Довжина ≥ Ширина, else the sides of «Ширина» (w1, w2). With a
 *  size unknown, Довжина is taken as the long one. */
export function sidesFor(c: SideCounts, length: number | null, width: number | null): Sides {
  const [l, s] = lengthIsLong(length, width) ? (['l', 'w'] as const) : (['w', 'l'] as const);
  const out = emptySides();
  out[`${l}1`] = c.long >= 1;
  out[`${l}2`] = c.long >= 2;
  out[`${s}1`] = c.short >= 1;
  out[`${s}2`] = c.short >= 2;
  return out;
}

/** «Кромки» for a part whose Довжина is its long side (the usual case): long sides as l1/l2, short
 *  as w1/w2. A pasted row goes through `sidesFor` with its sizes instead (applyMapping). */
export function parseSides(s: string): Sides | null {
  const c = parseSideCounts(s);
  return c ? sidesFor(c, null, null) : null;
}

/** A pasted part row before it is given an id and a material id. */
export interface PastedPart {
  length: number | null;
  width: number | null;
  qty: number | null;
  /** Material name as typed, or null when the column is absent. */
  material: string | null;
  grain: Grain | null;
  band: string | null;
  sides: Sides | null;
  order: string;
  client: string;
  note: string;
}

export interface PasteProblem {
  /** 1-based line of the pasted text. */
  line: number;
  message: string;
}

/** A «Кромка» column read as sides (bandLettersAsSides): the letters seen and the band given. */
export interface BandAsSides {
  /** The distinct letters of the column as typed, a few at most («ДДКК», «ДД»). */
  letters: string[];
  /** The band name the marked rows took: the catalogue's first. */
  band: string;
}

export type PasteResult =
  /** `converted`: the size columns read from cm or m into mm, named for the message. */
  | { kind: 'rows'; rows: PastedPart[]; problems: PasteProblem[]; ignored: string[]; header: boolean; bandAsSides?: BandAsSides; converted?: string[] }
  /** No header and more than four columns (or fewer than three): ask for a mapping. */
  | { kind: 'needs-mapping'; cells: string[][] }
  | { kind: 'empty' };

/** A column → field mapping; null skips the column. */
export type Mapping = (Field | null)[];

const numbersIn = (cells: string[]) => cells.filter((c) => parseNumber(flattenCell(c)) !== null).length;

/** The mapping a header row gives, or null when the first row is not a header. A row is a header
 *  when it names the length or the width, or at least two known fields, and has fewer numbers than
 *  names: «600, 400, 2, 縦» is a part whose grain runs along, not a heading «縦» (length). */
export function headerMapping(first: string[], lang: Lang = headerLangs(first)[0]): Mapping | null {
  const fields = first.map((c) => headerField(c, lang));
  const known = fields.filter((f) => f !== null);
  if (numbersIn(first) >= known.length) return null;
  const hasSize = known.includes('length') || known.includes('width');
  if (!hasSize && known.length < 2) return null;
  // One column per field: a second column with the same field is not read (parsePaste reports it).
  return fields.map((f, i) => (f !== null && fields.indexOf(f) < i ? null : f));
}

/** The columns a header paste does not read, named for the manager: unknown headers, a second
 *  column of the same field, and columns that hold data under no header (or past the last one). */
export function droppedColumns(
  header: string[],
  mapping: readonly unknown[],
  data: string[][],
  known: (cell: string) => unknown = (c) => headerField(c),
): string[] {
  const out: string[] = [];
  const width = Math.max(header.length, ...data.map((r) => r.length));
  for (let i = 0; i < width; i++) {
    if (mapping[i]) continue;
    const name = flattenCell(header[i] ?? '');
    if (name !== '') {
      out.push(known(header[i]) !== null ? tr`${name} (повтор)` : name);
    } else if (data.some((r) => (r[i] ?? '') !== '')) {
      out.push(tr`стовпець ${i + 1} без назви`);
    }
  }
  return out;
}

/** The fixed order of a paste without a header: length, width, quantity, and optionally grain. */
export function positionalMapping(columns: number): Mapping | null {
  if (columns === 3) return ['length', 'width', 'qty'];
  if (columns === 4) return ['length', 'width', 'qty', 'grain'];
  return null;
}

/** Band types as the paste knows them: a «Кромка» cell names one by its name (or id). */
export type KnownBand = { id: string; name: string };

/** `bands`: the catalogue's band types, to tell a «Кромка» column of side letters from band names
 *  (applyMapping). */
export function parsePaste(text: string, bands: readonly KnownBand[] = []): PasteResult {
  // Blank lines are kept (and skipped by applyMapping) so that problems name the pasted line.
  const all = splitClipboard(text);
  const first = all.findIndex((r) => r.some((c) => c !== ''));
  if (first < 0) return { kind: 'empty' };
  const [lang] = headerLangs(all[first]);
  const header = headerMapping(all[first], lang);
  if (header) {
    const data = all.slice(first + 1);
    const ignored = droppedColumns(all[first], header, data, (c) => headerField(c, lang));
    const { rows, problems, bandAsSides, converted } = applyMapping(data, header, first + 2, bands, all[first]);
    return { kind: 'rows', rows, problems, ignored, header: true, ...(bandAsSides ? { bandAsSides } : {}), ...(converted ? { converted } : {}) };
  }
  const cells = all.filter((r) => r.some((c) => c !== ''));
  const width = Math.max(...cells.map((r) => r.length));
  // Excel pads short rows with nothing; trailing empty columns do not count.
  let used = width;
  while (used > 0 && cells.every((r) => (r[used - 1] ?? '') === '')) used--;
  const positional = positionalMapping(used);
  if (!positional) return { kind: 'needs-mapping', cells };
  const { rows, problems } = applyMapping(all.slice(first), positional, first + 1);
  return { kind: 'rows', rows, problems, ignored: [], header: false };
}

/** The columns a paste without known headers most likely holds, for the column dialog to start
 *  from: the first three columns of numbers are «Довжина», «Ширина», «Кількість». A column counting
 *  1, 2, 3… is the row number, not a size. The first row is left out of the judgement when it has
 *  text where the numbers are (`skipFirst`: a header the app does not know). */
export function guessMapping(cells: string[][]): { mapping: Mapping; skipFirst: boolean } {
  const width = Math.max(0, ...cells.map((r) => r.length));
  const mapping: Mapping = Array.from({ length: width }, () => null);
  const data = cells.length > 1 ? cells.slice(1) : cells;
  const numbersIn = (col: number) => data.map((r) => (r[col] ?? '').trim()).filter((v) => v !== '').map(parseNumber);
  const numeric: number[] = [];
  for (let c = 0; c < width; c++) {
    const nums = numbersIn(c);
    if (!nums.length || nums.some((n) => n === null)) continue;
    // The first row counts too when it holds a number there (it is data, not a header).
    const first = cells.length > 1 ? parseNumber((cells[0][c] ?? '').trim()) : null;
    const vals = (first !== null ? [first, ...nums] : nums) as number[];
    // A running number: whole numbers, each one more than the one before.
    const counting = vals.length > 1 && vals.every((v, i) => Number.isInteger(v) && (i === 0 || v === vals[i - 1] + 1));
    if (!counting) numeric.push(c);
  }
  const fields: Field[] = ['length', 'width', 'qty'];
  numeric.slice(0, 3).forEach((c, i) => (mapping[c] = fields[i]));
  const head = cells[0] ?? [];
  const chosen = numeric.slice(0, 3);
  const skipFirst =
    cells.length > 1 && chosen.length > 0 && chosen.some((c) => (head[c] ?? '').trim() !== '' && parseNumber(head[c]) === null);
  return { mapping, skipFirst };
}

/** A «Кромка» column of side letters (ДДКК, ДД, 2Д…) with no «Кромки» column beside it, and no
 *  cell naming a known band: the person meant the sides. The rows take them, with the catalogue's
 *  first band. Anything else keeps SPEC 6.4's rule (a «Кромка» cell is a band's name). */
function bandLettersAsSides(rows: PastedPart[], mapping: Mapping, bands: readonly KnownBand[], langs: readonly Lang[]): BandAsSides | null {
  if (!bands.length || !mapping.includes('band') || mapping.includes('sides')) return null;
  const values = rows.map((r) => r.band).filter((v): v is string => v !== null && v !== '');
  if (!values.length || !values.some((v) => isSideLetters(v, langs)) || values.some((v) => parseSideCounts(v, langs) === null)) return null;
  const known = (v: string) => bands.some((b) => sameItem(b, v) || b.id === v);
  if (values.some(known)) return null;
  const band = bands[0].name;
  for (const r of rows) {
    const c = r.band ? parseSideCounts(r.band, langs) : null;
    if (!c) continue;
    r.sides = sidesFor(c, r.length, r.width);
    r.band = c.long + c.short > 0 ? band : null;
  }
  return { letters: [...new Set(values.map((v) => v.replace(/\s+/g, '')))].slice(0, 3), band };
}

/** Reads rows through a mapping. `firstLine` is the pasted line number of `cells[0]`; `bands` as
 *  in parsePaste; `header`: the row of column names, for the units of the sizes (headerUnit) and the
 *  language of the words and side letters (tableLangs). */
export function applyMapping(
  cells: string[][],
  mapping: Mapping,
  firstLine = 1,
  bands: readonly KnownBand[] = [],
  header: string[] = [],
): { rows: PastedPart[]; problems: PasteProblem[]; bandAsSides?: BandAsSides; converted?: string[] } {
  const units = header.map(headerUnit);
  const langs = header.length ? headerLangs(header) : [i18n.lang];
  const rows: PastedPart[] = [];
  const problems: PasteProblem[] = [];
  cells.forEach((r, i) => {
    const line = firstLine + i;
    if (r.every((c) => c === '')) return;
    const row: PastedPart = {
      length: null,
      width: null,
      qty: null,
      material: null,
      grain: null,
      band: null,
      sides: null,
      order: '',
      client: '',
      note: '',
    };
    // Assigned inside the callback below: the cast keeps TypeScript from narrowing it to null.
    let sides = null as SideCounts | null;
    mapping.forEach((field, ci) => {
      if (!field) return;
      const raw = (r[ci] ?? '').trim();
      switch (field) {
        case 'length':
        case 'width':
        case 'qty': {
          if (raw === '') return;
          const n = parseNumber(raw);
          if (n === null) {
            problems.push({ line, message: tr`«${FIELD_LABELS[field]}»: не число «${flattenCell(raw)}»` });
            return;
          }
          // Sizes are kept to 0.1 mm: a 0.04 mm that rounds to 0 is refused here, not let in as 0.
          const v = field === 'qty' ? n : Math.round(n * (units[ci] ?? 1) * 10) / 10;
          if (v <= 0) {
            problems.push({ line, message: tr`«${FIELD_LABELS[field]}»: має бути більше нуля, а не «${raw}»` });
            return;
          }
          if (field === 'qty' && !Number.isInteger(n)) {
            problems.push({ line, message: tr`«Кількість»: не ціле число «${raw}»` });
            return;
          }
          if (field === 'qty' && n > MAX_QTY) {
            problems.push({ line, message: tooMany(raw) });
            return;
          }
          if (field !== 'qty' && v > MAX_MM) {
            problems.push({ line, message: tooBig(FIELD_LABELS[field], raw) });
            return;
          }
          row[field] = v;
          return;
        }
        case 'grain':
        case 'turn': {
          const g = field === 'grain' ? parseGrain(raw, langs[0]) : parseTurn(raw, langs[0]);
          if (raw !== '' && g === null) problems.push({ line, message: tr`«${FIELD_LABELS[field]}»: невідоме значення «${raw}»` });
          // With both «Волокно» and «Поворот» mapped, a blank one leaves what the other said.
          if (raw !== '') row.grain = g;
          return;
        }
        case 'sides': {
          sides = parseSideCounts(raw, langs);
          if (sides === null) problems.push({ line, message: tr`«${FIELD_LABELS.sides}»: невідоме значення «${flattenCell(raw)}»` });
          return;
        }
        // Text cells: a line break inside a cell (Alt+Enter) becomes a space.
        case 'material':
          row.material = raw === '' ? null : flattenCell(raw);
          return;
        case 'band':
          row.band = raw === '' ? null : flattenCell(raw);
          return;
        default:
          row[field] = flattenCell(raw);
      }
    });
    // «Д»/«К» are the long and short sides: which of Довжина/Ширина is long is known only now,
    // after every column of the row is read.
    if (sides) {
      row.sides = sidesFor(sides, row.length, row.width);
      if (sides.long !== sides.short && (row.length === null || row.width === null)) {
        problems.push({ line, message: tr`«${FIELD_LABELS.sides}»: без довжини і ширини невідомо, які сторони довгі` });
      }
    }
    rows.push(row);
  });
  const bandAsSides = bandLettersAsSides(rows, mapping, bands, langs);
  const converted = convertedColumns(header, mapping, PART_SIZES);
  return { rows, problems, ...(bandAsSides ? { bandAsSides } : {}), ...(converted.length ? { converted } : {}) };
}

// ------------------------------------------------------------------------------------------------
// Stock rows (SPEC 6.2, 6.4): pasted into a material's «Задані листи».
// ------------------------------------------------------------------------------------------------

export type StockField =
  | 'length'
  | 'width'
  | 'qty'
  | 'trim'
  | 'trimLeft'
  | 'trimTop'
  | 'trimRight'
  | 'trimBottom'
  | 'material'
  | 'priority'
  | 'note';

const STOCK_HEADERS: Record<StockField, string[]> = {
  length: HEADERS.length,
  width: HEADERS.width,
  qty: [...HEADERS.qty, 'листів', 'кількістьлистів'],
  // One value for every side, or four: left, top, right, bottom (Л/В/П/Н).
  trim: ['обрізка', 'обрізкалвпн', 'обрезка', 'trim'],
  trimLeft: ['обрізказліва', 'обрізкал', 'зліва', 'л', 'обрезкаслева', 'слева', 'left', 'trimleft'],
  trimTop: ['обрізказверху', 'обрізкав', 'зверху', 'в', 'обрезкасверху', 'сверху', 'top', 'trimtop'],
  trimRight: ['обрізкасправа', 'обрізкап', 'справа', 'п', 'обрезкасправа', 'right', 'trimright'],
  trimBottom: ['обрізказнизу', 'обрізкан', 'знизу', 'н', 'обрезкаснизу', 'снизу', 'bottom', 'trimbottom'],
  material: HEADERS.material,
  priority: ['пріоритет', 'приоритет', 'priority'],
  note: HEADERS.note,
};

const stockIndex = wordIndex(STOCK_HEADERS);
const stockLangs = tableLangs(STOCK_HEADERS);

export function stockHeaderField(cell: string, lang: Lang = i18n.lang): StockField | null {
  return matchHeader(cell, stockIndex(lang));
}

/** A stock header row names the length or the width, or at least two known columns, and has fewer
 *  numbers than names. */
function stockHeaderRow(cells: string[], lang: Lang): boolean {
  const known = cells.map((c) => stockHeaderField(c, lang)).filter((f) => f !== null);
  if (numbersIn(cells) >= known.length) return false;
  return known.includes('length') || known.includes('width') || known.length >= 2;
}

const STOCK_LABELS = texts<Record<'length' | 'width' | 'qty', string>>(() => ({
  length: tr`Довжина`,
  width: tr`Ширина`,
  qty: tr`Кількість`,
}));

const TRIM_SIDES: [StockField, keyof Trim4][] = [
  ['trimLeft', 'left'],
  ['trimTop', 'top'],
  ['trimRight', 'right'],
  ['trimBottom', 'bottom'],
];

const TRIM_ERROR: Record<keyof Trim4, (cell: string) => string> = {
  left: (cell) => tr`«Обрізка зліва»: не число мм «${cell}»`,
  top: (cell) => tr`«Обрізка зверху»: не число мм «${cell}»`,
  right: (cell) => tr`«Обрізка справа»: не число мм «${cell}»`,
  bottom: (cell) => tr`«Обрізка знизу»: не число мм «${cell}»`,
};

/** A pasted stock row. A size, quantity or trim side left `undefined` had no column (it takes the
 *  material's default); `null` is a blank or wrong cell (the row stays invalid and is marked). */
export interface PastedStock {
  /** 1-based pasted row. */
  line: number;
  length?: number | null;
  width?: number | null;
  qty?: number | null;
  trim: Partial<Trim4>;
  /** Material name as typed, or null when the column is absent or blank. */
  material: string | null;
  note: string;
}

export interface StockPasteResult {
  rows: PastedStock[];
  problems: PasteProblem[];
  /** Columns not read, named for the manager. */
  ignored: string[];
  header: boolean;
  /** Size and trim columns read from cm or m into mm, named for the message. */
  converted?: string[];
}

const STOCK_SIZES: ReadonlySet<unknown> = new Set<StockField>(['length', 'width', 'trim', 'trimLeft', 'trimTop', 'trimRight', 'trimBottom']);

/** One trim value or four (left, top, right, bottom), separated by spaces or slashes; `unit`: the
 *  column's unit in mm. */
function parseTrim(raw: string, unit: number): Partial<Trim4> | null {
  const parts = raw.split(/[\s/|]+/).filter((x) => x !== '');
  const nums = parts.map((x) => scaled(parseNumber(x), unit));
  if (nums.some((n) => n === null || n < 0 || n > MAX_MM)) return null;
  const v = nums as number[];
  if (v.length === 1) return { left: v[0], top: v[0], right: v[0], bottom: v[0] };
  if (v.length === 4) return { left: v[0], top: v[1], right: v[2], bottom: v[3] };
  return null;
}

/** Stock rows from clipboard or CSV text: by header (Довжина, Ширина, Кількість, Обрізка as one
 *  value or four, or Обрізка зліва/зверху/справа/знизу, Матеріал, Примітка), in any order; without
 *  a header row only as length, width (and quantity). «Пріоритет» has no place in the stock rows
 *  yet and is reported as not read. */
export function parseStockClipboard(text: string): StockPasteResult {
  const all = splitClipboard(text);
  const first = all.findIndex((r) => r.some((c) => c !== ''));
  if (first < 0) return { rows: [], problems: [], ignored: [], header: false };
  const [lang] = stockLangs(all[first]);
  const fields = all[first].map((c) => stockHeaderField(c, lang));
  const isHeader = stockHeaderRow(all[first], lang);
  let mapping: (StockField | null)[];
  let data: string[][];
  let firstLine: number;
  let ignored: string[] = [];
  const units = isHeader ? all[first].map(headerUnit) : [];
  if (isHeader) {
    mapping = fields.map((f, i) => (f !== null && fields.indexOf(f) < i ? null : f));
    data = all.slice(first + 1);
    firstLine = first + 2;
    ignored = droppedColumns(all[first], mapping, data, (c) => stockHeaderField(c, lang));
    const p = mapping.indexOf('priority');
    if (p >= 0) {
      ignored.push(tr`${flattenCell(all[first][p])} (у листів немає пріоритету)`);
      mapping[p] = null;
    }
  } else {
    const cells = all.filter((r) => r.some((c) => c !== ''));
    let used = Math.max(...cells.map((r) => r.length));
    while (used > 0 && cells.every((r) => (r[used - 1] ?? '') === '')) used--;
    if (used !== 2 && used !== 3) {
      return {
        rows: [],
        problems: [
          {
            line: first + 1,
            message: tr`без рядка назв вставляються лише 2–3 стовпці (довжина, ширина, кількість), а тут ${used}. Додайте в першому рядку назви: «Довжина», «Ширина», «Кількість», «Обрізка»…`,
          },
        ],
        ignored: [],
        header: false,
      };
    }
    mapping = used === 3 ? ['length', 'width', 'qty'] : ['length', 'width'];
    data = all.slice(first);
    firstLine = first + 1;
  }

  const rows: PastedStock[] = [];
  const problems: PasteProblem[] = [];
  data.forEach((r, i) => {
    const line = firstLine + i;
    if (r.every((c) => c === '')) return;
    const row: PastedStock = { line, trim: {}, material: null, note: '' };
    let sideTrim: Partial<Trim4> = {};
    mapping.forEach((field, ci) => {
      if (!field) return;
      const raw = r[ci] ?? '';
      switch (field) {
        case 'length':
        case 'width':
        case 'qty': {
          const label = STOCK_LABELS[field];
          if (raw === '') {
            problems.push({ line, message: tr`порожня «${label}»` });
            row[field] = null;
            return;
          }
          const n = field === 'qty' ? parseNumber(raw) : scaled(parseNumber(raw), units[ci] ?? 1);
          if (n === null || n <= 0) {
            problems.push({ line, message: n === null ? tr`«${label}»: не число «${flattenCell(raw)}»` : tr`«${label}»: має бути більше нуля, а не «${flattenCell(raw)}»` });
            row[field] = null;
            return;
          }
          if (field === 'qty' && !Number.isInteger(n)) {
            problems.push({ line, message: tr`«Кількість»: не ціле число «${raw}»` });
            row[field] = null;
            return;
          }
          if (field === 'qty' && n > MAX_QTY) {
            problems.push({ line, message: tooMany(raw) });
            row[field] = null;
            return;
          }
          if (field !== 'qty' && n > MAX_MM) {
            problems.push({ line, message: tooBig(label, raw) });
            row[field] = null;
            return;
          }
          row[field] = field === 'qty' ? n : Math.round(n * 10) / 10;
          return;
        }
        case 'trim': {
          if (raw === '') return;
          const t = parseTrim(raw, units[ci] ?? 1);
          if (t === null) problems.push({ line, message: tr`«Обрізка»: потрібне одне число або чотири (Л В П Н), а не «${flattenCell(raw)}»` });
          else row.trim = { ...t, ...row.trim };
          return;
        }
        case 'trimLeft':
        case 'trimTop':
        case 'trimRight':
        case 'trimBottom': {
          if (raw === '') return;
          const side = TRIM_SIDES.find(([f]) => f === field)![1];
          const n = scaled(parseNumber(raw), units[ci] ?? 1);
          if (n === null || n < 0 || n > MAX_MM) problems.push({ line, message: TRIM_ERROR[side](flattenCell(raw)) });
          else sideTrim = { ...sideTrim, [side]: n };
          return;
        }
        case 'material':
          row.material = raw === '' ? null : flattenCell(raw);
          return;
        case 'note':
          row.note = flattenCell(raw);
          return;
        case 'priority':
          return;
      }
    });
    // A side's own column wins over the one-value «Обрізка».
    row.trim = { ...row.trim, ...sideTrim };
    rows.push(row);
  });
  const converted = isHeader ? convertedColumns(all[first], mapping, STOCK_SIZES) : [];
  return { rows, problems, ignored, header: isHeader, ...(converted.length ? { converted } : {}) };
}

/** Stock rows of `material` from pasted rows: a missing column takes the material's full-sheet
 *  size, its trim and one sheet. A row naming another material is not added; it is returned in
 *  `skipped` with its line. */
export function stockRowsFromPaste(
  pasted: PastedStock[],
  material: MaterialDef,
): { rows: StockRowDef[]; skipped: PasteProblem[] } {
  const rows: StockRowDef[] = [];
  const skipped: PasteProblem[] = [];
  for (const r of pasted) {
    if (r.material !== null && !sameItem(material, r.material)) {
      skipped.push({ line: r.line, message: tr`матеріал «${r.material}», а не «${material.name}»: не вставлено` });
      continue;
    }
    rows.push({
      id: newId('s'),
      length: r.length === undefined ? material.length : r.length,
      width: r.width === undefined ? material.width : r.width,
      qty: r.qty === undefined ? 1 : r.qty,
      trim: { ...material.trim, ...r.trim },
      note: r.note,
    });
  }
  return { rows, skipped };
}
