//! Input and output types of the engine.
//!
//! Every length is an integer number of **0.1 mm** ([`Len`]); areas are in 0.01 mm² ([`Area`]). The
//! sheet's own axes are used throughout: X runs along the stock row's `width`, Y along its `height`,
//! and the origin is the sheet's top-left corner. Coordinates in the output are absolute on the full,
//! untrimmed sheet.
//!
//! # Definitions the packer and the validator both implement (each on its own)
//!
//! * **Kerf** is the blade's width, per material. A cut at position `at` keeps `[edge, at)` as the
//!   first piece, turns `[at, at + kerf)` into dust and starts the second piece at `at + kerf`.
//!   When the remainder past a part is narrower than the kerf the blade runs partly in the air: the
//!   cut is still made and the remainder is dust, as on the site.
//! * **Trim** is set per side of a stock row. With [`Options::trim_includes_kerf`] (the default, and
//!   the site's reading) a trim of `t` means the work area starts `t` from that edge. Without it,
//!   the blade is taken after the trimmed strip, so the work area starts `t + kerf` from the edge,
//!   on the sides whose trim is above zero only (no trim pass, no extra blade).
//! * **Minimum strip** ([`Options::min_strip`]): a piece of pure waste produced by a cut, measured
//!   across that cut, may be zero or less (dust) or at least `min_strip`, never in between. Pieces
//!   that hold parts are not limited: they are as thick as the parts the customer ordered.
//! * **First cut** ([`FirstCut`]) restricts the first saw cut of the work area (the root of the
//!   guillotine tree). A stock item whose work area is filled exactly by one part has no first cut
//!   and satisfies either restriction.
//! * **Rotation**: a part turned by 90° swaps its width and height on the sheet. On a material
//!   without grain ([`Material::has_grain`] false) [`Rotation::Locked`] behaves as
//!   [`Rotation::Free`]: there is no grain to keep. Groups keep their rule on every material.

/// A length in 0.1 mm.
pub type Len = i64;
/// An area in 0.01 mm².
pub type Area = i64;

/// An axis-aligned rectangle, `x`/`y` its top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Rect {
    pub x: Len,
    pub y: Len,
    pub w: Len,
    pub h: Len,
}

impl Rect {
    pub const fn new(x: Len, y: Len, w: Len, h: Len) -> Self {
        Rect { x, y, w, h }
    }
    pub const fn right(&self) -> Len {
        self.x + self.w
    }
    pub const fn bottom(&self) -> Len {
        self.y + self.h
    }
    pub const fn area(&self) -> Area {
        if self.w <= 0 || self.h <= 0 {
            0
        } else {
            self.w * self.h
        }
    }
}

/// A material: parts are placed only on stock of their own material.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Material {
    pub id: String,
    /// Blade width for this material.
    pub kerf: Len,
    pub has_grain: bool,
}

/// How many items a stock row offers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Quantity {
    Fixed(u32),
    /// As many items as needed.
    Unlimited,
}

/// Whether a stock row is a fresh sheet or a leftover from an earlier job.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Origin {
    Sheet,
    Offcut,
}

/// Edge trim per side of a stock item.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Trim {
    pub left: Len,
    pub top: Len,
    pub right: Len,
    pub bottom: Len,
}

impl Trim {
    /// The default: 10 mm off the two factory edges, left and top; the right and bottom
    /// edges are the ones the saw already cut, so they are not trimmed again.
    pub const FACTORY_EDGES: Trim = Trim {
        left: 100,
        top: 100,
        right: 0,
        bottom: 0,
    };

    pub const fn uniform(t: Len) -> Self {
        Trim {
            left: t,
            top: t,
            right: t,
            bottom: t,
        }
    }
}

/// One row of the stock table.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct StockRow {
    pub id: String,
    pub material: String,
    /// Size along X.
    pub width: Len,
    /// Size along Y.
    pub height: Len,
    pub quantity: Quantity,
    pub trim: Trim,
    /// Higher priority is used first.
    pub priority: i32,
    pub origin: Origin,
}

