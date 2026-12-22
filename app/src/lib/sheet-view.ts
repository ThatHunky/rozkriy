// Where a part may be put on a drawn sheet: the magnet of a drag (edges a blade apart), the free
// places a chosen part fits into, and the margins of the drawing. All in the engine's units (0.1 mm).
// Only a help for the hand: whether the sheet can still be cut is the engine's to say (moves.ts).

import type { EPattern, EPlacement, ERect } from './engine-types';

/** The drawing's margin round the sheet (its dimension lines), and the drawing's whole size. */
export function sheetView(p: Pick<EPattern, 'sheet_width' | 'sheet_height'>): { unit: number; left: number; top: number; width: number; height: number } {
  const unit = Math.max(p.sheet_width, p.sheet_height) * 0.06;
  return { unit, left: unit * 1.25, top: unit * 1.25, width: p.sheet_width + unit * 1.6, height: p.sheet_height + unit * 1.6 };
}

export interface Landing {
  x: number;
  y: number;
  /** Inside the work area and a blade away from every other part. When not, the engine looks for the
   *  nearest place itself. */
  clear: boolean;
}

/** One coordinate a part may be drawn to, and what choosing it costs: its distance, more when it only
 *  lines the edges up. */
interface Pull {
  at: number;
  cost: number;
}

const MAX_PULLS = 12;

/** The spot a part of `w` × `h` dropped with its corner at `at` takes: against the work area's edge or
 *  a neighbour, one blade away, when that is within `reach`; else where a cut already runs (`free`: the
 *  sheet's leftovers) or lined up with another part's edge; else exactly where it is. Without the magnet a hand leaves a strip of a millimetre or two beside
 *  the part, which is a cut more and a strip nobody can use. */
export function snapDrop(
  work: ERect,
  others: readonly EPlacement[],
  free: readonly ERect[],
  kerf: number,
  w: number,
  h: number,
  at: readonly [number, number],
  reach: number,
): Landing {
  const maxX = work.x + work.w - w;
  const maxY = work.y + work.h - h;
  const x0 = Math.round(Math.min(Math.max(at[0], work.x), Math.max(work.x, maxX)));
  const y0 = Math.round(Math.min(Math.max(at[1], work.y), Math.max(work.y, maxY)));
  if (maxX < work.x || maxY < work.y) return { x: x0, y: y0, clear: false };

  const clear = (x: number, y: number) =>
    others.every((o) => x >= o.x + o.w + kerf || o.x >= x + w + kerf || y >= o.y + o.h + kerf || o.y >= y + h + kerf);

  // Along one axis: `lo`/`len` of the others there, `cross` whether they face the part across it.
  const pulls = (from: number, min: number, max: number, own: number, lo: (o: ERect) => number, len: (o: ERect) => number, faces: (o: EPlacement) => boolean): Pull[] => {
    const best = new Map<number, number>();
    const add = (v: number, extra: number) => {
      const d = Math.abs(v - from);
      if (v < min || v > max || d > reach) return;
      best.set(v, Math.min(best.get(v) ?? Infinity, d + extra));
    };
    add(min, 0);
    add(max, 0);
    for (const o of others) {
      const touch = faces(o) ? 0 : reach / 2;
      add(lo(o) + len(o) + kerf, touch);
      add(lo(o) - kerf - own, touch);
      add(lo(o), reach / 2);
      add(lo(o) + len(o) - own, reach / 2);
    }
    for (const l of free) add(lo(l), reach / 4);
    const out = [...best].map(([v, cost]) => ({ at: v, cost })).sort((a, b) => a.cost - b.cost || a.at - b.at);
    // Staying put is always possible, and the last choice.
    return [...out.slice(0, MAX_PULLS), { at: from, cost: reach * 2 }];
  };
  const xs = pulls(x0, work.x, maxX, w, (o) => o.x, (o) => o.w, (o) => o.y < y0 + h && y0 < o.y + o.h);
  const ys = pulls(y0, work.y, maxY, h, (o) => o.y, (o) => o.h, (o) => o.x < x0 + w && x0 < o.x + o.w);

  let found: { x: number; y: number; cost: number } | null = null;
  for (const x of xs) {
    for (const y of ys) {
      const cost = x.cost + y.cost;
      if ((!found || cost < found.cost) && clear(x.at, y.at)) found = { x: x.at, y: y.at, cost };
    }
  }
  return found ? { x: found.x, y: found.y, clear: true } : { x: x0, y: y0, clear: false };
}

/** The leftovers of a sheet a part fits into: by the leftover's index, whether it lies turned there.
 *  `turns`: the orientations allowed, the preferred one first (moves.ts `allowedTurns`). */
export function freeSpots(leftovers: readonly ERect[], part: { width: number; height: number }, turns: readonly boolean[]): Map<number, boolean> {
  const out = new Map<number, boolean>();
  leftovers.forEach((l, i) => {
    const turned = turns.find((t) => (t ? part.height <= l.w && part.width <= l.h : part.width <= l.w && part.height <= l.h));
    if (turned !== undefined) out.set(i, turned);
  });
  return out;
}
