// The app's languages (SPEC 6.5): every file whole and safe to show, and the numbers, sizes and copied
// tables of each read back as they were written.
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont } from 'pdf-lib';
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, without types
import { collect, languageFiles, shippedNames } from '../scripts/i18n.mjs';
import { LANGUAGES, type Lang, systemLang } from '../src/i18n/languages';
import { copyHeaders, parseSettingNumber, rowsToTsv, sideOfKey } from '../src/lib/cells';
import { cutCells, mm, number, size, typedNumber } from '../src/lib/format';
import type { ECut } from '../src/lib/engine-types';
import { i18n, keepSizes, localeTag, named, setLang, texts, tr } from '../src/lib/i18n.svelte';
import { type PartRow, newPartRow, newProject, seedSettings } from '../src/lib/model';
import { CELL_PAD, EDGE_MIN_PT, cutCols, headLines, partCols, summaryCols } from '../src/lib/pdf';
import { FIELD_LABELS, headerField, parseNumber, parsePaste } from '../src/lib/paste';
import { addMaterial } from '../src/lib/reducers';

interface Dict {
  texts: Record<string, string>;
  plurals: Record<string, Record<string, string>>;
}
const source = collect() as { texts: Map<string, string[]>; plurals: string[]; names: string[] };
const files = new Map((languageFiles() as { lang: Lang; dict: Dict }[]).map((f) => [f.lang, f.dict]));
const allNames = shippedNames() as Record<string, Record<string, string>>;
const others = LANGUAGES.map((l) => l.code).filter((l) => l !== 'uk');

const holes = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort().join(' ');
/** The letters a side of a part is marked with, long and short, and those of a sheet's trims. */
const SIDES = ['Д', 'К'];
const TRIMS = ['Л', 'В', 'П', 'Н'];

afterAll(() => setLang('uk'));

