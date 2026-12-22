//! What is derived from a guillotine tree (the sawyer's cut sequence, the leftovers, the figures),
//! and the manual-move functions: rebuilding the tree of a layout edited by hand, and placing a
//! part at or near a dropped position.

use std::collections::{BTreeMap, BTreeSet};

use crate::model::{
    Area, Cut, CutKind, CutTree, FirstCut, Job, Len, Line, NodeKind, PatternStats, Placement, Rect,
    Rotation, Side, TreeNode,
};
use crate::problem::work_area;

/// The cut sequence of one stock item: the trim passes first, then the saw cuts stage by stage.
///
/// Stage 1 holds the cuts across the whole work area in one direction (the rips that cut it into
/// strips); a cut in the other direction inside one of those strips is stage 2, and so on: the
/// stage grows by one at each change of direction on the way down the tree. Within a stage the
/// pieces are taken in the order the previous stage produced them, and each piece's cuts in tree
/// order, so the list can be followed piece by piece.
pub fn cut_sequence(
    tree: &CutTree,
    sheet_w: Len,
    sheet_h: Len,
    kerf: Len,
    first_cut: FirstCut,
) -> Vec<Cut> {
    let mut cuts = Vec::new();
    let Some(root) = tree.nodes.get(tree.root) else {
        return cuts;
    };
    trim_cuts(&mut cuts, root.rect, sheet_w, sheet_h, kerf, first_cut);

    let mut queue = Vec::new();
    if matches!(root.kind, NodeKind::Split { .. }) {
        queue.push(tree.root);
    }
    let mut stage = 1;
    while !queue.is_empty() {
        let mut next = Vec::new();
        for &start in &queue {
            // Pre-order over the same-direction cuts of this piece.
            let mut stack = vec![start];
            while let Some(n) = stack.pop() {
                let node = &tree.nodes[n];
                let NodeKind::Split {
                    line,
                    at,
                    first,
                    second,
                } = node.kind
                else {
                    continue;
                };
                let r = node.rect;
                let (offset, length) = match line {
                    Line::Vertical => (at - r.x, r.h),
                    Line::Horizontal => (at - r.y, r.w),
                };
                cuts.push(Cut {
                    kind: CutKind::Saw { node: n },
                    stage,
                    line,
                    piece: r,
                    offset,
                    at,
                    blade: kerf,
                    length,
                });
                let mut same = Vec::with_capacity(2);
                for c in [Some(first), second].into_iter().flatten() {
                    match tree.nodes[c].kind {
                        NodeKind::Split { line: l, .. } if l == line => same.push(c),
                        NodeKind::Split { .. } => next.push(c),
                        _ => {}
                    }
                }
                // Push in reverse so `first` is taken first.
                stack.extend(same.into_iter().rev());
            }
        }
        queue = next;
        stage += 1;
    }
    cuts
}

/// The trim passes. Both passes of one direction come first: along the first-cut direction when
/// it is set, else along the sheet's longer side. Each runs across what is left of the sheet.
///
/// Like every cut, a trim reports where its blade starts. On the left and the top the blade lies
/// on the waste side of the work area's edge, so it starts one kerf before that edge.
fn trim_cuts(
    cuts: &mut Vec<Cut>,
    work: Rect,
    sheet_w: Len,
    sheet_h: Len,
    kerf: Len,
    first_cut: FirstCut,
) {
    let horizontal_first = match first_cut {
        FirstCut::AlongX => true,
        FirstCut::AlongY => false,
        FirstCut::Any => sheet_w >= sheet_h,
    };
    let mut piece = Rect::new(0, 0, sheet_w, sheet_h);
    let sides: [Side; 4] = if horizontal_first {
        [Side::Top, Side::Bottom, Side::Left, Side::Right]
    } else {
        [Side::Left, Side::Right, Side::Top, Side::Bottom]
    };
    for side in sides {
        let (line, at, active) = match side {
            Side::Left => (Line::Vertical, work.x, work.x > piece.x),
            Side::Right => (Line::Vertical, work.right(), work.right() < piece.right()),
            Side::Top => (Line::Horizontal, work.y, work.y > piece.y),
            Side::Bottom => (
                Line::Horizontal,
                work.bottom(),
                work.bottom() < piece.bottom(),
            ),
        };
        if !active {
            continue;
        }
        // Where the blade starts: before the kept edge on the left and top, at it otherwise.
        let blade_at = if matches!(side, Side::Left | Side::Top) {
            at - kerf
        } else {
            at
        };
        let (offset, length) = match line {
            Line::Vertical => (blade_at - piece.x, piece.h),
            Line::Horizontal => (blade_at - piece.y, piece.w),
        };
        cuts.push(Cut {
            kind: CutKind::Trim { side },
            stage: 0,
            line,
            piece,
            offset,
            at: blade_at,
            blade: kerf,
            length,
        });
        piece = match side {
            Side::Left => Rect::new(at, piece.y, piece.right() - at, piece.h),
            Side::Right => Rect::new(piece.x, piece.y, at - piece.x, piece.h),
            Side::Top => Rect::new(piece.x, at, piece.w, piece.bottom() - at),
            Side::Bottom => Rect::new(piece.x, piece.y, piece.w, at - piece.y),
        };
    }
}

/// The waste leaves with a positive area, largest first (ties in tree order).
pub fn leftovers(tree: &CutTree) -> Vec<Rect> {
    let mut out: Vec<Rect> = tree
        .nodes
        .iter()
        .filter(|n| matches!(n.kind, NodeKind::Waste) && n.rect.area() > 0)
        .map(|n| n.rect)
        .collect();
    out.sort_by_key(|r| std::cmp::Reverse(r.area()));
    out
}

