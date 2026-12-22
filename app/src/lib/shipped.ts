// The shipped materials and bands (the starting list and the site's catalogue) by their names in any
// language. A job saved in one language and a table copied from one name them in that language; in
// another they are still the same materials, told by their ids.

import { LANGUAGES, type Lang } from '../i18n/languages';
import { nameKey } from './format';
import { named } from './i18n.svelte';
import { seedSettings } from './model';
import { SITE_BANDS, SITE_MATERIALS } from './site-catalogue';

interface Item {
  id: string;
  name: string;
}

let ukrainian: Map<string, string> | null = null;
let byName: Map<string, Set<string>> | null = null;

/** The Ukrainian names, by id: the ones the translations are found by. */
function ukrainianNames(): Map<string, string> {
  if (!ukrainian) {
    const seed = seedSettings('uk');
    ukrainian = new Map([...SITE_MATERIALS, ...SITE_BANDS, ...seed.materials, ...seed.bands].map((x) => [x.id, x.name]));
  }
  return ukrainian;
}

/** The name a shipped material or band has in a language; null for one that is not shipped. */
export function shippedName(id: string, lang?: Lang): string | null {
  const uk = ukrainianNames().get(id);
  return uk === undefined ? null : named(uk, lang);
}

/** Whether a pasted name is this material's or band's: its own, or, for a shipped one, the name it
 *  ships under in any language. */
export function sameItem(x: Item, name: string): boolean {
  const key = nameKey(name);
  if (nameKey(x.name) === key) return true;
  if (!byName) {
    byName = new Map();
    for (const [id, uk] of ukrainianNames()) {
      for (const l of LANGUAGES) {
        const k = nameKey(named(uk, l.code));
        byName.set(k, (byName.get(k) ?? new Set()).add(id));
      }
    }
  }
  return byName.get(key)?.has(x.id) ?? false;
}

/** The one of `items` a pasted name means: by its own name, else by a shipped name in any language
 *  when only one of them has it. */
export function findItem<T extends Item>(items: readonly T[], name: string): T | undefined {
  const own = items.find((x) => nameKey(x.name) === nameKey(name));
  if (own) return own;
  const shipped = items.filter((x) => sameItem(x, name));
  return shipped.length === 1 ? shipped[0] : undefined;
}

/** A shipped material or band under its shipped name in another language takes the chosen one's; a
 *  name the person gave stays, here or in `catalogue` (Settings), and so does the object. */
export function inChosenLanguage<T extends Item>(x: T, catalogue: readonly Item[] = []): T {
  const now = shippedName(x.id);
  if (now === null || x.name === now || catalogue.some((c) => c.id === x.id && c.name === x.name)) return x;
  return LANGUAGES.some((l) => shippedName(x.id, l.code) === x.name) ? { ...x, name: now } : x;
}
