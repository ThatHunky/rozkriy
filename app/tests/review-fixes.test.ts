// Fixes from the whole-code review of December 2026: damaged settings, paste and copy edge cases.
import { describe, expect, it } from 'vitest';
import { rowsToTsv } from '../src/lib/cells';
import { type PartRow, newPartRow, newProject, seedSettings } from '../src/lib/model';
import { parsePaste } from '../src/lib/paste';
import { addMaterial, insertPasted } from '../src/lib/reducers';

const settings = seedSettings();

describe('copied rows and Excel formulas', () => {
  it('a note that looks like a formula goes to Excel as text and comes back unchanged', () => {
    const p0 = addMaterial(newProject(settings), settings.materials[2]);
    const rows: PartRow[] = [{ ...newPartRow('ply9', 'along'), length: 600, width: 400, qty: 1, note: '=HYPERLINK("x")', client: '-' }];
    const tsv = rowsToTsv(rows, p0.materials, settings.bands);
    expect(tsv).toContain(`'=HYPERLINK`);
    const r = parsePaste(tsv);
    if (r.kind !== 'rows') throw new Error(r.kind);
    expect(r.rows[0]).toMatchObject({ note: '=HYPERLINK("x")', client: '-' });
  });
});

describe('paste edge cases', () => {
  it('a blank «Поворот» does not undo what «Волокно» said', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tВолокно\tПоворот\n600\t400\t1\tбайдуже\t\n');
    if (r.kind !== 'rows') throw new Error(r.kind);
    expect(r.rows[0].grain).not.toBeNull();
  });

  it('a size that rounds to 0 mm is refused, not taken as 0', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\n0,04\t400\t1\n');
    if (r.kind !== 'rows') throw new Error(r.kind);
    expect(r.rows[0]?.length ?? null).toBeNull();
    expect(r.problems.length).toBe(1);
  });

  it('a paste naming a material, with no material anywhere, still works', () => {
    const empty = { ...settings, materials: [] };
    const r = parsePaste('Матеріал\tДовжина\tШирина\tКількість\nДуб 18\t600\t400\t1\n');
    if (r.kind !== 'rows') throw new Error(r.kind);
    const out = insertPasted(newProject(empty), r.rows, empty, '');
    expect(out.createdMaterials).toEqual(['Дуб 18']);
  });
});

describe('a damaged settings file', () => {
  it('leaves out list entries it cannot read instead of failing to start', async () => {
    const { parseSettings } = await import('../src/lib/app.svelte');
    const s = parseSettings('{"materials":[null,{"id":"x","name":"X"}],"bands":[5],"siteOffered":[1,"a"]}')!;
    expect(s.materials.map((m) => m.id)).toEqual(['x']);
    expect(s.bands).toEqual([]);
    expect(s.siteOffered).toEqual(['a']);
  });
});

describe('second review: sizes past the app\'s limit', () => {
  it('a typed size above 100 000 mm is refused on its cell, not sent to the engine', async () => {
    const { parseCell } = await import('../src/lib/cells');
    expect(parseCell('length', '100000')).toEqual({ value: 100000, bad: false });
    expect(parseCell('length', '2000000')).toEqual({ value: null, bad: true });
    const { parseSettingNumber } = await import('../src/lib/cells');
    expect(parseSettingNumber('250000', true)).toBeNull();
    const { stockSizeIsValid } = await import('../src/lib/job');
    expect(stockSizeIsValid(2_000_000)).toBe(false);
  });

  it('a pasted size above it is a problem of its line', async () => {
    const { parsePaste } = await import('../src/lib/paste');
    const r = parsePaste('Довжина\tШирина\tКількість\n2000000\t400\t2\n600\t400\t1\n');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0].message.replace(/\s/g, ' ')).toBe('«Довжина»: завелике — щонайбільше 100 000 мм, а не «2000000»');
    expect(r.rows.find((x) => x.length === 2000000)).toBeUndefined();
  });

  it('the engine\'s own refusal of an over-long value reads as Ukrainian', async () => {
    const { inputErrorText } = await import('../src/lib/engine');
    const t = inputErrorText({ LengthTooLarge: { field: 'part.width', id: 'p1', value: 20_000_000 } });
    expect(t).toContain('розмір деталі');
    expect(t).not.toContain('{');
  });
});

describe('second review: the size checks count the kerf beside a trim', () => {
  it('a part that fits only if the trim took the kerf is refused before the engine', async () => {
    const { newSheetRefusal } = await import('../src/lib/texts');
    const stock = { width: 25000, height: 12500, trim: { left: 100, top: 100, right: 100, bottom: 100 } };
    // 2480 mm: fits the 2480 mm work area when the trim includes the kerf, not with 4 mm on top.
    expect(newSheetRefusal({ width: 24800, height: 6000 }, stock, false, null, '№1', 40, true)).toBeNull();
    expect(newSheetRefusal({ width: 24800, height: 6000 }, stock, false, null, '№1', 40, false)).toContain('після обрізки країв');
  });
});
