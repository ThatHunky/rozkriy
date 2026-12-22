// What the tables do with typed text: a number cell's entry, a settings field's number, and the
// part rows as tab-separated text for the clipboard. Pure, so it is tested without a page.

import { tr } from './i18n.svelte';
import { type BandType, type MaterialDef, type PartRow, type Project, type Trim4 } from './model';
import { FIELD_LABELS, parseNumber } from './paste';
import { MAX_MM, MAX_QTY } from './model';
import { plainMm, typedNumber } from './format';
import { stockSizeIsValid } from './job';
import { shortcutKey } from './platform';
// «Д» a long side, «К» a short one, by the row's own sizes: the paste reads them back the same way.
import { GRAIN_TEXT, sidesText } from './report';

export type NumField = 'length' | 'width' | 'qty';

export interface CellEntry {
  /** What the model keeps: the number, or null for an empty or a wrong entry. */
  value: number | null;
  /** The text is not a valid entry: the cell keeps showing it, red, and the row is not ready. */
  bad: boolean;
}

/** A size or quantity typed into the parts table. A wrong entry (0, a fraction of a piece, text, a
 *  negative size) is stored as null, never as the previous value, so the row is not calculated
 *  with a number the cell no longer shows. Sizes keep 0.1 mm. */
export function parseCell(field: NumField, text: string): CellEntry {
  if (text.trim() === '') return { value: null, bad: false };
  const n = parseNumber(text);
  if (n === null || n <= 0) return { value: null, bad: true };
  if (field === 'qty') return Number.isInteger(n) && n <= MAX_QTY ? { value: n, bad: false } : { value: null, bad: true };
  // Kept to 0.1 mm; a size that rounds to 0 is wrong, not 0.
  const v = Math.round(n * 10) / 10;
  return v > 0 && v <= MAX_MM ? { value: v, bad: false } : { value: null, bad: true };
}

/** A number typed into Settings: «2 440» is 2440, «4,5» is 4.5. null when it is not a number or out
 *  of range (`positive`: above 0; otherwise 0 and up): the field keeps its old value and turns red. */
export function parseSettingNumber(text: string, positive = false): number | null {
  const n = parseNumber(text);
  if (n === null || n < 0 || (positive && n === 0) || n > MAX_MM) return null;
  return n;
}

/** A part too big for every sheet of its material, said on the cell that is too big. A warning
 *  while typing: the row still counts, and the calculation lists it as not placed. */
export interface Oversize {
  length?: string;
  width?: string;
}

interface SheetSize {
  /** Full sheet, mm. */
  length: number;
  width: number;
  /** Less the trims: what a part can take. */
  workLength: number;
  workWidth: number;
}

/** `kerf`: taken off beside each trim too when the trims do not include it (the engine's work area). */
function sheetSize(length: number, width: number, trim: Trim4, kerf: number): SheetSize {
  const side = (t: number) => (t > 0 ? t + kerf : Math.max(0, t));
  return { length, width, workLength: length - side(trim.left) - side(trim.right), workWidth: width - side(trim.top) - side(trim.bottom) };
}

/** The sheets a row's material can be cut from: its full sheet when «скільки потрібно» is on (or no
 *  stock is set), and every stock row with a size. */
function sheetsOf(material: MaterialDef, project: Pick<Project, 'stock' | 'options'>): SheetSize[] {
  const stock = project.stock.find((s) => s.material === material.id);
  const kerf = project.options.trimIncludesKerf ? 0 : material.kerf;
  const out: SheetSize[] = [];
  if (!stock || stock.unlimited) out.push(sheetSize(material.length, material.width, material.trim, kerf));
  for (const r of stock?.rows ?? []) {
    if (stockSizeIsValid(r.length) && stockSizeIsValid(r.width)) out.push(sheetSize(r.length!, r.width!, r.trim, kerf));
  }
  return out;
}

/** Whether a row is bigger than any sheet of its material, judged as the engine would: both ways
 *  when its grain lets it turn (or the material has no grain), as typed otherwise. Trims count. */
