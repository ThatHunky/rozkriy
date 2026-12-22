//! The effort levels on top of the greedy packer, and the objective they share.
//!
//! * **Quick**: one greedy pass, the site's first strategy (area order, "maximise the smaller
//!   leftover" split), stock rows opened by priority then input order.
//! * **Normal**: the site's multi-start search (six split rules × five sort orders, rules outer)
//!   over every distinct stock-opening order, keeping a run only on a strict improvement of the
//!   objective and stopping early at the area lower bound; then stock substitution (each item's
//!   parts moved onto a cheaper free item when they all fit there). When a part may turn on its
//!   own, the multi-start then runs its passes again for each other way of laying such parts
//!   ([`Lay`]), and substitution tries those ways too: the site turns such a part only where it
//!   does not fit as typed, which rules out every layout that needs it turned where it does.
//! * **Thorough**: Normal, then (a) a sheet-by-sheet construction that fills each item as fully as
//!   the strategies allow and (b) a seeded ruin-and-recreate search: empty the least-filled items
//!   and a few random ones, re-insert their parts into the others (rebuilding a few of them with
//!   the extra parts) and into new items. Both also draw the way free parts lie and, part of the
//!   time, a split rule picked per placement ([`SplitRule::Scatter`]), which reaches layouts no
//!   single rule builds. Bounded by a node budget, never by wall-clock time, except for the
//!   optional safety stop. When Normal already meets the area lower bound no item can be saved,
//!   so Thorough runs every multi-start pass instead, for the objective's later levels (the
//!   largest leftover, then patterns and cuts).
//!
//! Each level starts from the level below and replaces it only on a strict improvement of
//! [`Score`], so a higher level is never worse on the objective. With one stock size, unlimited,
//! that means never more sheets; with finite or mixed stock a better layout may use more items
//! (two offcuts in place of a full sheet, or one more item so that nothing stays unplaced).

use std::collections::BTreeSet;

use crate::clock::Clock;
use crate::model::{Area, Effort, NodeKind, Origin, UnplacedReason};
use crate::pack::{
    Lay, PackState, SORT_ORDERS, SPLIT_RULES, Sheet, SortOrder, SplitRule, Strategy, fill_one,
    greedy, initial_groups, note_group, place_piece, sort_pieces,
};
use crate::problem::{GroupRule, Problem, Turn};
use crate::rng::Rng;

/// Above this many pieces Normal runs Quick only (the site's limit was 300, for a page that packs
/// on every keystroke; here a calculation is asked for).
pub(crate) const NORMAL_MAX_PIECES: usize = 1000;

/// Normal's multi-start stops adding passes for the other ways of laying a free piece once it has
/// spent this many nodes. The site's own passes always run in full; the cap only bites where they
/// are many already (three stock-opening orders, an open group and near a thousand pieces), so
/// that the default level stays quick there.
const NORMAL_LAY_NODES: u64 = 400_000;

/// What ends a run of the multi-start.
#[derive(Clone, Copy)]
enum Passes<'a> {
    /// Normal: stop at the first layout that meets the area lower bound, as the site does.
    UntilBound,
    /// Thorough, from a layout that already meets the bound: run every pass, until the node
    /// limit or the safety stop.
    All {
        limit: u64,
        clock: Option<(&'a dyn Clock, u64)>,
    },
}

/// The objective of SPEC 5.3, compared in field order; lower is better.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Score {
    unplaced: u64,
    unplaced_area: Area,
    /// Stock area consumed per priority level, lowest priority first: avoid low-priority stock
    /// first, then use as little of each higher level as possible.
    stock: Vec<Area>,
    /// The largest leftover, negated.
    neg_largest_leftover: Area,
    patterns: u64,
    cuts: u64,
}

/// What the search compares while it walks: the objective's first two levels, then how unevenly
/// the items are filled (an emptier item is closer to being freed).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct WalkScore {
    unplaced: u64,
    unplaced_area: Area,
    stock: Vec<Area>,
    neg_fill_square: i64,
}

