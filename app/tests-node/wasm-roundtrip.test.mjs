// The WebAssembly build itself, under Node: every binding answers JSON with the engine's shapes,
// and what comes back from one binding is accepted by the next. Run after `npm run wasm`:
//   node --test tests-node/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as wasm from '../src/wasm/cut_wasm.js';

wasm.initSync({ module: readFileSync(new URL('../src/wasm/cut_wasm_bg.wasm', import.meta.url)) });

const call = (fn, req) => JSON.parse(wasm[fn](JSON.stringify(req)));
const ok = (out) => {
  assert.ok(!('error' in out), `error: ${JSON.stringify(out.error)}`);
  return out.ok;
};

/** The managers' real 9 mm job with the office defaults, parts free to turn. */
function realJob() {
  const d = JSON.parse(readFileSync(new URL('../../bench/jobs/real-plywood-9mm.json', import.meta.url), 'utf8'));
  const t = (v) => Math.round(v * 10);
  const trim = { left: t(d.trim.left), top: t(d.trim.top), right: t(d.trim.right), bottom: t(d.trim.bottom) };
  const none = { left: null, top: null, right: null, bottom: null };
  return {
    materials: [{ id: 'm', kerf: t(d.kerf_assumed), has_grain: true }],
    stock: [
      { id: 'full', material: 'm', width: t(d.sheet.x), height: t(d.sheet.y), quantity: 'Unlimited', trim, priority: 0, origin: 'Sheet' },
      { id: 'bare', material: 'm', width: t(d.sheet.x), height: t(d.sheet.y), quantity: { Fixed: 1 }, trim: { left: 0, top: 0, right: 0, bottom: 0 }, priority: 1, origin: 'Sheet' },
    ],
    parts: d.parts.map((p) => ({ id: `r${p.row}`, material: 'm', width: t(p.x), height: t(p.y), quantity: p.qty, rotation: 'Free', edges: none, label: '' })),
    options: { first_cut: 'Any', min_strip: 0, trim_includes_kerf: true, effort: 'Normal', seed: 0x5eed1273, node_budget: null, time_cap_ms: null },
  };
}

test('engine_version is exported', () => {
  assert.match(wasm.engine_version(), /^\d+\.\d+\.\d+/);
});

test('solve → validate: the real job is laid out validly with nothing left over', () => {
  const job = realJob();
  const sol = ok(call('solve', { job }));
  assert.deepEqual(ok(call('validate', { job, solution: sol })), []);
  assert.equal(sol.unplaced.length, 0);
  assert.ok(sol.totals.stock_items <= 15, `sheets: ${sol.totals.stock_items}`);
  assert.equal(sol.totals.parts_count, job.parts.reduce((a, p) => a + p.quantity, 0));
  // Shapes the UI relies on.
  assert.ok(sol.patterns.some((p) => p.cuts.some((c) => 'Trim' in c.kind && typeof c.kind.Trim.side === 'string')));
  assert.ok(sol.patterns.every((p) => p.cuts.every((c) => 'Trim' in c.kind || typeof c.kind.Saw.node === 'number')));
  assert.equal(typeof sol.totals.waste_percent, 'number');
  assert.ok(Array.isArray(sol.totals.band_length));
});

test('rebuild_layout of a pattern gives back the same placements and figures', () => {
  const job = realJob();
  const sol = ok(call('solve', { job }));
  const p = sol.patterns[1];
  const layout = ok(call('rebuild_layout', { job, stock: p.stock, placements: p.placements }));
  assert.deepEqual(layout.placements, p.placements);
  assert.deepEqual(layout.work_area, p.work_area);
  assert.equal(layout.stats.parts_area, p.stats.parts_area);
});

test('place_near answers ok with a layout, or an error the UI can word', () => {
  const job = realJob();
  const sol = ok(call('solve', { job }));
  const p = sol.patterns.find((x) => x.stock === 'full' && x.copies === 1);
  const [first, ...rest] = p.placements;
  const back = ok(call('place_near', { job, stock: p.stock, placements: rest, part: first.part, rotated: first.rotated, drop: [first.x, first.y] }));
  assert.equal(back.placement.part, first.part);
  assert.equal(back.layout.placements.length, p.placements.length);
  const refused = call('place_near', { job, stock: 'full', placements: p.placements, part: 'r34', rotated: false, drop: [0, 0] });
  assert.ok('error' in refused);
  assert.ok(['NoRoom', 'NotCuttable'].includes(refused.error) || typeof refused.error === 'object');
});

test('summarize re-sums an edited solution that validate accepts', () => {
  const job = realJob();
  const sol = ok(call('solve', { job }));
  const p = sol.patterns.find((x) => x.stock === 'full' && x.copies === 1);
  const idx = sol.patterns.indexOf(p);
  const [taken, ...rest] = p.placements;
  const layout = ok(call('rebuild_layout', { job, stock: p.stock, placements: rest }));
  const patterns = sol.patterns.map((x, i) => (i === idx ? { ...x, ...layout } : x));
  const edited = ok(call('summarize', { job, patterns, unplaced: [{ part: taken.part, quantity: 1, reason: 'StockExhausted' }] }));
  assert.deepEqual(ok(call('validate', { job, solution: edited })), []);
  assert.equal(edited.totals.unplaced_count, 1);
  assert.equal(edited.totals.parts_count, sol.totals.parts_count - 1);
});

test('a malformed request is an error, not a crash', () => {
  const out = JSON.parse(wasm.solve('{"job":'));
  assert.ok(out.error.BadRequest);
  // The instance still works afterwards.
  assert.ok(ok(call('solve', { job: realJob() })).patterns.length > 0);
});
