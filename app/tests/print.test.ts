import { describe, expect, it } from 'vitest';
import type { ECut, EPattern } from '../src/lib/engine-types';
import { cutCells, mm, size, stageLabel } from '../src/lib/format';
import { cutRows, paginate, rowsBelow } from '../src/lib/print';
import type { SheetGroup, SheetPartLine } from '../src/lib/report';

function cut(stage: number, offset = 100): ECut {
  return { kind: { Saw: { node: 0 } }, stage, line: 'Horizontal', piece: { x: 0, y: 0, w: 24900, h: 12400 }, offset, at: offset, blade: 40, length: 24900 };
}

function group(i: number, parts: number, cuts: number): { group: SheetGroup; parts: SheetPartLine[]; cuts: ReturnType<typeof cutRows> } {
  const pattern = { sheet_width: 25000, sheet_height: 12500, copies: 1, cuts: [] } as unknown as EPattern;
  return {
    group: { pattern, index: i, from: i + 1, to: i + 1 },
    parts: Array.from({ length: parts }, (_, k) => ({ number: k + 1, part: undefined, partId: `p${k}`, length: 100, width: 100, count: 1, turned: 0 })),
    cuts: cutRows(Array.from({ length: cuts }, (_, k) => cut(k < 3 ? 1 : 2))),
  };
}

describe('printout pagination', () => {
  it('one sheet per page plus the summary page', () => {
    const pages = paginate([group(0, 5, 6), group(1, 4, 5)], 1);
    expect(pages).toHaveLength(3);
    expect(pages[2].summary).toBe(true);
    expect(pages[0].slots[0].drawingH).toBeGreaterThan(0);
  });

  it('two sheets per page', () => {
    const pages = paginate([group(0, 3, 3), group(1, 3, 3), group(2, 3, 3)], 2);
    expect(pages.map((p) => p.slots.length)).toEqual([2, 1, 0]);
  });

  it('long lists continue on the next slot without losing a row', () => {
    const g = group(0, 70, 90);
    const pages = paginate([g], 1);
    const slots = pages.flatMap((p) => p.slots);
    expect(slots.length).toBeGreaterThan(1);
    expect(slots[1].part).toBe(1);
    expect(slots[1].drawingH).toBe(0);
    expect(slots.flatMap((s) => s.parts)).toEqual(g.parts);
    expect(slots.flatMap((s) => s.cuts)).toEqual(g.cuts);
    for (const s of slots) {
      expect(s.parts.length).toBeLessThanOrEqual(rowsBelow(1, s.drawingH));
      expect(s.cuts.length).toBeLessThanOrEqual(rowsBelow(1, s.drawingH));
      // A stage heading is never the last row of a column.
      if (s.cuts.length && s !== slots[slots.length - 1]) expect(s.cuts[s.cuts.length - 1].kind).toBe('cut');
    }
  });

  it('groups cuts by stage', () => {
    const rows = cutRows([cut(0), cut(1), cut(1), cut(2)]);
    expect(rows.map((r) => (r.kind === 'stage' ? `s${r.stage}` : 'c'))).toEqual(['s0', 'c', 's1', 'c', 'c', 's2', 'c']);
  });
});

describe('the sawyer\'s numbers', () => {
  it('shows millimetres with a decimal comma', () => {
    expect(mm(6005)).toBe('600,5');
    expect(mm(25000)).toBe('2\u00a0500');
    expect(size(25000, 12500)).toBe('2\u00a0500 × 1\u00a0250');
  });

  // The cells the sheet card and the PDF both show (format.ts cutCells).
  it('a negative trim offset is shown as 0', () => {
    const c: ECut = { kind: { Trim: { side: 'Left' } }, stage: 0, line: 'Vertical', piece: { x: 0, y: 0, w: 25000, h: 12500 }, offset: -20, at: -20, blade: 40, length: 12500 };
    expect(cutCells(c)).toEqual({ piece: 'лист', kind: 'обрізка зліва', offset: '0 від лів.', length: '1\u00a0250', inAir: true });
  });

  it('a cut is measured from the edge of the piece being cut', () => {
    expect(cutCells(cut(1, 3410))).toEqual({ piece: '2\u00a0490 × 1\u00a0240', kind: 'поздовжній', offset: '341 від верх.', length: '2\u00a0490', inAir: false });
    expect(stageLabel(0)).toBe('Обрізка країв');
    expect(stageLabel(2)).toBe('Етап 2');
  });
});