/// A side of a rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Side {
    Left,
    Top,
    Right,
    Bottom,
}

/// Edge band per side: an optional band id. On a part as typed, `top` and `bottom` are the sides of
/// length `width`; on a placement they are the sides as the part lies on the sheet.
#[derive(Clone, Debug, PartialEq, Eq, Default, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Edges {
    pub left: Option<String>,
    pub top: Option<String>,
    pub right: Option<String>,
    pub bottom: Option<String>,
}

impl Edges {
    /// The same bands after turning the part 90° clockwise: what was on the left is now on top.
    pub fn turned(&self) -> Edges {
        Edges {
            top: self.left.clone(),
            right: self.top.clone(),
            bottom: self.right.clone(),
            left: self.bottom.clone(),
        }
    }
}

/// Whether a part may be turned by 90°.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Rotation {
    /// Never turned (grain).
    Locked,
    /// Turned when that fits better.
    Free,
    /// All parts of the group are turned, or none is.
    Group(String),
}

/// One row of the parts table.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Part {
    /// Opaque id, unique among parts; placements and unplaced entries refer to it.
    pub id: String,
    pub material: String,
    /// Size along the sheet's X when not turned.
    pub width: Len,
    /// Size along the sheet's Y when not turned.
    pub height: Len,
    pub quantity: u32,
    pub rotation: Rotation,
    pub edges: Edges,
    /// Free text carried through to the output untouched.
    pub label: String,
}

/// Restriction on the first saw cut of each stock item.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum FirstCut {
    #[default]
    Any,
    /// The first cut runs along X: a horizontal line (constant y) across the whole width.
    AlongX,
    /// The first cut runs along Y: a vertical line (constant x) across the whole height.
    AlongY,
}

/// How hard the engine searches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Effort {
    /// One greedy pass, the site's first strategy.
    Quick,
    /// The site's multi-start search, repeated for each way a freely turning part may lie, plus
    /// stock substitution. Never worse than Quick.
    #[default]
    Normal,
    /// Normal, then a seeded ruin-and-recreate search bounded by a node budget (or, when no item
    /// can be saved, a search for a larger leftover). Never worse than Normal.
    Thorough,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Options {
    pub first_cut: FirstCut,
    /// See the module documentation; 0 (the default) disables the rule: parts 20–25 mm wide are
    /// usual.
    pub min_strip: Len,
    /// See the module documentation; true (the default) is the site's reading and the app's:
    /// the first part starts exactly at the trim line.
    pub trim_includes_kerf: bool,
    pub effort: Effort,
    /// Seed of the Thorough search. The same seed gives the same result.
    pub seed: u64,
    /// Node budget of the Thorough search (one node is one attempt to place one piece);
    /// `None` takes [`DEFAULT_NODE_BUDGET`].
    pub node_budget: Option<u64>,
    /// Safety stop in milliseconds, honoured only when a clock is passed to
    /// [`crate::solve_with_clock`]. Reaching it sets [`Solution::stopped_early`].
    pub time_cap_ms: Option<u64>,
}

/// Default node budget of the Thorough level: three times the 400 000 of v0.1.1. The search time
/// grows about as much (it stays under a second on the real jobs in `bench/jobs`), and on the generated
/// benchmark jobs the longer search saves a further sheet on one or two jobs in a hundred.
pub const DEFAULT_NODE_BUDGET: u64 = 1_200_000;

/// The default blade: 4 mm (read from a workshop's cutting maps).
pub const DEFAULT_KERF: Len = 40;

impl Default for Options {
    fn default() -> Self {
        Options {
            first_cut: FirstCut::Any,
            min_strip: 0,
            trim_includes_kerf: true,
            effort: Effort::Normal,
            seed: 0x5EED_1273,
            node_budget: None,
            time_cap_ms: None,
        }
    }
}

/// A whole job.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Job {
    pub materials: Vec<Material>,
    pub stock: Vec<StockRow>,
    pub parts: Vec<Part>,
    pub options: Options,
}

