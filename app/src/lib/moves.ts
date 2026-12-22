// Manual moves on the layout (SPEC row 30): drag a part to another spot on its sheet, onto another
// sheet of its material, onto a new sheet, or into the unplaced panel; turn it where its row
// allows. Every change is checked by the engine (`place_near`, `rebuild_layout`): a move that
// would leave a sheet uncuttable is refused with a reason, and nothing changes. Each call gives the
// engine the sheet's tree as it was, so it keeps the cuts that still hold instead of searching the
// whole sheet again; and the edited solution is checked as a whole by the engine's validator
// (`summarize`) before it is used.

import { tr } from './i18n.svelte';
import { type Engine, EngineInvalid } from './engine';
import type {
  ECutTree,
  EJob,
  ELayout,
  ELayoutError,
  EPattern,
  EPlaceError,
  EPlacement,
  ESolution,
  EUnplaced,
} from './engine-types';
import type { UnplacedEntry } from './model';
import { invalidMoveText, tooComplexText, placeErrorText, removalErrorText } from './texts';

export { invalidMoveText, tooComplexText };

function isTooComplex(e: EPlaceError | ELayoutError): boolean {
  return e === 'TooComplex' || (typeof e === 'object' && 'Layout' in e && e.Layout === 'TooComplex');
}

/** The sheet's figures recomputed; null when the validator refused the edited solution. */
async function summarized(engine: Engine, job: EJob, patterns: EPattern[], unplaced: EUnplaced[]): Promise<ESolution | null> {
  try {
    return await engine.summarize(job, patterns, unplaced);
  } catch (e) {
    if (e instanceof EngineInvalid) return null;
    throw e;
  }
}

export interface EditState {
  job: EJob;
  patterns: EPattern[];
  unplaced: UnplacedEntry[];
}

export type MoveSource =
  /** `part`: the part the person took; a layout that changed meanwhile refuses the move rather than
   *  move whatever now sits at that place. */
  | { kind: 'sheet'; pattern: number; placement: number; part?: string }
  | { kind: 'unplaced'; part: string };

export type MoveTarget =
  /** `otherCopy`: another sheet of the source's own «×N» pattern («Усі листи» shows each copy). */
  | { kind: 'sheet'; pattern: number; otherCopy?: boolean }
  | { kind: 'unplaced' }
  /** A fresh item of a stock row. */
  | { kind: 'new'; stock: string };

export interface MoveRequest {
  source: MoveSource;
  target: MoveTarget;
  /** Intended top-left corner of the part on the target sheet (0.1 mm); null keeps it where it
   *  was (or the work area's corner on a new sheet). */
  drop: [number, number] | null;
  /** The orientation asked for; null accepts either allowed one. */
  rotated: boolean | null;
}

/** Where the part lies after a move: the sheet (its place in the new layout) and the placement. */
export interface Landed {
  pattern: number;
  placement: EPlacement;
}

export type MoveOutcome =
  | { ok: true; state: EditState; solution: ESolution; landed: Landed | null }
  | { ok: false; reason: string };

/** The engine's unplaced list: a part taken off by hand has no engine reason, and the engine does
 *  not judge reasons, so it travels as `StockExhausted` and the UI keeps its own list. */
export function engineUnplaced(list: UnplacedEntry[]): EUnplaced[] {
  return list.map((u) => ({ part: u.part, quantity: u.quantity, reason: u.reason === 'Manual' ? 'StockExhausted' : u.reason }));
}

export function patternFrom(base: EPattern, layout: ELayout, copies = base.copies): EPattern {
  return {
    ...base,
    copies,
    work_area: layout.work_area,
    placements: layout.placements,
    tree: layout.tree,
    cuts: layout.cuts,
    leftovers: layout.leftovers,
    stats: layout.stats,
  };
}

function placementKey(p: EPattern): string {
  const pl = [...p.placements].sort((a, b) => a.x - b.x || a.y - b.y || a.part.localeCompare(b.part));
  return `${p.stock}|${JSON.stringify(pl)}`;
}

/** Whether two layouts have the same parts in the same places on the same sheets. The trees are left
 *  out: the engine rebuilds one with its nodes in another order when a part is put back in its place. */
export function sameLayout(a: { patterns: EPattern[]; unplaced: UnplacedEntry[] }, b: { patterns: EPattern[]; unplaced: UnplacedEntry[] }): boolean {
  return (
    a.patterns.length === b.patterns.length &&
    a.patterns.every((p, i) => p === b.patterns[i] || (p.copies === b.patterns[i].copies && placementKey(p) === placementKey(b.patterns[i]))) &&
    JSON.stringify(a.unplaced) === JSON.stringify(b.unplaced)
  );
}

