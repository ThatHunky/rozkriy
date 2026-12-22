import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { type Engine, EngineInvalid, type PlaceRequest } from '../src/lib/engine';
import type { ECutTree, EJob, EPlacement, ESolution } from '../src/lib/engine-types';
import { buildJob } from '../src/lib/job';
import { type EditState, engineUnplaced, invalidMoveText, movePart, tooComplexText } from '../src/lib/moves';
import { parseProject } from '../src/lib/project';
import { testEngine } from './engine';

const engine = testEngine();
const name = (id: string) => id;

function stateOf(job: EJob, sol: ESolution): EditState {
  return { job, patterns: sol.patterns, unplaced: sol.unplaced.map((u) => ({ ...u })) };
}

async function valid(st: EditState): Promise<string[]> {
  const sol = await engine.summarize(st.job, st.patterns, engineUnplaced(st.unplaced));
  return (await engine.validate(st.job, sol)).map((v) => v.message);
}

const sheets = (st: EditState) => st.patterns.reduce((a, p) => a + p.copies, 0);
const placed = (st: EditState) => st.patterns.reduce((a, p) => a + p.copies * p.placements.length, 0);

/** A small job of identical sheets: eight 1200 × 600 parts, four to a 2500 × 1250 sheet. */
function repeatedJob(): EJob {
  return {
    materials: [{ id: 'm', kerf: 40, has_grain: true }],
    stock: [
      { id: 'full', material: 'm', width: 25000, height: 12500, quantity: 'Unlimited', trim: { left: 0, top: 0, right: 0, bottom: 0 }, priority: 0, origin: 'Sheet' },
    ],
    parts: [
      { id: 'a', material: 'm', width: 12000, height: 6000, quantity: 8, rotation: 'Locked', edges: { left: null, top: null, right: null, bottom: null }, label: '' },
      { id: 'b', material: 'm', width: 3000, height: 2000, quantity: 1, rotation: 'Free', edges: { left: null, top: null, right: null, bottom: null }, label: '' },
    ],
    options: { first_cut: 'Any', min_strip: 0, trim_includes_kerf: true, effort: 'Normal', seed: 1, node_budget: null, time_cap_ms: null },
  };
}

describe('manual moves on the real 9 mm job', () => {
  let job: EJob;
  let start: EditState;

  beforeAll(async () => {
    const text = readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8');
    job = buildJob(parseProject(text), 'Normal');
    start = stateOf(job, await engine.solve(job));
    expect(await valid(start)).toEqual([]);
  });

  it('moves a part within its sheet', async () => {
    const pi = start.patterns.findIndex((p) => p.copies === 1 && p.leftovers.length > 0);
    const pat = start.patterns[pi];
    const l = pat.leftovers[0];
    const out = await movePart(engine, start, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'sheet', pattern: pi }, drop: [l.x, l.y], rotated: pat.placements[0].rotated }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(await valid(out.state)).toEqual([]);
    expect(placed(out.state)).toBe(placed(start));
    expect(sheets(out.state)).toBe(sheets(start));
  });

  it('takes a part off a sheet into the unplaced list, and puts it back on a new sheet', async () => {
    const pi = start.patterns.findIndex((p) => p.copies === 1 && p.stock.endsWith('::full'));
    const part = start.patterns[pi].placements[0].part;
    const off = await movePart(engine, start, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(off.ok).toBe(true);
    if (!off.ok) return;
    expect(off.state.unplaced).toContainEqual({ part, quantity: 1, reason: 'Manual' });
    expect(off.solution.totals.unplaced_count).toBe(start.unplaced.length + 1);
    expect(await valid(off.state)).toEqual([]);

    const on = await movePart(engine, off.state, { source: { kind: 'unplaced', part }, target: { kind: 'new', stock: job.stock.find((s) => s.quantity === 'Unlimited')!.id }, drop: null, rotated: null }, name);
    expect(on.ok).toBe(true);
    if (!on.ok) return;
    expect(on.state.unplaced.some((u) => u.part === part)).toBe(false);
    expect(sheets(on.state)).toBe(sheets(start) + 1);
    expect(await valid(on.state)).toEqual([]);
  });

  it('refuses a drop that cannot fit and leaves everything as it was', async () => {
    // Row 34 (2500 × 900) needs a whole untrimmed sheet; a trimmed full sheet cannot take it.
    const src = start.patterns.findIndex((p) => p.placements.some((pl) => pl.part === 'r34'));
    const target = start.patterns.findIndex((p, i) => i !== src && p.stock.endsWith('::full'));
    const placement = start.patterns[src].placements.findIndex((pl) => pl.part === 'r34');
    const out = await movePart(engine, start, { source: { kind: 'sheet', pattern: src, placement }, target: { kind: 'sheet', pattern: target }, drop: [0, 0], rotated: null }, name);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason).toMatch(/[А-Яа-яІіЇїЄє]/);
  });

  it('refuses a new sheet of a fixed row that is used up', async () => {
    const fixed = job.stock.find((s) => s.quantity !== 'Unlimited')!;
    const pi = start.patterns.findIndex((p) => p.stock.endsWith('::full') && p.copies === 1);
    const out = await movePart(engine, start, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'new', stock: fixed.id }, drop: null, rotated: null }, name);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain('Листів цього розміру більше немає');
  });
});