pub(crate) struct Ctx<'a> {
    pub prob: &'a Problem,
    /// Distinct priorities of the rows, ascending.
    levels: Vec<i32>,
    /// Pieces in the site's base order: area, largest first, stable over input order.
    base: Vec<usize>,
    /// rank[piece] = position of the piece in `base`.
    rank: Vec<usize>,
    /// Distinct stock-opening orders; the first is Quick's.
    stock_orders: Vec<Vec<usize>>,
    has_open_groups: bool,
    /// The ways the pieces that turn on their own may lie, the site's first; one entry when no
    /// piece turns on its own, and no two that would lay this job's pieces the same way.
    lays: Vec<Lay>,
    pub nodes: u64,
}

impl<'a> Ctx<'a> {
    pub fn new(prob: &'a Problem) -> Self {
        let mut levels: Vec<i32> = prob.rows.iter().map(|r| r.priority).collect();
        levels.sort_unstable();
        levels.dedup();
        let mut base: Vec<usize> = (0..prob.pieces.len()).collect();
        sort_pieces(&prob.pieces, &mut base, SortOrder::Area);

        // Higher priority first; offcuts before sheets; then input order, smallest or largest.
        let key = |i: usize| {
            let r = &prob.rows[i];
            (std::cmp::Reverse(r.priority), r.origin != Origin::Offcut)
        };
        let mut by_input: Vec<usize> = (0..prob.rows.len()).collect();
        by_input.sort_by_key(|&i| key(i));
        let mut smallest = by_input.clone();
        smallest.sort_by_key(|&i| (key(i), prob.rows[i].sheet_area()));
        let mut largest = by_input.clone();
        largest.sort_by_key(|&i| (key(i), std::cmp::Reverse(prob.rows[i].sheet_area())));
        let mut stock_orders = vec![by_input];
        for o in [smallest, largest] {
            if !stock_orders.contains(&o) {
                stock_orders.push(o);
            }
        }
        let has_open_groups = prob.groups.contains(&GroupRule::Open);
        // A square piece lies the same either way.
        let free = || {
            prob.pieces
                .iter()
                .filter(|p| p.turn == Turn::Free && p.w != p.h)
        };
        let mut lays = vec![Lay::Straight];
        if free().next().is_some() {
            lays.extend([Lay::Turned, Lay::Snug]);
            // With every free piece typed long side along X, `Wide` is `Straight` and `Tall` is
            // `Turned` (and the other way round when all are typed long side along Y).
            if free().any(|p| p.w > p.h) && free().any(|p| p.w < p.h) {
                lays.extend([Lay::Wide, Lay::Tall]);
            }
        }
        let mut rank = vec![0; base.len()];
        for (k, &p) in base.iter().enumerate() {
            rank[p] = k;
        }
        Ctx {
            prob,
            levels,
            base,
            rank,
            stock_orders,
            has_open_groups,
            lays,
            nodes: 0,
        }
    }

    /// One of the job's ways of laying a free piece. Draws nothing when there is only the site's.
    fn random_lay(&self, rng: &mut Rng) -> Lay {
        if self.lays.len() > 1 {
            self.lays[rng.below(self.lays.len())]
        } else {
            Lay::Straight
        }
    }

    fn ordered(&self, order: SortOrder) -> Vec<usize> {
        let mut idx = self.base.clone();
        if order != SortOrder::Area {
            sort_pieces(&self.prob.pieces, &mut idx, order);
        }
        idx
    }

    pub fn score(&self, st: &PackState) -> Score {
        let prob = self.prob;
        let mut stock = vec![0; self.levels.len()];
        let mut largest = 0;
        let mut cuts = 0;
        let mut keys: BTreeSet<Vec<i64>> = BTreeSet::new();
        for s in &st.sheets {
            let row = &prob.rows[s.row];
            let lvl = self.levels.binary_search(&row.priority).unwrap_or(0);
            stock[lvl] += row.sheet_area();
            for n in &s.nodes {
                match n.kind {
                    NodeKind::Waste => largest = largest.max(n.rect.area()),
                    NodeKind::Split { .. } => cuts += 1,
                    NodeKind::Part { .. } => {}
                }
            }
            keys.insert(pattern_key(prob, s));
        }
        Score {
            unplaced: st.unplaced.len() as u64,
            unplaced_area: st
                .unplaced
                .iter()
                .map(|(p, _)| prob.pieces[*p].area())
                .sum(),
            stock,
            neg_largest_leftover: -largest,
            patterns: keys.len() as u64,
            cuts,
        }
    }

