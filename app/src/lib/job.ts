// The one adapter between the app's tables (mm) and the engine's job (0.1 mm).
//
// Axes: a part's «Довжина» runs along the grain, which runs along the sheet's length, the engine's
// X. So Довжина → `width` (X), Ширина → `height` (Y); a sheet's length → `width`. Banded sides:
// the two sides of the length («Д») are the engine's `top` and `bottom` (the sides of length
// `width`), the two of the width («Ш») are `left` and `right`.

import type { EEffort, EEdges, EJob, EPart, ERotation, EStockRow, ETrim } from './engine-types';
import { type MaterialDef, type PartRow, type Project, type StockRowDef, type Trim4, MAX_MM, MAX_QTY, partIsBlank, partIsValid } from './model';

export const toLen = (mm: number): number => Math.round(mm * 10);
export const toMm = (len: number): number => len / 10;

export function trimToEngine(t: Trim4): ETrim {
  return { left: toLen(t.left), top: toLen(t.top), right: toLen(t.right), bottom: toLen(t.bottom) };
}

/** The stock row id of a material's «as many full sheets as needed» row. */
export function fullSheetStockId(materialId: string): string {
  return `${materialId}::full`;
}

/** Seed of the Thorough search: fixed, so the same job gives the same layout. */
export const SEED = 0x5eed1273;

/** The Thorough level's safety stop. */
export const THOROUGH_TIME_CAP_MS = 180_000;

export function rotationOf(p: PartRow): ERotation {
  switch (p.grain) {
    case 'along':
      return 'Locked';
    case 'any':
      return 'Free';
    case 'group':
      // One group per material: every «група» row of it turns together or not at all.
      return { Group: `${p.material}::group` };
  }
}

export function edgesOf(p: PartRow): EEdges {
  const b = p.band || null;
  return {
    top: b && p.sides.l1 ? b : null,
    bottom: b && p.sides.l2 ? b : null,
    left: b && p.sides.w1 ? b : null,
    right: b && p.sides.w2 ? b : null,
  };
}

export function partToEngine(p: PartRow): EPart {
  return {
    id: p.id,
    material: p.material,
    width: toLen(p.length ?? 0),
    height: toLen(p.width ?? 0),
    quantity: p.qty ?? 0,
    rotation: rotationOf(p),
    edges: edgesOf(p),
    label: p.order,
  };
}

/** Part numbers as shown in the table: the row's position, from 1. */
export function partNumbers(project: Project): Record<string, number> {
  const out: Record<string, number> = {};
  project.parts.forEach((p, i) => (out[p.id] = i + 1));
  return out;
}

export function materialById(project: Project, id: string): MaterialDef | undefined {
  return project.materials.find((m) => m.id === id);
}

/** A stock row's size: a positive number of mm. */
export function stockSizeIsValid(v: number | null): boolean {
  return v != null && Number.isFinite(v) && v > 0 && v <= MAX_MM;
}

/** A stock row's count: whole sheets, from one to MAX_QTY (the engine cannot read a much larger
 *  number and would refuse the whole job). «1,5» is not one and a half sheets: it is wrong, and the
 *  row is left out rather than rounded down. */
export function stockQtyIsValid(v: number | null): boolean {
  return v != null && Number.isInteger(v) && v >= 1 && v <= MAX_QTY;
}

export function stockTrimIsValid(t: Trim4): boolean {
  return [t.left, t.top, t.right, t.bottom].every((v) => Number.isFinite(v) && v >= 0);
}

/** A fixed stock row the calculation can use. Invalid rows are left out of the job and of the
 *  area check alike, and counted (`MaterialLoad.invalidStock`) so the panel can mark them. */
export function stockRowIsValid(r: StockRowDef): boolean {
  return stockSizeIsValid(r.length) && stockSizeIsValid(r.width) && stockQtyIsValid(r.qty) && stockTrimIsValid(r.trim);
}

/** Part rows (not blank) whose material is not in the project: `buildJob` leaves them out, so the
 *  UI should warn. Such rows appear after an undo that removed the material, or from a file. */
export function orphanParts(project: Project): number {
  const ids = new Set(project.materials.map((m) => m.id));
  return project.parts.filter((p) => !ids.has(p.material) && !partIsBlank(p)).length;
}

const partIsCut = (project: Project, p: PartRow) => partIsValid(p) && !!materialById(project, p.material);

