// The UX review's fixes that are pure logic: plural forms, side letters in «Кромка», the column
// guess of the paste dialog, a part bigger than its sheet, the cut line's colour.
import { describe, expect, it } from 'vitest';
import { NOUNS, count, plural } from '../src/lib/format';
import { applyMapping, guessMapping, parsePaste, parseSideCounts } from '../src/lib/paste';
import { addMaterial as addMaterialTo, insertPasted } from '../src/lib/reducers';
import { oversize } from '../src/lib/cells';
import { newSheetRefusal } from '../src/lib/texts';
import { BAND_COLORS, CUT_COLOR } from '../src/lib/catalogue';
import { fitName } from '../src/lib/pdf';
import { type Project, newPartRow, newProject, seedSettings } from '../src/lib/model';

describe('plural', () => {
  it('takes the Ukrainian form after a count', () => {
    const cases: [number, string][] = [
      [0, 'різів'],
      [1, 'різ'],
      [2, 'різи'],
      [4, 'різи'],
      [5, 'різів'],
      [11, 'різів'],
      [12, 'різів'],
      [14, 'різів'],
      [21, 'різ'],
      [22, 'різи'],
      [101, 'різ'],
      [111, 'різів'],
      [112, 'різів'],
      [1004, 'різи'],
    ];
    for (const [n, form] of cases) expect(plural(n, NOUNS.cut)).toBe(form);
  });

  it('writes the count with its noun', () => {
    expect(count(1, NOUNS.sheet)).toBe('1 лист');
    expect(count(3, NOUNS.sheet)).toBe('3 листи');
    expect(count(6, NOUNS.sheet)).toBe('6 листів');
    expect(count(21, NOUNS.row)).toBe('21 рядок');
    expect(count(2, NOUNS.part)).toBe('2 деталі');
    expect(plural(2.5, NOUNS.sheet)).toBe('листи');
  });
});

describe('side letters with a count («2Д 2К», as the card and the printout write them)', () => {
  it('reads a digit before a letter as that many sides', () => {
    expect(parseSideCounts('2Д 2К')).toEqual({ long: 2, short: 2 });
    expect(parseSideCounts('2Д')).toEqual({ long: 2, short: 0 });
    expect(parseSideCounts('Д К')).toEqual({ long: 1, short: 1 });
    expect(parseSideCounts('2ДК')).toEqual({ long: 2, short: 1 });
  });

  it('still refuses what is not sides', () => {
    expect(parseSideCounts('3Д')).toBeNull();
    expect(parseSideCounts('2Д Д')).toBeNull();
    expect(parseSideCounts('Д2')).toBeNull();
    expect(parseSideCounts('ПВХ 2 мм')).toBeNull();
    // A digit alone is still the count of sides, longest first.
    expect(parseSideCounts('3')).toEqual({ long: 2, short: 1 });
  });
});