/// The figures of one copy of a layout.
pub fn stats(placements: &[Placement], cuts: &[Cut], leftovers: &[Rect]) -> PatternStats {
    let mut s = PatternStats {
        parts_area: placements.iter().map(|p| p.w * p.h).sum(),
        parts_count: placements.len() as u32,
        largest_leftover: leftovers.iter().map(Rect::area).max().unwrap_or(0),
        ..PatternStats::default()
    };
    for c in cuts {
        match c.kind {
            CutKind::Trim { .. } => s.trim_length += c.length,
            CutKind::Saw { .. } => {
                s.cut_length += c.length;
                s.cut_count += 1;
            }
        }
    }
    s
}

// ------------------------------------------------------------------------------------------------
// Manual moves
// ------------------------------------------------------------------------------------------------

/// Why a hand-edited layout cannot be cut.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum LayoutError {
    UnknownStock(String),
    UnknownMaterial(String),
    UnknownPart(String),
    /// The part is of another material than the stock item.
    WrongMaterial {
        part: String,
    },
    /// The placement's size is neither the part's size nor its turned size.
    SizeMismatch {
        part: String,
    },
    /// The part is locked against turning and was turned.
    RotationLocked {
        part: String,
    },
    OutsideWorkArea {
        part: String,
    },
    /// Two parts overlap or stand closer than the blade.
    TooClose {
        a: String,
        b: String,
    },
    /// No sequence of edge-to-edge cuts produces this layout with this blade and minimum strip
    /// (or the first cut cannot run in the required direction).
    NotGuillotine,
    /// The search for a cutting tree ran out of its budget.
    TooComplex,
}

/// A hand-edited layout made cuttable: its tree, cut sequence, leftovers and figures.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Layout {
    pub work_area: Rect,
    pub placements: Vec<Placement>,
    pub tree: CutTree,
    pub cuts: Vec<Cut>,
    pub leftovers: Vec<Rect>,
    pub stats: PatternStats,
}

/// Search calls for the first pass of a rebuild (cuts flush with part edges).
const REBUILD_BUDGET: u64 = 200_000;

/// Search calls for the second pass, run only with a minimum strip when the first pass found no
/// tree: it also tries cuts between part edges that leave exactly the minimum, which multiplies
/// the regions, so it gets a small budget.
const STRIP_BUDGET: u64 = 20_000;

/// The most candidate positions [`place_near`] tries (nearest first) before it gives up.
const PLACE_ATTEMPTS: usize = 1024;

/// The most distinct x (and y) coordinates [`place_near`] combines into candidate positions.
const PLACE_AXIS_CANDIDATES: usize = 128;

/// Search calls [`place_near`] may spend across all its attempts: it answers a drag in the editor.
const PLACE_BUDGET: u64 = 250_000;

/// Search calls one candidate position may spend out of [`PLACE_BUDGET`]. The most a successful
/// rebuild used in a sweep of 4 475 drops on the real jobs was 1 333 calls; 2 000 found every spot
/// that exists there, with the worst drop at 0.12 s. 3 000 leaves headroom for denser sheets.
const PLACE_ATTEMPT_BUDGET: u64 = 3_000;

/// Decides whether `placements` on one item of stock row `stock` can be cut with the material's
/// kerf, the row's trims, the minimum strip and the first-cut direction, and if so rebuilds the
/// guillotine tree, the cut sequence and the leftovers.
///
/// Group orientation is a property of the whole job and is not checked here; validate the whole
/// solution for that.
pub fn rebuild_layout(
    job: &Job,
    stock: &str,
    placements: &[Placement],
) -> Result<Layout, LayoutError> {
    rebuild_layout_from(job, stock, placements, None)
}

/// [`rebuild_layout`] given the tree the sheet had before the edit (`hint`, the pattern's own
/// tree): its leaves are matched to `placements` by position and size, a leaf whose part left
/// becomes waste, pieces left with no part are merged back into one, and a part that is new lands
/// in such a piece with a small search of that piece alone. When the result breaks no rule (the
/// minimum strip, the first cut), it is the answer, the same cuts the sheet had; otherwise, or
/// without a hint, the whole sheet is searched. A removal therefore always keeps the cuts it had
/// when the part was at least the minimum strip in both directions, however dense the sheet.
pub fn rebuild_layout_from(
    job: &Job,
    stock: &str,
    placements: &[Placement],
    hint: Option<&CutTree>,
) -> Result<Layout, LayoutError> {
    let mut unbounded = u64::MAX;
    rebuild_within(job, stock, placements, &mut unbounded, hint)
}