export function oversize(r: Pick<PartRow, 'material' | 'length' | 'width' | 'grain'>, project: Pick<Project, 'materials' | 'stock' | 'options'>): Oversize {
  const len = r.length;
  const wid = r.width;
  if (len == null || wid == null || len <= 0 || wid <= 0) return {};
  const material = project.materials.find((m) => m.id === r.material);
  if (!material) return {};
  const sheets = sheetsOf(material, project);
  if (!sheets.length) return {};
  const turnable = r.grain !== 'along' || !material.grain;
  const fits = (s: SheetSize) => (len <= s.workLength && wid <= s.workWidth) || (turnable && wid <= s.workLength && len <= s.workWidth);
  if (sheets.some(fits)) return {};

  // The words for a size against one side of the sheet: the sheet itself, or its trimmed size.
  const over = (field: 'length' | 'width', size: number, full: number, work: number) => {
    if (field === 'length') return size > full ? tr`Довша за лист ${plainMm(full)} мм` : tr`Довша, ніж лист після обрізки: ${plainMm(work)} мм`;
    return size > full ? tr`Ширша за лист ${plainMm(full)} мм` : tr`Ширша, ніж лист після обрізки: ${plainMm(work)} мм`;
  };
  const out: Oversize = {};
  if (!turnable) {
    const l = sheets.reduce((a, s) => (s.workLength > a.workLength ? s : a));
    const w = sheets.reduce((a, s) => (s.workWidth > a.workWidth ? s : a));
    if (len > l.workLength) out.length = over('length', len, l.length, l.workLength);
    if (wid > w.workWidth) out.width = over('width', wid, w.width, w.workWidth);
    return out;
  }
  // Turnable: the part's longer side against the sheets' longer sides, its shorter one against
  // their shorter sides.
  const big = (s: SheetSize) => Math.max(s.workLength, s.workWidth);
  const small = (s: SheetSize) => Math.min(s.workLength, s.workWidth);
  const longField: 'length' | 'width' = len >= wid ? 'length' : 'width';
  const shortField: 'length' | 'width' = longField === 'length' ? 'width' : 'length';
  const longest = sheets.reduce((a, s) => (big(s) > big(a) ? s : a));
  const widest = sheets.reduce((a, s) => (small(s) > small(a) ? s : a));
  if (Math.max(len, wid) > big(longest)) {
    out[longField] = over(longField, Math.max(len, wid), Math.max(longest.length, longest.width), big(longest));
  } else if (Math.min(len, wid) > small(widest)) {
    out[shortField] = over(shortField, Math.min(len, wid), Math.min(widest.length, widest.width), small(widest));
  }
  return out;
}

/** Columns of the copied rows: the headers paste reads back (SPEC 6.4), in the table's order. */
export const copyHeaders = (): string[] => [
  FIELD_LABELS.material,
  FIELD_LABELS.length,
  FIELD_LABELS.width,
  FIELD_LABELS.qty,
  FIELD_LABELS.grain,
  FIELD_LABELS.band,
  FIELD_LABELS.sides,
  FIELD_LABELS.order,
  FIELD_LABELS.client,
  FIELD_LABELS.note,
];

const num = typedNumber;
// A tab or a line break inside a cell would split it in Excel and in our own paste. A text that
// starts like a formula (a note «=2 шт» from someone else's file) is pasted into Excel as text:
// the apostrophe Excel itself uses for that; our paste takes it off again (paste.ts flattenCell).
// A cell that starts with a quote is read as a quoted one (by Excel too), so it is written as one,
// its own quotes doubled: the client «"Дуб"» keeps its quotes and never swallows the next cell.
const text = (s: string) => {
  const t = s.replace(/[\t\r\n]+/g, ' ').replace(/^(?=[=+\-@])/, "'");
  return /^ *"/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** Part rows as tab-separated text with a header row: pastes into Excel and back into this table. */
export function rowsToTsv(rows: PartRow[], materials: MaterialDef[], bands: BandType[]): string {
  const lines = [copyHeaders().join('\t')];
  for (const r of rows) {
    const band = r.band ? (bands.find((b) => b.id === r.band)?.name ?? r.band) : '';
    lines.push(
      [
        text(materials.find((m) => m.id === r.material)?.name ?? ''),
        num(r.length),
        num(r.width),
        num(r.qty),
        GRAIN_TEXT[r.grain],
        text(band),
        band ? sidesText(r) : '',
        text(r.order),
        text(r.client),
        text(r.note),
      ].join('\t'),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

/** Which edge a key typed on the «Сторони» cell adds: the language's own letters for a long and a
 *  short side, as typed (without its accent: Latvian «Ī» is the I key), or by the key's place when
 *  the keyboard is switched to another alphabet. */
export function sideOfKey(e: Pick<KeyboardEvent, 'key' | 'code'>): 'long' | 'short' | null {
  const base = (c: string) => c.normalize('NFD').charAt(0).toUpperCase();
  const long = tr`Д`;
  const short = tr`К`;
  for (const c of [e.key, shortcutKey(e)]) {
    if (c.length !== 1) continue;
    if (base(c) === base(long)) return 'long';
    if (base(c) === base(short)) return 'short';
  }
  // The Cyrillic letters' places on a keyboard that is switched to Latin letters.
  if (long === 'Д' && e.code === 'KeyL') return 'long';
  if (short === 'К' && e.code === 'KeyR') return 'short';
  return null;
}
