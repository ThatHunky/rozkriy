import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EJob, EPattern, ESolution } from '../src/lib/engine-types';
import { buildJob } from '../src/lib/job';
import { newProject, seedSettings } from '../src/lib/model';
import { type EditState, engineUnplaced, grabOffset, movePart } from '../src/lib/moves';
import { parseProject } from '../src/lib/project';
import { addMaterial } from '../src/lib/reducers';
import { numberSheets, sheetLabel } from '../src/lib/report';
import { testEngine } from './engine';

const engine = testEngine();
const name = (id: string) => id;
const none = { left: null, top: null, right: null, bottom: null };

function stateOf(job: EJob, sol: ESolution): EditState {
  return { job, patterns: sol.patterns, unplaced: sol.unplaced.map((u) => ({ ...u })) };
}

async function violations(st: EditState): Promise<string[]> {
  const sol = await engine.summarize(st.job, st.patterns, engineUnplaced(st.unplaced));
  return (await engine.validate(st.job, sol)).map((v) => v.message);
}

/** Three group parts, one to a sheet: one pattern «×3». */
function groupJob(): EJob {
  return {
    materials: [{ id: 'm', kerf: 40, has_grain: true }],
    stock: [{ id: 'm::full', material: 'm', width: 15000, height: 14000, quantity: 'Unlimited', trim: { left: 0, top: 0, right: 0, bottom: 0 }, priority: 0, origin: 'Sheet' }],
    parts: [{ id: 'g', material: 'm', width: 10000, height: 9000, quantity: 3, rotation: { Group: 'm::group' }, edges: none, label: '' }],
    options: { first_cut: 'Any', min_strip: 0, trim_includes_kerf: true, effort: 'Normal', seed: 1, node_budget: null, time_cap_ms: null },
  };
}

describe('a group on a «×N» pattern', () => {
  it('refuses to turn one copy: the other copies keep the group orientation', async () => {
    const job = groupJob();
    const st = stateOf(job, await engine.solve(job));
    expect(st.patterns).toHaveLength(1);
    expect(st.patterns[0].copies).toBe(3);
    const pl = st.patterns[0].placements[0];
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'sheet', pattern: 0 }, drop: [pl.x, pl.y], rotated: !pl.rotated }, name);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain('разом з усією групою');
  });

  it('still moves a copy in the group orientation', async () => {
    const job = groupJob();
    const st = stateOf(job, await engine.solve(job));
    const pl = st.patterns[0].placements[0];
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const back = await movePart(engine, out.state, { source: { kind: 'unplaced', part: 'g' }, target: { kind: 'new', stock: 'm::full' }, drop: null, rotated: null }, name);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.state.patterns.flatMap((p) => p.placements).every((x) => x.rotated === pl.rotated)).toBe(true);
    expect(await violations(back.state)).toEqual([]);
  });
});

describe('the grab point after R during a drag', () => {
  it('moves in proportion to the turned size', () => {
    // Grabbed 30 px from the left and 10 px from the top of a 100 × 20 px part; R makes it 20 × 100.
    expect(grabOffset({ grabX: 30, grabY: 10, w: 20, h: 100, turned: true })).toEqual([6, 50]);
    expect(grabOffset({ grabX: 30, grabY: 10, w: 100, h: 20, turned: false })).toEqual([30, 10]);
  });
});

describe('a move keeps what it did not touch', () => {
  it('returns the untouched sheets as the same objects, with the same figures', async () => {
    const text = readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8');
    const job = buildJob(parseProject(text), 'Normal');
    const start = stateOf(job, await engine.solve(job));
    const pi = start.patterns.findIndex((p) => p.copies === 1 && p.leftovers.length > 0);
    const pat = start.patterns[pi];
    const l = pat.leftovers[0];
    const out = await movePart(engine, start, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'sheet', pattern: pi }, drop: [l.x, l.y], rotated: pat.placements[0].rotated }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.solution.patterns).toHaveLength(start.patterns.length);
    const summed = await engine.summarize(job, out.state.patterns, engineUnplaced(out.state.unplaced));
    out.solution.patterns.forEach((p, i) => {
      if (i === pi) expect(p).not.toBe(start.patterns[i]);
      else expect(p).toBe(start.patterns[i]);
      expect(p).toEqual(summed.patterns[i]);
    });
  });
});

describe('sheet numbers after a move', () => {
  it('keep each material together and never renumber another material', async () => {
    const s = seedSettings();
    let p = addMaterial(addMaterial(newProject(s), s.materials[2]), s.materials[5]);
    const row = (id: string, material: string, length: number, width: number, qty: number) => ({ id, material, length, width, qty, grain: 'along' as const, band: '', sides: { l1: false, l2: false, w1: false, w2: false }, order: '', client: '', note: '' });
    const [a, b] = [p.materials[0].id, p.materials[1].id];
    p = { ...p, parts: [row('a', a, 1200, 600, 12), row('b', b, 1300, 1000, 8)] };
    const job = buildJob(p, 'Normal');
    const sol = await engine.solve(job);
    const labels = (ps: EPattern[], mat: string) => numberSheets({ ...sol, patterns: ps }).filter((g) => g.pattern.material === mat).map((g) => `${sheetLabel(g)}×${g.pattern.copies}`);
    const materials = (ps: EPattern[]) => ps.map((x) => x.material).filter((m, i, all) => i === 0 || all[i - 1] !== m);
    const pi = sol.patterns.findIndex((x) => x.material === a && x.copies > 1);
    expect(pi).toBeGreaterThanOrEqual(0);
    const before = labels(sol.patterns, b);
    const st = stateOf(job, sol);
    // One copy split off and edited, then a new sheet started.
    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: pi, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, name);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(materials(out.state.patterns)).toEqual(materials(sol.patterns));
    expect(labels(out.state.patterns, b)).toEqual(before);
    const stock = job.stock.find((x) => x.material === a)!.id;
    const next = await movePart(engine, out.state, { source: { kind: 'unplaced', part: 'a' }, target: { kind: 'new', stock }, drop: null, rotated: null }, name);
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    expect(materials(next.state.patterns)).toEqual(materials(sol.patterns));
    // Numbers run across materials: one more sheet of the first material moves the second one's
    // numbers by exactly one, and its sheets stay together after it.
    const shift = (l: string) => {
      const [label, copies] = l.split('×');
      return `${label.replace(/\d+/g, (n) => String(Number(n) + 1))}×${copies}`;
    };
    expect(labels(next.state.patterns, b)).toEqual(before.map(shift));
  });
});