/// [`rebuild_layout_from`] drawing its search calls from `allowance`, shared by a caller that
/// rebuilds many times.
fn rebuild_within(
    job: &Job,
    stock: &str,
    placements: &[Placement],
    allowance: &mut u64,
    hint: Option<&CutTree>,
) -> Result<Layout, LayoutError> {
    let row = job
        .stock
        .iter()
        .find(|s| s.id == stock)
        .ok_or_else(|| LayoutError::UnknownStock(stock.into()))?;
    let material = job
        .materials
        .iter()
        .find(|m| m.id == row.material)
        .ok_or_else(|| LayoutError::UnknownMaterial(row.material.clone()))?;
    let kerf = material.kerf.max(0);
    let opts = &job.options;
    let work = work_area(
        row.width,
        row.height,
        &row.trim,
        kerf,
        opts.trim_includes_kerf,
    );

    for p in placements {
        let part = job
            .parts
            .iter()
            .find(|q| q.id == p.part)
            .ok_or_else(|| LayoutError::UnknownPart(p.part.clone()))?;
        if part.material != row.material {
            return Err(LayoutError::WrongMaterial {
                part: p.part.clone(),
            });
        }
        let (w, h) = if p.rotated {
            (part.height, part.width)
        } else {
            (part.width, part.height)
        };
        if (p.w, p.h) != (w, h) || w <= 0 || h <= 0 {
            return Err(LayoutError::SizeMismatch {
                part: p.part.clone(),
            });
        }
        if p.rotated && part.rotation == Rotation::Locked && material.has_grain {
            return Err(LayoutError::RotationLocked {
                part: p.part.clone(),
            });
        }
        if p.x < work.x || p.y < work.y || p.x + p.w > work.right() || p.y + p.h > work.bottom() {
            return Err(LayoutError::OutsideWorkArea {
                part: p.part.clone(),
            });
        }
    }
    // Pairwise: closer than the blade in both directions means no cut can run between them.
    let mut by_x: Vec<usize> = (0..placements.len()).collect();
    by_x.sort_by_key(|&i| placements[i].x);
    for (k, &i) in by_x.iter().enumerate() {
        let a = placements[i].rect();
        for &j in &by_x[k + 1..] {
            let b = placements[j].rect();
            if b.x >= a.right() + kerf {
                break;
            }
            let apart_y = b.y >= a.bottom() + kerf || a.y >= b.bottom() + kerf;
            if !apart_y {
                return Err(LayoutError::TooClose {
                    a: placements[i].part.clone(),
                    b: placements[j].part.clone(),
                });
            }
        }
    }

    let rects: Vec<Rect> = placements.iter().map(Placement::rect).collect();
    let min_strip = opts.min_strip.max(0);
    let ctx = Cutting {
        rects: &rects,
        kerf,
        min_strip,
        shortcuts: true,
    };
    // The tree the layout had before the edit, adapted, when it still holds; else a search.
    let adapted = hint.and_then(|h| ctx.adapt(h, work, opts.first_cut, allowance));
    let tree = match adapted {
        Some(t) => t,
        None => {
            let items: Vec<usize> = (0..rects.len()).collect();
            let (nodes, root) = ctx.search(
                work,
                items,
                opts.first_cut,
                None,
                (REBUILD_BUDGET, STRIP_BUDGET),
                allowance,
            )?;
            CutTree { nodes, root }
        }
    };
    let cuts = cut_sequence(&tree, row.width, row.height, kerf, opts.first_cut);
    let leftovers = leftovers(&tree);
    let stats = stats(placements, &cuts, &leftovers);
    Ok(Layout {
        work_area: work,
        placements: placements.to_vec(),
        tree,
        cuts,
        leftovers,
        stats,
    })
}

/// Search calls for each pass of the small search that lands a new part in a piece of the hint.
const HINT_BUDGET: u64 = 2_000;

/// The parts of one sheet and the blade and minimum strip their cuts follow.
struct Cutting<'a> {
    rects: &'a [Rect],
    kerf: Len,
    min_strip: Len,
    /// See [`TreeBuilder::shortcuts`].
    shortcuts: bool,
}

/// One step of [`Cutting::adapt`]'s walk over the hint (an explicit stack: a tree is as deep as a
/// row of parts is long).
enum Step {
    Enter {
        node: usize,
        made_by: Option<Line>,
    },
    Exit {
        node: usize,
        made_by: Option<Line>,
        mark: usize,
        two: bool,
    },
}

