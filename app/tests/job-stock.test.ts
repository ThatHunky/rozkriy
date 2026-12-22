// W5: invalid fixed stock rows are left out of the job and of the area check alike, and counted.
// Parts of a material missing from the project are counted for a warning (orphanParts).
import { describe, expect, it } from 'vitest';
import { buildJob, materialLoads, orphanParts, stockRowIsValid } from '../src/lib/job';
import { type Project, type StockRowDef, newProject, seedSettings } from '../src/lib/model';
import { addMaterial, addPartRow, addStockRow, setPartField, setStockRow, setUnlimited } from '../src/lib/reducers';

const settings = seedSettings();
const ply9 = settings.materials.find((m) => m.id === 'ply9')!;

function withPart(): Project {
  let p = addMaterial(newProject(settings), ply9);
  const a = addPartRow(p, 'ply9', 'along');
  p = setPartField(a.project, a.id, 'length', 600);
  p = setPartField(p, a.id, 'width', 400);
  return setPartField(p, a.id, 'qty', 2);
}

function withStock(p: Project, patch: Partial<Omit<StockRowDef, 'id'>>): Project {
  const a = addStockRow(p, 'ply9', ply9);
  return setStockRow(a.project, 'ply9', a.id, patch);
}

const row = (patch: Partial<StockRowDef>): StockRowDef => ({
  id: 's',
  length: 1500,
  width: 800,
  qty: 2,
  trim: { left: 10, top: 10, right: 0, bottom: 0 },
  note: '',
  ...patch,
});

describe('stockRowIsValid', () => {
  it('needs both sizes above zero, a whole count of at least one and trims of zero or more', () => {
    expect(stockRowIsValid(row({}))).toBe(true);
    expect(stockRowIsValid(row({ length: null }))).toBe(false);
    expect(stockRowIsValid(row({ width: 0 }))).toBe(false);
    expect(stockRowIsValid(row({ length: -5 }))).toBe(false);
    expect(stockRowIsValid(row({ qty: 0 }))).toBe(false);
    expect(stockRowIsValid(row({ qty: 1.5 }))).toBe(false);
    expect(stockRowIsValid(row({ qty: null }))).toBe(false);
    expect(stockRowIsValid(row({ trim: { left: -1, top: 0, right: 0, bottom: 0 } }))).toBe(false);
  });
});

describe('invalid stock rows', () => {
  it('a fractional count is left out, not floored to one sheet', () => {
    const p = withStock(withPart(), { length: 1500, width: 800, qty: 1.5 });
    const job = buildJob(p, 'Normal');
    expect(job.stock.filter((s) => s.quantity !== 'Unlimited')).toEqual([]);
    const [l] = materialLoads(p);
    expect(l.invalidStock).toBe(1);
    expect(l.fixedArea).toBe(0);
  });

  it('the job and the area check agree: invalid rows are in neither, valid ones in both', () => {
    let p = setUnlimited(withPart(), 'ply9', false);
    p = withStock(p, { length: 1500, width: 800, qty: 2 });
    p = withStock(p, { length: 1500, width: 800, qty: -3 });
    p = withStock(p, { length: 0, width: 800, qty: 4 });
    p = withStock(p, { length: 1500, width: null, qty: 1 });
    const job = buildJob(p, 'Normal');
    expect(job.stock.map((s) => s.quantity)).toEqual([{ Fixed: 2 }]);
    const [l] = materialLoads(p);
    expect(l.invalidStock).toBe(3);
    expect(l.fixedArea).toBeCloseTo((1.49 * 0.79) * 2, 6);
  });

  it('no invalid rows, none counted', () => {
    expect(materialLoads(withStock(withPart(), {}))[0].invalidStock).toBe(0);
  });
});

describe('orphanParts', () => {
  it('counts filled rows whose material is not in the project, not blank ones', () => {
    let p = withPart();
    expect(orphanParts(p)).toBe(0);
    const gone = { ...p, materials: [] };
    expect(orphanParts(gone)).toBe(1);
    expect(buildJob(gone, 'Normal').parts).toEqual([]);
    p = addPartRow(gone, 'ply9', 'along').project;
    expect(orphanParts(p)).toBe(1);
  });
});
