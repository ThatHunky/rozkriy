// The `.wwcut` project file (SPEC 6.4): JSON with a `format_version`, holding the materials used,
// stock, parts, options, title and the last calculation. «Відкрити» replaces, «Додати» appends.

import { tr } from './i18n.svelte';
import {
  FORMAT_VERSION,
  type BandType,
  type CalcResult,
  type Grain,
  type MaterialDef,
  type MaterialStock,
  type PartRow,
  type Project,
  type Sides,
  type StockRowDef,
  type Trim4,
  emptySides,
  newId,
} from './model';

export const FILE_EXTENSION = 'wwcut';

export class ProjectFormatError extends Error {}

/** The band types of `catalogue` that the project's rows use: written into the file, so the file
 *  opens with its bands on another PC or after a band was deleted here. */
export function usedBands(p: Project, catalogue: BandType[]): BandType[] {
  const ids = new Set(p.parts.map((r) => r.band).filter(Boolean));
  return catalogue.filter((b) => ids.has(b.id)).map((b) => ({ ...b }));
}

/** The file's JSON value. `bands`: the band types to carry (see `usedBands`). */
export function projectData(p: Project, bands: BandType[] = []): Record<string, unknown> {
  const { bands: _ignored, ...rest } = p;
  const out: Record<string, unknown> = { app: 'rozkriy', ...rest, format_version: FORMAT_VERSION, saved_at: new Date().toISOString() };
  if (bands.length) out.bands = bands;
  return out;
}

/** The `.wwcut` text: compact JSON (any JSON reader, older versions of the app included, reads it). */
export function serializeProject(p: Project, bands: BandType[] = []): string {
  return JSON.stringify(projectData(p, bands));
}

// The calculation is most of a session's text (over 1 MB on a large job, with the engine layout
// kept for «Скинути зміни»), and most edits keep the same result object: its text is kept
// per object and put in, so a typed note does not serialise the layout again. The output is the
// same text JSON.stringify gives.
const resultTexts = new WeakMap<object, string>();
const RESULT_MARK = '\u0000result\u0000';

function withResultText(value: object, result: Project['result']): string {
  if (!result) return JSON.stringify(value);
  let text = resultTexts.get(result);
  if (text === undefined) {
    text = JSON.stringify(result);
    resultTexts.set(result, text);
  }
  const done = text;
  return JSON.stringify(value).replace(JSON.stringify(RESULT_MARK), () => done);
}

/** The autosaved session: the project as a JSON value (not a string inside JSON), the file it came
 *  from, and whether it had changes not saved to that file. */
export function sessionText(p: Project, filePath: string | null, dirty: boolean, bands: BandType[] = []): string {
  const data = projectData(p, bands);
  return withResultText({ project: p.result ? { ...data, result: RESULT_MARK } : data, filePath, dirty }, p.result);
}

export interface Session {
  project: Project;
  filePath: string | null;
  /** Unsaved changes. A session from an older version did not say: taken as unsaved. */
  dirty: boolean;
}

/** Reads a session written by `sessionText`, or the older form (the project as a string, no flag). */
export function readSession(text: string): Session {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectFormatError(tr`Файл сеансу пошкоджений.`);
  }
  const s = obj(raw);
  const project = typeof s.project === 'string' ? parseProject(s.project) : parseProjectData(s.project);
  const filePath = typeof s.filePath === 'string' && s.filePath ? s.filePath : null;
  return { project, filePath, dirty: typeof s.dirty === 'boolean' ? s.dirty : true };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function readTrim(v: unknown): Trim4 {
  const t = obj(v);
  return { left: num(t.left) ?? 0, top: num(t.top) ?? 0, right: num(t.right) ?? 0, bottom: num(t.bottom) ?? 0 };
}

function readSides(v: unknown): Sides {
  const s = obj(v);
  return { ...emptySides(), l1: bool(s.l1, false), l2: bool(s.l2, false), w1: bool(s.w1, false), w2: bool(s.w2, false) };
}

function readGrain(v: unknown): Grain {
  return v === 'any' || v === 'group' ? v : 'along';
}