    fn walk_score(&self, st: &PackState) -> WalkScore {
        let prob = self.prob;
        let mut stock = vec![0; self.levels.len()];
        for s in &st.sheets {
            let row = &prob.rows[s.row];
            let lvl = self.levels.binary_search(&row.priority).unwrap_or(0);
            stock[lvl] += row.sheet_area();
        }
        let unplaced = st.unplaced.len() as u64;
        let unplaced_area: Area = st
            .unplaced
            .iter()
            .map(|(p, _)| prob.pieces[*p].area())
            .sum();
        let fill: i64 = st
            .sheets
            .iter()
            .map(|sh| {
                let work = self.prob.rows[sh.row].work.area().max(1);
                let f = (i128::from(sh.used_area) * 10_000 / i128::from(work)) as i64;
                f * f
            })
            .sum();
        WalkScore {
            unplaced,
            unplaced_area,
            stock,
            neg_fill_square: -fill,
        }
    }

    /// Whether no layout can use fewer items: every row is the same item, nothing is left out for
    /// lack of stock, and the item count meets the parts' area bound.
    fn at_lower_bound(&self, st: &PackState) -> bool {
        let rows = &self.prob.rows;
        let Some(first) = rows.first() else {
            return true;
        };
        let uniform = rows.iter().all(|r| {
            r.work == first.work
                && r.sheet_w == first.sheet_w
                && r.sheet_h == first.sheet_h
                && r.priority == first.priority
                && r.origin == first.origin
        });
        if !uniform
            || st
                .unplaced
                .iter()
                .any(|(_, r)| *r != UnplacedReason::LargerThanStock)
        {
            return false;
        }
        let area: Area = st.sheets.iter().map(|s| s.used_area).sum::<Area>()
            + st.unplaced
                .iter()
                .map(|(p, _)| self.prob.pieces[*p].area())
                .sum::<Area>();
        let work = first.work.area();
        work > 0 && (st.sheets.len() as i64) <= (area + work - 1) / work
    }
}

/// Identity of a layout: the row, the parts where they lie, and the cuts.
pub(crate) fn pattern_key(prob: &Problem, s: &Sheet) -> Vec<i64> {
    let mut parts: Vec<[i64; 6]> = s
        .placed
        .iter()
        .map(|p| {
            [
                prob.pieces[p.piece].part as i64,
                p.rect.x,
                p.rect.y,
                p.rect.w,
                p.rect.h,
                i64::from(p.rotated),
            ]
        })
        .collect();
    parts.sort_unstable();
    let mut cuts: Vec<[i64; 6]> = s
        .nodes
        .iter()
        .filter_map(|n| match n.kind {
            NodeKind::Split { line, at, .. } => {
                Some([line as i64, at, n.rect.x, n.rect.y, n.rect.w, n.rect.h])
            }
            _ => None,
        })
        .collect();
    cuts.sort_unstable();
    let mut key = Vec::with_capacity(2 + 6 * (parts.len() + cuts.len()));
    key.push(s.row as i64);
    key.push(parts.len() as i64);
    key.extend(parts.iter().flatten());
    key.extend(cuts.iter().flatten());
    key
}

/// Result of one material.
pub(crate) struct Outcome {
    pub state: PackState,
    pub stopped_early: bool,
    pub nodes: u64,
}

const QUICK: Strategy = Strategy {
    rule: SplitRule::MaxMin,
    turn_first: false,
    lay: Lay::Straight,
};

