//! The engine never reads the time itself: the search is bounded by its node budget, so the same
//! input gives the same output anywhere, WebAssembly included. A caller that wants a safety stop
//! passes a clock to [`crate::solve_with_clock`] together with [`crate::Options::time_cap_ms`].

/// Milliseconds from any fixed origin.
pub trait Clock {
    fn now_ms(&self) -> u64;
}