impl Cutting<'_> {
    /// Searches a tree for `items` inside `region`: first with cuts flush with part edges, then,
    /// only with a minimum strip and only when the first pass found no tree, also with the cuts
    /// that leave exactly the minimum. A second pass that runs out of calls leaves the first
    /// pass's answer. Returns the nodes and the root's index among them.
    fn search(
        &self,
        region: Rect,
        items: Vec<usize>,
        restrict: FirstCut,
        parent: Option<Line>,
        (flush_budget, strip_budget): (u64, u64),
        allowance: &mut u64,
    ) -> Result<(Vec<TreeNode>, usize), LayoutError> {
        let mut found = Err(LayoutError::NotGuillotine);
        for (strip_aware, budget) in [(false, flush_budget), (true, strip_budget)] {
            if strip_aware
                && (self.min_strip == 0 || !matches!(found, Err(LayoutError::NotGuillotine)))
            {
                break;
            }
            let mut builder = TreeBuilder::new(self, strip_aware, budget.min(*allowance));
            let result = builder.build(region, items.clone(), restrict, parent);
            *allowance = allowance.saturating_sub(builder.calls);
            match result {
                Ok(root) => found = Ok((builder.nodes, root)),
                Err(LayoutError::TooComplex) if strip_aware => {}
                Err(e) => found = Err(e),
            }
        }
        found
    }

    /// The hint's tree made to fit the current placements (see [`rebuild_layout_from`]), or `None`
    /// when it does not hold: the hint is not a tree of this work area, a part is new and lies in
    /// no piece left empty, or a waste piece would break the minimum strip or the first cut.
    fn adapt(
        &self,
        hint: &CutTree,
        work: Rect,
        first_cut: FirstCut,
        allowance: &mut u64,
    ) -> Option<CutTree> {
        let nodes = &hint.nodes;
        if nodes.get(hint.root)?.rect != work {
            return None;
        }
        let by_rect: BTreeMap<Rect, usize> = self
            .rects
            .iter()
            .enumerate()
            .map(|(i, r)| (*r, i))
            .collect();
        let n = self.rects.len();
        // Placements that keep their own leaf; the others are new on this sheet.
        let mut kept = vec![false; n];
        let mut seen = vec![false; nodes.len()];
        let mut stack = vec![hint.root];
        while let Some(k) = stack.pop() {
            let node = nodes.get(k)?;
            if std::mem::replace(&mut seen[k], true) {
                return None;
            }
            match node.kind {
                NodeKind::Split { first, second, .. } => {
                    stack.push(first);
                    stack.extend(second);
                }
                NodeKind::Part { .. } => {
                    if let Some(&i) = by_rect.get(&node.rect)
                        && std::mem::replace(&mut kept[i], true)
                    {
                        return None;
                    }
                }
                NodeKind::Waste => {}
            }
        }
        let mut placed = kept.clone();
        let mut out: Vec<TreeNode> = Vec::new();
        // Per emitted subtree: its root among `out`, and whether it holds a part.
        let mut results: Vec<(usize, bool)> = Vec::new();
        let mut steps = vec![Step::Enter {
            node: hint.root,
            made_by: None,
        }];
        while let Some(step) = steps.pop() {
            match step {
                Step::Enter { node, made_by } => {
                    let TreeNode { rect: r, ref kind } = nodes[node];
                    match *kind {
                        NodeKind::Split {
                            line,
                            at,
                            first,
                            second,
                        } => {
                            let (start, end) = match line {
                                Line::Vertical => (r.x, r.right()),
                                Line::Horizontal => (r.y, r.bottom()),
                            };
                            if !(start < at && at < end) {
                                return None;
                            }
                            let (want_first, want_second) = match line {
                                Line::Vertical => (
                                    Rect::new(r.x, r.y, at - r.x, r.h),
                                    Rect::new(at + self.kerf, r.y, end - at - self.kerf, r.h),
                                ),
                                Line::Horizontal => (
                                    Rect::new(r.x, r.y, r.w, at - r.y),
                                    Rect::new(r.x, at + self.kerf, r.w, end - at - self.kerf),
                                ),
                            };
                            let has_second = want_second.w > 0 && want_second.h > 0;
                            if nodes[first].rect != want_first
                                || second.map(|s| nodes[s].rect)
                                    != has_second.then_some(want_second)
                            {
                                return None;
                            }
                            steps.push(Step::Exit {
                                node,
                                made_by,
                                mark: out.len(),
                                two: second.is_some(),
                            });
                            if let Some(s) = second {
                                steps.push(Step::Enter {
                                    node: s,
                                    made_by: Some(line),
                                });
                            }
                            steps.push(Step::Enter {
                                node: first,
                                made_by: Some(line),
                            });
                        }
                        NodeKind::Part { .. } if by_rect.get(&r).is_some_and(|&i| kept[i]) => {
                            out.push(TreeNode {
                                rect: r,
                                kind: NodeKind::Part {
                                    placement: by_rect[&r],
                                },
                            });
                            results.push((out.len() - 1, true));
                        }
                        // A leaf whose part left, or waste.
                        _ => {
                            let root = node == hint.root;
                            let res = self.fill_empty(
                                r,
                                made_by,
                                root,
                                first_cut,
                                &mut placed,
                                &mut out,
                                allowance,
                            )?;
                            results.push(res);
                        }
                    }
                }
                Step::Exit {
                    node,
                    made_by,
                    mark,
                    two,
                } => {
                    let second = if two { results.pop() } else { None };
                    let first = results.pop()?;
                    let r = nodes[node].rect;
                    let NodeKind::Split { line, at, .. } = nodes[node].kind else {
                        return None;
                    };
                    if !first.1 && !second.is_some_and(|s| s.1) {
                        // Nothing kept in it: one piece again.
                        out.truncate(mark);
                        let root = node == hint.root;
                        let res = self.fill_empty(
                            r,
                            made_by,
                            root,
                            first_cut,
                            &mut placed,
                            &mut out,
                            allowance,
                        )?;
                        results.push(res);
                        continue;
                    }
                    if node == hint.root {
                        let ok = match first_cut {
                            FirstCut::Any => true,
                            FirstCut::AlongX => line == Line::Horizontal,
                            FirstCut::AlongY => line == Line::Vertical,
                        };
                        if !ok {
                            return None;
                        }
                    }
                    out.push(TreeNode {
                        rect: r,
                        kind: NodeKind::Split {
                            line,
                            at,
                            first: first.0,
                            second: second.map(|s| s.0),
                        },
                    });
                    results.push((out.len() - 1, true));
                }
            }
        }
        let (root, _) = results.pop()?;
        placed
            .iter()
            .all(|&p| p)
            .then_some(CutTree { nodes: out, root })
    }

    /// A piece of the hint left with no part: the new parts that lie in it, found a tree of their
    /// own by a small search, or else a waste leaf (refused when thinner than the minimum strip
    /// across the cut that made it). Returns the subtree's root and whether it holds parts.
    #[allow(clippy::too_many_arguments)]
    fn fill_empty(
        &self,
        r: Rect,
        made_by: Option<Line>,
        root: bool,
        first_cut: FirstCut,
        placed: &mut [bool],
        out: &mut Vec<TreeNode>,
        allowance: &mut u64,
    ) -> Option<(usize, bool)> {
        let inside = |q: &Rect| {
            q.x >= r.x && q.y >= r.y && q.right() <= r.right() && q.bottom() <= r.bottom()
        };
        let items: Vec<usize> = (0..self.rects.len())
            .filter(|&i| !placed[i] && inside(&self.rects[i]))
            .collect();
        if !items.is_empty() {
            let restrict = if root { first_cut } else { FirstCut::Any };
            let found = self.search(
                r,
                items.clone(),
                restrict,
                made_by,
                (HINT_BUDGET, HINT_BUDGET),
                allowance,
            );
            if let Ok((sub, sub_root)) = found {
                let base = out.len();
                out.extend(sub.iter().map(|n| shifted(n, base)));
                for i in items {
                    placed[i] = true;
                }
                return Some((base + sub_root, true));
            }
            // Left unplaced here: a larger empty piece above may still take it.
        }
        if let Some(line) = made_by {
            let thick = if line == Line::Vertical { r.w } else { r.h };
            if thick > 0 && thick < self.min_strip {
                return None;
            }
        }
        out.push(TreeNode {
            rect: r,
            kind: NodeKind::Waste,
        });
        Some((out.len() - 1, false))
    }
}

