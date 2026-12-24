// Tables derived from a calculation, shared by the screen, the printout and the XLSX export:
// sheet numbering, per-sheet part lists, the parts allocation and the summary.

import { keepSizes, named, texts, tr } from './i18n.svelte';
import type { EPattern, EPlacement, ESolution, ETotals } from './engine-types';
import type { XlsxBook } from './host';
import { fullSheetStockId } from './job';
import { type CalcResult, type Grain, type PartRow, type Project, type Settings, lengthIsLong } from './model';
import { UNPLACED_TEXT } from './texts';

export interface SheetGroup {
  pattern: EPattern;
  index: number;
  /** First and last sheet number this pattern stands for. */
  from: number;
  to: number;
}

/** Patterns numbered as sheets: a «×3» pattern is sheets 4–6. */
export function numberSheets(sol: ESolution): SheetGroup[] {
  let n = 1;
  return sol.patterns.map((pattern, index) => {
    const g = { pattern, index, from: n, to: n + pattern.copies - 1 };
    n += pattern.copies;
    return g;
  });
}

export function sheetLabel(g: SheetGroup): string {
  return g.from === g.to ? tr`Лист ${g.from}` : tr`Листи ${g.from}–${g.to}`;
}

export interface SheetPartLine {
  number: number;
  part: PartRow | undefined;
  partId: string;
  /** Size as typed (length × width), mm. */
  length: number;
  width: number;
  count: number;
  turned: number;
}

const indexes = new WeakMap<readonly { id: string }[], Map<string, { id: string }>>();

/** A list by id, built once per list (every sheet card, drawing and printed sheet asks). For the
 *  app's lists, which are never changed in place: an edit makes a new list. */
export function indexById<T extends { id: string }>(list: readonly T[]): Map<string, T> {
  let index = indexes.get(list) as Map<string, T> | undefined;
  if (!index) {
    index = new Map(list.map((x) => [x.id, x]));
    indexes.set(list, index);
  }
  return index;
}

/** The part rows by id. */
export function partIndex(parts: PartRow[]): Map<string, PartRow> {
  return indexById(parts);
}

/** The parts of one sheet, one line per part row, with how many lie on it and how many turned. */
export function sheetParts(placements: EPlacement[], parts: PartRow[], numbers: Record<string, number>): SheetPartLine[] {
  const by = new Map<string, SheetPartLine>();
  const rows = partIndex(parts);
  for (const pl of placements) {
    let line = by.get(pl.part);
    if (!line) {
      const part = rows.get(pl.part);
      line = {
        number: numbers[pl.part] ?? 0,
        part,
        partId: pl.part,
        length: (pl.rotated ? pl.h : pl.w) / 10,
        width: (pl.rotated ? pl.w : pl.h) / 10,
        count: 0,
        turned: 0,
      };
      by.set(pl.part, line);
    }
    line.count++;
    if (pl.rotated) line.turned++;
  }
  return [...by.values()].sort((a, b) => a.number - b.number);
}

/** Outdated maps may hold sheets of a material that has left the job: said in words, not by its id. */
export function materialName(project: Project, id: string): string {
  return keepSizes(project.materials.find((m) => m.id === id)?.name ?? tr`— немає в завданні —`);
}

export function bandName(settings: Settings, id: string): string {
  return settings.bands.find((b) => b.id === id)?.name ?? id;
}

/** A band's name for a narrow column: without a leading «Шпон» («Furnier», «Fornir»), which most of the catalogue's
 *  bands share («Шпон дуб 1 мм» → «дуб 1 мм»), so what tells them apart shows first. The full name
 *  goes in the tooltip. */
export function bandShortName(name: string): string {
  const veneer = named('Шпон').toLowerCase();
  const at = name.trimStart();
  const rest = at.toLowerCase().startsWith(`${veneer} `) ? at.slice(veneer.length).trimStart() : '';
  return rest.trim() ? rest : name;
}

export const GRAIN_TEXT = texts<Record<Grain, string>>(() => ({ along: tr`вздовж`, any: tr`байдуже`, group: tr`група` }));

/** How many long and how many short sides of a row are banded (SPEC 6.4): the long sides are the
 *  length's unless the row is wider than long. Judged on the row's own sizes, not on how a sheet
 *  turned it. */
