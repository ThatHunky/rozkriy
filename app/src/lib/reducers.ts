// Pure edits of a project: each returns a new project and leaves the old one untouched, so the
// history can keep it. Any change to the tables marks the last calculation stale.

import {
  type Grain,
  type MaterialDef,
  type PartRow,
  type Project,
  type Settings,
  type Sides,
  type StockRowDef,
  type Trim4,
  emptySides,
  newId,
  newPartRow,
  seedSettings,
} from './model';
import type { PastedPart } from './paste';
import { findItem } from './shipped';

/** A deep copy that also works on Svelte's state proxies (structuredClone refuses them). */
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function stale(p: Project): Project {
  return p.result && !p.result.stale ? { ...p, result: { ...p.result, stale: true } } : p;
}

export type PartField = keyof Omit<PartRow, 'id'>;

/** Fields the cutting does not depend on: the printout reads them live, so the layout stays current. */
const TEXT_FIELDS: ReadonlySet<string> = new Set<PartField>(['order', 'client', 'note']);

export function setPartField<K extends PartField>(p: Project, id: string, field: K, value: PartRow[K]): Project {
  const i = p.parts.findIndex((r) => r.id === id);
  if (i < 0 || p.parts[i][field] === value) return p;
  const parts = p.parts.slice();
  parts[i] = { ...parts[i], [field]: value };
  return TEXT_FIELDS.has(field) ? { ...p, parts } : stale({ ...p, parts });
}

/** Applies the same change to many rows (a selection). */
export function patchParts(p: Project, ids: Iterable<string>, patch: Partial<Omit<PartRow, 'id'>>): Project {
  const set = new Set(ids);
  if (!set.size) return p;
  let changed = false;
  const fields = Object.keys(patch) as (keyof typeof patch)[];
  const parts = p.parts.map((r) => {
    // A row that already holds every value keeps its result: nothing about the cut changed.
    if (!set.has(r.id) || fields.every((k) => JSON.stringify(r[k]) === JSON.stringify(patch[k]))) return r;
    changed = true;
    return { ...r, ...patch };
  });
  if (!changed) return p;
  return Object.keys(patch).every((k) => TEXT_FIELDS.has(k)) ? { ...p, parts } : stale({ ...p, parts });
}

// ------------------------------------------------------------------------------------------------
// Band and sides go together
// ------------------------------------------------------------------------------------------------

const ALL_SIDES: Sides = { l1: true, l2: true, w1: true, w2: true };
const anySide = (s: Sides) => s.l1 || s.l2 || s.w1 || s.w2;

/** A row's band and sides made consistent: a band with no side marked gets all four sides; marked
 *  sides with no band get `defaultBand` (none known: the sides are cleared). A row has either a
 *  band and at least one side, or neither — otherwise the printout names a band of 0 m. */
export function bandRule<T extends Pick<PartRow, 'band' | 'sides'>>(r: T, defaultBand: string): T {
  if (r.band && !anySide(r.sides)) return { ...r, sides: { ...ALL_SIDES } };
  if (!r.band && anySide(r.sides)) return defaultBand ? { ...r, band: defaultBand } : { ...r, sides: emptySides() };
  return r;
}

function patchEach(p: Project, ids: Iterable<string>, f: (r: PartRow) => PartRow): Project {
  const set = new Set(ids);
  let changed = false;
  const parts = p.parts.map((r) => {
    if (!set.has(r.id)) return r;
    const n = f(r);
    if (n.band !== r.band || JSON.stringify(n.sides) !== JSON.stringify(r.sides)) changed = true;
    return n;
  });
  return changed ? stale({ ...p, parts }) : p;
}

/** «Кромка» of rows: a band on rows with no side marked marks all four; no band clears the sides. */
export function setPartsBand(p: Project, ids: Iterable<string>, band: string): Project {
  return patchEach(p, ids, (r) => (band ? bandRule({ ...r, band }, band) : { ...r, band: '', sides: emptySides() }));
}

/** «Сторони» of rows: sides on rows with no band take `defaultBand`; no side clears the band. */
/** `sides` may depend on the row (the long sides of a 300×600 part are its width sides). */
export function setPartsSides(p: Project, ids: Iterable<string>, sides: Sides | ((r: PartRow) => Sides), defaultBand: string): Project {
  return patchEach(p, ids, (r) => {
    const s = typeof sides === 'function' ? sides(r) : sides;
    return anySide(s) ? bandRule({ ...r, sides: { ...s } }, defaultBand) : { ...r, band: '', sides: emptySides() };
  });
}

