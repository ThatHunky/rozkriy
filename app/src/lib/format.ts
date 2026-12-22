// Number formats: millimetres as typed (one decimal at most), metres and square metres shown, with
// the chosen language's decimal mark.

import { keepSizes, localeTag, numberMarks, pluralForm, texts, tr } from './i18n.svelte';
import type { ECut, ESide } from './engine-types';

// Numbers look the same in every language but for the decimal mark. Thousands always stand apart by
// a no-break space, never by a comma or a dot: «1,250» or «1.250» on a map could be read as a
// millimetre and a quarter, and «2 800» never breaks inside on screen.
const NBSP = '\u00a0';
const GROUP = /[\u00a0\u202f]/g;
const formats = new Map<string, Intl.NumberFormat>();

/** A number in the chosen language, with `min` to `max` decimals. */
export function number(v: number, max = 0, min = 0): string {
  const key = `${min}-${max}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: true })));
  const text = f.format(v).replace(GROUP, NBSP);
  const { decimal } = numberMarks();
  return decimal === ',' ? text : text.replace(',', decimal);
}

/** A number as a table's cell holds it, and as Excel takes it: no thousands apart. */
export function typedNumber(v: number | null): string {
  return v == null ? '' : String(v).replace('.', numberMarks().decimal);
}

/** A length in 0.1 mm as millimetres: «600», «600,5». */
export function mm(len: number): string {
  return number(len / 10, 1);
}

/** A size «2500 × 1250». */
export function size(w: number, h: number): string {
  return keepSizes(`${mm(w)} × ${mm(h)}`);
}

/** Whether a name already says a sheet's size («ФК 18 мм 2500×1250» for 2500 × 1250, either way
 *  round, with «×», «x», «х» or «*» and any spaces), so a list need not repeat it. Sizes in 0.1 mm. */
export function nameHasSize(name: string, w: number, h: number): boolean {
  const num = (t: string) => Math.round(Number(t.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')) * 10);
  // A number: thousands in groups of three after a space («2 800»), or digits alone; a decimal part.
  const n = '(\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3})+|\\d+)(?:[.,]\\d+)?';
  const pair = new RegExp(`(?<![\\d.,])(${n})\\s*[×xх*]\\s*(${n})(?![\\d.,]*\\d)`, 'giu');
  for (const m of name.matchAll(pair)) {
    const a = num(m[1]);
    const b = num(m[3]);
    if ((a === w && b === h) || (a === h && b === w)) return true;
  }
  return false;
}

/** An area in 0.01 mm² as m² with two decimals. */
export function m2(area: number): string {
  return number(area / 1e8, 2, 2);
}

/** A length in 0.1 mm as metres with one decimal. */
export function m(len: number): string {
  return number(len / 10000, 1, 1);
}

export function pct(p: number): string {
  return `${number(p, 1, 1)} %`;
}

/** The form of a noun after a count: `forms` is the Ukrainian [1, 2–4, 5+], as «різ», «різи»,
 *  «різів», by which another language's own forms are found (i18n.pluralForm). In Ukrainian 11–14 take
 *  the last form; a fraction takes the second («2,5 метра»). */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const other = pluralForm(n, forms.join('|'));
  if (other !== undefined) return other;
  if (!Number.isInteger(n)) return forms[1];
  const a = Math.abs(n);
  const ten = a % 10;
  const hundred = a % 100;
  if (ten === 1 && hundred !== 11) return forms[0];
  if (ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)) return forms[1];
  return forms[2];
}

/** A count with its noun: «1 різ», «3 різи», «12 різів». */
export function count(n: number, forms: readonly [string, string, string]): string {
  return `${n} ${plural(n, forms)}`;
}

/** Noun forms the screens count with. */
export const NOUNS = {
  cut: ['різ', 'різи', 'різів'],
  sheet: ['лист', 'листи', 'листів'],
  row: ['рядок', 'рядки', 'рядків'],
  part: ['деталь', 'деталі', 'деталей'],
} as const satisfies Record<string, readonly [string, string, string]>;

/** A name in the language's quotation marks. */
export const quoted = (name: string): string => tr`«${name}»`;

/** A plain millimetre value from the tables (already in mm). */
export function plainMm(v: number | null): string {
  return v == null ? '' : number(v, 1);
}

const TRIM_TEXT = texts<Record<ESide, string>>(() => ({ Left: tr`обрізка зліва`, Top: tr`обрізка зверху`, Right: tr`обрізка справа`, Bottom: tr`обрізка знизу` }));

/** One row of the sawyer's cut sequence, as the screen and the printout show it. */
export interface CutCells {
  /** The piece being cut, «лист» for a trim of the whole sheet. */
  piece: string;
  /** «обрізка зліва», «поздовжній» (along the sheet's length) or «поперечний». */
  kind: string;
  /** Where to set the fence: from the edge of the piece being cut. */
  offset: string;
  length: string;
  /** A trim narrower than the blade: the blade runs partly in the air and the offset shows 0. */
  inAir: boolean;
}

/** The cells of one cut. Positions are measured from the edge of the piece being cut (what the
 *  fence is set to); a trim narrower than the blade has a negative offset, shown as 0. */
export function cutCells(c: ECut): CutCells {
  const trim = 'Trim' in c.kind;
  return {
    piece: trim ? tr`лист` : size(c.piece.w, c.piece.h),
    kind: 'Trim' in c.kind ? TRIM_TEXT[c.kind.Trim.side] : c.line === 'Horizontal' ? tr`поздовжній` : tr`поперечний`,
    offset: c.line === 'Vertical' ? tr`${mm(Math.max(0, c.offset))} від лів.` : tr`${mm(Math.max(0, c.offset))} від верх.`,
    length: mm(c.length),
    inAir: c.offset < 0,
  };
}

/** The heading of a stage in the cut sequence. */
export function stageLabel(stage: number): string {
  return stage === 0 ? tr`Обрізка країв` : tr`Етап ${stage}`;
}

/** Cuts grouped by stage, in order. */
export function cutStages(cuts: ECut[]): { stage: number; cuts: { n: number; cut: ECut }[] }[] {
  const out: { stage: number; cuts: { n: number; cut: ECut }[] }[] = [];
  cuts.forEach((cut, i) => {
    let g = out[out.length - 1];
    if (!g || g.stage !== cut.stage) {
      g = { stage: cut.stage, cuts: [] };
      out.push(g);
    }
    g.cuts.push({ n: i + 1, cut });
  });
  return out;
}

export function dateText(iso: string): string {
  const d = iso ? new Date(iso) : new Date();
  return d.toLocaleDateString(localeTag(), { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(BIDI, '');
}

/** The marks Arabic dates carry for the writing direction: they print as nothing. */
const BIDI = /[\u200e\u200f\u061c]/g;

export function dateTimeText(iso: string): string {
  return new Date(iso).toLocaleString(localeTag()).replace(BIDI, '');
}

/** A file name proposed for a save, a printout or an export: what names the job (the project file's
 *  name, else its title, order and client), and for a printout or export the time of the
 *  calculation to the second, so maps of different jobs and of different calculations (two in one
 *  minute too) never share a name. The time is written with «-», as Windows forbids «:» in a name.
 *  «Кухня Петренко 21.12.2026 10-15-07.pdf»; with nothing to name the job, «Розкрій 21.12.2026 10-15-07.pdf». */
export function exportFileName(
  job: { title: string; order: string; client: string },
  filePath: string | null,
  ext: string,
  when: Date | null,
): string {
  const stem = filePath?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? '';
  const words = stem ? [stem] : [job.title, job.order, job.client].map((s) => s.trim()).filter((s, i, a) => s && a.indexOf(s) === i);
  let base = words.join(' ').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Cut by characters, not UTF-16 units, so an emoji is never split in two.
  const chars = Array.from(base);
  if (chars.length > 60) base = chars.slice(0, 60).join('').trim();
  base = base.replace(/[. ]+$/, '');
  if (!base) base = tr`Розкрій`;
  // Windows refuses a device name as a file name, with any extension («NUL.wwcut»).
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base += '_';
  if (when && !Number.isNaN(when.getTime())) {
    const two = (n: number) => String(n).padStart(2, '0');
    base += ` ${two(when.getDate())}.${two(when.getMonth() + 1)}.${when.getFullYear()} ${two(when.getHours())}-${two(when.getMinutes())}-${two(when.getSeconds())}`;
  }
  return `${base}.${ext}`;
}

/** A material's or band's name to compare by: letters and digits only, but a decimal mark between two
 *  digits stays («,» and «.» alike), so «ФК 1,5 мм» is not «ФК 15 мм». */
export function nameKey(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’'`ʼ]/g, '')
    .replace(/(\d)[.,](?=\d)/g, '$1·')
    .replace(/[^\p{L}\p{N}·]+/gu, '')
    .replace(/(?<!\d)·|·(?!\d)/g, '');
}