describe('the language files', () => {
  it('there is one for every language of the list, and none besides', () => {
    expect([...files.keys()].sort()).toEqual([...others].sort());
    // By the owner's decision.
    expect(LANGUAGES.map((l) => l.code as string)).not.toContain('ru');
  });

  describe.each(others)('%s', (lang) => {
    const dict = files.get(lang)!;
    const names = Object.fromEntries(Object.entries(allNames).map(([k, v]) => [k, v[lang] ?? '']));

    it('translates every text of the app, and holds nothing else', () => {
      expect(Object.keys(dict.texts).sort()).toEqual([...source.texts.keys()].sort());
      expect(Object.keys(names).sort()).toEqual([...source.names].sort());
      expect(Object.keys(dict.plurals).sort()).toEqual([...source.plurals].sort());
      for (const v of [...Object.values(dict.texts), ...Object.values(names)]) expect(v.trim()).not.toBe('');
    });

    it('keeps the values of every text', () => {
      const wrong = [...Object.entries(dict.texts), ...Object.entries(names)].filter(([k, v]) => holes(k) !== holes(v));
      expect(wrong).toEqual([]);
    });

    it('has a form of every counted noun for every count', () => {
      const wants = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
      for (const [noun, forms] of Object.entries(dict.plurals)) {
        expect({ noun, forms: Object.keys(forms).sort() }).toEqual({ noun, forms: [...wants].sort() });
      }
    });

    it('leaves no Ukrainian or Russian in it', () => {
      const own = lang === 'bg' ? /[іїєґыэё]/i : /[а-яіїєґыэё]/i;
      const left = [...Object.values(dict.texts), ...Object.values(names), ...Object.values(dict.plurals).flatMap((f) => Object.values(f))].filter((v) => own.test(v));
      expect(left).toEqual([]);
    });

    it('names the sheets of the Excel file as Excel allows, all different', () => {
      const sheets = ['Деталі', 'Листи', 'Розміщення', 'Підсумок', 'Кромка', 'Не розміщено'].map((k) => dict.texts[k].toLowerCase());
      for (const n of sheets) expect(n).toMatch(/^[^[\]:*?/\\']{1,31}$/);
      expect(new Set(sheets).size).toBe(sheets.length);
    });

    it('marks the sides by one letter each and the trims by three at most, all different', () => {
      for (const [set, most] of [[SIDES, 1], [TRIMS, 3]] as const) {
        const letters = set.map((k) => dict.texts[k]);
        for (const l of letters) expect([...l].length).toBeLessThanOrEqual(most);
        expect(new Set(letters).size).toBe(set.length);
      }
    });

    it('calls the four trims by the same letters in every text', () => {
      const letters = TRIMS.map((k) => dict.texts[k]);
      const naming = Object.keys(dict.texts).filter((k) => /\(Л\)|\(Л В П Н\)|\(л\/в\/п\/н\)/.test(k));
      expect(naming).toHaveLength(3);
      for (const k of naming) for (const l of letters) expect(dict.texts[k].toLowerCase()).toContain(l.toLowerCase());
    });
  });
});

describe.each(LANGUAGES.map((l) => l.code))('in %s', (lang) => {
  beforeAll(() => setLang(lang));

  it('a number is read as it is shown and as it is typed', () => {
    for (const v of [4, 600.5, 1250, 2800, 12345.5]) {
      expect(parseNumber(number(v, 1))).toBe(v);
      expect(parseNumber(typedNumber(v))).toBe(v);
    }
    // Three decimals look like thousands: an eighth of an inch, a usual saw blade.
    for (const v of [3.175, 0.125]) expect(parseSettingNumber(typedNumber(v))).toBe(v);
    // Never a comma or a dot between thousands: on a map it could be read as a decimal mark.
    expect(number(2800)).toBe('2\u00a0800');
    expect(mm(28005)).toMatch(/^2\u00a0800[.,]5$/);
  });

  it('a number from Excel: thousands as the language groups them, a decimal part never taken for them', () => {
    expect(parseNumber('0,125')).toBe(0.125);
    expect(parseNumber('0.125')).toBe(0.125);
    expect(parseNumber('600,5')).toBe(600.5);
    expect(parseNumber('600.5')).toBe(600.5);
    const excel = new Intl.NumberFormat(localeTag(lang), { useGrouping: true, minimumFractionDigits: 1 }).format(12345.5);
    expect({ excel, read: parseNumber(excel) }).toEqual({ excel, read: 12345.5 });
  });

  it('a size keeps its order: length first', () => {
    const plain = size(25000, 12500).replace(/[\u2066\u2069]/g, '');
    expect(plain).toBe('2\u00a0500 × 1\u00a0250');
    expect(size(25000, 12500).startsWith('\u2066')).toBe(i18n.rtl);
    expect(keepSizes(size(25000, 12500))).toBe(size(25000, 12500));
  });

  it('copied rows paste back the same', () => {
    const settings = seedSettings();
    const project = addMaterial(newProject(settings), settings.materials[2]);
    const rows: PartRow[] = [
      { ...newPartRow('ply9', 'along'), length: 600.5, width: 400, qty: 2, band: 'pvc2', sides: { l1: true, l2: true, w1: true, w2: false }, order: '42', client: 'Ivan', note: 'x' },
      { ...newPartRow('ply9', 'any'), length: 300, width: 1200, qty: 1, band: 'pvc2', sides: { l1: true, l2: false, w1: false, w2: false } },
      { ...newPartRow('ply9', 'group'), length: 700, width: 200, qty: 15 },
    ];
    const back = parsePaste(rowsToTsv(rows, project.materials, settings.bands), settings.bands);
    expect(back.kind).toBe('rows');
    if (back.kind !== 'rows') return;
    expect(back.problems).toEqual([]);
    back.rows.forEach((p, i) => {
      expect(p).toMatchObject({ length: rows[i].length, width: rows[i].width, qty: rows[i].qty, grain: rows[i].grain });
      if (rows[i].band) expect(p.sides).toEqual(rows[i].sides);
    });
  });

  it('knows its own column names, and the Ukrainian and English ones', () => {
    for (const [field, label] of Object.entries(FIELD_LABELS)) {
      if (copyHeaders().includes(label)) expect({ label, field: headerField(label) }).toEqual({ label, field });
    }
    for (const [head, field] of [['Довжина', 'length'], ['Ширина, мм', 'width'], ['Length', 'length'], ['Width (mm)', 'width'], ['Кількість', 'qty'], ['Qty', 'qty']]) {
      expect({ head, field: headerField(head) }).toEqual({ head, field });
    }
  });
});

describe('the printed cut sequence', () => {
  // The languages the embedded font has the letters of; the others are drawn by the web view.
  const printed = LANGUAGES.map((l) => l.code).filter((l) => !['ar', 'hi', 'th', 'ko', 'ja', 'zh-Hans', 'zh-Hant'].includes(l));
  let font: PDFFont;
  beforeAll(async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(new Uint8Array(readFileSync(new URL('../src/assets/fonts/NotoSans-Regular.ttf', import.meta.url))));
  });
  const width = (t: string, pt: number) => (font.widthOfTextAtSize(t, pt) * 25.4) / 72;
  const cut = (o: object): ECut => ({ stage: 1, kind: { Saw: { node: 0 } }, line: 'Vertical', piece: { x: 0, y: 0, w: 28000, h: 20700 }, offset: 20705, length: 28005, ...o }) as unknown as ECut;

  it.each(printed)('in %s: nothing the sawyer sets the saw by is cut short', async (lang) => {
    await setLang(lang);
    const cols = cutCols();
    const room = (i: number) => cols[i].w - 2 * CELL_PAD;
    const long: string[] = [];
    for (const c of [cut({}), cut({ line: 'Horizontal' }), ...['Left', 'Top', 'Right', 'Bottom'].map((side) => cut({ kind: { Trim: { side } } }))]) {
      const { kind, offset } = cutCells(c);
      if (width(kind, EDGE_MIN_PT) > room(2)) long.push(kind);
      if (width(offset, EDGE_MIN_PT) > room(3)) long.push(offset);
    }
    for (const c of [...cols, ...partCols(), ...summaryCols()]) {
      const h = headLines(c.head, c.w - 2 * CELL_PAD, width);
      if (h.lines.some((t) => width(t, h.pt) > c.w - 2 * CELL_PAD + 0.05)) long.push(c.head);
    }
    expect([...new Set(long)].join(' | ')).toBe('');
  });
});

describe('the keys that add an edge side', () => {
  it.each(LANGUAGES.map((l) => l.code))('in %s: the letters its own tooltips name', async (lang) => {
    await setLang(lang);
    const typed = (key: string) => sideOfKey({ key, code: '' });
    expect([tr`Д`, tr`К`].map(typed)).toEqual(['long', 'short']);
    expect([tr`Д`, tr`К`].map((c) => typed(c.toLowerCase()))).toEqual(['long', 'short']);
    expect(['ArrowLeft', 'Enter', 'Tab', ' ', 'Delete'].map(typed)).toEqual([null, null, null, null, null]);
  });

  it('work with the keyboard switched to another alphabet', async () => {
    await setLang('uk');
    expect(sideOfKey({ key: 'l', code: 'KeyL' })).toBe('long');
    expect(sideOfKey({ key: 'r', code: 'KeyR' })).toBe('short');
    await setLang('en');
    expect(sideOfKey({ key: 'д', code: 'KeyL' })).toBe('long');
    expect(sideOfKey({ key: 'і', code: 'KeyS' })).toBe('short');
    expect(sideOfKey({ key: 'r', code: 'KeyR' })).toBeNull();
  });
});

it('no screen writes a decimal comma by itself: a field would be read back as thousands', () => {
  const dir = new URL('../src/components/', import.meta.url);
  const own = readdirSync(dir).filter((f) => /replace\('\.', ','\)|'uk-UA'/.test(readFileSync(new URL(f, dir), 'utf8')));
  expect(own).toEqual([]);
});

describe('the language module', () => {
  it('shows a text it has no translation of in Ukrainian', async () => {
    await setLang('en');
    // Put together so that the check of the files does not look for it.
    const parts = Object.assign(['Немає ', ' такого'], { raw: ['', ''] }) as unknown as TemplateStringsArray;
    expect(tr(parts, 5)).toBe('Немає 5 такого');
  });

  it('makes a table of texts again in a new language', async () => {
    await setLang('uk');
    const table = texts(() => ({ of: i18n.lang }));
    expect(table.of).toBe('uk');
    await setLang('en');
    expect(table.of).toBe('en');
    expect({ ...table }).toEqual({ of: 'en' });
  });

  it('names a shipped material with its own numbers, and leaves other names alone', async () => {
    await setLang('en');
    expect(named('Фанера 9 мм')).toBe('Plywood 9 mm');
    expect(named('Стіл Марії')).toBe('Стіл Марії');
  });
});

describe('the language of a new installation', () => {
  it.each([
    [['en-US'], 'Europe/Kyiv', 'uk'],
    [['de-AT', 'en'], 'Europe/Vienna', 'de'],
    [['pt-PT'], 'Europe/Lisbon', 'pt-BR'],
    [['zh-TW'], 'Asia/Taipei', 'zh-Hant'],
    [['zh-CN'], 'Asia/Shanghai', 'zh-Hans'],
    [['nn-NO'], 'Europe/Oslo', 'nb'],
    [['ru-RU'], 'Europe/Riga', 'uk'],
    [['ka-GE', 'tr-TR'], 'Asia/Tbilisi', 'tr'],
    [['ka-GE'], 'Asia/Tbilisi', 'en'],
    [[], '', 'en'],
  ] as const)('%j in %s: %s', (tags, zone, lang) => {
    expect(systemLang(tags, zone)).toBe(lang);
  });
});
