// The photo of a site material: one per look (kind and wood), built by scripts/site-images.py.
// A material the person added by hand has none.

import { SITE_LOOKS } from './site-catalogue';

const files = import.meta.glob('../assets/materials/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

/** The photo's address, or undefined for a material without one. The id is kept when a site
 *  material is edited in Settings, so an edited one keeps its photo. */
export function materialPhoto(id: string): string | undefined {
  const look = SITE_LOOKS.get(id);
  return look ? files[`../assets/materials/${look}.webp`] : undefined;
}