/** Identical sheets become one pattern with copies again (the first one's tree is kept). */
export function mergeIdentical(patterns: EPattern[]): EPattern[] {
  const out: EPattern[] = [];
  const index = new Map<string, number>();
  for (const p of patterns) {
    const k = placementKey(p);
    const i = index.get(k);
    if (i === undefined) {
      index.set(k, out.length);
      out.push(p);
    } else {
      out[i] = { ...out[i], copies: out[i].copies + p.copies };
    }
  }
  return out;
}

/** How many items of a stock row the patterns use. */
export function stockUsed(patterns: EPattern[], stock: string): number {
  return patterns.filter((p) => p.stock === stock).reduce((a, p) => a + p.copies, 0);
}

/** The orientation every part of a group already has on the sheets, if any. `skip` is the placement
 *  being moved; pass null when it stands for more than one piece (a «×N» pattern), because the
 *  other copies stay where they are and keep its orientation. */
function groupTurn(st: EditState, group: string, skip: EPlacement | null): boolean | null {
  const inGroup = new Set(st.job.parts.filter((x) => typeof x.rotation === 'object' && x.rotation.Group === group).map((x) => x.id));
  if (!inGroup.size) return null;
  for (const p of st.patterns) {
    for (const pl of p.placements) {
      if (pl === skip) continue;
      if (inGroup.has(pl.part)) return pl.rotated;
    }
  }
  return null;
}

/** The ways a part may lie now, as typed first: one way when the grain or its group holds it. `skip`
 *  as in `groupTurn`: the piece being moved, null for one of a «×N» pattern. */
export function allowedTurns(st: EditState, partId: string, skip: EPlacement | null): boolean[] {
  const part = st.job.parts.find((p) => p.id === partId);
  if (!part) return [];
  if (part.rotation === 'Locked' && (st.job.materials.find((m) => m.id === part.material)?.has_grain ?? true)) return [false];
  const group = typeof part.rotation === 'object' ? groupTurn(st, part.rotation.Group, skip) : null;
  return group === null ? [false, true] : [group];
}

/** Which placement of a sheet is `at`: -1 when the sheet has none there. */
export function placementIndex(p: EPattern | undefined, at: EPlacement): number {
  return p ? p.placements.findIndex((q) => q.part === at.part && q.x === at.x && q.y === at.y && q.rotated === at.rotated) : -1;
}

/** Where the dragged part's top-left corner is, relative to the pointer, in screen pixels. `grabX`
 *  and `grabY` were measured on the part as it lay when the drag began; `w` and `h` are its size now,
 *  so after a turn (R) they are swapped and the grab point is moved in proportion. */
export function grabOffset(d: { grabX: number; grabY: number; w: number; h: number; turned: boolean }): [number, number] {
  if (!d.turned || d.w <= 0 || d.h <= 0) return [d.grabX, d.grabY];
  return [(d.grabX * d.w) / d.h, (d.grabY * d.h) / d.w];
}

function addUnplaced(list: UnplacedEntry[], part: string, n: number): UnplacedEntry[] {
  const i = list.findIndex((u) => u.part === part && u.reason === 'Manual');
  if (i < 0) return [...list, { part, quantity: n, reason: 'Manual' }];
  const out = list.slice();
  out[i] = { ...out[i], quantity: out[i].quantity + n };
  return out;
}

/** Takes one piece of `part` out of the unplaced list, a manual entry first. */
function takeUnplaced(list: UnplacedEntry[], part: string): UnplacedEntry[] | null {
  let i = list.findIndex((u) => u.part === part && u.reason === 'Manual' && u.quantity > 0);
  if (i < 0) i = list.findIndex((u) => u.part === part && u.quantity > 0);
  if (i < 0) return null;
  const out = list.slice();
  if (out[i].quantity > 1) out[i] = { ...out[i], quantity: out[i].quantity - 1 };
  else out.splice(i, 1);
  return out;
}

/** The part put exactly at `drop` (inside the work area) and the sheet rebuilt as a whole (from
 *  its tree before the move, `tree`); null when that is not cuttable. */
async function placeExactly(
  engine: Engine,
  job: EJob,
  stock: string,
  base: EPlacement[],
  part: EJob['parts'][number],
  moved: EPlacement,
  rotated: boolean | null,
  drop: [number, number],
  tree: ECutTree,
): Promise<ELayout | null> {
  const turned = rotated ?? moved.rotated;
  const w = turned ? part.height : part.width;
  const h = turned ? part.width : part.height;
  const placed: EPlacement = { part: part.id, x: drop[0], y: drop[1], w, h, rotated: turned };
  const res = await engine.rebuild(job, stock, [...base, placed], tree);
  return 'error' in res ? null : res.ok;
}