describe('a «Кромка» column of side letters (no «Кромки» column)', () => {
  const s = seedSettings();
  const bands = s.bands;

  it('is read as the sides, with the catalogue’s first band, and says so', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tКромка\n600\t400\t1\tДДКК\n300\t700\t1\tДД\n500\t200\t1\t\n800\t300\t1\t2Д К\n', bands);
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.bandAsSides).toEqual({ letters: ['ДДКК', 'ДД', '2ДК'], band: 'ПВХ 0,4 мм' });
    expect(r.problems).toEqual([]);
    const project = addMaterialTo(newProject(s), s.materials[0]);
    const out = insertPasted(project, r.rows, s, s.materials[0].id);
    const rows = out.project.parts;
    expect(out.unknownBands).toEqual([]);
    expect(rows[0]).toMatchObject({ band: 'pvc04', sides: { l1: true, l2: true, w1: true, w2: true } });
    // 300 × 700: the long sides are the width's.
    expect(rows[1]).toMatchObject({ band: 'pvc04', sides: { l1: false, l2: false, w1: true, w2: true } });
    expect(rows[2]).toMatchObject({ band: '', sides: { l1: false, l2: false, w1: false, w2: false } });
    expect(rows[3]).toMatchObject({ band: 'pvc04', sides: { l1: true, l2: true, w1: true, w2: false } });
  });

  it('keeps SPEC 6.4 otherwise: a known band name, a «Кромки» column, bare digits, no bands', () => {
    // One cell names a known band: the column is band names, and «ДД» is an unknown band.
    const named = parsePaste('Довжина\tШирина\tКількість\tКромка\n600\t400\t1\tДД\n600\t400\t1\tПВХ 2 мм\n', bands);
    expect(named.kind === 'rows' && named.bandAsSides).toBeFalsy();
    expect(named.kind === 'rows' && named.rows[0].band).toBe('ДД');
    // A «Кромки» column says the sides itself.
    const both = parsePaste('Довжина\tШирина\tКількість\tКромка\tКромки\n600\t400\t1\tДД\tД\n', bands);
    expect(both.kind === 'rows' && both.bandAsSides).toBeFalsy();
    // Bare digits are not taken for sides.
    const digits = parsePaste('Довжина\tШирина\tКількість\tКромка\n600\t400\t1\t2\n', bands);
    expect(digits.kind === 'rows' && digits.bandAsSides).toBeFalsy();
    // Without a band catalogue there is no band to give.
    const none = parsePaste('Довжина\tШирина\tКількість\tКромка\n600\t400\t1\tДД\n');
    expect(none.kind === 'rows' && none.bandAsSides).toBeFalsy();
  });

  it('works through the column dialog too', () => {
    const { rows, bandAsSides } = applyMapping([['600', '400', '2', 'ДК']], ['length', 'width', 'qty', 'band'], 1, bands);
    expect(bandAsSides?.letters).toEqual(['ДК']);
    expect(rows[0].band).toBe('ПВХ 0,4 мм');
    expect(rows[0].sides).toEqual({ l1: true, l2: false, w1: true, w2: false });
  });
});

describe('the column dialog starts from a guess', () => {
  it('takes the first three columns of numbers for length, width and quantity', () => {
    const g = guessMapping([
      ['A1', 'Шафа', '600', '400', '2', 'дуб'],
      ['A2', 'Шафа', '700', '300', '1', 'дуб'],
    ]);
    expect(g.mapping).toEqual([null, null, 'length', 'width', 'qty', null]);
    expect(g.skipFirst).toBe(false);
  });

  it('skips a running number and notices a header row it does not know', () => {
    const g = guessMapping([
      ['Поз.', 'Д', 'Ш', 'К', 'Опис'],
      ['1', '600', '400', '2', 'полиця'],
      ['2', '700', '300', '1', 'дно'],
      ['3', '500,5', '300', '4', 'кришка'],
    ]);
    expect(g.mapping).toEqual([null, 'length', 'width', 'qty', null]);
    expect(g.skipFirst).toBe(true);
  });

  it('guesses what it can with fewer numbers', () => {
    expect(guessMapping([['600', 'x', '400', 'y', 'z']]).mapping).toEqual(['length', null, 'width', null, null]);
  });
});