pub(crate) fn solve(
    prob: &Problem,
    effort: Effort,
    budget: u64,
    seed: u64,
    clock: Option<(&dyn Clock, u64)>,
) -> Outcome {
    let mut ctx = Ctx::new(prob);
    let first = ctx.ordered(SortOrder::Area);
    let mut nodes = 0;
    let quick = greedy(prob, &first, QUICK, &ctx.stock_orders[0], &mut nodes);
    ctx.nodes = nodes;
    if effort == Effort::Quick {
        return Outcome {
            state: quick,
            stopped_early: false,
            nodes: 0,
        };
    }
    let mut best = normal(&mut ctx, quick);
    if effort == Effort::Normal {
        return Outcome {
            state: best,
            stopped_early: false,
            nodes: 0,
        };
    }
    let start_nodes = ctx.nodes;
    let limit = start_nodes.saturating_add(budget);
    let mut stopped = false;
    let mut rng = Rng::new(seed);
    let capped = best
        .unplaced
        .iter()
        .any(|(_, r)| *r == UnplacedReason::LimitReached);
    if !prob.pieces.is_empty() && !capped && ctx.at_lower_bound(&best) {
        (best, stopped) = multi_start(&mut ctx, best, Passes::All { limit, clock });
    } else if !prob.pieces.is_empty() && !capped {
        let share = start_nodes.saturating_add(budget / 3);
        let (a, stop) = sheet_by_sheet(&mut ctx, &mut rng, share, clock);
        stopped = stop;
        if let Some((a, ran_out)) = a {
            // A construction that ran out of its share leaves the rest of the budget to the
            // ruin-and-recreate search (which substitutes too).
            let a = if ran_out {
                a
            } else {
                substitute(&mut ctx, a, Some(limit))
            };
            if ctx.score(&a) < ctx.score(&best) {
                best = a;
            }
        }
        if !stopped {
            let (r, s) = ruin_recreate(&mut ctx, best.clone(), &mut rng, limit, clock);
            stopped = s;
            if ctx.score(&r) < ctx.score(&best) {
                best = r;
            }
        }
    }
    Outcome {
        state: best,
        stopped_early: stopped,
        nodes: ctx.nodes - start_nodes,
    }
}

fn normal(ctx: &mut Ctx<'_>, quick: PackState) -> PackState {
    let (best, _) = multi_start(ctx, quick, Passes::UntilBound);
    substitute(ctx, best, None)
}

/// The multi-start search: every strategy as one greedy pass, keeping a pass only on a strict
/// improvement of the objective. Returns the best layout and whether the safety stop was hit.
///
/// Thorough calls it again ([`Passes::All`]) from a layout that already meets the area lower
/// bound: no pass can save an item then, so every pass is run for the objective's later levels
/// (a larger leftover, fewer patterns, fewer cuts).
fn multi_start(ctx: &mut Ctx<'_>, start: PackState, passes: Passes<'_>) -> (PackState, bool) {
    let prob = ctx.prob;
    let entry = ctx.nodes;
    let mut best = start;
    let overflow = best
        .unplaced
        .iter()
        .any(|(_, r)| *r == UnplacedReason::LimitReached);
    if !overflow && prob.pieces.len() <= NORMAL_MAX_PIECES {
        let turns: &[bool] = if ctx.has_open_groups {
            &[false, true]
        } else {
            &[false]
        };
        let orders: Vec<Vec<usize>> = SORT_ORDERS.iter().map(|&o| ctx.ordered(o)).collect();
        let mut best_score = ctx.score(&best);
        // The site's own passes come first, whole, so the other ways of laying a free piece only
        // ever replace its result with a strictly better one.
        'search: for (li, lay) in ctx.lays.clone().into_iter().enumerate() {
            for (si, stock_order) in ctx.stock_orders.clone().iter().enumerate() {
                for rule in SPLIT_RULES {
                    for (oi, order) in orders.iter().enumerate() {
                        for &turn_first in turns {
                            let done = match passes {
                                Passes::UntilBound => {
                                    ctx.at_lower_bound(&best)
                                        || (li > 0 && ctx.nodes - entry >= NORMAL_LAY_NODES)
                                }
                                Passes::All { limit, clock } => {
                                    if let Some((clock, deadline)) = clock
                                        && clock.now_ms() >= deadline
                                    {
                                        return (best, true);
                                    }
                                    ctx.nodes >= limit
                                }
                            };
                            if done {
                                break 'search;
                            }
                            if matches!(passes, Passes::UntilBound)
                                && li == 0
                                && si == 0
                                && rule == SplitRule::MaxMin
                                && oi == 0
                                && !turn_first
                            {
                                continue; // Quick's pass
                            }
                            let strategy = Strategy {
                                rule,
                                turn_first,
                                lay,
                            };
                            let mut nodes = ctx.nodes;
                            let run = greedy(prob, order, strategy, stock_order, &mut nodes);
                            ctx.nodes = nodes;
                            if run
                                .unplaced
                                .iter()
                                .any(|(_, r)| *r == UnplacedReason::LimitReached)
                            {
                                continue;
                            }
                            let s = ctx.score(&run);
                            if s < best_score {
                                best = run;
                                best_score = s;
                            }
                        }
                    }
                }
            }
        }
    }
    (best, false)
}