export function readMaterial(v: unknown): MaterialDef | null {
  const m = obj(v);
  const id = str(m.id);
  if (!id) return null;
  return {
    id,
    name: str(m.name) || id,
    thickness: num(m.thickness) ?? 0,
    length: num(m.length) ?? 0,
    width: num(m.width) ?? 0,
    kerf: num(m.kerf) ?? 4,
    grain: bool(m.grain, true),
    trim: readTrim(m.trim),
    ...(str(m.group) ? { group: str(m.group) } : {}),
    ...(Array.isArray(m.skus) && m.skus.every((x) => typeof x === 'string') && m.skus.length ? { skus: [...(m.skus as string[])] } : {}),
  };
}

function readPart(v: unknown): PartRow {
  const p = obj(v);
  // A file from the first build may hold a band with no side marked (it meant no edging there) or
  // sides with no band: either way no edging, as an explicit «no side» means in a paste.
  return noHalfBand({
    id: str(p.id) || newId('p'),
    material: str(p.material),
    length: num(p.length),
    width: num(p.width),
    qty: num(p.qty),
    grain: readGrain(p.grain),
    band: str(p.band),
    sides: readSides(p.sides),
    order: str(p.order),
    client: str(p.client),
    note: str(p.note),
  });
}

/** A damaged or hand-made file may repeat a row id; every edit finds rows by id, so a repeat gets
 *  an id of its own. */
function uniqueIds(rows: PartRow[]): PartRow[] {
  const seen = new Set<string>();
  return rows.map((r) => {
    const row = seen.has(r.id) ? { ...r, id: newId('p') } : r;
    seen.add(row.id);
    return row;
  });
}

function noHalfBand(r: PartRow): PartRow {
  const any = r.sides.l1 || r.sides.l2 || r.sides.w1 || r.sides.w2;
  return r.band && any ? r : { ...r, band: '', sides: emptySides() };
}

function readStockRow(v: unknown): StockRowDef {
  const r = obj(v);
  return {
    id: str(r.id) || newId('s'),
    length: num(r.length),
    width: num(r.width),
    qty: num(r.qty),
    trim: readTrim(r.trim),
    note: str(r.note),
  };
}

export function readBand(v: unknown): BandType | null {
  const b = obj(v);
  const id = str(b.id);
  if (!id) return null;
  return { id, name: str(b.name) || id, thickness: num(b.thickness) ?? 0, color: str(b.color) || '#888888' };
}

function readStock(v: unknown): MaterialStock | null {
  const s = obj(v);
  if (!str(s.material)) return null;
  return { material: str(s.material), unlimited: bool(s.unlimited, true), rows: arr(s.rows).map(readStockRow) };
}

/** The saved calculation is kept as written: it is the engine's own output and the job it ran on.
 *  A file that lacks any of its parts simply loses the calculation. */
function readResult(v: unknown): CalcResult | null {
  const r = obj(v);
  const job = obj(r.job);
  const sol = obj(r.solution);
  const lists = [job.parts, job.stock, job.materials, r.unplaced];
  if (!lists.every(Array.isArray) || typeof job.options !== 'object' || !solutionOk(sol)) return null;
  // The engine's own layout before moves by hand: dropped (not the whole result) if it is damaged.
  const orig = obj(r.original);
  const original =
    solutionOk(obj(orig.solution)) && Array.isArray(orig.unplaced)
      ? { solution: orig.solution as CalcResult['solution'], unplaced: orig.unplaced as CalcResult['unplaced'] }
      : undefined;
  return {
    job: r.job as CalcResult['job'],
    effort: r.effort === 'Thorough' || r.effort === 'Quick' ? r.effort : 'Normal',
    computedAt: str(r.computedAt),
    solution: r.solution as CalcResult['solution'],
    unplaced: arr(r.unplaced) as CalcResult['unplaced'],
    stale: bool(r.stale, false),
    numbers: obj(r.numbers) as Record<string, number>,
    // null (nothing moved) is kept as null; an older file has no field: unknown, no reset.
    ...(original ? { original } : r.original === null ? { original: null } : {}),
  };
}