function bandedSides(p: PartRow): { long: number; short: number } {
  const l = Number(p.sides.l1) + Number(p.sides.l2);
  const w = Number(p.sides.w1) + Number(p.sides.w2);
  return lengthIsLong(p.length, p.width) ? { long: l, short: w } : { long: w, short: l };
}

/** The banded sides as letters, the way they are pasted back: «Д» a long side, «К» a short one
 *  («Д Д К К»). */
export function sidesText(p: PartRow): string {
  const { long, short } = bandedSides(p);
  return [...Array<string>(long).fill(tr`Д`), ...Array<string>(short).fill(tr`К`)].join(' ');
}

/** The banded sides counted, for a narrow column: «2Д 2К», «Д К», «2Д». */
export function sidesShort(p: PartRow): string {
  const { long, short } = bandedSides(p);
  const one = (n: number, letter: string) => (n === 0 ? '' : n === 1 ? letter : `${n}${letter}`);
  return [one(long, tr`Д`), one(short, tr`К`)].filter(Boolean).join(' ');
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

function totalsRow(name: string, t: ETotals): (string | number)[] {
  return [
    name,
    t.stock_items,
    r2(t.stock_area / 1e8),
    r2(t.parts_area / 1e8),
    t.parts_count,
    r1(t.waste_percent),
    r1(t.cut_length / 10000),
    t.cut_count,
    t.unplaced_count,
  ];
}

/** The XLSX export (SPEC 6.3): parts, stock, allocation, summary, bands and unplaced parts. */
export function buildWorkbook(project: Project, result: CalcResult | null, settings: Settings): XlsxBook {
  const numbers = result?.numbers ?? {};
  const parts = {
    name: tr`Деталі`,
    columns: [
      { header: tr`№`, width: 6 },
      { header: tr`Матеріал`, width: 22 },
      { header: tr`Довжина, мм`, width: 12, format: '0.0' },
      { header: tr`Ширина, мм`, width: 12, format: '0.0' },
      { header: tr`Кількість`, width: 10 },
      { header: tr`Волокно`, width: 10 },
      { header: tr`Кромка`, width: 14 },
      { header: tr`Сторони`, width: 10 },
      { header: tr`Замовлення`, width: 14 },
      { header: tr`Клієнт`, width: 18 },
      { header: tr`Примітка`, width: 24 },
    ],
    rows: project.parts.map((p, i) => [
      i + 1,
      materialName(project, p.material),
      p.length,
      p.width,
      p.qty,
      GRAIN_TEXT[p.grain],
      p.band ? bandName(settings, p.band) : '',
      p.band ? sidesText(p) : '',
      p.order,
      p.client,
      p.note,
    ]),
  };
  const used = new Map((result?.solution.stock_use ?? []).map((u) => [u.stock, u.used]));
  const usedOf = (id: string) => (result ? (used.get(id) ?? 0) : null);
  const stockRows: (string | number | null)[][] = [];
  for (const m of project.materials) {
    const s = project.stock.find((x) => x.material === m.id);
    for (const r of s?.rows ?? []) {
      stockRows.push([materialName(project, m.id), r.length, r.width, r.qty, r.note, usedOf(r.id)]);
    }
    if (s ? s.unlimited : true) {
      stockRows.push([materialName(project, m.id), m.length, m.width, tr`скільки потрібно`, tr`цілі листи`, usedOf(fullSheetStockId(m.id))]);
    }
  }
  const stock = {
    name: tr`Листи`,
    columns: [
      { header: tr`Матеріал`, width: 22 },
      { header: tr`Довжина, мм`, width: 12, format: '0.0' },
      { header: tr`Ширина, мм`, width: 12, format: '0.0' },
      { header: tr`Кількість`, width: 16 },
      { header: tr`Примітка`, width: 24 },
      { header: tr`Використано`, width: 12 },
    ],
    rows: stockRows,
  };
  const sheets: XlsxBook['sheets'] = [parts, stock];
  if (result) {
    const groups = numberSheets(result.solution);
    const rows = partIndex(project.parts);
    const alloc: (string | number | null)[][] = [];
    for (const g of groups) {
      for (const pl of [...g.pattern.placements].sort((a, b) => (numbers[a.part] ?? 0) - (numbers[b.part] ?? 0) || a.y - b.y || a.x - b.x)) {
        const part = rows.get(pl.part);
        alloc.push([
          // A number, so a sort or a filter in Excel orders the sheets 1, 2, 10; the range beside it.
          g.from,
          g.from === g.to ? `${g.from}` : `${g.from}–${g.to}`,
          g.pattern.copies,
          materialName(project, g.pattern.material),
          keepSizes(`${g.pattern.sheet_width / 10} × ${g.pattern.sheet_height / 10}`),
          numbers[pl.part] ?? null,
          (pl.rotated ? pl.h : pl.w) / 10,
          (pl.rotated ? pl.w : pl.h) / 10,
          pl.rotated ? tr`так` : tr`ні`,
          pl.x / 10,
          pl.y / 10,
          part?.order ?? '',
          part?.client ?? '',
        ]);
      }
    }
    sheets.push({
      name: tr`Розміщення`,
      columns: [
        { header: tr`Лист №`, width: 8 },
        { header: tr`Листи`, width: 8 },
        { header: tr`Копій`, width: 7 },
        { header: tr`Матеріал`, width: 22 },
        { header: tr`Розмір листа, мм`, width: 16 },
        { header: tr`Деталь №`, width: 9 },
        { header: tr`Довжина, мм`, width: 12, format: '0.0' },
        { header: tr`Ширина, мм`, width: 12, format: '0.0' },
        { header: tr`Повернута`, width: 10 },
        { header: tr`X, мм`, width: 9, format: '0.0' },
        { header: tr`Y, мм`, width: 9, format: '0.0' },
        { header: tr`Замовлення`, width: 14 },
        { header: tr`Клієнт`, width: 18 },
      ],
      rows: alloc,
    });
    const summary: (string | number | null)[][] = result.solution.materials.map((mt) =>
      totalsRow(materialName(project, mt.material), mt.totals),
    );
    // A total row only adds something with more than one material.
    if (result.solution.materials.length > 1) summary.push(totalsRow(tr`Разом`, result.solution.totals));
    sheets.push({
      name: tr`Підсумок`,
      columns: [
        { header: tr`Матеріал`, width: 24 },
        { header: tr`Листів`, width: 8 },
        { header: tr`Площа листів, м²`, width: 16, format: '0.00' },
        { header: tr`Площа деталей, м²`, width: 17, format: '0.00' },
        { header: tr`Деталей`, width: 9 },
        { header: tr`Відходи, %`, width: 11, format: '0.0' },
        { header: tr`Довжина різів, м`, width: 16, format: '0.0' },
        { header: tr`Різів`, width: 7 },
        { header: tr`Не розміщено`, width: 13 },
      ],
      rows: summary,
    });
    if (result.solution.totals.band_length.length) {
      sheets.push({
        name: tr`Кромка`,
        columns: [
          { header: tr`Кромка`, width: 24 },
          { header: tr`Довжина, м`, width: 12, format: '0.0' },
        ],
        rows: result.solution.totals.band_length.map(([band, len]) => [bandName(settings, band), r1(len / 10000)]),
      });
    }
    if (result.unplaced.length) {
      sheets.push({
        name: tr`Не розміщено`,
        columns: [
          { header: tr`Деталь №`, width: 9 },
          { header: tr`Матеріал`, width: 22 },
          { header: tr`Довжина, мм`, width: 12, format: '0.0' },
          { header: tr`Ширина, мм`, width: 12, format: '0.0' },
          { header: tr`Кількість`, width: 10 },
          { header: tr`Причина`, width: 50 },
        ],
        rows: result.unplaced.map((u) => {
          const part = rows.get(u.part);
          return [
            numbers[u.part] ?? null,
            part ? materialName(project, part.material) : '',
            part?.length ?? null,
            part?.width ?? null,
            u.quantity,
            UNPLACED_TEXT[u.reason],
          ];
        }),
      });
    }
  }
  // A heading longer than its column in the chosen language makes the column wider.
  for (const sheet of sheets) sheet.columns = sheet.columns.map((c) => ({ ...c, width: Math.max(c.width ?? 0, letters(c.header) + 1) }));
  return { sheets };
}

/** The width of a text in Excel's units: a Chinese, Japanese or Korean letter takes two. */
const letters = (s: string) => [...s].reduce((n, ch) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(ch) ? 2 : 1), 0);