/// Moves each item's parts onto one cheaper item (higher priority, or the same priority and a
/// smaller sheet) when they all fit there. Least-filled items first.
///
/// `limit` is the Thorough level's node budget: every attempt spends nodes, so it stops, keeping
/// what it has, once the count reaches it. Normal runs it unbounded (`None`), as it always did.
fn substitute(ctx: &mut Ctx<'_>, mut st: PackState, limit: Option<u64>) -> PackState {
    let prob = ctx.prob;
    if prob.rows.len() < 2 || st.sheets.is_empty() {
        return st;
    }
    let cheaper = |a: usize, b: usize| {
        let (ra, rb) = (&prob.rows[a], &prob.rows[b]);
        ra.priority > rb.priority
            || (ra.priority == rb.priority && ra.sheet_area() < rb.sheet_area())
    };
    let mut order: Vec<usize> = (0..st.sheets.len()).collect();
    order.sort_by_key(|&i| {
        let s = &st.sheets[i];
        (
            i128::from(s.used_area) * 1_000_000 / i128::from(prob.rows[s.row].work.area().max(1)),
            i,
        )
    });
    let mut tried: BTreeSet<(usize, Vec<i64>)> = BTreeSet::new();
    let mut score = ctx.score(&st);
    for si in order {
        let from = st.sheets[si].row;
        let mut targets: Vec<usize> = (0..prob.rows.len()).filter(|&r| cheaper(r, from)).collect();
        // Cheapest first: highest priority, then smallest sheet.
        targets.sort_by_key(|&r| {
            (
                std::cmp::Reverse(prob.rows[r].priority),
                prob.rows[r].sheet_area(),
                r,
            )
        });
        let pieces: Vec<usize> = st.sheets[si].placed.iter().map(|p| p.piece).collect();
        let mut sig: Vec<i64> = pieces.iter().map(|&p| prob.pieces[p].part as i64).collect();
        sig.sort_unstable();
        // Group decisions without this item's pieces, so they may turn together on the new item.
        let mut groups = initial_groups(prob);
        for (k, s) in st.sheets.iter().enumerate() {
            if k != si {
                for p in &s.placed {
                    note_group(&mut groups, &prob.pieces[p.piece], p.rotated);
                }
            }
        }
        // The other ways of laying a free piece matter only to an item that holds one; the
        // site's way is tried first, whole.
        let lays: Vec<Lay> = if pieces.iter().any(|&p| prob.pieces[p].turn == Turn::Free) {
            ctx.lays.clone()
        } else {
            vec![Lay::Straight]
        };
        'targets: for to in targets {
            if st.remaining[to] == Some(0) || !tried.insert((to, sig.clone())) {
                continue;
            }
            for &lay in &lays {
                for rule in SPLIT_RULES {
                    for order in SORT_ORDERS {
                        let mut idx = pieces.clone();
                        idx.sort_by_key(|&p| ctx.rank[p]);
                        if order != SortOrder::Area {
                            sort_pieces(&prob.pieces, &mut idx, order);
                        }
                        for turn_first in [false, true] {
                            if limit.is_some_and(|l| ctx.nodes >= l) {
                                return st;
                            }
                            let strategy = Strategy {
                                rule,
                                turn_first,
                                lay,
                            };
                            let mut nodes = ctx.nodes;
                            let (sheet, g, out) =
                                fill_one(prob, to, &idx, strategy, &groups, &mut nodes);
                            ctx.nodes = nodes;
                            if !out.is_empty() {
                                continue;
                            }
                            let mut cand = st.clone();
                            cand.sheets[si] = sheet;
                            cand.groups = g;
                            if let Some(n) = cand.remaining[from].as_mut() {
                                *n += 1;
                            }
                            if let Some(n) = cand.remaining[to].as_mut() {
                                *n -= 1;
                            }
                            let s = ctx.score(&cand);
                            if s < score {
                                st = cand;
                                score = s;
                                tried.clear();
                                break 'targets;
                            }
                        }
                    }
                }
            }
        }
    }
    st
}