export function addPartRow(p: Project, material: string, grain: Grain, at?: number): { project: Project; id: string } {
  const row = newPartRow(material, grain);
  const parts = p.parts.slice();
  parts.splice(at ?? parts.length, 0, row);
  return { project: stale({ ...p, parts }), id: row.id };
}

export function deleteParts(p: Project, ids: Iterable<string>): Project {
  const set = new Set(ids);
  const parts = p.parts.filter((r) => !set.has(r.id));
  return parts.length === p.parts.length ? p : stale({ ...p, parts });
}

export function moveParts(p: Project, from: number, to: number): Project {
  if (from === to || from < 0 || from >= p.parts.length) return p;
  const parts = p.parts.slice();
  const [row] = parts.splice(from, 1);
  parts.splice(Math.max(0, Math.min(to, parts.length)), 0, row);
  return stale({ ...p, parts });
}

export function setProjectField(p: Project, field: 'title' | 'order' | 'client', value: string): Project {
  return p[field] === value ? p : { ...p, [field]: value };
}

export function setMinStrip(p: Project, mm: number): Project {
  return p.options.minStrip === mm ? p : stale({ ...p, options: { ...p.options, minStrip: mm } });
}

// ------------------------------------------------------------------------------------------------
// Materials and stock
// ------------------------------------------------------------------------------------------------

/** Adds a catalogue material to the project (a copy), with «as many full sheets as needed». */
export function addMaterial(p: Project, m: MaterialDef): Project {
  if (p.materials.some((x) => x.id === m.id)) return p;
  return stale({
    ...p,
    materials: [...p.materials, clone(m)],
    stock: [...p.stock, { material: m.id, unlimited: true, rows: [] }],
  });
}

/** Removes a material and its stock; refused (unchanged) while parts use it. */
export function removeMaterial(p: Project, id: string): Project {
  if (p.parts.some((r) => r.material === id)) return p;
  return stale({
    ...p,
    materials: p.materials.filter((m) => m.id !== id),
    stock: p.stock.filter((s) => s.material !== id),
  });
}

/** The project's copy of a material follows an edit of the same material in the settings. */
/** A Settings edit of a catalogue material: the job's copy takes the edited fields only, so the
 *  rest of a copy that came with a file from another PC (its kerf, its sheet) stays as it is. */
export function patchMaterial(p: Project, id: string, patch: Partial<Omit<MaterialDef, 'id'>>): Project {
  const i = p.materials.findIndex((x) => x.id === id);
  if (i < 0) return p;
  const cur = p.materials[i];
  const keys = (Object.keys(patch) as (keyof typeof patch)[]).filter(
    (k) => JSON.stringify(cur[k]) !== JSON.stringify(patch[k]),
  );
  if (!keys.length) return p;
  const next = { ...cur };
  for (const k of keys) (next as Record<string, unknown>)[k] = clone(patch[k]);
  const materials = p.materials.slice();
  materials[i] = next;
  // A new name or group changes no cut.
  return keys.every((k) => k === 'name' || k === 'group') ? { ...p, materials } : stale({ ...p, materials });
}

function withStock(p: Project, material: string, f: (s: Project['stock'][number]) => Project['stock'][number]): Project {
  const cur = p.stock.find((s) => s.material === material) ?? { material, unlimited: true, rows: [] };
  const next = f(cur);
  // Retyping the same size or quantity changes nothing, so the layout (and any moves by hand) stays.
  if (JSON.stringify(next) === JSON.stringify(cur)) return p;
  const has = p.stock.some((s) => s.material === material);
  return stale({ ...p, stock: has ? p.stock.map((s) => (s.material === material ? next : s)) : [...p.stock, next] });
}

export function setUnlimited(p: Project, material: string, unlimited: boolean): Project {
  return withStock(p, material, (s) => ({ ...s, unlimited }));
}

export function addStockRow(p: Project, material: string, m: MaterialDef): { project: Project; id: string } {
  const row: StockRowDef = { id: newId('s'), length: m.length, width: m.width, qty: 1, trim: { ...m.trim }, note: '' };
  return { project: withStock(p, material, (s) => ({ ...s, rows: [...s.rows, row] })), id: row.id };
}