export async function movePart(
  engine: Engine,
  st: EditState,
  req: MoveRequest,
  name: (id: string) => string,
): Promise<MoveOutcome> {
  const job = st.job;
  const patterns: (EPattern | null)[] = st.patterns.slice();
  // Where each pattern goes in the result. Sheets are numbered in this order across materials, so
  // a copy split off a «×N» pattern goes right after it and a new sheet after the last sheet of its
  // material: an edit never renumbers another material's sheets, nor the sheets after it.
  const order: number[] = st.patterns.map((_, i) => i);
  const add = (p: EPattern, key: number): number => {
    patterns.push(p);
    order.push(key);
    return patterns.length - 1;
  };
  let unplaced = st.unplaced;
  const refuse = (reason: string): MoveOutcome => ({ ok: false, reason });

  // The part and where it comes from. A part on a «×N» pattern: one copy is split off first, and
  // the move edits that copy alone.
  let partId: string;
  let source: number | null = null;
  let moved: EPlacement | null = null;
  let remaining: EPlacement[] = [];
  let target = req.target;
  const src = req.source;
  if (src.kind === 'sheet') {
    const pat = st.patterns[src.pattern];
    moved = pat?.placements[src.placement] ?? null;
    if (!pat || !moved || (src.part !== undefined && moved.part !== src.part)) return refuse(tr`Деталі вже немає на цьому листі.`);
    partId = moved.part;
    if (pat.copies > 1) {
      patterns[src.pattern] = { ...pat, copies: pat.copies - 1 };
      source = add({ ...pat, copies: 1 }, src.pattern + 0.5);
      // Onto the same sheet: the split-off copy. Onto another copy: that one is split off below.
      if (target.kind === 'sheet' && target.pattern === src.pattern && !target.otherCopy) target = { kind: 'sheet', pattern: source };
    } else {
      source = src.pattern;
    }
    remaining = pat.placements.filter((_, i) => i !== src.placement);
  } else {
    partId = src.part;
    if (target.kind === 'unplaced') {
      const summed = await summarized(engine, job, st.patterns, engineUnplaced(st.unplaced));
      if (!summed) return refuse(invalidMoveText());
      return { ok: true, state: st, solution: { ...summed, patterns: st.patterns }, landed: null };
    }
    const left = takeUnplaced(unplaced, partId);
    if (!left) return refuse(tr`Ця деталь уже розміщена.`);
    unplaced = left;
  }
  const part = job.parts.find((p) => p.id === partId);
  if (!part) return refuse(tr`Деталі вже немає в розрахунку. Перерахуйте завдання.`);

  // A group turns as one: a part of a group keeps the group's orientation. On a «×N» pattern only
  // one copy moves; the other copies of the same placement keep the group's orientation, so they
  // count (SPEC row 4: all parts of a group are turned or none).
  let rotated = req.rotated;
  if (typeof part.rotation === 'object' && target.kind !== 'unplaced') {
    const copies = src.kind === 'sheet' ? (st.patterns[src.pattern]?.copies ?? 1) : 1;
    const g = groupTurn(st, part.rotation.Group, copies > 1 ? null : moved);
    if (g !== null) {
      if (rotated !== null && rotated !== g) return refuse(tr`Деталь із групи повертається лише разом з усією групою.`);
      rotated = g;
    }
  }
  const material = job.materials.find((m) => m.id === part.material);
  if (rotated === true && part.rotation === 'Locked' && (material?.has_grain ?? true)) {
    return refuse(tr`Деталь не можна повертати: волокно вздовж.`);
  }

  // Onto the target.
  let targetIndex: number | null = null;
  let landedAt: EPlacement | null = null;
  if (target.kind === 'sheet') {
    let t = target.pattern;
    const tp = patterns[t];
    if (!tp) return refuse(tr`Цього листа вже немає.`);
    if (tp.material !== part.material) return refuse(tr`Деталь можна класти лише на лист свого матеріалу.`);
    if (t !== source && tp.copies > 1) {
      patterns[t] = { ...tp, copies: tp.copies - 1 };
      t = add({ ...tp, copies: 1 }, order[t] + 0.5);
    }
    const base = t === source ? remaining : (patterns[t] as EPattern).placements;
    // The sheet's tree before the move: on its own sheet the moved part's leaf simply turns to waste.
    const tree = (patterns[t] as EPattern).tree;
    const drop = req.drop ?? (moved ? [moved.x, moved.y] : [tp.work_area.x, tp.work_area.y]);
    const res = await engine.place({ job, stock: tp.stock, placements: base, part: partId, rotated, drop: drop as [number, number], tree });
    let layout: ELayout;
    if ('error' in res) {
      // On its own sheet, a part narrower than the minimum strip cannot be lifted off (the sheet
      // without it is not cuttable), so the engine's search has nothing to start from. The exact
      // spot it was dropped on (or turned in) is still checked as a whole.
      const ownSheet = t === source && typeof res.error === 'object' && 'Layout' in res.error;
      const exact = ownSheet && moved ? await placeExactly(engine, job, tp.stock, base, part, moved, rotated, drop as [number, number], tree) : null;
      if (!exact) {
        if (isTooComplex(res.error)) return refuse(tooComplexText());
        return refuse(
          ownSheet && typeof res.error === 'object' && 'Layout' in res.error && res.error.Layout === 'NotGuillotine'
            ? tr`Ця деталь тримає розкрій листа: без неї лишається смуга, вужча за мінімальну. Її можна поставити лише туди, де різи сходяться, — тут вони не сходяться.`
            : placeErrorText(res.error, name),
        );
      }
      layout = exact;
      // The part is added last (placeExactly).
      landedAt = exact.placements[exact.placements.length - 1];
    } else {
      layout = res.ok.layout;
      landedAt = res.ok.placement;
    }
    // The edited sheet is one copy: a «×N» target was split above.
    patterns[t] = patternFrom(patterns[t] as EPattern, layout, 1);
    targetIndex = t;
  } else if (target.kind === 'new') {
    const row = job.stock.find((s) => s.id === (target as { stock: string }).stock);
    if (!row) return refuse(tr`Такого листа вже немає в розрахунку. Перерахуйте завдання.`);
    if (row.material !== part.material) return refuse(tr`Деталь можна класти лише на лист свого матеріалу.`);
    if (row.quantity !== 'Unlimited') {
      const live = patterns.filter((p): p is EPattern => p !== null);
      // The sheet the part leaves frees its place when the part was all it held.
      const freed = source !== null && remaining.length === 0 && patterns[source]?.stock === row.id ? 1 : 0;
      if (stockUsed(live, row.id) - freed >= row.quantity.Fixed) {
        return refuse(tr`Листів цього розміру більше немає: задано ${row.quantity.Fixed} шт.`);
      }
    }
    const res = await engine.place({ job, stock: row.id, placements: [], part: partId, rotated, drop: req.drop ?? [0, 0] });
    if ('error' in res) return refuse(placeErrorText(res.error, name));
    landedAt = res.ok.placement;
    targetIndex = add(
      {
        stock: row.id,
        material: row.material,
        copies: 1,
        sheet_width: row.width,
        sheet_height: row.height,
        ...res.ok.layout,
      },
      newSheetKey(st.patterns, job, row.material),
    );
  } else {
    unplaced = addUnplaced(unplaced, partId, 1);
  }

  // What is left behind must still be cuttable: with a minimum strip, taking a narrow part out can
  // leave a strip under the minimum.
  if (source !== null && source !== targetIndex) {
    const sp = patterns[source] as EPattern;
    if (remaining.length === 0) {
      patterns[source] = null;
    } else {
      const res = await engine.rebuild(job, sp.stock, remaining, sp.tree);
      if ('error' in res) return refuse(isTooComplex(res.error) ? tooComplexText() : removalErrorText(res.error, name));
      patterns[source] = patternFrom(sp, res.ok);
    }
  }

  const kept = patterns
    .map((p, i) => ({ p, key: order[i] }))
    .filter((x): x is { p: EPattern; key: number } => x.p !== null)
    .sort((a, b) => a.key - b.key)
    .map((x) => x.p);
  const live = mergeIdentical(kept);
  // The sheet the part went to, which may have become one more copy of an identical one.
  const onto = targetIndex === null ? null : placementKey(patterns[targetIndex] as EPattern);
  const landed = landedAt && onto !== null ? { pattern: live.findIndex((p) => placementKey(p) === onto), placement: landedAt } : null;
  const summed = await summarized(engine, job, live, engineUnplaced(unplaced));
  if (!summed) return refuse(invalidMoveText());
  // The engine sends every pattern back as a new object; a sheet the move did not touch keeps its
  // old one, so the screen redraws only the sheets that changed.
  const before = new Set(st.patterns);
  const solution: ESolution = { ...summed, patterns: summed.patterns.map((p, i) => (before.has(live[i]) ? live[i] : p)) };
  return { ok: true, state: { job, patterns: solution.patterns, unplaced }, solution, landed };
}

/** The place of a new sheet of `material`: after the last sheet of that material, or, when it has
 *  none yet, after the sheets of the materials listed before it. */
function newSheetKey(patterns: EPattern[], job: EJob, material: string): number {
  const rank = (m: string) => {
    const i = job.materials.findIndex((x) => x.id === m);
    return i < 0 ? job.materials.length : i;
  };
  const mine = rank(material);
  let last = -1;
  patterns.forEach((p, i) => {
    if (rank(p.material) <= mine) last = i;
  });
  return last + 0.75;
}