/// Builds the layout item by item, filling each as fully as any strategy can. For each item every
/// row with stock left is tried; the item that takes all remaining parts on the cheapest row wins,
/// else the fullest item on the highest-priority row. Each row is filled under the six split
/// rules and under one more that picks a rule per placement ([`SplitRule::Scatter`]).
/// When the node budget runs out first, the parts still waiting are placed by one greedy pass, so
/// the items built so far are not thrown away.
/// Returns the layout with whether the budget ran out, or `None` when the safety stop was hit
/// (the second value).
fn sheet_by_sheet(
    ctx: &mut Ctx<'_>,
    rng: &mut Rng,
    limit: u64,
    clock: Option<(&dyn Clock, u64)>,
) -> (Option<(PackState, bool)>, bool) {
    let prob = ctx.prob;
    let mut st = PackState::new(prob);
    let mut pool: Vec<usize> = ctx.base.clone();
    // Rows that are the same item are tried once.
    let mut distinct: Vec<usize> = Vec::new();
    for (i, r) in prob.rows.iter().enumerate() {
        if !distinct.iter().any(|&j| {
            let q = &prob.rows[j];
            q.work == r.work
                && q.sheet_w == r.sheet_w
                && q.sheet_h == r.sheet_h
                && q.priority == r.priority
                && q.origin == r.origin
        }) {
            distinct.push(i);
        }
    }
    let mut out_of_budget = false;
    while !pool.is_empty() {
        if ctx.nodes > limit {
            out_of_budget = true;
            break;
        }
        if let Some((clock, deadline)) = clock
            && clock.now_ms() >= deadline
        {
            return (None, true);
        }
        if st.sheets.len() >= crate::model::MAX_ITEMS_PER_MATERIAL {
            for &p in &pool {
                st.unplaced.push((p, UnplacedReason::LimitReached));
            }
            break;
        }
        let mut best: Option<Fill> = None;
        'rows: for &d in &distinct {
            // The first row of this kind with stock left.
            let Some(row) = (0..prob.rows.len()).find(|&r| {
                let (a, b) = (&prob.rows[r], &prob.rows[d]);
                st.remaining[r] != Some(0)
                    && a.work == b.work
                    && a.sheet_w == b.sheet_w
                    && a.sheet_h == b.sheet_h
                    && a.priority == b.priority
                    && a.origin == b.origin
            }) else {
                continue;
            };
            let mut orders: Vec<Vec<usize>> = SORT_ORDERS
                .iter()
                .map(|&o| {
                    let mut idx = pool.clone();
                    if o != SortOrder::Area {
                        sort_pieces(&prob.pieces, &mut idx, o);
                    }
                    idx
                })
                .collect();
            for _ in 0..4 {
                let mut idx = orders[rng.below(orders.len())].clone();
                perturb(&mut idx, rng);
                orders.push(idx);
            }
            for ri in 0..=SPLIT_RULES.len() {
                for order in &orders {
                    if ctx.nodes > limit {
                        out_of_budget = true;
                        break 'rows;
                    }
                    let rule = match SPLIT_RULES.get(ri) {
                        Some(&rule) => rule,
                        None => SplitRule::Scatter(rng.next_u64()),
                    };
                    let strategy = Strategy {
                        rule,
                        turn_first: ctx.has_open_groups && rng.below(2) == 1,
                        lay: ctx.random_lay(rng),
                    };
                    let mut nodes = ctx.nodes;
                    let (sheet, g, out) =
                        fill_one(prob, row, order, strategy, &st.groups, &mut nodes);
                    ctx.nodes = nodes;
                    if sheet.placed.is_empty() {
                        continue;
                    }
                    let r = &prob.rows[row];
                    let all = out.is_empty();
                    let measure = if all {
                        -r.sheet_area()
                    } else {
                        (i128::from(sheet.used_area) * 1_000_000 / i128::from(r.work.area().max(1)))
                            as i64
                    };
                    let key = (all, r.priority, measure);
                    if best.as_ref().is_none_or(|b| key > b.0) {
                        best = Some((key, sheet, g, out, row));
                    }
                }
            }
        }
        let Some((_, sheet, g, out, row)) = best else {
            if out_of_budget {
                break;
            }
            let any_fits = pool.iter().any(|&p| {
                prob.rows.iter().any(|r| {
                    crate::problem::fit(
                        &r.work,
                        prob.pieces[p].w,
                        prob.pieces[p].h,
                        prob.kerf,
                        prob.min_strip,
                        prob.first_cut,
                    )
                    .is_some()
                        || crate::problem::fit(
                            &r.work,
                            prob.pieces[p].h,
                            prob.pieces[p].w,
                            prob.kerf,
                            prob.min_strip,
                            prob.first_cut,
                        )
                        .is_some()
                })
            });
            let reason = if any_fits {
                UnplacedReason::StockExhausted
            } else {
                UnplacedReason::GroupOrientationConflict
            };
            for &p in &pool {
                st.unplaced.push((p, reason));
            }
            break;
        };
        if let Some(n) = st.remaining[row].as_mut() {
            *n -= 1;
        }
        st.groups = g;
        st.sheets.push(sheet);
        // Keep the base order for what is left.
        let left: BTreeSet<usize> = out.into_iter().collect();
        pool.retain(|p| left.contains(p));
        if out_of_budget {
            break;
        }
    }
    if out_of_budget {
        let mut nodes = ctx.nodes;
        for &p in &pool {
            place_piece(prob, &mut st, p, QUICK, &ctx.stock_orders[0], &mut nodes);
        }
        ctx.nodes = nodes;
    }
    (Some((st, out_of_budget)), false)
}