/// The most pieces one job may hold (the site's cap). Pieces past it are reported unplaced with
/// [`UnplacedReason::LimitReached`].
pub const MAX_PIECES: u64 = 20_000;
/// The most stock items one material may use (the site's cap).
pub const MAX_ITEMS_PER_MATERIAL: usize = 400;

// ------------------------------------------------------------------------------------------------
// Output
// ------------------------------------------------------------------------------------------------

/// Orientation of a cut line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Line {
    /// Constant x, runs along Y.
    Vertical,
    /// Constant y, runs along X.
    Horizontal,
}

/// One part placed on a stock item.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Placement {
    /// The part row's id.
    pub part: String,
    pub x: Len,
    pub y: Len,
    /// Size on the sheet (after turning).
    pub w: Len,
    pub h: Len,
    /// Turned 90° clockwise from the part as typed.
    pub rotated: bool,
}

impl Placement {
    pub const fn rect(&self) -> Rect {
        Rect::new(self.x, self.y, self.w, self.h)
    }
}

/// A node of a guillotine tree. `rect` is the piece of material the node stands for.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct TreeNode {
    pub rect: Rect,
    pub kind: NodeKind,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum NodeKind {
    /// One cut across the piece at `at`: `first` is `[edge, at)`, `second` starts at `at + kerf`
    /// and is `None` when nothing but dust is left past the blade.
    Split {
        line: Line,
        at: Len,
        first: usize,
        second: Option<usize>,
    },
    /// The piece is exactly one part: an index into the pattern's placements.
    Part { placement: usize },
    /// A leftover piece (a leaf with no part).
    Waste,
}

/// The guillotine tree of one pattern; the root is the work area (inside the trims).
#[derive(Clone, Debug, PartialEq, Eq, Default, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CutTree {
    pub nodes: Vec<TreeNode>,
    pub root: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum CutKind {
    /// An edge trim pass; `side` is the side trimmed.
    Trim { side: Side },
    /// A cut of the guillotine tree; `node` is the tree node it splits.
    Saw { node: usize },
}

/// Why a job is refused before any layout is attempted.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum InputError {
    /// Two materials share this id.
    DuplicateMaterialId(String),
    /// Two stock rows share this id.
    DuplicateStockId(String),
    /// Two part rows share this id.
    DuplicatePartId(String),
    /// A length is above [`MAX_LEN`]: `field` names it (`"part.width"`, `"stock.trim"`,
    /// `"material.kerf"`, `"options.min_strip"`, …) and `id` the row it is on (empty for the
    /// options).
    LengthTooLarge {
        field: String,
        id: String,
        value: Len,
    },
}

/// The largest length a job may hold: 1 km. Every area, and every sum the engine and the
/// validator form, stays far inside 64 bits below it (a sheet of `MAX_LEN` × `MAX_LEN` is 10^14,
/// times the [`MAX_PIECES`] copies a pattern can have at most is 2 · 10^18).
pub const MAX_LEN: Len = 10_000_000;

impl std::fmt::Display for InputError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DuplicateMaterialId(id) => write!(f, "two materials have the id {id:?}"),
            Self::DuplicateStockId(id) => write!(f, "two stock rows have the id {id:?}"),
            Self::DuplicatePartId(id) => write!(f, "two part rows have the id {id:?}"),
            Self::LengthTooLarge { field, id, value } => {
                write!(
                    f,
                    "{field} of {id:?} is {value}, above the limit of {MAX_LEN}"
                )
            }
        }
    }
}

impl std::error::Error for InputError {}