/** Whether the job has a part to calculate: `buildJob` takes the same rows. */
export function hasPartsToCut(project: Project): boolean {
  return project.parts.some((p) => partIsCut(project, p));
}

/** The engine job for the current tables. Rows that are not valid yet are left out (the table
 *  marks them); materials with no parts are left out; parts of a material that is not in the
 *  project are left out (`orphanParts` counts them). */
export function buildJob(project: Project, effort: EEffort): EJob {
  const parts = project.parts.filter((p) => partIsCut(project, p));
  const used = new Set(parts.map((p) => p.material));
  const materials = project.materials.filter((m) => used.has(m.id));
  const stock: EStockRow[] = [];
  for (const m of materials) {
    const s = project.stock.find((x) => x.material === m.id);
    const unlimited = s ? s.unlimited : true;
    for (const r of s?.rows ?? []) {
      // A row needs a size and a whole number of sheets (stockRowIsValid); the panel marks the rest.
      if (!stockRowIsValid(r)) continue;
      stock.push({
        id: r.id,
        material: m.id,
        width: toLen(r.length ?? 0),
        height: toLen(r.width ?? 0),
        quantity: { Fixed: r.qty as number },
        trim: trimToEngine(r.trim),
        // Rows typed by hand are used before any fresh full sheet.
        priority: 1,
        origin: 'Sheet',
      });
    }
    if (unlimited) {
      stock.push({
        id: fullSheetStockId(m.id),
        material: m.id,
        width: toLen(m.length),
        height: toLen(m.width),
        quantity: 'Unlimited',
        trim: trimToEngine(m.trim),
        priority: 0,
        origin: 'Sheet',
      });
    }
  }
  return {
    materials: materials.map((m) => ({ id: m.id, kerf: toLen(m.kerf), has_grain: m.grain })),
    stock,
    parts: parts.map(partToEngine),
    options: {
      first_cut: 'Any',
      min_strip: toLen(project.options.minStrip),
      trim_includes_kerf: project.options.trimIncludesKerf,
      effort,
      seed: SEED,
      node_budget: null,
      time_cap_ms: effort === 'Thorough' ? THOROUGH_TIME_CAP_MS : null,
    },
  };
}

/** Area of a sheet's work area (inside the trims) in m², for the live summary line. */
export function workAreaM2(length: number, width: number, t: Trim4): number {
  const w = Math.max(0, length - t.left - t.right);
  const h = Math.max(0, width - t.top - t.bottom);
  return (w * h) / 1e6;
}

export interface MaterialLoad {
  material: MaterialDef;
  partsArea: number;
  partsCount: number;
  /** Work area of one full sheet, m². */
  sheetArea: number;
  /** Area of the fixed stock rows, m²; null with unlimited full sheets. */
  fixedArea: number;
  unlimited: boolean;
  /** At least this many full sheets by area alone. */
  minSheets: number;
  /** Fixed stock only and its area is below the parts' area. */
  short: boolean;
  /** Fixed stock rows left out as invalid (no size, quantity not a whole number ≥ 1, bad trim). */
  invalidStock: number;
}

/** Per material: parts area against sheet area, the «enough stock?» check before calculating. */
export function materialLoads(project: Project): MaterialLoad[] {
  const out: MaterialLoad[] = [];
  for (const m of project.materials) {
    const parts = project.parts.filter((p) => p.material === m.id && partIsValid(p));
    const partsArea = parts.reduce((a, p) => a + ((p.length ?? 0) * (p.width ?? 0) * (p.qty ?? 0)) / 1e6, 0);
    const partsCount = parts.reduce((a, p) => a + (p.qty ?? 0), 0);
    const s = project.stock.find((x) => x.material === m.id);
    const unlimited = s ? s.unlimited : true;
    const rows = s?.rows ?? [];
    const valid = rows.filter(stockRowIsValid);
    const fixedArea = valid.reduce((a, r) => a + workAreaM2(r.length ?? 0, r.width ?? 0, r.trim) * (r.qty ?? 0), 0);
    const sheetArea = workAreaM2(m.length, m.width, m.trim);
    const beyondFixed = Math.max(0, partsArea - fixedArea);
    out.push({
      material: m,
      partsArea,
      partsCount,
      sheetArea,
      fixedArea,
      unlimited,
      minSheets: sheetArea > 0 ? Math.ceil(beyondFixed / sheetArea - 1e-9) : 0,
      short: !unlimited && partsArea > fixedArea + 1e-9,
      invalidStock: rows.length - valid.length,
    });
  }
  return out;
}