/// A candidate item of the sheet-by-sheet construction: its rank (all remaining parts fit,
/// priority, then minus the sheet area when all fit or the fill ratio otherwise; larger is
/// better), the item, the group decisions with it, the parts left out, and its row.
type Fill = (
    (bool, i32, i64),
    Sheet,
    crate::pack::GroupState,
    Vec<usize>,
    usize,
);

/// A few random swaps between near neighbours.
fn perturb(idx: &mut [usize], rng: &mut Rng) {
    if idx.len() < 2 {
        return;
    }
    let swaps = 1 + idx.len() / 4;
    for _ in 0..swaps {
        let i = rng.below(idx.len() - 1);
        let j = (i + 1 + rng.below(3)).min(idx.len() - 1);
        idx.swap(i, j);
    }
}

/// Seeded ruin and recreate until the node budget (or the safety stop) runs out.
fn ruin_recreate(
    ctx: &mut Ctx<'_>,
    start: PackState,
    rng: &mut Rng,
    limit: u64,
    clock: Option<(&dyn Clock, u64)>,
) -> (PackState, bool) {
    let prob = ctx.prob;
    let mut best_score = ctx.score(&start);
    let mut best = start.clone();
    let mut cur_walk = ctx.walk_score(&start);
    let mut cur = start;
    let mut iter: u64 = 0;
    while ctx.nodes < limit {
        iter += 1;
        if iter.is_multiple_of(8)
            && let Some((clock, deadline)) = clock
            && clock.now_ms() >= deadline
        {
            return (best, true);
        }
        if cur.sheets.is_empty() {
            break;
        }
        let cand = ruin_once(ctx, &cur, rng, limit);
        let walk = ctx.walk_score(&cand);
        if walk <= cur_walk {
            let s = ctx.score(&cand);
            if s < best_score {
                best_score = s;
                best = cand.clone();
            }
            cur = cand;
            cur_walk = walk;
        }
        if prob.pieces.is_empty() {
            break;
        }
    }
    (best, false)
}