describe('a part bigger than its sheet (a warning while typing)', () => {
  const s = seedSettings();
  // Фанера 9 мм: 2500 × 1250, trims 10 left and top.
  const base = (): Project => addMaterialTo(newProject(s), s.materials.find((m) => m.id === 'ply9')!);
  const row = (length: number, width: number, grain: 'along' | 'any' = 'along') => ({ ...newPartRow('ply9', grain), length, width, qty: 1 });

  it('fits: nothing to say', () => {
    expect(oversize(row(2490, 1240), base())).toEqual({});
    expect(oversize(row(1200, 2400, 'any'), base())).toEqual({});
  });

  it('names the cell that is too big, against the sheet or its trimmed size', () => {
    expect(oversize(row(2600, 600), base())).toEqual({ length: 'Довша за лист 2\u00a0500 мм' });
    expect(oversize(row(2495, 600), base())).toEqual({ length: 'Довша, ніж лист після обрізки: 2\u00a0490 мм' });
    expect(oversize(row(600, 1300), base())).toEqual({ width: 'Ширша за лист 1\u00a0250 мм' });
    // Grain along: 1200 × 2400 would fit only turned.
    expect(oversize(row(1200, 2400), base())).toEqual({ width: 'Ширша за лист 1\u00a0250 мм' });
  });

  it('judges a turnable part both ways', () => {
    expect(oversize(row(3000, 600, 'any'), base())).toEqual({ length: 'Довша за лист 2\u00a0500 мм' });
    expect(oversize(row(1300, 1300, 'any'), base())).toEqual({ width: 'Ширша за лист 1\u00a0250 мм' });
  });

  it('counts the stock rows of the material', () => {
    const p = base();
    const big = { id: 's1', length: 3050, width: 1525, qty: 2, trim: { left: 0, top: 0, right: 0, bottom: 0 }, note: '' };
    const withStock: Project = { ...p, stock: [{ material: 'ply9', unlimited: true, rows: [big] }] };
    expect(oversize(row(2600, 600), withStock)).toEqual({});
    const onlyStock: Project = { ...p, stock: [{ material: 'ply9', unlimited: false, rows: [{ ...big, length: 2000, width: 1000 }] }] };
    expect(oversize(row(2100, 600), onlyStock)).toEqual({ length: 'Довша за лист 2\u00a0000 мм' });
  });

  it('says nothing for a row not filled in', () => {
    expect(oversize({ ...row(3000, 600), width: null }, base())).toEqual({});
  });
});

describe('a part dropped on «Новий лист» that is bigger than the sheet', () => {
  const stock = { width: 25000, height: 12500, trim: { left: 100, top: 100, right: 0, bottom: 0 } };

  it('is refused in its own words', () => {
    const t = newSheetRefusal({ width: 30000, height: 6000 }, stock, false, null, '№7');
    expect(t).toContain('Деталь №7 (3\u00a0000 × 600 мм) більша за лист 2\u00a0500 × 1\u00a0250 мм');
    expect(newSheetRefusal({ width: 24950, height: 6000 }, stock, false, null, '№7')).toContain('після обрізки країв');
  });

  it('suggests turning it when only the other way fits', () => {
    expect(newSheetRefusal({ width: 6000, height: 20000 }, stock, true, false, '№3')).toContain('натисніть R');
    expect(newSheetRefusal({ width: 6000, height: 20000 }, stock, true, null, '№3')).toBeNull();
    expect(newSheetRefusal({ width: 6000, height: 4000 }, stock, false, null, '№3')).toBeNull();
  });
});

describe('the cut line colour', () => {
  it('is none of the band colours a drawing can hold', () => {
    const used = [...BAND_COLORS, ...seedSettings().bands.map((b) => b.color), '#2e86c1'].map((c) => c.toLowerCase());
    expect(used).not.toContain(CUT_COLOR.toLowerCase());
  });
});

describe('a material name in a narrow printed column', () => {
  // One unit per character: enough to see what is kept.
  const width = (t: string) => t.length;

  it('is cut before its size, never through it', () => {
    const name = 'Столярна плита шпон. горіх американський 19 мм 2800×2070';
    const t = fitName(name, 34, width);
    expect(t.endsWith(' 19 мм 2800×2070')).toBe(true);
    expect(t).toContain('…');
    expect(width(t)).toBeLessThanOrEqual(34);
    expect(fitName('ФК 12 мм 2500×1250', 40, width)).toBe('ФК 12 мм 2500×1250');
  });

  it('cuts a name with no size at its end as any text', () => {
    expect(fitName('Стінова панель горіх європейський', 12, width).endsWith('…')).toBe(true);
  });
});
