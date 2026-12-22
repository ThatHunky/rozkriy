import { describe, expect, it } from 'vitest';
import { keys } from '../src/lib/platform';

describe('key names', () => {
  it('says Cmd on a Mac and leaves other systems alone', () => {
    expect(keys('Зберегти (Ctrl+S), як (Ctrl+Shift+S); Shift, Ctrl — кілька', true)).toBe('Зберегти (⌘S), як (⇧⌘S); Shift, ⌘ — кілька');
    expect(keys('Зберегти (Ctrl+S)', false)).toBe('Зберегти (Ctrl+S)');
  });
});
