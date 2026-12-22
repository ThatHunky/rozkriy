// Keys of the layout screen's sheet cards (LayoutScreen). A card keeps its own state (the parts and
// cuts sections open or closed, drawn yet or not), and Svelte hands that state to whichever card
// gets its key. A move inserts sheets mid-list (a copy split off goes right after its «×N» pattern,
// a new sheet after the last sheet of its material), so a pattern's index is not its identity: keyed
// by index, every card after the insert took the state of the sheet before it and was drawn again.
// A move keeps every pattern it does not touch as the same object (moves.ts), so the object is.

/** A key per pattern object, made on first sight and kept for as long as the object lives. */
export function patternIds(): (p: object) => string {
  const ids = new WeakMap<object, string>();
  let next = 0;
  return (p) => {
    let id = ids.get(p);
    if (id === undefined) {
      id = `p${next++}`;
      ids.set(p, id);
    }
    return id;
  };
}

/** The key of each pattern in a list, unique within it: the same object twice in one list (no move
 *  makes that, but a repeated key would stop the screen) gets its place added the second time. */
export function patternKeys(patterns: readonly object[], idOf: (p: object) => string): string[] {
  const seen = new Set<string>();
  return patterns.map((p, i) => {
    let key = idOf(p);
    if (seen.has(key)) key = `${key}@${i}`;
    seen.add(key);
    return key;
  });
}
