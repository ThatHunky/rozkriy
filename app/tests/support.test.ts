import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTHOR, JAR_CARD, SUPPORT_PAGES, supportNoticeDue } from '../src/lib/support.svelte';

const file = (at: string) => readFileSync(new URL(at, import.meta.url), 'utf8');

describe('the donation notice', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is shown on the first start only', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    expect(supportNoticeDue()).toBe(true);
    expect(supportNoticeDue()).toBe(false);
  });

  it('is not shown where it cannot be remembered: it would come on every start', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    expect(supportNoticeDue()).toBe(false);
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
    });
    expect(supportNoticeDue()).toBe(false);
  });

  it('shows the addresses the shell opens', () => {
    const shell = file('../src-tauri/src/lib.rs');
    for (const url of Object.values(SUPPORT_PAGES)) expect(shell).toContain(`=> "${url}",`);
  });

  it('has a whole card number: its check digit fits', () => {
    const digits = [...JAR_CARD.replaceAll(' ', '')].map(Number);
    expect(digits).toHaveLength(16);
    const sum = digits.reverse().reduce((s, d, i) => s + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0);
    expect(sum % 10).toBe(0);
  });
});

it('the licence: a summary in two languages, and the GNU GPL as the repository has it', () => {
  const uk = file('../src/assets/licence.uk.txt');
  const en = file('../src/assets/licence.en.txt');
  const texts = JSON.parse(file('../src/i18n/en.json')).texts as Record<string, string>;
  expect(uk.split('\n\n')).toHaveLength(en.split('\n\n').length);
  expect(uk).toContain(`© 2026 ${AUTHOR.uk}`);
  expect(en).toContain(`© 2026 ${AUTHOR.other}`);
  for (const t of [uk, en]) expect(t).toContain(`${SUPPORT_PAGES.code}\n`);
  expect(uk).toContain('«Налаштування → Ліцензії відкритих компонентів»');
  expect(en).toContain(`“${texts['Налаштування']} → ${texts['Ліцензії відкритих компонентів']}”`);
  const lines = (t: string) => t.replace(/\r\n/g, '\n');
  expect(lines(file('../src/assets/gpl-3.0.txt'))).toBe(lines(file('../../LICENSE')));
});

it('the open-source notices name every npm package in the built page', () => {
  const lock = JSON.parse(file('../package-lock.json')).packages as Record<string, { version: string; dev?: boolean }>;
  const notices = file('../src/assets/notices.txt');
  const missing = Object.entries(lock)
    .filter(([at, p]) => at && (!p.dev || at === 'node_modules/svelte'))
    .map(([at, p]) => `${at.replace(/^.*node_modules\//, '')} ${p.version}`)
    .filter((p) => !notices.includes(`\n${p} | `));
  expect(missing).toEqual([]);
});
