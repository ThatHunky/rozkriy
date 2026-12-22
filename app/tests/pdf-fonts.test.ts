import fontkit from '@pdf-lib/fontkit';
import { readFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildJob, partNumbers } from '../src/lib/job';
import { seedSettings } from '../src/lib/model';
import { CELL_PAD, EDGE_MIN_PT, partCols, SMALL_PT, summaryCols, TABLE_PT, edgeLines, fitText } from '../src/lib/pdf';
import { buildPdf } from '../src/lib/pdf';
import { parseProject } from '../src/lib/project';
import { sidesShort, sidesText } from '../src/lib/report';
import { testEngine } from './engine';

const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`../src/assets/fonts/${name}`, import.meta.url)));
const FONTS = ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf'];
const PT = 72 / 25.4;

/** Every letter of Ukrainian and Russian, and the signs the app and its users type. Noto Sans has
 *  no arrows (↻ ⟷ → …) nor ≥ ≤: the printout draws its arrows as paths. */
const TEXT =
  'АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ абвгґдеєжзиіїйклмнопрстуфхцчшщьюя ЁЪЫЭ ёъыэ Ўў ' +
  'The quick brown fox 0123456789 ÀÉÖÜßàéöüçñ ĄĆĘŁŃŚŹŻąćęłńśźż ČŠŽčšž ŐŰőű ' +
  'Пʼять мʼясо ' +
  'ΑΒΓΔΩ αβγδμπω Ạạ Ếế Ữữ ẞ ' +
  '× · « » „ “ ” ‘ ’ … – — № ° ± ² ³ ½ € ₴ $ £ ™ © ® § ¶ • ′ ″ ¬ µ ÷ ø Ø' +
  '  ';

describe('the PDF fonts shipped with the app', () => {
  for (const name of FONTS) {
    it(`${name} has a glyph for every character a printout can need`, () => {
      const font = fontkit.create(bytes(name));
      const missing = [...TEXT].filter((c) => font.glyphForCodePoint(c.codePointAt(0)!).id === 0);
      expect(missing).toEqual([]);
    });

    it(`${name} is the build-time subset: small, no layout tables`, () => {
      const font = fontkit.create(bytes(name)) as unknown as { directory: { tables: Record<string, unknown> }; familyName: string };
      expect(bytes(name).length).toBeLessThan(150_000);
      for (const t of ['GSUB', 'GPOS', 'GDEF']) expect(font.directory.tables[t]).toBeUndefined();
      expect(font.familyName).toBe('Noto Sans');
    });
  }
});

describe('the «Кромка» column of the printout', () => {
  const font = fontkit.create(bytes('NotoSans-Regular.ttf'));
  const width = (t: string) => (font.layout(t).glyphs.reduce((a, g) => a + g.advanceWidth, 0) / font.unitsPerEm) * 7.5 / PT;
  const sides = { l1: true, l2: true, w1: true, w2: true };

  it('counts the banded sides: «Д» long, «К» short, by the row\'s own sizes', () => {
    const row = (s: Partial<typeof sides>, length = 600, width = 300) =>
      ({ length, width, sides: { l1: false, l2: false, w1: false, w2: false, ...s } }) as Parameters<typeof sidesShort>[0];
    expect(sidesShort(row(sides))).toBe('2Д 2К');
    expect(sidesShort(row({ l1: true, w2: true }))).toBe('Д К');
    expect(sidesShort(row({ l2: true }))).toBe('Д');
    expect(sidesShort(row({ w1: true, w2: true }))).toBe('2К');
    // 300 × 600: the width's sides are the long ones (SPEC 6.4), as a paste reads them back.
    expect(sidesText(row({ w1: true, w2: true }, 300, 600))).toBe('Д Д');
    expect(sidesText(row({ l1: true, l2: true }, 300, 600))).toBe('К К');
    expect(sidesText(row(sides, 300, 600))).toBe('Д Д К К');
    expect(sidesShort(row({ w1: true }, 300, 600))).toBe('Д');
  });

  const at = (t: string, pt: number) => (width(t) * pt) / 7.5;

  it('prints a usual cell whole on one line at the table\'s size', () => {
    // The column holds the whole of a usual cell (24 mm inside the padding).
    expect(edgeLines('2Д 2К', 'ПВХ 0,4 мм', 24, at)).toEqual({ lines: ['2Д 2К ПВХ 0,4 мм'], pt: TABLE_PT });
  });

  it('prints a slightly long name whole, a little smaller', () => {
    const c = edgeLines('2Д 2К', 'Шпон дуб 1 мм', 24, at);
    expect(c.lines).toEqual(['2Д 2К Шпон дуб 1 мм']);
    expect(c.pt).toBeLessThan(TABLE_PT);
    expect(c.pt).toBeGreaterThanOrEqual(EDGE_MIN_PT);
    expect(at(c.lines[0], c.pt)).toBeLessThanOrEqual(24);
  });

  it('prints the site\'s longest band names whole on two lines, the sides first', () => {
    for (const band of ['Шпон сосна американська 0,5 мм', 'Шпон ясен кольоровий 0,28 мм']) {
      const c = edgeLines('2Д 2К', band, 24, at);
      expect(c.pt).toBe(SMALL_PT);
      expect(c.lines).toHaveLength(2);
      expect(c.lines[0].startsWith('2Д 2К ')).toBe(true);
      expect(c.lines.join(' ')).toBe(`2Д 2К ${band}`);
      for (const l of c.lines) expect(at(l, SMALL_PT)).toBeLessThanOrEqual(24);
    }
  });

  it('keeps every side and cuts only a name too long for two lines', () => {
    const c = edgeLines('2Д 2К', 'ПВХ 0,4 мм глянцевий дуб сонома під горіх темний з текстурою', 24, at);
    expect(c.lines[0].startsWith('2Д 2К ПВХ')).toBe(true);
    expect(c.lines[1].endsWith('…')).toBe(true);
    for (const l of c.lines) expect(at(l, SMALL_PT)).toBeLessThanOrEqual(24);
  });

  it('fits every heading of the summary\'s materials, at 8 pt, on the page\'s width', () => {
    for (const c of summaryCols()) expect(at(c.head, 8)).toBeLessThanOrEqual(c.w - 2 * CELL_PAD - 0.5);
    expect(summaryCols().reduce((a, c) => a + c.w, 0)).toBeCloseTo(210 - 20, 6);
  });

  it('has room for three-digit numbers and a whole usual edge cell', () => {
    const inside = (head: string) => partCols().find((c) => c.head === head)!.w - 2 * CELL_PAD;
    for (const head of ['№', 'Шт', 'Пов.']) expect(width('999') * (TABLE_PT / 7.5)).toBeLessThanOrEqual(inside(head));
    expect(width('2 440,5 × 1 220,5')).toBeLessThanOrEqual(inside('Розмір, мм'));
    expect(width('2Д 2К ПВХ 0,4 мм')).toBeLessThanOrEqual(inside('Кромка'));
    expect(partCols().reduce((a, c) => a + c.w, 0)).toBeCloseTo((210 - 20 - 4) / 2, 6);
  });

  it('cuts a text to the longest start that fits', () => {
    const s = 'Замовлення 1234 · ТОВ «Ґрант» · примітка';
    for (const maxW of [3, 8, 15, 22, 40, 200]) {
      // The old character-by-character loop, as the reference.
      let t = s;
      if (width(s) > maxW) {
        while (t.length > 1 && width(`${t.trimEnd()}…`) > maxW) t = t.slice(0, -1);
        t = `${t.trimEnd()}…`;
      }
      expect(fitText(s, maxW, width)).toBe(t);
    }
  });
});