/// One cut in the order the sawyer makes it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Cut {
    pub kind: CutKind,
    /// 0 for trims; 1 for the first-level cuts across the work area; each change of direction on
    /// the way down the tree adds one.
    pub stage: u32,
    pub line: Line,
    /// The piece being cut.
    pub piece: Rect,
    /// Where the blade starts, measured from the piece's own left edge (vertical line) or top
    /// edge (horizontal). The same for every cut, trims included: for a saw cut it is the size of
    /// the piece kept on that side, what the fence is set to; for a left or top trim it is the work
    /// area's edge less the kerf (the blade lies on the waste side of that edge): the trim width
    /// less the kerf when the trim includes the kerf ([`Options::trim_includes_kerf`], the
    /// default), the trim width itself when it does not.
    pub offset: Len,
    /// The same position in sheet coordinates: the blade runs over `[at, at + blade)`.
    /// Always `at == piece edge + offset`.
    pub at: Len,
    /// The blade's width (the material's kerf), so a reader never needs the material to know
    /// where the blade ends: `at + blade`.
    pub blade: Len,
    /// How far the cut runs: the piece's extent along the line.
    pub length: Len,
}

/// Figures of one pattern (one copy).
#[derive(Clone, Debug, PartialEq, Eq, Default, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PatternStats {
    pub parts_area: Area,
    pub parts_count: u32,
    pub cut_length: Len,
    pub cut_count: u32,
    pub trim_length: Len,
    pub largest_leftover: Area,
}

/// A layout cut from `copies` identical stock items.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Pattern {
    /// The stock row's id.
    pub stock: String,
    pub material: String,
    pub copies: u32,
    pub sheet_width: Len,
    pub sheet_height: Len,
    /// The trimmed work area in sheet coordinates.
    pub work_area: Rect,
    pub placements: Vec<Placement>,
    pub tree: CutTree,
    /// Trims first, then the saw cuts by stage.
    pub cuts: Vec<Cut>,
    /// Waste leaves of the tree with a positive area, largest first.
    pub leftovers: Vec<Rect>,
    pub stats: PatternStats,
}

/// Why pieces were left unplaced.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum UnplacedReason {
    /// Width or height not above zero.
    InvalidSize,
    /// The part names a material that is not in the job.
    UnknownMaterial,
    /// No stock row of the part's material exists.
    NoStockForMaterial,
    /// No stock row of its material can hold it in an allowed orientation (trims, kerf, minimum
    /// strip and first-cut direction considered).
    LargerThanStock,
    /// Its group must lie one way and this part fits only the other way.
    GroupOrientationConflict,
    /// It would fit, but the finite stock ran out.
    StockExhausted,
    /// The job is past [`MAX_PIECES`] pieces or the material past [`MAX_ITEMS_PER_MATERIAL`] items.
    LimitReached,
    /// It fits a stock row of its material only by leaving a waste strip thinner than
    /// [`Options::min_strip`]: without the minimum it would be placed.
    MinStripConflict,
    /// It is locked against turning on a material with grain, and fits a stock row only turned.
    GrainBlocksTurn,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Unplaced {
    pub part: String,
    pub quantity: u64,
    pub reason: UnplacedReason,
}

/// Summed figures, per material and for the job.
#[derive(Clone, Debug, PartialEq, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Totals {
    pub stock_items: u64,
    /// Full area of the stock items used.
    pub stock_area: Area,
    /// Their trimmed work area.
    pub work_area: Area,
    pub parts_area: Area,
    pub parts_count: u64,
    /// Work area not covered by parts (kerf dust and leftovers).
    pub waste_area: Area,
    /// `waste_area / work_area`, in percent.
    pub waste_percent: f64,
    pub cut_length: Len,
    pub cut_count: u64,
    pub trim_length: Len,
    pub largest_leftover: Area,
    pub unplaced_count: u64,
    /// Edge band length per band id.
    pub band_length: Vec<(String, Len)>,
}

#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MaterialTotals {
    pub material: String,
    pub totals: Totals,
}

/// How many items of a stock row the solution uses.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct StockUse {
    pub stock: String,
    pub used: u64,
}

#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Solution {
    pub patterns: Vec<Pattern>,
    pub unplaced: Vec<Unplaced>,
    pub stock_use: Vec<StockUse>,
    pub materials: Vec<MaterialTotals>,
    pub totals: Totals,
    /// The time cap stopped the search; the result is valid but may be weaker.
    pub stopped_early: bool,
    /// Nodes the Thorough search spent.
    pub nodes_used: u64,
}