fn ruin_once(ctx: &mut Ctx<'_>, cur: &PackState, rng: &mut Rng, limit: u64) -> PackState {
    let prob = ctx.prob;
    let n = cur.sheets.len();
    // The least-filled item, most of the time; a random one otherwise.
    let fill = |s: &Sheet| {
        i128::from(s.used_area) * 1_000_000 / i128::from(prob.rows[s.row].work.area().max(1))
    };
    let worst = (0..n)
        .min_by_key(|&i| (fill(&cur.sheets[i]), i))
        .unwrap_or(0);
    let mut ruined: BTreeSet<usize> = BTreeSet::new();
    ruined.insert(if rng.below(5) == 0 {
        rng.below(n)
    } else {
        worst
    });
    let extra = rng.below(3).min(n - 1);
    while ruined.len() < 1 + extra {
        ruined.insert(rng.below(n));
    }

    let mut st = PackState {
        sheets: Vec::new(),
        remaining: cur.remaining.clone(),
        groups: initial_groups(prob),
        unplaced: Vec::new(),
    };
    let mut pool: Vec<usize> = Vec::new();
    for (i, s) in cur.sheets.iter().enumerate() {
        if ruined.contains(&i) {
            if let Some(q) = st.remaining[s.row].as_mut() {
                *q += 1;
            }
            pool.extend(s.placed.iter().map(|p| p.piece));
        } else {
            st.sheets.push(s.clone());
        }
    }
    // Retry what the stock could not take before; what can never fit stays out.
    for &(p, reason) in &cur.unplaced {
        if reason == UnplacedReason::LargerThanStock {
            st.unplaced.push((p, reason));
        } else {
            pool.push(p);
        }
    }
    for s in &st.sheets {
        for p in &s.placed {
            note_group(&mut st.groups, &prob.pieces[p.piece], p.rotated);
        }
    }

    let order = SORT_ORDERS[rng.below(SORT_ORDERS.len())];
    pool.sort_by_key(|&p| ctx.rank[p]);
    if order != SortOrder::Area {
        sort_pieces(&prob.pieces, &mut pool, order);
    }
    if rng.below(2) == 0 {
        perturb(&mut pool, rng);
    }
    // One rule for the whole pass, or (one time in four) a rule picked per placement.
    let rule = match SPLIT_RULES.get(rng.below(SPLIT_RULES.len() + 2)) {
        Some(&rule) => rule,
        None => SplitRule::Scatter(rng.next_u64()),
    };
    let strategy = Strategy {
        rule,
        turn_first: ctx.has_open_groups && rng.below(2) == 1,
        lay: ctx.random_lay(rng),
    };

    // Rebuild up to two kept items with the pool's parts added, when all of their own still fit.
    let kept = st.sheets.len();
    for _ in 0..kept.min(2) {
        if pool.is_empty() {
            break;
        }
        let k = rng.below(kept);
        let own: Vec<usize> = st.sheets[k].placed.iter().map(|p| p.piece).collect();
        let mut groups = initial_groups(prob);
        for (j, s) in st.sheets.iter().enumerate() {
            if j != k {
                for p in &s.placed {
                    note_group(&mut groups, &prob.pieces[p.piece], p.rotated);
                }
            }
        }
        let mut idx: Vec<usize> = own.iter().chain(pool.iter()).copied().collect();
        idx.sort_by_key(|&p| ctx.rank[p]);
        if order != SortOrder::Area {
            sort_pieces(&prob.pieces, &mut idx, order);
        }
        let mut nodes = ctx.nodes;
        let (sheet, g, out) = fill_one(prob, st.sheets[k].row, &idx, strategy, &groups, &mut nodes);
        ctx.nodes = nodes;
        let out_set: BTreeSet<usize> = out.into_iter().collect();
        if own.iter().all(|p| !out_set.contains(p)) && sheet.used_area > st.sheets[k].used_area {
            st.sheets[k] = sheet;
            st.groups = g;
            pool.retain(|p| out_set.contains(p));
        }
    }

    let stock_order = ctx.stock_orders[rng.below(ctx.stock_orders.len())].clone();
    let mut nodes = ctx.nodes;
    for &p in &pool {
        place_piece(prob, &mut st, p, strategy, &stock_order, &mut nodes);
    }
    ctx.nodes = nodes;
    if prob.rows.len() > 1 && rng.below(4) == 0 {
        st = substitute(ctx, st, Some(limit));
    }
    st
}
