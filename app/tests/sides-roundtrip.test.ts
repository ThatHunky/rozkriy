import { describe, expect, it } from 'vitest';
import { rowsToTsv } from '../src/lib/cells';
import { type PartRow, type Sides, newPartRow, newProject, seedSettings } from '../src/lib/model';
import { parseSideCounts, sidesFor } from '../src/lib/paste';
import { addMaterial, setPartsSides } from '../src/lib/reducers';
import { sidesText } from '../src/lib/report';

// «Д» is a long side and «К» a short one on the row's own sizes, in the table, the copy, the paste and
// the printout alike: a copied row pastes back on the same sides.
function row(length: number, width: number, sides: Partial<Sides>): PartRow {
  const r = newPartRow('ply9', 'any');
  return { ...r, length, width, qty: 1, band: 'pvc04', sides: { l1: false, l2: false, w1: false, w2: false, ...sides } };
}

describe('edge-band sides round trip', () => {
  const cases: [number, number, Partial<Sides>][] = [
    [600, 300, { l1: true, l2: true }],
    [300, 600, { w1: true, w2: true }],
    [300, 600, { l1: true }],
    [300, 600, { w1: true, l1: true, l2: true }],
    [500, 500, { l1: true, w1: true }],
  ];
  for (const [l, w, s] of cases) {
    it(`${l}×${w} ${JSON.stringify(s)}`, () => {
      const r = row(l, w, s);
      const back = sidesFor(parseSideCounts(sidesText(r))!, l, w);
      // The same number of long and short sides comes back (which of the two long sides is first is not kept).
      expect(sidesText({ ...r, sides: back })).toBe(sidesText(r));
    });
  }

  it('names the long sides of a 300×600 part «Д»', () => {
    expect(sidesText(row(300, 600, { w1: true, w2: true }))).toBe('Д Д');
    expect(sidesText(row(300, 600, { l1: true, l2: true }))).toBe('К К');
  });

  it('copies the long/short letters', () => {
    const settings = seedSettings();
    const tsv = rowsToTsv([row(300, 600, { w1: true, w2: true })], settings.materials, settings.bands);
    expect(tsv.split('\r\n')[1].split('\t')[6]).toBe('Д Д');
  });

  it('sets «дві довгі» per row', () => {
    const settings = seedSettings();
    let p = addMaterial(newProject(settings), settings.materials.find((m) => m.id === 'ply9')!);
    const a = row(600, 300, {});
    const b = row(300, 600, {});
    p = { ...p, parts: [a, b] };
    const c = parseSideCounts('ДД')!;
    p = setPartsSides(p, [a.id, b.id], (r) => sidesFor(c, r.length, r.width), 'pvc04');
    expect(p.parts[0].sides).toEqual({ l1: true, l2: true, w1: false, w2: false });
    expect(p.parts[1].sides).toEqual({ l1: false, l2: false, w1: true, w2: true });
  });
});
