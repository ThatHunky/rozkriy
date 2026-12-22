// The engine's JSON shapes (serde, externally tagged enums), one to one with
// crates/cut-engine/src/model.rs and layout.rs. Every length is an integer in 0.1 mm.

export type Len = number;

export interface ERect {
  x: Len;
  y: Len;
  w: Len;
  h: Len;
}

export interface EMaterial {
  id: string;
  kerf: Len;
  has_grain: boolean;
}

export type EQuantity = { Fixed: number } | 'Unlimited';

export interface ETrim {
  left: Len;
  top: Len;
  right: Len;
  bottom: Len;
}

export interface EStockRow {
  id: string;
  material: string;
  /** Size along X (the sheet's length). */
  width: Len;
  /** Size along Y. */
  height: Len;
  quantity: EQuantity;
  trim: ETrim;
  priority: number;
  origin: 'Sheet' | 'Offcut';
}

export interface EEdges {
  left: string | null;
  top: string | null;
  right: string | null;
  bottom: string | null;
}

export type ERotation = 'Locked' | 'Free' | { Group: string };

export interface EPart {
  id: string;
  material: string;
  /** Along X when not turned: the part's length (along the grain). */
  width: Len;
  height: Len;
  quantity: number;
  rotation: ERotation;
  edges: EEdges;
  label: string;
}

export type EEffort = 'Quick' | 'Normal' | 'Thorough';

export interface EOptions {
  first_cut: 'Any' | 'AlongX' | 'AlongY';
  min_strip: Len;
  trim_includes_kerf: boolean;
  effort: EEffort;
  seed: number;
  node_budget: number | null;
  time_cap_ms: number | null;
}

export interface EJob {
  materials: EMaterial[];
  stock: EStockRow[];
  parts: EPart[];
  options: EOptions;
}

export type ELine = 'Vertical' | 'Horizontal';
export type ESide = 'Left' | 'Top' | 'Right' | 'Bottom';

export interface EPlacement {
  part: string;
  x: Len;
  y: Len;
  w: Len;
  h: Len;
  rotated: boolean;
}

export type ENodeKind =
  | { Split: { line: ELine; at: Len; first: number; second: number | null } }
  | { Part: { placement: number } }
  | 'Waste';

export interface ETreeNode {
  rect: ERect;
  kind: ENodeKind;
}

export interface ECutTree {
  nodes: ETreeNode[];
  root: number;
}

export interface ECut {
  kind: { Trim: { side: ESide } } | { Saw: { node: number } };
  stage: number;
  line: ELine;
  piece: ERect;
  /** From the piece's own left (vertical cut) or top (horizontal) edge; negative only for a trim
   *  narrower than the blade (the blade runs partly in the air). */
  offset: Len;
  at: Len;
  blade: Len;
  length: Len;
}

export interface EPatternStats {
  parts_area: number;
  parts_count: number;
  cut_length: Len;
  cut_count: number;
  trim_length: Len;
  largest_leftover: number;
}

export interface EPattern {
  stock: string;
  material: string;
  copies: number;
  sheet_width: Len;
  sheet_height: Len;
  work_area: ERect;
  placements: EPlacement[];
  tree: ECutTree;
  cuts: ECut[];
  leftovers: ERect[];
  stats: EPatternStats;
}

export type EUnplacedReason =
  | 'InvalidSize'
  | 'UnknownMaterial'
  | 'NoStockForMaterial'
  | 'LargerThanStock'
  | 'GroupOrientationConflict'
  | 'StockExhausted'
  | 'LimitReached'
  /** Fits a stock row only by leaving a waste strip under the minimum strip. */
  | 'MinStripConflict'
  /** Locked to the grain, and fits a stock row only turned. */
  | 'GrainBlocksTurn';

export interface EUnplaced {
  part: string;
  quantity: number;
  reason: EUnplacedReason;
}

export interface ETotals {
  stock_items: number;
  stock_area: number;
  work_area: number;
  parts_area: number;
  parts_count: number;
  waste_area: number;
  waste_percent: number;
  cut_length: Len;
  cut_count: number;
  trim_length: Len;
  largest_leftover: number;
  unplaced_count: number;
  band_length: [string, Len][];
}

export interface EMaterialTotals {
  material: string;
  totals: ETotals;
}

export interface EStockUse {
  stock: string;
  used: number;
}

export interface ESolution {
  patterns: EPattern[];
  unplaced: EUnplaced[];
  stock_use: EStockUse[];
  materials: EMaterialTotals[];
  totals: ETotals;
  stopped_early: boolean;
  nodes_used: number;
}

export interface ELayout {
  work_area: ERect;
  placements: EPlacement[];
  tree: ECutTree;
  cuts: ECut[];
  leftovers: ERect[];
  stats: EPatternStats;
}

export interface EDropped {
  placement: EPlacement;
  layout: ELayout;
}

export type ELayoutError =
  | { UnknownStock: string }
  | { UnknownMaterial: string }
  | { UnknownPart: string }
  | { WrongMaterial: { part: string } }
  | { SizeMismatch: { part: string } }
  | { RotationLocked: { part: string } }
  | { OutsideWorkArea: { part: string } }
  | { TooClose: { a: string; b: string } }
  | 'NotGuillotine'
  | 'TooComplex';

export type EPlaceError =
  | { Layout: ELayoutError }
  | { UnknownPart: string }
  | 'WrongMaterial'
  | 'RotationLocked'
  | 'NoRoom'
  | 'NotCuttable';

export interface EViolation {
  pattern: number | null;
  message: string;
}

/** Why the engine refused a job before computing anything (model.rs `InputError`). */
export type EInputError =
  | { DuplicateMaterialId: string }
  | { DuplicateStockId: string }
  | { DuplicatePartId: string }
  /** A length above 10 000 000 (1 km): `field` is e.g. "part.width", `id` the row's id. */
  | { LengthTooLarge: { field: string; id: string; value: Len } };

/** Errors any binding may return besides its own (cut-wasm lib.rs). `Invalid`: the independent
 *  validator found the solution breaking a rule (from `solve` and `summarize`), so it is not used. */
export type EEngineError =
  | { BadRequest: string }
  | { Input: EInputError }
  | { Invalid: EViolation[] }
  | { Panic: string };

/** What every binding returns. */
export type EResult<T, E = unknown> = { ok: T } | { error: E };