/// Searches for a guillotine tree over given rectangles. Cuts are tried flush with a part edge
/// (and, when `strip_aware`, also where they leave exactly the minimum strip); with a minimum
/// strip the choice can matter, so it backtracks, remembering failed regions.
struct TreeBuilder<'a> {
    rects: &'a [Rect],
    kerf: Len,
    min_strip: Len,
    strip_aware: bool,
    /// The necessary-condition check and the memo of found subtrees; off only in the test that
    /// checks they never change an answer.
    shortcuts: bool,
    nodes: Vec<TreeNode>,
    failed: BTreeSet<(Rect, FirstCut)>,
    /// Subtrees already found, by region, with node indices relative to the subtree's first node:
    /// a region that succeeded under a cut whose other side then failed is met again under the
    /// next cut, and is copied instead of searched again. Kept only with a minimum strip, the one
    /// case that backtracks. The parent's direction is part of the key because it orders the
    /// search, so a copy is the tree a fresh search would find.
    solved: BTreeMap<(Rect, FirstCut, Option<Line>), Vec<TreeNode>>,
    calls: u64,
    budget: u64,
}

impl<'a> TreeBuilder<'a> {
    fn new(cutting: &Cutting<'a>, strip_aware: bool, budget: u64) -> Self {
        TreeBuilder {
            rects: cutting.rects,
            kerf: cutting.kerf,
            min_strip: cutting.min_strip,
            strip_aware,
            shortcuts: cutting.shortcuts,
            nodes: Vec::new(),
            failed: BTreeSet::new(),
            solved: BTreeMap::new(),
            calls: 0,
            budget,
        }
    }

    fn build(
        &mut self,
        region: Rect,
        items: Vec<usize>,
        restrict: FirstCut,
        parent: Option<Line>,
    ) -> Result<usize, LayoutError> {
        self.calls += 1;
        if self.calls > self.budget {
            return Err(LayoutError::TooComplex);
        }
        if items.is_empty() {
            self.nodes.push(TreeNode {
                rect: region,
                kind: NodeKind::Waste,
            });
            return Ok(self.nodes.len() - 1);
        }
        if items.len() == 1 && self.rects[items[0]] == region {
            self.nodes.push(TreeNode {
                rect: region,
                kind: NodeKind::Part {
                    placement: items[0],
                },
            });
            return Ok(self.nodes.len() - 1);
        }
        if self.failed.contains(&(region, restrict)) {
            return Err(LayoutError::NotGuillotine);
        }
        if let Some(sub) = self.solved.get(&(region, restrict, parent))
            && self.shortcuts
        {
            let base = self.nodes.len();
            self.nodes.extend(sub.iter().map(|n| shifted(n, base)));
            return Ok(self.nodes.len() - 1);
        }
        if self.shortcuts && !self.margins_possible(region, &items) {
            self.failed.insert((region, restrict));
            return Err(LayoutError::NotGuillotine);
        }
        let mut lines: Vec<(Line, Vec<(Len, usize)>)> = Vec::with_capacity(2);
        for line in [Line::Horizontal, Line::Vertical] {
            let allowed = match restrict {
                FirstCut::Any => true,
                FirstCut::AlongX => line == Line::Horizontal,
                FirstCut::AlongY => line == Line::Vertical,
            };
            if allowed {
                lines.push((line, self.candidates(region, &items, line)));
            }
        }
        // Prefer the direction with more separations between parts, then the parent's direction:
        // fewer changes of direction is fewer stages for the sawyer.
        lines.sort_by_key(|(line, c)| {
            let inner = c.iter().filter(|(_, k)| *k > 0 && *k < items.len()).count();
            (std::cmp::Reverse(inner), Some(*line) != parent)
        });
        let mark = self.nodes.len();
        for (line, cands) in lines {
            for (at, _) in cands {
                match self.try_cut(region, &items, line, at) {
                    Ok(n) => {
                        if self.min_strip > 0 && self.shortcuts {
                            let sub = self.nodes[mark..].iter().map(|n| unshifted(n, mark));
                            self.solved
                                .insert((region, restrict, parent), sub.collect());
                        }
                        return Ok(n);
                    }
                    Err(LayoutError::TooComplex) => return Err(LayoutError::TooComplex),
                    Err(_) => self.nodes.truncate(mark),
                }
            }
        }
        self.failed.insert((region, restrict));
        Err(LayoutError::NotGuillotine)
    }

    /// A necessary condition, checked before any cut is tried, that refutes most dead regions at
    /// once instead of after every way of cutting them up: a part's left (top) edge is either the
    /// region's own edge or the far side of a blade that starts inside the region, so it is more
    /// than a kerf in from that edge; and the piece left of the blade that frees the leftmost
    /// (topmost) parts holds no part, so it is waste at least the minimum strip thick.
    ///
    /// On the right and the bottom, any tree may turn a margin into dust with a run of passes in
    /// the air, but this builder's first pass cuts only flush with a part: every cut it makes lies
    /// at or before the far edge of the rightmost part, so that part is freed by one cut exactly at
    /// its edge, and what lies past the blade is dust or waste at least the minimum strip thick.
    fn margins_possible(&self, region: Rect, items: &[usize]) -> bool {
        let need = self.min_strip.max(1);
        for vertical in [true, false] {
            let (start, end) = if vertical {
                (region.x, region.right())
            } else {
                (region.y, region.bottom())
            };
            let (mut first, mut last) = (Len::MAX, Len::MIN);
            for &i in items {
                let r = &self.rects[i];
                let (lo, hi) = if vertical {
                    (r.x, r.right())
                } else {
                    (r.y, r.bottom())
                };
                if lo > start && lo - start <= self.kerf {
                    return false;
                }
                first = first.min(lo);
                last = last.max(hi);
            }
            if first > start && first - start - self.kerf < need {
                return false;
            }
            let rest = end - last - self.kerf;
            if rest > 0 && rest < self.min_strip {
                return false;
            }
        }
        true
    }

