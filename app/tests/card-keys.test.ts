import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { patternIds, patternKeys } from '../src/lib/card-keys';
import { buildJob } from '../src/lib/job';
import { type EditState, movePart } from '../src/lib/moves';
import { parseProject } from '../src/lib/project';
import { testEngine } from './engine';

const engine = testEngine();

describe('the layout cards keep their sheet across a move', () => {
  it('a section closed on a later sheet stays on that sheet when an earlier «×N» sheet is split', async () => {
    const project = parseProject(readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8'));
    const job = buildJob(project, 'Normal');
    const sol = await engine.solve(job);
    const st: EditState = { job, patterns: sol.patterns, unplaced: sol.unplaced.map((u) => ({ ...u })) };
    // The first «×N» sheet with sheets after it, and the last of those («sheet 5»).
    const split = st.patterns.findIndex((p, i) => p.copies > 1 && i < st.patterns.length - 1);
    expect(split).toBeGreaterThanOrEqual(0);
    const later = st.patterns.length - 1;
    const laterPattern = st.patterns[later];

    // As LayoutScreen does: one id source for the screen's life, keys per list.
    const idOf = patternIds();
    const before = patternKeys(st.patterns, idOf);
    // The card's own state (SheetCard's partsOpen), as Svelte keeps it: by key.
    const partsOpen = new Map(before.map((k) => [k, true]));
    partsOpen.set(before[later], false);

    const out = await movePart(engine, st, { source: { kind: 'sheet', pattern: split, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, (id) => id);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const after = patternKeys(out.state.patterns, idOf);
    expect(new Set(after).size).toBe(after.length);

    // The split copy went in after its pattern, so the later sheet is one place further on: keyed by
    // place, its card (and every card after the split) would have taken another sheet's state.
    const now = out.state.patterns.indexOf(laterPattern);
    expect(now).toBe(later + 1);
    expect(after[now]).toBe(before[later]);
    expect(partsOpen.get(after[now])).toBe(false);
    const closed = after.filter((k) => partsOpen.get(k) === false);
    expect(closed).toEqual([before[later]]);

    // Every sheet the move did not touch keeps its key.
    st.patterns.forEach((p, i) => {
      const j = out.state.patterns.indexOf(p);
      if (j >= 0) expect(after[j]).toBe(before[i]);
    });
  }, 60_000);

  it('gives a pattern listed twice a key of its own', () => {
    const a = {};
    const b = {};
    const keys = patternKeys([a, b, a], patternIds());
    expect(new Set(keys).size).toBe(3);
  });
});
