// Undo and redo over whole snapshots of the project. Every edit (a table cell, a paste, a manual
// move) produces a new project value; the history keeps the old ones. Snapshots share the
// unchanged parts, so this stays cheap for the size of a cutting job.

/** What an edit is called: a function gives it in the language of the moment it is shown. */
export type Label = string | (() => string);

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** Label of the edit that produced each snapshot in `past` (for the tooltip of «Скасувати»). */
  labels: Label[];
  futureLabels: Label[];
  /** Coalescing key of the last edit: typing into one cell is one undo step. */
  lastKey: string | null;
}

export const HISTORY_LIMIT = 200;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], labels: [], futureLabels: [], lastKey: null };
}

/** Records `next` as the new present. Two edits in a row with the same non-null `key` (typing into
 *  the same cell) merge into one undo step. */
export function commit<T>(h: History<T>, next: T, label: Label, key: string | null = null): History<T> {
  if (next === h.present) return h;
  if (key !== null && key === h.lastKey && h.past.length > 0) {
    return { ...h, present: next, future: [], futureLabels: [] };
  }
  const past = [...h.past, h.present];
  const labels = [...h.labels, label];
  while (past.length > HISTORY_LIMIT) {
    past.shift();
    labels.shift();
  }
  return { past, present: next, future: [], labels, futureLabels: [], lastKey: key };
}

/** Replaces the present without an undo step (autosave restore, a stale flag). */
export function replace<T>(h: History<T>, next: T): History<T> {
  return { ...h, present: next, lastKey: null };
}

/** Ends the current coalescing run without a new step: after a save, the next typing into the same
 *  cell is its own undo step, so the saved state stays reachable by undo. */
export function seal<T>(h: History<T>): History<T> {
  return h.lastKey === null ? h : { ...h, lastKey: null };
}

/** Applies `f` to every snapshot, past and future too: for a change that is not an undo step of
 *  its own (a Settings edit), so no undo or redo brings back the value it replaced. */
export function mapAll<T>(h: History<T>, f: (v: T) => T): History<T> {
  const present = f(h.present);
  const past = h.past.map(f);
  const future = h.future.map(f);
  const same = present === h.present && past.every((v, i) => v === h.past[i]) && future.every((v, i) => v === h.future[i]);
  return same ? h : { ...h, past, present, future, lastKey: null };
}

export function canUndo<T>(h: History<T>): boolean {
  return h.past.length > 0;
}

export function canRedo<T>(h: History<T>): boolean {
  return h.future.length > 0;
}

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  const past = h.past.slice(0, -1);
  const labels = h.labels.slice(0, -1);
  return {
    past,
    labels,
    present: h.past[h.past.length - 1],
    future: [h.present, ...h.future],
    futureLabels: [h.labels[h.labels.length - 1], ...h.futureLabels],
    lastKey: null,
  };
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return {
    past: [...h.past, h.present],
    labels: [...h.labels, h.futureLabels[0]],
    present: h.future[0],
    future: h.future.slice(1),
    futureLabels: h.futureLabels.slice(1),
    lastKey: null,
  };
}

const said = (l: Label): string => (typeof l === 'function' ? l() : l);

export function undoLabel<T>(h: History<T>): string | null {
  return h.labels.length ? said(h.labels[h.labels.length - 1]) : null;
}

export function redoLabel<T>(h: History<T>): string | null {
  return h.futureLabels.length ? said(h.futureLabels[0]) : null;
}