    /// Cut positions along `line`, each with how many items fall before it (in sweep order).
    fn candidates(&self, region: Rect, items: &[usize], line: Line) -> Vec<(Len, usize)> {
        let lo = |r: &Rect| if line == Line::Vertical { r.x } else { r.y };
        let hi = |r: &Rect| {
            if line == Line::Vertical {
                r.right()
            } else {
                r.bottom()
            }
        };
        let (start, end) = if line == Line::Vertical {
            (region.x, region.right())
        } else {
            (region.y, region.bottom())
        };
        let mut sorted: Vec<Rect> = items.iter().map(|&i| self.rects[i]).collect();
        sorted.sort_by_key(|r| lo(r));
        // Every cut that separates the items at gap `k` lies in [from, to]. Flush with either side
        // is enough without a minimum strip; with one, the only working cut can sit in between,
        // leaving a waste strip of exactly the minimum on one side, and the strip-aware pass
        // tries those positions too.
        let (kerf, m) = (self.kerf, if self.strip_aware { self.min_strip } else { 0 });
        let mut out = Vec::new();
        let push = |from: Len, to: Len, k: usize, out: &mut Vec<(Len, usize)>| {
            let mut cands = vec![from, to];
            if m > 0 {
                cands.extend([from + kerf + m, to - kerf - m]);
            }
            for c in cands {
                if c >= from && c <= to && !out.contains(&(c, k)) {
                    out.push((c, k));
                }
            }
        };
        let first_lo = lo(&sorted[0]);
        // A margin before every item: the first piece is pure waste, so it must not be empty.
        if first_lo - kerf > start {
            let from = if m > 0 { start + m } else { first_lo - kerf };
            push(from.min(first_lo - kerf), first_lo - kerf, 0, &mut out);
        }
        let mut reach = Len::MIN;
        for (k, r) in sorted.iter().enumerate() {
            if k > 0 && reach + kerf <= lo(r) {
                push(reach, lo(r) - kerf, k, &mut out);
            }
            reach = reach.max(hi(r));
        }
        // A margin past every item: the blade may run off the far edge. A margin under the kerf
        // plus the minimum is refused, as the packer does, although a run of passes a kerf apart
        // could turn it into dust.
        if reach < end {
            let to = if m > 0 {
                (end - kerf - m).max(reach).min(end - 1)
            } else {
                reach
            };
            push(reach, to, sorted.len(), &mut out);
        }
        out
    }

    fn try_cut(
        &mut self,
        region: Rect,
        items: &[usize],
        line: Line,
        at: Len,
    ) -> Result<usize, LayoutError> {
        let kerf = self.kerf;
        let (first_rect, second_rect) = match line {
            Line::Vertical => (
                Rect::new(region.x, region.y, at - region.x, region.h),
                Rect::new(at + kerf, region.y, region.right() - at - kerf, region.h),
            ),
            Line::Horizontal => (
                Rect::new(region.x, region.y, region.w, at - region.y),
                Rect::new(region.x, at + kerf, region.w, region.bottom() - at - kerf),
            ),
        };
        let inside = |outer: &Rect, r: &Rect| {
            r.x >= outer.x
                && r.y >= outer.y
                && r.right() <= outer.right()
                && r.bottom() <= outer.bottom()
        };
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for &i in items {
            let r = &self.rects[i];
            if inside(&first_rect, r) {
                a.push(i);
            } else if second_rect.w > 0 && second_rect.h > 0 && inside(&second_rect, r) {
                b.push(i);
            } else {
                return Err(LayoutError::NotGuillotine);
            }
        }
        let thick = |r: &Rect| if line == Line::Vertical { r.w } else { r.h };
        let strip_ok =
            |r: &Rect, empty: bool| !empty || thick(r) <= 0 || thick(r) >= self.min_strip;
        if first_rect.w <= 0 || first_rect.h <= 0 || !strip_ok(&first_rect, a.is_empty()) {
            return Err(LayoutError::NotGuillotine);
        }
        let has_second = second_rect.w > 0 && second_rect.h > 0;
        if has_second && !strip_ok(&second_rect, b.is_empty()) {
            return Err(LayoutError::NotGuillotine);
        }
        let first = self.build(first_rect, a, FirstCut::Any, Some(line))?;
        let second = if has_second {
            Some(self.build(second_rect, b, FirstCut::Any, Some(line))?)
        } else {
            None
        };
        self.nodes.push(TreeNode {
            rect: region,
            kind: NodeKind::Split {
                line,
                at,
                first,
                second,
            },
        });
        Ok(self.nodes.len() - 1)
    }
}

/// A tree node with its child indices moved up by `by`.
fn shifted(n: &TreeNode, by: usize) -> TreeNode {
    let mut n = n.clone();
    if let NodeKind::Split { first, second, .. } = &mut n.kind {
        *first += by;
        if let Some(s) = second {
            *s += by;
        }
    }
    n
}

/// A tree node with its child indices moved down by `by`.
fn unshifted(n: &TreeNode, by: usize) -> TreeNode {
    let mut n = n.clone();
    if let NodeKind::Split { first, second, .. } = &mut n.kind {
        *first -= by;
        if let Some(s) = second {
            *s -= by;
        }
    }
    n
}

/// Why a dropped part could not be placed.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum PlaceError {
    /// The layout before the drop is not cuttable itself.
    Layout(LayoutError),
    UnknownPart(String),
    WrongMaterial,
    /// A turn was asked for a part locked against turning.
    RotationLocked,
    /// No position clear of the other parts (a blade's width away) fits the part.
    NoRoom,
    /// The part fits somewhere, but no position tried leaves the layout cuttable.
    NotCuttable,
}

/// A successful drop: the new placement and the layout with it.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Dropped {
    pub placement: Placement,
    pub layout: Layout,
}

