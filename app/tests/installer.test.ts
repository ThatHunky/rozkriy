// The installer's source against its texts (src-tauri/windows).
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('../src-tauri/windows/', import.meta.url);
const wxs = readFileSync(new URL('main.wxs', dir), 'utf8');
const locales = readdirSync(new URL('locales/', dir)).map((f) => readFileSync(new URL(`locales/${f}`, dir), 'utf8'));

describe('the files the installer deletes', () => {
  const deleted = [...wxs.matchAll(/<RemoveFile\b[^>]*\bName="([^"]*)"/g)].map((m) => m[1]);

  it('are named whole: a wildcard would take the shortcuts of the person whose folder it is', () => {
    expect(deleted.length).toBeGreaterThan(0);
    for (const name of deleted) expect(name).not.toMatch(/[*?]/);
  });

  it("include the uninstall shortcut of every language, so a change of language leaves none behind", () => {
    expect(locales).toHaveLength(35);
    for (const l of locales) expect(deleted).toContain(`${/<String Id="Uninstall">([^<]*)</.exec(l)![1]}.lnk`);
  });
});
