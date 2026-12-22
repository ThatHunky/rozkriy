import { describe, expect, it } from 'vitest';
import { HISTORY_LIMIT, canRedo, canUndo, commit, createHistory, redo, redoLabel, replace, seal, undo, undoLabel } from '../src/lib/history';

describe('undo and redo', () => {
  it('undoes and redoes in order', () => {
    let h = createHistory(0);
    h = commit(h, 1, 'one');
    h = commit(h, 2, 'two');
    expect(h.present).toBe(2);
    expect(undoLabel(h)).toBe('two');
    h = undo(h);
    expect(h.present).toBe(1);
    expect(redoLabel(h)).toBe('two');
    h = undo(h);
    expect(h.present).toBe(0);
    expect(canUndo(h)).toBe(false);
    h = redo(h);
    h = redo(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(false);
  });

  it('a new edit drops the redo branch', () => {
    let h = createHistory('a');
    h = commit(h, 'b', 'b');
    h = undo(h);
    h = commit(h, 'c', 'c');
    expect(canRedo(h)).toBe(false);
    expect(undo(h).present).toBe('a');
  });

  it('typing into one cell is one step', () => {
    let h = createHistory('');
    h = commit(h, '6', 'cell', 'r1:len');
    h = commit(h, '60', 'cell', 'r1:len');
    h = commit(h, '600', 'cell', 'r1:len');
    h = commit(h, '600|4', 'cell', 'r1:wid');
    expect(h.past).toEqual(['', '600']);
    expect(undo(h).present).toBe('600');
    expect(undo(undo(h)).present).toBe('');
  });

  it('after an undo the same key starts a new step', () => {
    let h = createHistory('');
    h = commit(h, 'a', 'x', 'k');
    h = undo(h);
    h = commit(h, 'b', 'x', 'k');
    expect(h.past).toEqual(['']);
  });

  it('an unchanged value is not a step', () => {
    const h = createHistory({ a: 1 });
    expect(commit(h, h.present, 'same')).toBe(h);
  });

  it('keeps a bounded number of steps', () => {
    let h = createHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 20; i++) h = commit(h, i, `s${i}`);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.labels).toHaveLength(HISTORY_LIMIT);
  });

  it('seal ends a typing run: the next edit with the same key is its own step (W7)', () => {
    let h = createHistory('');
    h = commit(h, 'a', 'cell', 'k');
    h = seal(h);
    h = commit(h, 'ab', 'cell', 'k');
    h = commit(h, 'abc', 'cell', 'k');
    expect(undo(h).present).toBe('a');
    expect(seal(createHistory(1))).toEqual(createHistory(1));
  });

  it('replace changes the present without a step', () => {
    let h = createHistory(1);
    h = replace(h, 5);
    expect(h.present).toBe(5);
    expect(canUndo(h)).toBe(false);
  });
});