/// Tries to place one more part `part` onto an item of stock row `stock` that already holds
/// `placements`, as close as possible to `drop` (the part's intended top-left corner).
/// `rotated` is `Some` to ask for an orientation, `None` to accept either allowed one.
///
/// Candidate positions are built from the free space, independent of the tree of the current
/// layout: the drop point pushed inside the work area, the work area's edges, and the edges of
/// every part (a blade's width away), combined in x and y, at most 128 values per axis nearest the
/// drop; and, whatever their distance, the four corners of every waste piece of the current
/// layout the part fits in. Those that overlap or crowd a part are dropped; the rest are tried
/// nearest the drop first (up to 1024 of them, then the waste corners not reached yet), and the
/// first that keeps the layout cuttable wins. A shared budget of search calls keeps the answer
/// quick. `NoRoom` means none of those positions is clear of the other parts; `NotCuttable` that
/// some are but none of the tried ones leaves the layout cuttable.
pub fn place_near(
    job: &Job,
    stock: &str,
    placements: &[Placement],
    part: &str,
    rotated: Option<bool>,
    drop: (Len, Len),
) -> Result<Dropped, PlaceError> {
    place_near_from(job, stock, placements, part, rotated, drop, None)
}

/// [`place_near`] given the tree the sheet had before the edit, as in [`rebuild_layout_from`]:
/// the current layout keeps those cuts when they still hold, and each position tried is first
/// cut into the empty piece it lies in, without a search of the whole sheet.
pub fn place_near_from(
    job: &Job,
    stock: &str,
    placements: &[Placement],
    part: &str,
    rotated: Option<bool>,
    drop: (Len, Len),
    hint: Option<&CutTree>,
) -> Result<Dropped, PlaceError> {
    let mut allowance = PLACE_BUDGET;
    let current =
        rebuild_within(job, stock, placements, &mut allowance, hint).map_err(PlaceError::Layout)?;
    let spec = job
        .parts
        .iter()
        .find(|p| p.id == part)
        .ok_or_else(|| PlaceError::UnknownPart(part.into()))?;
    let row = job
        .stock
        .iter()
        .find(|s| s.id == stock)
        .ok_or(PlaceError::Layout(LayoutError::UnknownStock(stock.into())))?;
    if spec.material != row.material {
        return Err(PlaceError::WrongMaterial);
    }
    let grain = job
        .materials
        .iter()
        .find(|m| m.id == spec.material)
        .is_none_or(|m| m.has_grain);
    let locked = spec.rotation == Rotation::Locked && grain;
    let orients: Vec<(Len, Len, bool)> = match rotated {
        Some(true) if locked => return Err(PlaceError::RotationLocked),
        Some(true) => vec![(spec.height, spec.width, true)],
        Some(false) => vec![(spec.width, spec.height, false)],
        None if locked => vec![(spec.width, spec.height, false)],
        None => vec![
            (spec.width, spec.height, false),
            (spec.height, spec.width, true),
        ],
    };

    // Candidate corners come from the free space itself, not from the leaves of the one tree the
    // rebuild happened to choose (a spot can be cuttable under another tree): the drop point, the
    // work area's edges, and every existing part's edges plus the blade. They are combined into
    // positions; one that overlaps or crowds a part is dropped before any search is spent on it.
    let work = current.work_area;
    let kerf = job
        .materials
        .iter()
        .find(|m| m.id == row.material)
        .map_or(0, |m| m.kerf.max(0));
    let mut cands: Vec<(i128, Placement)> = Vec::new();
    let mut corners: Vec<(i128, Placement)> = Vec::new();
    for &(w, h, rot) in &orients {
        if w > work.w || h > work.h {
            continue;
        }
        let (x_lo, x_hi) = (work.x, work.right() - w);
        let (y_lo, y_hi) = (work.y, work.bottom() - h);
        let mut xs = vec![drop.0.clamp(x_lo, x_hi), x_lo, x_hi];
        let mut ys = vec![drop.1.clamp(y_lo, y_hi), y_lo, y_hi];
        for p in placements.iter().map(Placement::rect) {
            xs.extend([p.right() + kerf, p.x - kerf - w, p.x, p.right() - w]);
            ys.extend([p.bottom() + kerf, p.y - kerf - h, p.y, p.bottom() - h]);
        }
        for l in &current.leftovers {
            xs.extend([l.x, l.right() - w]);
            ys.extend([l.y, l.bottom() - h]);
        }
        xs.retain(|x| (x_lo..=x_hi).contains(x));
        ys.retain(|y| (y_lo..=y_hi).contains(y));
        // Nearest the drop first, and no more than a bounded number per axis, so a sheet with
        // many parts does not turn into a huge product of positions.
        for (v, at) in [(&mut xs, drop.0), (&mut ys, drop.1)] {
            v.sort_unstable_by_key(|&c| ((c - at).abs(), c));
            v.dedup();
            v.truncate(PLACE_AXIS_CANDIDATES);
        }
        let mut spots: Vec<(Len, Len, bool)> = Vec::new();
        for &x in &xs {
            for &y in &ys {
                spots.push((x, y, false));
            }
        }
        // Past the truncation: the corners of every waste piece the part fits in, so a free piece
        // far from the drop is still found.
        for l in current.leftovers.iter().filter(|l| l.w >= w && l.h >= h) {
            for (x, y) in [
                (l.x, l.y),
                (l.right() - w, l.y),
                (l.x, l.bottom() - h),
                (l.right() - w, l.bottom() - h),
            ] {
                spots.push((x, y, true));
            }
        }
        for (x, y, waste) in spots {
            let crowds = placements.iter().map(Placement::rect).any(|p| {
                let apart_x = x >= p.right() + kerf || p.x >= x + w + kerf;
                let apart_y = y >= p.bottom() + kerf || p.y >= y + h + kerf;
                !apart_x && !apart_y
            });
            if crowds {
                continue;
            }
            let d = i128::from(x - drop.0).pow(2) + i128::from(y - drop.1).pow(2);
            let p = Placement {
                part: part.into(),
                x,
                y,
                w,
                h,
                rotated: rot,
            };
            if waste {
                corners.push((d, p.clone()));
            }
            cands.push((d, p));
        }
    }
    if cands.is_empty() {
        return Err(PlaceError::NoRoom);
    }
    let order = |a: &(i128, Placement), b: &(i128, Placement)| {
        a.0.cmp(&b.0)
            .then((a.1.x, a.1.y, a.1.rotated).cmp(&(b.1.x, b.1.y, b.1.rotated)))
    };
    cands.sort_by(order);
    cands.dedup_by(|a, b| a.1 == b.1);
    // The nearest positions, then the waste corners the first ones did not reach.
    let mut tries: Vec<(i128, Placement)> = cands.into_iter().take(PLACE_ATTEMPTS).collect();
    corners.sort_by(order);
    corners.dedup_by(|a, b| a.1 == b.1);
    let tried: BTreeSet<(Len, Len, bool)> =
        tries.iter().map(|t| (t.1.x, t.1.y, t.1.rotated)).collect();
    let late: Vec<(i128, Placement)> = corners
        .into_iter()
        .filter(|c| !tried.contains(&(c.1.x, c.1.y, c.1.rotated)))
        .collect();
    tries.extend(late);
    for (_, p) in tries {
        let mut next = placements.to_vec();
        next.push(p.clone());
        // One hard spot must not spend the whole budget: each attempt gets at most a small share,
        // so the nearer spots that are expensive to refute leave calls for the ones further out.
        let mut attempt = allowance.min(PLACE_ATTEMPT_BUDGET);
        let before = attempt;
        let rebuilt = rebuild_within(job, stock, &next, &mut attempt, Some(&current.tree));
        allowance = allowance.saturating_sub(before - attempt);
        if let Ok(layout) = rebuilt {
            return Ok(Dropped {
                placement: p,
                layout,
            });
        }
        if allowance == 0 {
            break;
        }
    }
    Err(PlaceError::NotCuttable)
}