describe('copies and orientation', () => {
  it('moving a part on a «×N» pattern splits one copy off first', async () => {
    const job = repeatedJob();
    const st = stateOf(job, await engine.solve(job));
    const pi = st.patterns.findIndex((p) => p.copies > 1);
    expect(pi).toBeGreaterThanOrEqual(0);
    const copies = st.patterns[pi].copies;
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(sheets(out.state)).toBe(sheets(st));
    expect(out.state.patterns.some((p) => p.copies === copies - 1)).toBe(true);
    expect(await valid(out.state)).toEqual([]);
  });

  it('identical sheets merge back into one pattern', async () => {
    const job = repeatedJob();
    const st = stateOf(job, await engine.solve(job));
    const pi = st.patterns.findIndex((p) => p.copies > 1);
    const pl = st.patterns[pi].placements[0];
    // Moving a part to where it already is gives the same sheet, which joins its copies again.
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'sheet', pattern: pi }, drop: [pl.x, pl.y], rotated: false }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.state.patterns.find((p) => p.stock === st.patterns[pi].stock && p.placements.length === st.patterns[pi].placements.length)?.copies).toBe(st.patterns[pi].copies);
  });

  it('refuses to turn a part locked to the grain', async () => {
    const job = repeatedJob();
    const st = stateOf(job, await engine.solve(job));
    const pi = st.patterns.findIndex((p) => p.placements.some((x) => x.part === 'a'));
    const k = st.patterns[pi].placements.findIndex((x) => x.part === 'a');
    const pl = st.patterns[pi].placements[k];
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: pi, placement: k }, target: { kind: 'sheet', pattern: pi }, drop: [pl.x, pl.y], rotated: true }, name);
    expect(out).toEqual({ ok: false, reason: 'Деталь не можна повертати: волокно вздовж.' });
  });

  it('turns a free part where it lies', async () => {
    const job = repeatedJob();
    const st = stateOf(job, await engine.solve(job));
    const pi = st.patterns.findIndex((p) => p.placements.some((x) => x.part === 'b'));
    const k = st.patterns[pi].placements.findIndex((x) => x.part === 'b');
    const pl = st.patterns[pi].placements[k];
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: pi, placement: k }, target: { kind: 'sheet', pattern: pi }, drop: [pl.x, pl.y], rotated: !pl.rotated }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const turned = out.state.patterns.flatMap((p) => p.placements).find((x) => x.part === 'b')!;
    expect(turned.rotated).toBe(!pl.rotated);
    expect(await valid(out.state)).toEqual([]);
  });
});

describe('a removal re-checks the sheet (minimum strip)', () => {
  // 1000 × 1000 sheet, no trim, no kerf, minimum strip 50 mm: a 960 mm part and a 40 mm one fill
  // it exactly. Without the narrow one, a 40 mm waste strip would remain: not cuttable.
  const job: EJob = {
    materials: [{ id: 'm', kerf: 0, has_grain: true }],
    stock: [{ id: 's', material: 'm', width: 10000, height: 10000, quantity: { Fixed: 1 }, trim: { left: 0, top: 0, right: 0, bottom: 0 }, priority: 0, origin: 'Sheet' }],
    parts: [
      { id: 'wide', material: 'm', width: 9600, height: 10000, quantity: 1, rotation: 'Locked', edges: { left: null, top: null, right: null, bottom: null }, label: '' },
      { id: 'narrow', material: 'm', width: 400, height: 10000, quantity: 1, rotation: 'Locked', edges: { left: null, top: null, right: null, bottom: null }, label: '' },
    ],
    options: { first_cut: 'Any', min_strip: 500, trim_includes_kerf: true, effort: 'Normal', seed: 1, node_budget: null, time_cap_ms: null },
  };

  async function handLaid(): Promise<EditState> {
    // Laid out by hand (the packer would not choose it): the wide part, then the narrow one.
    const placements = [
      { part: 'wide', x: 0, y: 0, w: 9600, h: 10000, rotated: false },
      { part: 'narrow', x: 9600, y: 0, w: 400, h: 10000, rotated: false },
    ];
    const built = await engine.rebuild(job, 's', placements);
    if ('error' in built) throw new Error(JSON.stringify(built.error));
    const pattern = { stock: 's', material: 'm', copies: 1, sheet_width: 10000, sheet_height: 10000, ...built.ok };
    const st: EditState = { job, patterns: [pattern], unplaced: [] };
    expect(await valid(st)).toEqual([]);
    return st;
  }

  it('refuses to take off a part when the rest would leave a strip under the minimum', async () => {
    const st = await handLaid();
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: 1 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain('мінімальну');
  });

  it('such a part can still be dropped back where it is cuttable on its own sheet', async () => {
    const st = await handLaid();
    const back = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: 1 }, target: { kind: 'sheet', pattern: 0 }, drop: [9600, 0], rotated: false }, name);
    expect(back.ok).toBe(true);
    if (back.ok) expect(await valid(back.state)).toEqual([]);
    const elsewhere = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: 1 }, target: { kind: 'sheet', pattern: 0 }, drop: [3000, 0], rotated: false }, name);
    expect(elsewhere.ok).toBe(false);
    if (!elsewhere.ok) expect(elsewhere.reason).toContain('мінімальн');
  });

  it('a new sheet of a fixed row is allowed when the part leaves the only sheet of that row', async () => {
    const single: EJob = { ...job, parts: [job.parts[1]], options: { ...job.options, min_strip: 0 } };
    const st = stateOf(single, await engine.solve(single));
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'new', stock: 's' }, drop: null, rotated: null }, name);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(sheets(out.state)).toBe(1);
      expect(await valid(out.state)).toEqual([]);
    }
  });
});