function solutionOk(sol: Record<string, unknown>): boolean {
  if (![sol.patterns, sol.unplaced, sol.materials].every(Array.isArray) || typeof sol.totals !== 'object' || sol.totals === null) return false;
  const patternOk = (p: unknown) => {
    const o = obj(p);
    return Array.isArray(o.placements) && Array.isArray(o.cuts) && Array.isArray(o.leftovers) && typeof o.stock === 'string' && typeof o.copies === 'number';
  };
  return (sol.patterns as unknown[]).every(patternOk);
}

/** Reads a project file. Unknown fields are ignored and missing ones take defaults; a file from a
 *  newer version of the app is refused rather than half read. */
export function parseProject(text: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectFormatError(tr`Файл пошкоджений або це не файл завдання «Розкрою».`);
  }
  return parseProjectData(raw);
}

/** `parseProject` for a value already parsed from JSON. */
export function parseProjectData(raw: unknown): Project {
  const d = obj(raw);
  const version = num(d.format_version);
  if (version === null) throw new ProjectFormatError(tr`Це не файл завдання «Розкрою» (немає format_version).`);
  if (version > FORMAT_VERSION) {
    throw new ProjectFormatError(tr`Файл створено новішою версією програми (формат ${version}). Оновіть «Розкрій».`);
  }
  const opts = obj(d.options);
  const bands = arr(d.bands).map(readBand).filter((b): b is BandType => b !== null);
  const project: Project = {
    format_version: FORMAT_VERSION,
    title: str(d.title),
    order: str(d.order),
    client: str(d.client),
    materials: arr(d.materials).map(readMaterial).filter((m): m is MaterialDef => m !== null),
    stock: arr(d.stock).map(readStock).filter((s): s is MaterialStock => s !== null),
    parts: uniqueIds(arr(d.parts).map(readPart)),
    options: { minStrip: num(opts.minStrip) ?? 0, trimIncludesKerf: bool(opts.trimIncludesKerf, true) },
    result: readResult(d.result),
  };
  if (bands.length) project.bands = bands;
  return project;
}

/** «Додати»: the other project's rows appended to this one. Its materials join by id; a material
 *  this project lacks is added with its stock. For a material both have, the other file's fixed
 *  stock rows are appended too, and «скільки потрібно» stays on only if both had it. Part and stock
 *  ids are renewed so they never clash. The calculation becomes stale. With nothing to add, `base`
 *  itself comes back. */
export function appendProject(base: Project, extra: Project): Project {
  const materials = [...base.materials];
  const stock = base.stock.map((s) => ({ ...s, rows: [...s.rows] }));
  let changed = extra.parts.length > 0;
  const renew = (rows: StockRowDef[]) => rows.map((r) => ({ ...r, trim: { ...r.trim }, id: newId('s') }));
  for (const m of extra.materials) {
    const s = extra.stock.find((x) => x.material === m.id);
    if (!materials.some((x) => x.id === m.id)) {
      materials.push(m);
      changed = true;
      if (s) stock.push({ ...s, rows: renew(s.rows) });
      continue;
    }
    if (!s) continue;
    const i = stock.findIndex((x) => x.material === m.id);
    if (i < 0 || s.rows.length > 0 || (stock[i].unlimited && !s.unlimited)) changed = true;
    if (i < 0) stock.push({ ...s, rows: renew(s.rows) });
    else stock[i] = { ...stock[i], unlimited: stock[i].unlimited && s.unlimited, rows: [...stock[i].rows, ...renew(s.rows)] };
  }
  if (!changed) return base;
  const parts = [...base.parts, ...extra.parts.map((p) => ({ ...p, id: newId('p') }))];
  return {
    ...base,
    materials,
    stock,
    parts,
    result: base.result ? { ...base.result, stale: true } : null,
  };
}

/** How many stock rows «Додати» brings with `extra` (for the message). */
export function appendedStockRows(extra: Project): number {
  return extra.materials.reduce((n, m) => n + (extra.stock.find((s) => s.material === m.id)?.rows.length ?? 0), 0);
}