describe('the printout of the real 9 mm job', () => {
  it('uses one font name per font on a page and stays small', async () => {
    const project = parseProject(readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8'));
    const job = buildJob(project, 'Normal');
    const solution = await testEngine().solve(job);
    const result = { job, effort: 'Normal' as const, computedAt: '2026-12-18T10:00:00.000Z', solution, unplaced: solution.unplaced, stale: false, numbers: partNumbers(project) };
    const out = await buildPdf({ project: { ...project, result }, result, settings: seedSettings(), perPage: 1 }, { regular: bytes(FONTS[0]), bold: bytes(FONTS[1]) });
    // Two subset fonts (about 250 KB) and the drawings; it was 786 KB with the whole fonts.
    expect(out.length).toBeLessThan(400_000);
    const doc = await PDFDocument.load(out);
    for (const page of doc.getPages()) {
      const fonts = page.node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
      expect(fonts?.keys().length).toBeLessThanOrEqual(2);
    }
  }, 60_000);
});

describe('text the font cannot print', () => {
  /** Every glyph run (`<hex> Tj`) drawn on the pages, as hex strings of two-byte glyph ids. */
  function runs(doc: PDFDocument): string[] {
    const out: string[] = [];
    for (const page of doc.getPages()) {
      const contents = page.node.Contents();
      const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
      for (const st of streams) {
        if (!(st instanceof PDFRawStream)) continue;
        const text = new TextDecoder('latin1').decode(decodePDFRawStream(st).decode());
        for (const m of text.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) out.push(m[1].toUpperCase());
      }
    }
    return out;
  }

  it('prints a tab, a line break, a BOM and Greek in a part note, and «?» for an emoji', async () => {
    const base = parseProject(readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8'));
    const note = '\tA\nB\u2028C\uFEFF\u200BΩ😀';
    const project = { ...base, parts: base.parts.map((p, i) => (i === 0 ? { ...p, order: '', client: '', note } : p)) };
    const job = buildJob(project, 'Normal');
    const solution = await testEngine().solve(job);
    const result = { job, effort: 'Normal' as const, computedAt: '2026-12-18T10:00:00.000Z', solution, unplaced: solution.unplaced, stale: false, numbers: partNumbers(project) };
    const out = await buildPdf({ project: { ...project, result }, result, settings: seedSettings(), perPage: 1 }, { regular: bytes(FONTS[0]), bold: bytes(FONTS[1]) });
    const all = runs(await PDFDocument.load(out));
    expect(all.length).toBeGreaterThan(100);
    // No glyph 0 (.notdef, a box) anywhere on the printout.
    for (const r of all) expect(r.match(/.{4}/g)?.includes('0000') ?? false, r).toBe(false);
    // The note as printed: breaks as spaces, the invisible characters gone, the emoji as «?».
    const font = fontkit.create(bytes(FONTS[0]));
    const hexOf = (t: string) => [...t].map((c) => font.glyphForCodePoint(c.codePointAt(0)!).id.toString(16).toUpperCase().padStart(4, '0')).join('');
    expect(all).toContain(hexOf(' A B CΩ?'));
  }, 60_000);
});