describe('dense sheets, the cut tree and the validator (engine review)', () => {
  /** A saved 2500 × 1250 mm sheet of 104 parts with a 100 mm minimum strip, on which every move
   *  used to be refused as too complex; the job's quantities are what the sheet holds. */
  async function denseSheet(): Promise<EditState> {
    const text = readFileSync(new URL('../../crates/cut-wasm/tests/fixtures/dense-min-strip-104-parts.json', import.meta.url), 'utf8');
    const saved = JSON.parse(text) as { job: EJob; stock: string; placements: EPlacement[] };
    const job: EJob = {
      ...saved.job,
      parts: saved.job.parts.map((p) => ({ ...p, quantity: saved.placements.filter((q) => q.part === p.id).length })),
    };
    const built = await engine.rebuild(job, saved.stock, saved.placements);
    if ('error' in built) throw new Error(JSON.stringify(built.error));
    const row = job.stock.find((r) => r.id === saved.stock)!;
    const pattern = { stock: saved.stock, material: row.material, copies: 1, sheet_width: row.width, sheet_height: row.height, ...built.ok };
    const st: EditState = { job, patterns: [pattern], unplaced: [] };
    expect(await valid(st)).toEqual([]);
    return st;
  }

  it('parts of a dense sheet with a minimum strip come off and go back', async () => {
    const st = await denseSheet();
    const min = st.job.options.min_strip;
    const ks = st.patterns[0].placements.map((p, k) => (p.w >= min && p.h >= min ? k : -1)).filter((k) => k >= 0).slice(0, 6);
    expect(ks.length).toBe(6);
    for (const k of ks) {
      const pl = st.patterns[0].placements[k];
      const off = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: k }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
      expect(off.ok, off.ok ? '' : off.reason).toBe(true);
      if (!off.ok) return;
      expect(await valid(off.state)).toEqual([]);
      const back = await movePart(engine, off.state, { source: { kind: 'unplaced', part: pl.part }, target: { kind: 'sheet', pattern: 0 }, drop: [pl.x, pl.y], rotated: pl.rotated }, name);
      expect(back.ok, back.ok ? '' : back.reason).toBe(true);
      if (back.ok) expect(await valid(back.state)).toEqual([]);
    }
  });

  /** The real engine with its calls recorded, and some answers replaced. */
  function spied(over: Partial<Engine> = {}) {
    const trees: (ECutTree | undefined)[] = [];
    const e: Engine = {
      ...engine,
      rebuild: (job, stock, placements, tree) => {
        trees.push(tree);
        return engine.rebuild(job, stock, placements, tree);
      },
      place: (req: PlaceRequest) => {
        trees.push(req.tree);
        return engine.place(req);
      },
      ...over,
    };
    return { e, trees };
  }

  /** One sheet holding three parts. */
  function oneSheetJob(): EJob {
    const base = repeatedJob();
    return { ...base, parts: [{ ...base.parts[0], quantity: 1 }, { ...base.parts[1], quantity: 2 }] };
  }

  it("every rebuild and drop is given the sheet's tree before the edit", async () => {
    const job = oneSheetJob();
    const st = stateOf(job, await engine.solve(job));
    // A sheet with more than one part: taking the last part off a sheet drops the sheet unrebuilt.
    const pi = st.patterns.findIndex((p) => p.copies === 1 && p.placements.length > 1);
    expect(pi).toBeGreaterThanOrEqual(0);
    const k = 0;
    const { e, trees } = spied();
    const off = await movePart(e, st, { source: { kind: 'sheet', pattern: pi, placement: k }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(off.ok).toBe(true);
    const pl = st.patterns[pi].placements[k];
    const same = await movePart(e, st, { source: { kind: 'sheet', pattern: pi, placement: k }, target: { kind: 'sheet', pattern: pi }, drop: [pl.x, pl.y], rotated: pl.rotated }, name);
    expect(same.ok).toBe(true);
    expect(trees.length).toBeGreaterThanOrEqual(2);
    expect(trees.every((t) => t === st.patterns[pi].tree)).toBe(true);
  });

  it('a search that runs out of its budget is told apart from a minimum-strip refusal', async () => {
    const job = oneSheetJob();
    const st = stateOf(job, await engine.solve(job));
    const pi = st.patterns.findIndex((p) => p.copies === 1 && p.placements.length > 1);
    const k = 0;
    const pl = st.patterns[pi].placements[k];
    const { e } = spied({
      rebuild: async () => ({ error: 'TooComplex' as const }),
      place: async () => ({ error: { Layout: 'TooComplex' as const } }),
    });
    const off = await movePart(e, st, { source: { kind: 'sheet', pattern: pi, placement: k }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(off).toEqual({ ok: false, reason: tooComplexText() });
    const same = await movePart(e, st, { source: { kind: 'sheet', pattern: pi, placement: k }, target: { kind: 'sheet', pattern: pi }, drop: [pl.x, pl.y], rotated: pl.rotated }, name);
    expect(same).toEqual({ ok: false, reason: tooComplexText() });
  });

  it('an edit the validator refuses is not made', async () => {
    const job = repeatedJob();
    const st = stateOf(job, await engine.solve(job));
    const { e } = spied({
      summarize: async () => {
        throw new EngineInvalid([{ pattern: 0, message: 'parts overlap' }]);
      },
    });
    const off = await movePart(e, st, { source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(off).toEqual({ ok: false, reason: invalidMoveText() });
  });

  it('the last placed part of a material can go to the unplaced list', async () => {
    const base = repeatedJob();
    const job: EJob = {
      ...base,
      materials: [...base.materials, { id: 'n', kerf: 40, has_grain: false }],
      stock: [...base.stock, { ...base.stock[0], id: 'other', material: 'n' }],
      parts: [base.parts[0], { ...base.parts[1], id: 'lone', material: 'n' }],
    };
    const st = stateOf(job, await engine.solve(job));
    const pi = st.patterns.findIndex((p) => p.material === 'n');
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(out.ok, out.ok ? '' : out.reason).toBe(true);
    if (!out.ok) return;
    expect(out.state.patterns.some((p) => p.material === 'n')).toBe(false);
    expect(await valid(out.state)).toEqual([]);
  });

  it('a part of a group keeps the group orientation; turning it alone is refused before the engine', async () => {
    const base = repeatedJob();
    const g = { Group: 'G' };
    const job: EJob = {
      ...base,
      parts: [
        { ...base.parts[0], id: 'g1', width: 3000, height: 2000, quantity: 1, rotation: g },
        { ...base.parts[0], id: 'g2', width: 2500, height: 1500, quantity: 1, rotation: g },
      ],
    };
    const st = stateOf(job, await engine.solve(job));
    const pat = st.patterns[0];
    const k = pat.placements.findIndex((x) => x.part === 'g2');
    const turn = pat.placements.find((x) => x.part === 'g1')!.rotated;
    const { e, trees } = spied();
    const alone = await movePart(e, st, { source: { kind: 'sheet', pattern: 0, placement: k }, target: { kind: 'sheet', pattern: 0 }, drop: [0, 0], rotated: !turn }, name);
    expect(alone).toEqual({ ok: false, reason: 'Деталь із групи повертається лише разом з усією групою.' });
    expect(trees.length).toBe(0);
    const l = pat.leftovers[0];
    const kept = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: k }, target: { kind: 'sheet', pattern: 0 }, drop: [l.x, l.y], rotated: null }, name);
    expect(kept.ok, kept.ok ? '' : kept.reason).toBe(true);
    if (!kept.ok) return;
    expect(kept.state.patterns[0].placements.find((x) => x.part === 'g2')!.rotated).toBe(turn);
    expect(await valid(kept.state)).toEqual([]);
  });

  it("the engine's own validator refuses a broken edit through summarize", async () => {
    const job = repeatedJob();
    const sol = await engine.solve(job);
    const broken = sol.patterns.map((p, i) => (i === 0 ? { ...p, placements: p.placements.map((q, j) => (j === 0 ? { ...q, x: q.x + 1 } : q)) } : p));
    await expect(engine.summarize(job, broken, sol.unplaced)).rejects.toBeInstanceOf(EngineInvalid);
  });
});
