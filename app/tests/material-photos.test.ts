import { describe, expect, it } from 'vitest';
import { SITE_MATERIALS } from '../src/lib/site-catalogue';
import { materialPhoto } from '../src/lib/material-photos';

describe('material photos', () => {
  it('gives every site material the photo of its look', () => {
    const missing = SITE_MATERIALS.filter((m) => !materialPhoto(m.id)).map((m) => m.name);
    expect(missing).toEqual([]);
  });

  it('shares one photo between materials of one look and keeps woods apart', () => {
    const byLook = new Map<string, Set<string>>();
    for (const m of SITE_MATERIALS) {
      const set = byLook.get(m.look) ?? new Set<string>();
      set.add(materialPhoto(m.id)!);
      byLook.set(m.look, set);
    }
    for (const photos of byLook.values()) expect(photos.size).toBe(1);
    const all = [...byLook.values()].map((s) => [...s][0]);
    expect(new Set(all).size).toBe(byLook.size);
  });

  it('has none for a hand-added material', () => {
    expect(materialPhoto('m-own-1')).toBeUndefined();
  });
});
