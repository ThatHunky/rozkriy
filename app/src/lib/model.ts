// The app's own model, in millimetres as people type them. The engine's shapes are in
// engine-types.ts; job.ts converts between the two.

import type { Lang } from '../i18n/languages';
import { named } from './i18n.svelte';
import type { EEffort, EJob, ESolution, EUnplacedReason } from './engine-types';

export interface Trim4 {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A sheet material: its full-sheet size, blade and trims. Length runs along the grain. */
export interface MaterialDef {
  id: string;
  name: string;
  thickness: number;
  /** Sheet length (along the grain, the drawing's X). */
  length: number;
  width: number;
  kerf: number;
  grain: boolean;
  trim: Trim4;
  /** The kind it is listed under in the pickers («Фанера ФК», «МДФ шпонований»); none for the
   *  person's own materials. */
  group?: string;
  /** The site's article numbers (SKU) of the products this sheet format is: the search finds them. */
  skus?: string[];
}

export interface BandType {
  id: string;
  name: string;
  thickness: number;
  color: string;
}

export type Grain = 'along' | 'any' | 'group';

/** Banded sides: the two sides of the length («Д») and the two of the width («Ш»). */
export interface Sides {
  l1: boolean;
  l2: boolean;
  w1: boolean;
  w2: boolean;
}

export interface PartRow {
  id: string;
  material: string;
  length: number | null;
  width: number | null;
  qty: number | null;
  grain: Grain;
  /** Band type id, or '' for none. */
  band: string;
  sides: Sides;
  order: string;
  client: string;
  note: string;
}

/** A stock row with a fixed count (a custom size or a known number of sheets). */
export interface StockRowDef {
  id: string;
  length: number | null;
  width: number | null;
  qty: number | null;
  trim: Trim4;
  note: string;
}

export interface MaterialStock {
  material: string;
  /** «Скільки потрібно» full sheets of the material's own size. */
  unlimited: boolean;
  rows: StockRowDef[];
}

export interface JobOptions {
  /** Minimum strip in mm; 0 = off. */
  minStrip: number;
  trimIncludesKerf: boolean;
}

/** A part taken off a sheet by hand: not an engine reason. */
export type UnplacedReason = EUnplacedReason | 'Manual';

export interface UnplacedEntry {
  part: string;
  quantity: number;
  reason: UnplacedReason;
}

/** The last calculation: the exact engine job it ran on (manual moves are checked against it),
 *  the solution as edited by hand, and the parts taken off by hand. */
export interface CalcResult {
  job: EJob;
  effort: EEffort;
  computedAt: string;
  solution: ESolution;
  unplaced: UnplacedEntry[];
  /** The tables changed after this calculation. */
  stale: boolean;
  /** Part numbers as they were when calculated (row id → number). */
  numbers: Record<string, number>;
  /** The layout as the engine gave it, kept from the first move by hand on: «Скинути зміни»
   *  puts it back. null: nothing moved yet (the layout is the engine's). Absent: unknown — a result
   *  from a version before this field, maybe already moved by hand, so there is nothing to reset to. */
  original?: { solution: ESolution; unplaced: UnplacedEntry[] } | null;
}

export interface Project {
  format_version: number;
  title: string;
  order: string;
  client: string;
  materials: MaterialDef[];
  stock: MaterialStock[];
  parts: PartRow[];
  options: JobOptions;
  result: CalcResult | null;
  /** Band types the file carried (the ones its rows use). Read from a file only: the app merges
   *  them into the catalogue on open and does not keep them in the open project. */
  bands?: BandType[];
}

export interface Settings {
  version: number;
  /** The app's language. Absent in a file from before the app had others: Ukrainian. */
  language?: Lang;
  /** The ids of the site catalogue's materials and bands already offered (catalogue.ts): one the
   *  person deleted is not added again by a later catalogue. */
  siteOffered?: string[];
  materials: MaterialDef[];
  bands: BandType[];
  defaults: {
    kerf: number;
    trim: Trim4;
    minStrip: number;
    grain: Grain;
    trimIncludesKerf: boolean;
  };
  company: string;
  print: {
    perPage: 1 | 2;
  };
  view: {
    /** The sheet drawings' size on «Розкрій»: 1 = the usual 640 px wide; 0 = fit the window's width. */
    zoom: number;
  };
}

/** The most pieces one row may ask for: far above any real job (the engine lays out 20 000 pieces
 *  at most), and well inside what it reads. */
export const MAX_QTY = 100_000;

/** The largest size, kerf or trim the app takes, mm (100 m): far above any sheet, and well under
 *  the engine's own limit (1 km), which refuses the whole job rather than one row. */
export const MAX_MM = 100_000;

/** «Масштаб» on «Розкрій»; 0 is «За шириною». */
export const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

export function readZoom(v: unknown): number {
  return typeof v === 'number' && (v === 0 || (ZOOMS as readonly number[]).includes(v)) ? v : 1;
}

export const FORMAT_VERSION = 1;

let counter = 0;
/** An id unique within the session (the counter) and across saved projects and PCs (the time and
 *  48 random bits). The parts are separated, so two different ids never concatenate to the same
 *  text. `crypto.getRandomValues` works in every webview and also on a plain-http page, where
 *  `crypto.randomUUID` does not exist. */
export function newId(prefix: string): string {
  counter = (counter + 1) % 1_000_000_000;
  const r = globalThis.crypto.getRandomValues(new Uint32Array(2));
  const random = (r[0] % 0x1000000).toString(36).padStart(5, '0') + (r[1] % 0x1000000).toString(36).padStart(5, '0');
  return `${prefix}${Date.now().toString(36)}-${counter.toString(36)}-${random}`;
}

export const OFFICE_TRIM: Trim4 = { left: 10, top: 10, right: 0, bottom: 0 };

function seedMaterial(id: string, name: string, thickness: number, length: number, width: number, grain: boolean): MaterialDef {
  return { id, name, thickness, length, width, kerf: 4, grain, trim: { ...OFFICE_TRIM } };
}

/** The starting list: usual sheet sizes, named in a language (the chosen one unless given). */
export function seedSettings(lang?: Lang): Settings {
  return {
    version: 1,
    materials: [
      seedMaterial('ply4', named('Фанера 4 мм', lang), 4, 2440, 1220, true),
      seedMaterial('ply6', named('Фанера 6 мм', lang), 6, 2500, 1250, true),
      seedMaterial('ply9', named('Фанера 9 мм', lang), 9, 2500, 1250, true),
      seedMaterial('okoume', named('Фанера окуме', lang), 6, 2500, 1220, true),
      seedMaterial('blockboard', named('Столярна плита', lang), 18, 2800, 2070, true),
      seedMaterial('mdf16', named('МДФ 16 мм', lang), 16, 2800, 2070, false),
      seedMaterial('chip16', named('ДСП 16 мм', lang), 16, 2800, 2070, false),
    ],
    bands: [
      { id: 'pvc04', name: named('ПВХ 0,4 мм', lang), thickness: 0.4, color: '#d9822b' },
      { id: 'pvc2', name: named('ПВХ 2 мм', lang), thickness: 2, color: '#c0392b' },
      { id: 'veneer', name: named('Шпон', lang), thickness: 0.6, color: '#8e5b2e' },
    ],
    defaults: {
      kerf: 4,
      trim: { ...OFFICE_TRIM },
      minStrip: 0,
      grain: 'along',
      trimIncludesKerf: true,
    },
    company: 'WoodWay',
    print: { perPage: 1 },
    view: { zoom: 1 },
  };
}

/** Whether a part's Довжина sides are its long sides («Д»); a square part's are, and so are a row's
 *  with a size missing. The one rule for the table, the paste, the copy and the printout. */
export function lengthIsLong(length: number | null, width: number | null): boolean {
  return length == null || width == null || length >= width;
}

export function emptySides(): Sides {
  return { l1: false, l2: false, w1: false, w2: false };
}

export function newPartRow(material: string, grain: Grain): PartRow {
  return {
    id: newId('p'),
    material,
    length: null,
    width: null,
    qty: null,
    grain,
    band: '',
    sides: emptySides(),
    order: '',
    client: '',
    note: '',
  };
}

export function newProject(settings: Settings): Project {
  return {
    format_version: FORMAT_VERSION,
    title: '',
    order: '',
    client: '',
    materials: [],
    stock: [],
    parts: [],
    options: { minStrip: settings.defaults.minStrip, trimIncludesKerf: settings.defaults.trimIncludesKerf },
    result: null,
  };
}

/** A part row the engine can take: positive sizes and a whole quantity it can read. */
export function partIsValid(p: PartRow): boolean {
  return (p.length ?? 0) > 0 && (p.width ?? 0) > 0 && (p.qty ?? 0) > 0 && (p.qty ?? 0) <= MAX_QTY && Number.isInteger(p.qty);
}

/** A row the calculation takes: valid, and its material is one of the project's (an undo can take
 *  a material away from under its rows). */
export function partIsReady(p: PartRow, project: Pick<Project, 'materials'>): boolean {
  return partIsValid(p) && project.materials.some((m) => m.id === p.material);
}

/** A row the table marks and counts as not ready: typed into, but not one the calculation takes. */
export function partIsIncomplete(p: PartRow, project: Pick<Project, 'materials'>): boolean {
  return !partIsBlank(p) && !partIsReady(p, project);
}

/** A row nobody has typed into yet. */
export function partIsBlank(p: PartRow): boolean {
  return p.length == null && p.width == null && p.qty == null && !p.order && !p.client && !p.note;
}
