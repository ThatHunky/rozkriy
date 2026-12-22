import { describe, expect, it } from 'vitest';
import { buildJob, fullSheetStockId, materialLoads, partNumbers } from '../src/lib/job';
import { type Project, newProject, seedSettings } from '../src/lib/model';
import { parsePaste } from '../src/lib/paste';
import {
  addMaterial,
  addPartRow,
  addStockRow,
  deleteParts,
  insertPasted,
  patchParts,
  removeMaterial,
  setPartField,
  setStockRow,
  setUnlimited,
  patchMaterial,
} from '../src/lib/reducers';

const settings = seedSettings();
const ply9 = settings.materials.find((m) => m.id === 'ply9')!;

function base(): Project {
  return addMaterial(newProject(settings), ply9);
}

function pasted(p: Project, text: string) {
  const r = parsePaste(text);
  if (r.kind !== 'rows') throw new Error(r.kind);
  return insertPasted(p, r.rows, settings, 'ply9');
}

describe('table edits', () => {
  it('leaves the old project untouched', () => {
    const p = base();
    const r = addPartRow(p, 'ply9', 'along');
    const q = setPartField(r.project, r.id, 'length', 600);
    expect(r.project.parts[0].length).toBeNull();
    expect(q.parts[0].length).toBe(600);
  });

  it('a no-op edit returns the same project (no undo step)', () => {
    const r = addPartRow(base(), 'ply9', 'along');
    expect(setPartField(r.project, r.id, 'grain', 'along')).toBe(r.project);
  });

  it('changes and deletes a selection', () => {
    let p = pasted(base(), '600\t400\t1\n500\t300\t2\n400\t200\t3').project;
    const ids = p.parts.slice(0, 2).map((x) => x.id);
    p = patchParts(p, ids, { grain: 'any', band: 'pvc2' });
    expect(p.parts.map((x) => x.grain)).toEqual(['any', 'any', 'along']);
    p = deleteParts(p, ids);
    expect(p.parts.map((x) => x.length)).toEqual([400]);
  });

  it('marks the calculation stale on a table edit', () => {
    let p = pasted(base(), '600\t400\t1').project;
    p = { ...p, result: { stale: false } as never };
    p = setPartField(p, p.parts[0].id, 'qty', 5);
    expect(p.result?.stale).toBe(true);
  });

  it('keeps a material with parts, removes one without', () => {
    let p = pasted(base(), '600\t400\t1').project;
    expect(removeMaterial(p, 'ply9')).toBe(p);
    p = deleteParts(p, [p.parts[0].id]);
    expect(removeMaterial(p, 'ply9').materials).toEqual([]);
  });

  it('a settings edit reaches the project copy of the material, and only the edited field', () => {
    const own = { ...base(), materials: [{ ...ply9, kerf: 3.2, length: 2500 }] };
    const p = patchMaterial(own, 'ply9', { kerf: 4 });
    expect(p.materials[0].kerf).toBe(4);
    expect(p.materials[0].length).toBe(2500);
    expect(patchMaterial(p, 'ply9', { kerf: 4 })).toBe(p);
  });
});

describe('paste into the table', () => {
  it('appends at the end, replacing blank rows there', () => {
    let p = base();
    p = addPartRow(p, 'ply9', 'along').project;
    const r = pasted(p, '600\t400\t2\n300\t200\t1');
    expect(r.project.parts).toHaveLength(2);
    expect(r.ids).toEqual(r.project.parts.map((x) => x.id));
  });

  it('finds a named material in the catalogue and adds it to the job', () => {
    const r = pasted(base(), 'Матеріал\tДовжина\tШирина\tКількість\nМДФ 16 мм\t600\t400\t2');
    expect(r.addedMaterials).toEqual(['МДФ 16 мм']);
    expect(r.project.parts[0].material).toBe('mdf16');
    expect(r.project.materials.map((m) => m.id)).toEqual(['ply9', 'mdf16']);
  });

  it('creates an unknown material as a copy of the current one', () => {
    const r = pasted(base(), 'Матеріал\tДовжина\tШирина\tКількість\nБерезова фанера 12\t600\t400\t2');
    expect(r.createdMaterials).toEqual(['Березова фанера 12']);
    const m = r.project.materials.find((x) => x.name === 'Березова фанера 12')!;
    expect(m.length).toBe(ply9.length);
    expect(r.project.parts[0].material).toBe(m.id);
  });

  it('resolves band names; an unknown band is reported', () => {
    const r = pasted(base(), 'Довжина\tШирина\tКількість\tКромка\n600\t400\t2\tПВХ 2 мм\n600\t400\t2\tАБС');
    expect(r.project.parts[0].band).toBe('pvc2');
    // A band with no sides given bands all four.
    expect(r.project.parts[0].sides).toEqual({ l1: true, l2: true, w1: true, w2: true });
    expect(r.unknownBands).toEqual(['АБС']);
    expect(r.project.parts[1].band).toBe('');
  });

  it('new rows take the default grain', () => {
    const r = pasted(base(), '600\t400\t2');
    expect(r.project.parts[0].grain).toBe(settings.defaults.grain);
  });
});

