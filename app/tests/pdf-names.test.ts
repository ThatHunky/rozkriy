// Names on the printed map in every language: a material keeps its thickness and size when it is cut
// to its column, two bands never look the same, and what the font lacks is not lost.
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont } from 'pdf-lib';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// As in the app, where the web view draws the letters the font lacks.
// The widths are about those of the system's fonts: a mark over a letter takes no room, a
// Chinese or Japanese sign a whole em.
vi.mock('../src/lib/pdf-canvas', () => ({
  canPaint: () => true,
  paintedWidth: (t: string) => [...t].reduce((w, ch) => w + (/\p{M}/u.test(ch) ? 0 : ch >= '\u2e80' ? 1 : 0.55), 0),
  paint: () => null,
}));

const { LANGUAGES } = await import('../src/i18n/languages');
const { keepSizes, named, setLang, tr } = await import('../src/lib/i18n.svelte');
const { CELL_PAD, EDGE_MIN_PT, FontCache, edgeLines, fitName, partCols } = await import('../src/lib/pdf');
const { sheetLabel } = await import('../src/lib/report');
const { SITE_BANDS, SITE_MATERIALS } = await import('../src/lib/site-catalogue');

const langs = LANGUAGES.map((l) => l.code);
let font: PDFFont;
let cache: InstanceType<typeof FontCache>;
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  font = await doc.embedFont(new Uint8Array(readFileSync(new URL('../src/assets/fonts/NotoSans-Regular.ttf', import.meta.url))));
  cache = new FontCache(font);
});
afterAll(() => setLang('uk'));
const plain = (s: string) => s.replace(/[\u2066-\u2069]/g, '');
const mm = (t: string, pt: number) => (cache.width(t, pt) * 25.4) / 72;

describe.each(langs)('in %s', (lang) => {
  beforeAll(() => setLang(lang));

  it('a material cut to its column keeps its thickness and its size, in order', () => {
    const wrong: string[] = [];
    // Some languages write a size with spaces, or put a word after it.
    const tight = (s: string) => plain(s).replace(/\s/g, '');
    for (const m of SITE_MATERIALS) {
      const end = /(\d+(?:,\d+)?) мм(?: (\d+[×x]\d+))?$/.exec(m.name);
      if (!end) continue;
      const size = end[2] ?? '';
      const full = named(m.name);
      // The columns hold a short name whole («ФК 4 мм 2500×1250»).
      if (full.length < 24) continue;
      // Room for a third of the name's beginning and the whole end.
      const cut = fitName(keepSizes(full), 40, (t) => plain(t).length * (full.length > 44 ? 1 : 44 / full.length));
      const thickness = end[1].replace(',', full.includes(end[1]) ? ',' : '.');
      if (!cut.includes('…') || !plain(cut).includes(thickness) || !tight(cut).includes(tight(size))) wrong.push(`${full} -> ${cut}`);
      if (lang === 'ar' && size && !/\u2066\d+ ?× ?\d+\u2069/.test(cut)) wrong.push(`no marks: ${cut}`);
    }
    expect(wrong).toEqual([]);
  });

  it('two bands of the catalogue are never printed alike', () => {
    const edge = partCols().find((c) => c.head === tr`Кромка`)!;
    const seen = new Map<string, string>();
    const alike: string[] = [];
    for (const b of SITE_BANDS) {
      const shown = edgeLines(`${tr`Д`}${tr`Д`}${tr`К`}${tr`К`}`, named(b.name), edge.w - 2 * CELL_PAD, mm).lines.join(' / ');
      if (seen.has(shown)) alike.push(`${seen.get(shown)} = ${b.name}: ${shown}`);
      seen.set(shown, b.name);
    }
    expect(alike).toEqual([]);
  });

  it('the numbers of the sheets fit the summary', () => {
    const label = sheetLabel({ from: 188, to: 199 } as never);
    expect({ label, fits: mm(label, EDGE_MIN_PT) <= 23 - 2 * CELL_PAD }).toEqual({ label, fits: true });
  });
});

it('signs of other scripts are drawn, not «?»; an odd space is a space', () => {
  expect(cache.clean('長＝長辺')).toBe('長＝長辺');
  expect(cache.clean('㈱山田　太郎 18㎜')).toBe('㈱山田 太郎 18㎜');
  expect(cache.clean('Шафа 😀')).toBe('Шафа ?');
});

describe('a value inside an Arabic text', () => {
  beforeAll(() => setLang('ar'));

  it('keeps its own direction', () => {
    expect(tr`замовлення ${'1024-7'}`).toContain('\u20681024-7\u2069');
    // Numbers and Arabic words need no marks.
    expect(tr`Сторінка ${1} з ${12}`).not.toMatch(/[\u2066-\u2069]/);
    expect(tr`Кромка: ${named('Шпон')}`).not.toMatch(/[\u2066-\u2069]/);
  });

  it('names the side of each trim beside its number', () => {
    const line = tr`${'X'} · лист ${'1'} мм · обрізка ${'11'}/${'12'}/${'13'}/${'14'} мм (л/в/п/н) · пропил ${'4'} мм · деталей ${5}`;
    for (const [side, v] of [[tr`Л`, 11], [tr`В`, 12], [tr`П`, 13], [tr`Н`, 14]]) expect(line).toContain(`${side} ${v}`);
  });
});
