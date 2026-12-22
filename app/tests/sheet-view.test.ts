// The magnet of a drag, the free places of a chosen part, and where a moved part ended up.
import { describe, expect, it } from 'vitest';
import type { EJob, EPlacement } from '../src/lib/engine-types';
import { type EditState, allowedTurns, movePart, placementIndex } from '../src/lib/moves';
import { freeSpots, snapDrop } from '../src/lib/sheet-view';
import { testEngine } from './engine';

const work = { x: 100, y: 100, w: 24300, h: 12100 };
const at = (x: number, y: number, w: number, h: number, part = 'a'): EPlacement => ({ part, x, y, w, h, rotated: false });
const KERF = 40;
const REACH = 400;

describe('snapDrop', () => {
  it('pulls a part to the edge of the work area and to a neighbour, one blade away', () => {
    expect(snapDrop(work, [], [], KERF, 6000, 4000, [260, 30], REACH)).toEqual({ x: 100, y: 100, clear: true });
    expect(snapDrop(work, [at(100, 100, 6000, 4000)], [], KERF, 6000, 4000, [6350, 250], REACH)).toEqual({ x: 6140, y: 100, clear: true });
    // A little over the neighbour: beside it, not on it.
    expect(snapDrop(work, [at(100, 100, 6000, 4000)], [], KERF, 6000, 4000, [5900, 250], REACH)).toEqual({ x: 6140, y: 100, clear: true });
  });

  it('the far edges too, and a part beyond the sheet is brought back in', () => {
    expect(snapDrop(work, [], [], KERF, 6000, 4000, [18300, 8100], REACH)).toEqual({ x: 18400, y: 8200, clear: true });
    expect(snapDrop(work, [], [], KERF, 6000, 4000, [-5000, 90000], REACH)).toEqual({ x: 100, y: 8200, clear: true });
  });

  it('leaves a part alone where nothing is near', () => {
    expect(snapDrop(work, [at(100, 100, 3000, 3000)], [], KERF, 2000, 2000, [9000, 7000], REACH)).toEqual({ x: 9000, y: 7000, clear: true });
  });

  it('a neighbour wins over an edge that only lines up', () => {
    // Facing neighbour ends at 6100 (so 6140 touches it); a part far below starts at 6300.
    const others = [at(100, 100, 6000, 4000), at(6300, 9000, 3000, 3000)];
    expect(snapDrop(work, others, [], KERF, 3000, 3000, [6250, 300], REACH).x).toBe(6140);
  });

  it('keeps to a cut that already runs there', () => {
    const free = [{ x: 9000, y: 5000, w: 8000, h: 3000 }];
    expect(snapDrop(work, [], free, KERF, 2000, 2000, [9150, 5200], REACH)).toEqual({ x: 9000, y: 5000, clear: true });
  });

  it('says when the place is taken, and when the part is larger than the sheet', () => {
    expect(snapDrop(work, [at(100, 100, 12000, 12000)], [], KERF, 3000, 3000, [4000, 4000], REACH)).toEqual({ x: 4000, y: 4000, clear: false });
    expect(snapDrop(work, [], [], KERF, 30000, 3000, [4000, 4000], REACH).clear).toBe(false);
  });

  it('a clear answer always keeps the blade between the parts', () => {
    const others = [at(100, 100, 6000, 4000), at(100, 4140, 3000, 5000), at(6140, 100, 5000, 2500)];
    for (let x = 0; x < 15000; x += 370) {
      for (let y = 0; y < 9000; y += 410) {
        const s = snapDrop(work, others, [], KERF, 2500, 1800, [x, y], REACH);
        if (!s.clear) continue;
        expect(s.x >= work.x && s.y >= work.y && s.x + 2500 <= work.x + work.w && s.y + 1800 <= work.y + work.h).toBe(true);
        for (const o of others) {
          expect(s.x >= o.x + o.w + KERF || o.x >= s.x + 2500 + KERF || s.y >= o.y + o.h + KERF || o.y >= s.y + 1800 + KERF).toBe(true);
        }
      }
    }
  });
});