describe('the engine job', () => {
  it('maps length to X, width to Y and mm to 0.1 mm', () => {
    const r = pasted(base(), 'Довжина\tШирина\tКількість\tВолокно\tКромка\tКромки\n600,5\t400\t2\tбайдуже\tПВХ 2 мм\tД Ш');
    const job = buildJob(r.project, 'Normal');
    expect(job.parts[0]).toMatchObject({ width: 6005, height: 4000, quantity: 2, rotation: 'Free' });
    // «Д» is a side of the length: top/bottom; «Ш» a side of the width: left/right.
    expect(job.parts[0].edges).toEqual({ top: 'pvc2', bottom: null, left: 'pvc2', right: null });
    expect(job.materials).toEqual([{ id: 'ply9', kerf: 40, has_grain: true }]);
    expect(job.stock).toEqual([
      {
        id: fullSheetStockId('ply9'),
        material: 'ply9',
        width: 25000,
        height: 12500,
        quantity: 'Unlimited',
        trim: { left: 100, top: 100, right: 0, bottom: 0 },
        priority: 0,
        origin: 'Sheet',
      },
    ]);
    expect(job.options).toMatchObject({ min_strip: 0, trim_includes_kerf: true, effort: 'Normal', time_cap_ms: null });
  });

  it('fixed stock rows come first and the full-sheet row can be turned off', () => {
    let p = pasted(base(), '600\t400\t2').project;
    const a = addStockRow(p, 'ply9', ply9);
    p = setStockRow(a.project, 'ply9', a.id, { length: 1525, width: 1525, qty: 1 });
    p = setUnlimited(p, 'ply9', false);
    // Retyping the same values changes nothing (a moved layout stays fresh).
    expect(setStockRow(p, 'ply9', a.id, { length: 1525 })).toBe(p);
    expect(setUnlimited(p, 'ply9', false)).toBe(p);
    expect(patchParts(p, p.parts.map((r) => r.id), { grain: p.parts[0].grain })).toBe(p);
    const job = buildJob(p, 'Thorough');
    expect(job.stock).toHaveLength(1);
    expect(job.stock[0]).toMatchObject({ width: 15250, height: 15250, quantity: { Fixed: 1 }, priority: 1 });
    expect(job.options.time_cap_ms).toBeGreaterThan(0);
  });

  it('leaves out rows that are not filled in and materials without parts', () => {
    let p = addMaterial(base(), settings.materials[0]);
    p = addPartRow(p, 'ply9', 'along').project;
    p = pasted(p, '600\t400\t2').project;
    const half = addPartRow(p, 'ply9', 'along');
    p = setPartField(half.project, half.id, 'length', 500);
    const job = buildJob(p, 'Normal');
    expect(job.parts).toHaveLength(1);
    expect(job.materials.map((m) => m.id)).toEqual(['ply9']);
  });

  it('group rows of a material share one group', () => {
    const r = pasted(base(), '600\t400\t2\tгрупа\n300\t200\t1\tгрупа');
    const job = buildJob(r.project, 'Normal');
    expect(job.parts[0].rotation).toEqual(job.parts[1].rotation);
    expect(job.parts[0].rotation).toEqual({ Group: 'ply9::group' });
  });

  it('numbers parts by their row', () => {
    const r = pasted(base(), '600\t400\t2\n300\t200\t1');
    expect(Object.values(partNumbers(r.project))).toEqual([1, 2]);
  });

  it('the live line: parts area against the sheet area', () => {
    const r = pasted(base(), '2490\t1240\t3');
    const [l] = materialLoads(r.project);
    expect(l.partsCount).toBe(3);
    expect(l.partsArea).toBeCloseTo(9.2628, 4);
    expect(l.sheetArea).toBeCloseTo(2.49 * 1.24, 6);
    expect(l.minSheets).toBe(3);
    let p = setUnlimited(r.project, 'ply9', false);
    expect(materialLoads(p)[0].short).toBe(true);
    const a = addStockRow(p, 'ply9', ply9);
    p = setStockRow(a.project, 'ply9', a.id, { qty: 3 });
    expect(materialLoads(p)[0].short).toBe(false);
  });
});
