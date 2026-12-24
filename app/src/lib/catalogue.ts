// The material catalogue grouped for the pickers: by kind (`MaterialDef.group`), the person's own
// materials (no group) first. Pure, so it is tested without a page.

import { compareNames, i18n, named, tr } from './i18n.svelte';
import type { BandType, MaterialDef, Settings } from './model';

/** The group of a material with none: what the person added by hand or brought in a file. As the
 *  catalogue's groups, it is kept by its Ukrainian name and shown by `groupLabel`. */
export const OWN_GROUP = 'Мої матеріали';

/** A group's name in the chosen language. */
export function groupLabel(group: string): string {
  return group === OWN_GROUP ? tr`Мої матеріали` : named(group);
}

export interface MaterialGroup {
  name: string;
  items: MaterialDef[];
}

/** Groups in the catalogue's own order (first appearance), own materials first; inside a group by
 *  thickness, then sheet size (`sort`), or as listed (Settings: a row never moves while it is typed in). */
export function groupMaterials(materials: MaterialDef[], sort = true): MaterialGroup[] {
  const byName = new Map<string, MaterialDef[]>();
  for (const m of materials) {
    const g = (typeof m.group === 'string' && m.group.trim()) || OWN_GROUP;
    const list = byName.get(g);
    if (list) list.push(m);
    else byName.set(g, [m]);
  }
  const groups = [...byName].map(([name, items]) => ({
    name,
    items: !sort ? items : items.slice().sort((a, b) => a.thickness - b.thickness || b.length * b.width - a.length * a.width || compareNames(a.name, b.name)),
  }));
  const own = groups.findIndex((g) => g.name === OWN_GROUP);
  if (own > 0) groups.unshift(...groups.splice(own, 1));
  return groups;
}

// «2500х1250» (Cyrillic х), «2500x1250» and «18мм» read as «2500 1250» and «18 мм». A letter х
// between letters («вільха») stays. A line copied from a price list finds its material too:
// «2440*1220 ("Китай") береза\тополя».
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/,(?=\d)/g, '.')
    .replace(/["'«»“”„()[\];,]/g, ' ')
    .replace(/\\/g, '/')
    .replace(/(\d)\s*[×xх*]\s*(?=\d)/g, '$1 ')
    .replace(/[×*]/g, ' ')
    .replace(/(\d)(?=\p{L})|(\p{L})(?=\d)/gu, '$1$2 ');

/** Whether every word of the search is in the material's name, group, thickness, sheet size, SKU
 *  or (`keywords`: the site's titles and grades) — «фк 18», «дуб 19», «2800», «200535», «BB/CP». */
export function materialMatches(m: MaterialDef, query: string, keywords = ''): boolean {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const { hay, numbers } = searchText(m, keywords);
  return words.every((w) =>
    /^\d+(?:\.\d+)?$/.test(w) ? numbers.some((n) => n === w || (w.length >= 4 && n.startsWith(w))) : hay.includes(w),
  );
}

// The searchable text of a material, kept per material object: a keystroke in the picker then
// normalises only the query, not some 200 materials. Settings change by new objects, so a kept
// text never outlives its material.
const searchTexts = new WeakMap<MaterialDef, { lang: string; keywords: string; hay: string; numbers: string[] }>();

function searchText(m: MaterialDef, keywords: string): { hay: string; numbers: string[] } {
  const kept = searchTexts.get(m);
  if (kept && kept.keywords === keywords && kept.lang === i18n.lang) return kept;
  const skus = (Array.isArray(m.skus) ? m.skus : [])
    .filter((s): s is string => typeof s === 'string')
    .map((s) => `${s} ${s.replace(/^\W+/, '')}`)
    .join(' ');
  const hay = norm(`${typeof m.group === 'string' ? `${m.group} ${groupLabel(m.group)}` : ''} ${m.name} ${m.thickness} мм mm ${m.length} ${m.width} ${skus} ${keywords}`);
  // A number is a whole number of the text («19» is not in «1,99»), or the start of a SKU-long one.
  const numbers = hay.match(/\d+(?:\.\d+)?/g) ?? [];
  searchTexts.set(m, { lang: i18n.lang, keywords, hay, numbers });
  return { hay, numbers };
}

/** A sheet format the company sells, as scripts/site-catalogue.py writes it from the site. */
export interface SiteMaterial {
  id: string;
  group: string;
  name: string;
  thickness: number;
  length: number;
  width: number;
  skus: string[];
  /** What it looks like (kind and wood): materials that share it share one photo. */
  look: string;
  /** The site's product titles and grades, for the search only. */
  keywords: string;
}

// Band marks on the drawing, by the wood's tone.
export const BAND_COLORS = ['#8e5b2e', '#b07a3c', '#6b4423', '#c49a6c', '#5d3a1a', '#a0522d', '#7b5e3b', '#d2a46c'];

/** Cut lines and their numbers, on screen and in the PDF: a violet no band colour comes near (the
 *  woods above, the seed's orange, red and brown, the blue of a new band type), dark enough to
 *  print grey on a black-and-white printer. Band colours stay as the person set them. */
export const CUT_COLOR = '#7b2d9a';

/** Adds the site catalogue's materials and veneer bands the settings have never been offered,
 *  once: one the person deleted does not come back with a later catalogue, and one they edited is
 *  left as it is, but for its group: nobody edits that, and it follows the catalogue. Their kerf and
 *  trim are the settings' defaults. */
export function withSiteCatalogue(
  s: Settings,
  materials: readonly SiteMaterial[],
  bands: readonly { id: string; name: string; thickness: number }[],
): { settings: Settings; added: number } {
  const offered = new Set(Array.isArray(s.siteOffered) ? s.siteOffered.filter((x) => typeof x === 'string') : []);
  const groups = new Map(materials.map((m) => [m.id, m.group]));
  const moved = (m: MaterialDef) => groups.has(m.id) && m.group !== groups.get(m.id);
  if (s.materials.some(moved)) s = { ...s, materials: s.materials.map((m) => (moved(m) ? { ...m, group: groups.get(m.id) } : m)) };
  if (materials.every((m) => offered.has(m.id)) && bands.every((b) => offered.has(b.id))) return { settings: s, added: 0 };
  const haveM = new Set(s.materials.map((m) => m.id));
  const haveB = new Set(s.bands.map((b) => b.id));
  const newMaterials: MaterialDef[] = materials
    .filter((m) => !haveM.has(m.id) && !offered.has(m.id))
    .map((m) => ({
      id: m.id,
      name: named(m.name),
      thickness: m.thickness,
      length: m.length,
      width: m.width,
      kerf: s.defaults.kerf,
      grain: true,
      trim: { ...s.defaults.trim },
      group: m.group,
      ...(m.skus.length ? { skus: [...m.skus] } : {}),
    }));
  const newBands: BandType[] = bands
    .filter((b) => !haveB.has(b.id) && !offered.has(b.id))
    .map((b, i) => ({ id: b.id, name: named(b.name), thickness: b.thickness, color: BAND_COLORS[i % BAND_COLORS.length] }));
  return {
    settings: {
      ...s,
      siteOffered: [...new Set([...offered, ...materials.map((m) => m.id), ...bands.map((b) => b.id)])],
      materials: [...s.materials, ...newMaterials],
      bands: [...s.bands, ...newBands],
    },
    added: newMaterials.length,
  };
}