describe('freeSpots', () => {
  it('finds the leftovers a part fits into, turned only where it must and may be', () => {
    const part = { width: 6000, height: 2000 };
    const leftovers = [{ x: 0, y: 0, w: 7000, h: 2500 }, { x: 0, y: 0, w: 2100, h: 9000 }, { x: 0, y: 0, w: 1000, h: 9000 }];
    expect([...freeSpots(leftovers, part, [false, true])]).toEqual([[0, false], [1, true]]);
    expect([...freeSpots(leftovers, part, [false])]).toEqual([[0, false]]);
    expect([...freeSpots(leftovers, part, [true])]).toEqual([[1, true]]);
  });
});

describe('after a move', () => {
  const edges = { left: null, top: null, right: null, bottom: null };
  const trim = { left: 0, top: 0, right: 0, bottom: 0 };
  const job: EJob = {
    materials: [{ id: 'm', kerf: 40, has_grain: true }],
    stock: [{ id: 'full', material: 'm', width: 25000, height: 12500, quantity: 'Unlimited', trim, priority: 0, origin: 'Sheet' }],
    parts: [
      { id: 'a', material: 'm', width: 12000, height: 6000, quantity: 8, rotation: 'Locked', edges, label: '' },
      { id: 'b', material: 'm', width: 3000, height: 2000, quantity: 1, rotation: 'Free', edges, label: '' },
      { id: 'g', material: 'm', width: 2000, height: 1000, quantity: 2, rotation: { Group: 'x' }, edges, label: '' },
    ],
    options: { first_cut: 'Any', min_strip: 0, trim_includes_kerf: true, effort: 'Normal', seed: 1, node_budget: null, time_cap_ms: null },
  };

  it('says where the part lies, also when its sheet became one more identical copy', async () => {
    const engine = testEngine();
    const sol = await engine.solve(job);
    const start: EditState = { job, patterns: sol.patterns, unplaced: [] };
    const name = (id: string) => id;
    const pattern = start.patterns.findIndex((p) => p.placements.some((q) => q.part === 'b'));
    const placement = start.patterns[pattern].placements.findIndex((q) => q.part === 'b');
    const out = await movePart(engine, start, { source: { kind: 'sheet', pattern, placement }, target: { kind: 'new', stock: 'full' }, drop: null, rotated: true }, name);
    if (!out.ok || !out.landed) throw new Error('moved');
    const sheet = out.solution.patterns[out.landed.pattern];
    const i = placementIndex(sheet, out.landed.placement);
    expect(sheet.placements[i]).toMatchObject({ part: 'b', rotated: true, w: 2000, h: 3000 });
    // One «a» off a full «×N» sheet and back: it is a copy of that sheet again.
    const full = start.patterns.findIndex((p) => p.copies > 1);
    const spot = start.patterns[full].placements[0];
    const back = await movePart(engine, start, { source: { kind: 'sheet', pattern: full, placement: 0 }, target: { kind: 'sheet', pattern: full }, drop: [spot.x, spot.y], rotated: spot.rotated }, name);
    if (!back.ok || !back.landed) throw new Error('moved');
    expect(back.landed.pattern).toBe(full);
    expect(placementIndex(back.solution.patterns[full], back.landed.placement)).toBeGreaterThanOrEqual(0);
    const off = await movePart(engine, start, { source: { kind: 'sheet', pattern, placement }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(off.ok && off.landed).toBeNull();
  });

  it('knows which way a part may lie: grain, a group already on the sheets', async () => {
    const sol = await testEngine().solve(job);
    const st: EditState = { job, patterns: sol.patterns, unplaced: [] };
    expect(allowedTurns(st, 'a', null)).toEqual([false]);
    expect(allowedTurns(st, 'b', null)).toEqual([false, true]);
    expect(allowedTurns(st, 'g', null)).toHaveLength(1);
    expect(allowedTurns({ ...st, patterns: [] }, 'g', null)).toEqual([false, true]);
    expect(allowedTurns(st, 'none', null)).toEqual([]);
  });
});