export function setStockRow(p: Project, material: string, id: string, patch: Partial<Omit<StockRowDef, 'id'>>): Project {
  return withStock(p, material, (s) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
}

export function setStockTrim(p: Project, material: string, id: string, side: keyof Trim4, mm: number): Project {
  return withStock(p, material, (s) => ({
    ...s,
    rows: s.rows.map((r) => (r.id === id ? { ...r, trim: { ...r.trim, [side]: mm } } : r)),
  }));
}

export function deleteStockRow(p: Project, material: string, id: string): Project {
  return withStock(p, material, (s) => ({ ...s, rows: s.rows.filter((r) => r.id !== id) }));
}

// ------------------------------------------------------------------------------------------------
// Paste
// ------------------------------------------------------------------------------------------------

export interface InsertReport {
  project: Project;
  ids: string[];
  /** Materials named in the paste that were not in the project: added from the catalogue, or
   *  created as copies of the current material under the pasted name. */
  addedMaterials: string[];
  createdMaterials: string[];
  unknownBands: string[];
}

/** Inserts pasted rows at `at` (default: the end, replacing blank rows there). Rows without a
 *  material column take `fallback`; rows without a grain take the default. */
export function insertPasted(
  p: Project,
  rows: PastedPart[],
  settings: Settings,
  fallback: string,
  at?: number,
): InsertReport {
  let project = p;
  const addedMaterials: string[] = [];
  const createdMaterials: string[] = [];
  const unknownBands = new Set<string>();
  const resolveMaterial = (name: string | null): string => {
    if (!name) return fallback;
    const inProject = findItem(project.materials, name);
    if (inProject) return inProject.id;
    const inCatalogue = findItem(settings.materials, name);
    if (inCatalogue) {
      project = addMaterial(project, inCatalogue);
      addedMaterials.push(inCatalogue.name);
      return inCatalogue.id;
    }
    // With no material at all to copy (Settings emptied), the seed's first one gives the sizes.
    const base = project.materials.find((m) => m.id === fallback) ?? settings.materials[0] ?? seedSettings().materials[0];
    // The person's own material: not in a site group, and the base's SKUs are not its.
    const { group: _g, skus: _s, ...own } = clone(base);
    const created: MaterialDef = { ...own, id: newId('m'), name };
    project = addMaterial(project, created);
    createdMaterials.push(name);
    return created.id;
  };
  const resolveBand = (name: string | null): string => {
    if (!name) return '';
    const b = settings.bands.find((x) => x.id === name) ?? findItem(settings.bands, name);
    if (b) return b.id;
    unknownBands.add(name);
    return '';
  };
  const defaultBand = settings.bands[0]?.id ?? '';
  const made: PartRow[] = rows.map((r) => {
    const band = resolveBand(r.band);
    // A band named but not known: no band, and no sides either (the message lists the name).
    const sides = r.band && !band ? emptySides() : (r.sides ?? emptySides());
    // A «Кромки» column that marks no side (0 or blank) means no banding, whatever «Кромка» says;
    // all four sides are taken only when there is no «Кромки» column at all.
    const sidesGiven = r.sides !== null;
    const fixed = sidesGiven && !anySide(sides) ? { band: '', sides: emptySides() } : bandRule({ band, sides }, defaultBand);
    return {
      id: newId('p'),
      material: resolveMaterial(r.material),
      length: r.length,
      width: r.width,
      qty: r.qty,
      grain: r.grain ?? settings.defaults.grain,
      band: fixed.band,
      sides: fixed.sides,
      order: r.order,
      client: r.client,
      note: r.note,
    };
  });
  let parts = project.parts.slice();
  let index = at ?? parts.length;
  if (at === undefined) {
    // Blank rows at the end of the table are where the paste lands.
    while (index > 0 && isBlank(parts[index - 1])) index--;
    parts = parts.slice(0, index);
  }
  parts.splice(index, 0, ...made);
  project = stale({ ...project, parts });
  return { project, ids: made.map((m) => m.id), addedMaterials, createdMaterials, unknownBands: [...unknownBands] };
}

function isBlank(r: PartRow): boolean {
  return r.length == null && r.width == null && r.qty == null && !r.order && !r.client && !r.note;
}
