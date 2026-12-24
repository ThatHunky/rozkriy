import { describe, expect, it } from 'vitest';
import { OWN_GROUP, groupMaterials, materialMatches, withSiteCatalogue } from '../src/lib/catalogue';
import type { MaterialDef } from '../src/lib/model';

const mat = (id: string, name: string, thickness: number, group?: string, length = 2500, width = 1250): MaterialDef => ({
  id, name, thickness, length, width, kerf: 4, grain: true, trim: { left: 10, top: 10, right: 0, bottom: 0 }, ...(group ? { group } : {}),
});

describe('groupMaterials', () => {
  const list = [
    mat('a', 'ФК 18', 18, 'Фанера ФК'),
    mat('b', 'Моя плита', 16),
    mat('c', 'ФК 4', 4, 'Фанера ФК'),
    mat('d', 'МДФ дуб 19', 19, 'МДФ шпонований'),
    mat('e', 'ФК 4 великий', 4, 'Фанера ФК', 3050, 1525),
  ];
  it('puts own materials first, keeps the catalogue order of groups, sorts by thickness then size', () => {
    const g = groupMaterials(list);
    expect(g.map((x) => x.name)).toEqual([OWN_GROUP, 'Фанера ФК', 'МДФ шпонований']);
    expect(g[1].items.map((m) => m.id)).toEqual(['e', 'c', 'a']);
  });
  it('keeps the listed order when asked (Settings)', () => {
    expect(groupMaterials(list, false)[1].items.map((m) => m.id)).toEqual(['a', 'c', 'e']);
  });
  it('a damaged group or SKU list in a settings file does not break the lists', () => {
    const bad = { ...mat('x', 'X', 4), group: 5, skus: [7, '*1234'] } as unknown as MaterialDef;
    expect(groupMaterials([bad])[0].name).toBe(OWN_GROUP);
    expect(materialMatches(bad, '1234')).toBe(true);
  });
  it('a blank group is an own material', () => {
    expect(groupMaterials([mat('x', 'X', 4, '  ')])[0].name).toBe(OWN_GROUP);
  });
});

describe('materialMatches', () => {
  const m = mat('a', 'Фанера ФК 18 мм B/BB', 18, 'Фанера ФК', 1525, 1525);
  it('needs every word somewhere in the group, name, thickness or size', () => {
    expect(materialMatches(m, 'фк 18')).toBe(true);
    expect(materialMatches(m, '1525')).toBe(true);
    expect(materialMatches(m, '1525x1525')).toBe(true);
    expect(materialMatches(m, 'дуб')).toBe(false);
    expect(materialMatches(m, '  ')).toBe(true);
  });
});

describe('withSiteCatalogue', () => {
  const site = [
    { id: 'site-1', group: 'Фанера ФК', name: 'ФК 18 мм', thickness: 18, length: 2500, width: 1250, skus: ['*200535'], look: 'look-1', keywords: 'B/BB' },
    { id: 'site-2', group: 'Фанера ФК', name: 'ФК 4 мм', thickness: 4, length: 1525, width: 1525, skus: [], look: 'look-1', keywords: '' },
  ];
  const bands = [{ id: 'site-band-1', name: 'Шпон дуб 0,5 мм', thickness: 0.5 }];
  it('adds what the settings were never offered, with their defaults, once', async () => {
    const { seedSettings } = await import('../src/lib/model');
    const s = seedSettings();
    const r = withSiteCatalogue(s, site, bands);
    expect(r.added).toBe(2);
    const m = r.settings.materials.find((x) => x.id === 'site-1')!;
    expect(m).toMatchObject({ group: 'Фанера ФК', kerf: s.defaults.kerf, grain: true, skus: ['*200535'] });
    expect(r.settings.bands.at(-1)!.id).toBe('site-band-1');
    // Nothing new: the same settings come back.
    expect(withSiteCatalogue(r.settings, site, bands).settings).toBe(r.settings);
    // Deleted, then a later catalogue with one more material: only the new one is added; the
    // deleted one stays deleted and an edited one keeps its edits.
    const edited = {
      ...r.settings,
      materials: r.settings.materials.filter((x) => x.id !== 'site-2').map((x) => (x.id === 'site-1' ? { ...x, kerf: 3 } : x)),
    };
    const later = [...site, { ...site[1], id: 'site-3', name: 'ФК 6 мм' }];
    const next = withSiteCatalogue(edited, later, bands);
    expect(next.added).toBe(1);
    expect(next.settings.materials.some((x) => x.id === 'site-2')).toBe(false);
    expect(next.settings.materials.find((x) => x.id === 'site-1')!.kerf).toBe(3);
  });
  it('moves a material the catalogue put in another group, and leaves the rest of it', async () => {
    const { seedSettings } = await import('../src/lib/model');
    const first = withSiteCatalogue(seedSettings(), [{ ...site[0], group: 'Фанера полегшена і з тополі' }, site[1]], bands).settings;
    const edited = { ...first, materials: first.materials.map((x) => (x.id === 'site-1' ? { ...x, name: 'Моя назва', kerf: 3 } : x)) };
    const r = withSiteCatalogue(edited, site, bands);
    expect(r.added).toBe(0);
    expect(r.settings.materials.find((x) => x.id === 'site-1')).toMatchObject({ group: 'Фанера ФК', name: 'Моя назва', kerf: 3 });
    expect(r.settings.materials.find((x) => x.id === 'site-2')).toBe(edited.materials.find((x) => x.id === 'site-2'));
    expect(withSiteCatalogue(r.settings, site, bands).settings).toBe(r.settings);
  });
  it('the search finds a SKU with or without its star, and the site words', () => {
    const m = { ...mat('site-1', 'ФК 18 мм', 18, 'Фанера ФК'), skus: ['*200535'] };
    expect(materialMatches(m, '200535')).toBe(true);
    expect(materialMatches(m, '*200535')).toBe(true);
    expect(materialMatches(m, 'bb/cp', 'Фанера ФК 18 мм, BB/CP')).toBe(true);
    expect(materialMatches(m, '2005')).toBe(true);
    expect(materialMatches(m, '535')).toBe(false);
    // «19» is a whole number, not part of «1,99».
    expect(materialMatches(mat('x', 'Щит дуб 20 мм, довжина 0,9–1,99 м', 20), 'дуб 19')).toBe(false);
    expect(materialMatches(mat('y', 'МДФ дуб 19 мм', 19), 'дуб 19')).toBe(true);
    // A Ukrainian keyboard's «х» in a size, «мм» without a space, and «вільха» still a word.
    const v = mat('v', 'МДФ вільха 19 мм', 19, undefined, 2500, 1250);
    expect(materialMatches(v, '2500х1250')).toBe(true);
    expect(materialMatches(v, '19мм')).toBe(true);
    expect(materialMatches(v, 'вільха')).toBe(true);
  });
});