/// Area helper for callers that hold a layout.
pub fn parts_area(placements: &[Placement]) -> Area {
    placements.iter().map(|p| p.w * p.h).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Edges, Effort, Material, Options, Origin, Part, Quantity, StockRow, Trim};
    use proptest::prelude::*;

    /// Dense sheets from the packer: many parts 15–300 mm, a minimum strip of 30, 50 or 100 mm.
    fn dense_job(kerf: Len, min_strip: Len, sizes: &[(Len, Len, u32)], seed: u64) -> Job {
        Job {
            materials: vec![Material {
                id: "m".into(),
                kerf,
                has_grain: true,
            }],
            stock: vec![StockRow {
                id: "s".into(),
                material: "m".into(),
                width: 25000,
                height: 12500,
                quantity: Quantity::Unlimited,
                trim: Trim::FACTORY_EDGES,
                priority: 0,
                origin: Origin::Sheet,
            }],
            parts: sizes
                .iter()
                .enumerate()
                .map(|(i, &(w, h, q))| Part {
                    id: format!("p{i}"),
                    material: "m".into(),
                    width: w,
                    height: h,
                    quantity: q,
                    rotation: Rotation::Free,
                    edges: Edges::default(),
                    label: String::new(),
                })
                .collect(),
            options: Options {
                min_strip,
                effort: Effort::Quick,
                seed,
                ..Options::default()
            },
        }
    }

    /// The search with or without its shortcuts (the necessary-condition check and the memo of
    /// found subtrees): `Some(found a tree)`, `None` when it ran out of calls.
    fn finds(
        rects: &[Rect],
        work: Rect,
        kerf: Len,
        min_strip: Len,
        shortcuts: bool,
    ) -> Option<bool> {
        let ctx = Cutting {
            rects,
            kerf,
            min_strip,
            shortcuts,
        };
        let mut allowance = u64::MAX;
        let items = (0..rects.len()).collect();
        match ctx.search(
            work,
            items,
            FirstCut::Any,
            None,
            (REBUILD_BUDGET, STRIP_BUDGET),
            &mut allowance,
        ) {
            Ok(_) => Some(true),
            Err(LayoutError::TooComplex) => None,
            Err(_) => Some(false),
        }
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: 24, ..ProptestConfig::default() })]

        /// The shortcuts only make the search faster: whenever the plain search finishes, the
        /// one with shortcuts gives the same answer, on whole sheets and on sheets with one part
        /// taken off (where the minimum strip makes it backtrack).
        #[test]
        fn shortcuts_never_change_an_answer(
            kerf in prop_oneof![Just(0i64), Just(32), Just(44)],
            min_strip in prop_oneof![Just(300i64), Just(500), Just(1000)],
            sizes in prop::collection::vec((150..3000i64, 150..3000i64, 2u32..20), 2..8),
            seed in any::<u64>(),
        ) {
            let job = dense_job(kerf, min_strip, &sizes, seed);
            let sol = crate::solve(&job).unwrap();
            for pat in sol.patterns.iter().take(2) {
                let rects: Vec<Rect> = pat.placements.iter().map(Placement::rect).collect();
                let mut cases = vec![rects.clone()];
                for k in (0..rects.len()).step_by(1 + rects.len() / 6) {
                    let mut r = rects.clone();
                    r.remove(k);
                    cases.push(r);
                }
                for r in &cases {
                    if let Some(plain) = finds(r, pat.work_area, kerf, min_strip, false) {
                        let fast = finds(r, pat.work_area, kerf, min_strip, true);
                        prop_assert_eq!(fast, Some(plain));
                    }
                }
            }
        }
    }
}