describe('the generated site catalogue', () => {
  it('has unique ids, valid sizes and names unique within a group', async () => {
    const { SITE_MATERIALS, SITE_BANDS } = await import('../src/lib/site-catalogue');
    expect(new Set(SITE_MATERIALS.map((m) => m.id)).size).toBe(SITE_MATERIALS.length);
    expect(new Set(SITE_BANDS.map((b) => b.id)).size).toBe(SITE_BANDS.length);
    for (const m of SITE_MATERIALS) {
      expect(m.thickness).toBeGreaterThan(0);
      expect(m.length).toBeGreaterThan(0);
      expect(m.width).toBeGreaterThan(0);
    }
    expect(new Set(SITE_MATERIALS.map((m) => `${m.group}|${m.name}`)).size).toBe(SITE_MATERIALS.length);
  });
  it('finds the birch/poplar ФК by a line copied from a price list, in its group and with its first id', async () => {
    const { SITE_MATERIALS } = await import('../src/lib/site-catalogue');
    const found = (q: string) => SITE_MATERIALS.filter((m) => materialMatches({ ...mat(m.id, m.name, m.thickness, m.group, m.length, m.width), skus: m.skus }, q, m.keywords));
    expect(found('фанера фк 18 2440*1220 ("Китай") береза\\тополя').map((m) => [m.id, m.group, m.length, m.width])).toEqual([
      ['site-ad650388db', 'Фанера ФК', 2440, 1220],
      [expect.any(String), 'Фанера ФК', 1220, 2440],
    ]);
  });
  it('has a sheet with the grain across beside each ФСФ sold both ways', async () => {
    const { SITE_MATERIALS } = await import('../src/lib/site-catalogue');
    const fsf = SITE_MATERIALS.filter((m) => m.group === 'Фанера ФСФ');
    const across = fsf.filter((m) => m.name.endsWith('волокно поперек'));
    expect(across).toHaveLength(12);
    for (const m of across) {
      expect([m.length, m.width]).toEqual([1250, 2500]);
      expect(fsf.some((x) => x.thickness === m.thickness && x.length === 2500 && x.width === 1250 && x.look === m.look)).toBe(true);
    }
  });
});

describe('a site material in a paste and in a file', () => {
  it('a pasted unknown name copies the sheet, not the site group or SKUs', async () => {
    const { seedSettings, newProject } = await import('../src/lib/model');
    const { addMaterial, insertPasted } = await import('../src/lib/reducers');
    const fk = { ...mat('site-1', 'ФК 18 мм', 18, 'Фанера ФК'), skus: ['*200535'] };
    const settings = { ...seedSettings(), materials: [fk] };
    const row = { length: 500, width: 300, qty: 1, material: 'Невідома плита', grain: null, band: null, sides: null, order: '', client: '', note: '' };
    const r = insertPasted(addMaterial(newProject(settings), fk), [row], settings, 'site-1');
    const created = r.project.materials.find((m) => m.name === 'Невідома плита')!;
    expect(created.length).toBe(2500);
    expect(created.group).toBeUndefined();
    expect(created.skus).toBeUndefined();
  });

  it('a project file keeps the group and SKUs', async () => {
    const { seedSettings, newProject } = await import('../src/lib/model');
    const { addMaterial } = await import('../src/lib/reducers');
    const { parseProject, serializeProject } = await import('../src/lib/project');
    const fk = { ...mat('site-1', 'ФК 18 мм', 18, 'Фанера ФК'), skus: ['*200535'] };
    const back = parseProject(serializeProject(addMaterial(newProject(seedSettings()), fk)));
    expect(back.materials[0]).toMatchObject({ group: 'Фанера ФК', skus: ['*200535'] });
  });
});
