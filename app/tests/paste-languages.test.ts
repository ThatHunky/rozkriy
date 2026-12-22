// A table copied in one language and pasted in another: sizes, grain, edge sides, materials and bands
// stay what they were. A side read as the other one is a part edged on the wrong side.
import { afterAll, describe, expect, it } from 'vitest';
import { LANGUAGES, type Lang } from '../src/i18n/languages';
import { rowsToTsv } from '../src/lib/cells';
import { named, setLang, tr } from '../src/lib/i18n.svelte';
import { type PartRow, type Settings, newPartRow, newProject, seedSettings } from '../src/lib/model';
import { headerUnit, parsePaste, parseStockClipboard } from '../src/lib/paste';
import { addMaterial, insertPasted } from '../src/lib/reducers';
import { findItem, inChosenLanguage, sameItem } from '../src/lib/shipped';

const langs = LANGUAGES.map((l) => l.code);
afterAll(() => setLang('uk'));

const side = (l1: boolean, l2: boolean, w1: boolean, w2: boolean) => ({ l1, l2, w1, w2 });
const ROWS: Partial<PartRow>[] = [
  { length: 600.5, width: 400, qty: 2, grain: 'along', band: 'pvc2', sides: side(true, true, false, false) },
  { length: 700, width: 300, qty: 1, grain: 'any', band: 'pvc2', sides: side(false, false, true, true) },
  { length: 800, width: 300, qty: 1, grain: 'group', band: 'pvc04', sides: side(true, false, false, false) },
  { length: 900, width: 300, qty: 1, grain: 'along', band: 'pvc04', sides: side(false, false, true, false) },
  { length: 950, width: 350, qty: 12, grain: 'any', band: 'veneer', sides: side(true, true, true, false) },
  { length: 960, width: 360, qty: 3, grain: 'along', band: '', sides: side(false, false, false, false) },
];

/** The rows as the clipboard gets them in `lang`. */
async function copied(lang: Lang): Promise<string> {
  await setLang(lang);
  const s = seedSettings();
  const project = addMaterial(newProject(s), s.materials[2]);
  return rowsToTsv(ROWS.map((r) => ({ ...newPartRow('ply9', 'along'), ...r })), project.materials, s.bands);
}

describe('a table copied in one language and pasted in another', () => {
  it.each(langs)('from %s into every language', async (from) => {
    const tsv = await copied(from);
    const wrong: unknown[] = [];
    for (const to of langs) {
      await setLang(to);
      const settings: Settings = seedSettings();
      const back = parsePaste(tsv, settings.bands);
      if (back.kind !== 'rows' || back.problems.length) {
        wrong.push({ to, back });
        continue;
      }
      const project = addMaterial(newProject(settings), settings.materials[0]);
      const r = insertPasted(project, back.rows, settings, 'ply4');
      if (r.createdMaterials.length) wrong.push({ to, created: r.createdMaterials });
      const got = r.project.parts.filter((p) => r.ids.includes(p.id));
      got.forEach((p, i) => {
        const want = { material: 'ply9', ...ROWS[i] };
        for (const [k, v] of Object.entries(want)) {
          const have = p[k as keyof PartRow];
          if (JSON.stringify(have) !== JSON.stringify(v)) wrong.push({ to, row: i, field: k, want: v, have });
        }
      });
      if (got.length !== ROWS.length) wrong.push({ to, rows: got.length });
    }
    expect(wrong).toEqual([]);
  });
});

describe('the unit a size heading names', () => {
  it.each([
    ['ความยาว (ซม.)', 10], ['长度厘米', 10], ['長度公分', 10], ['लंबाई (सेमी)', 10], ['Μήκος (εκ.)', 10], ['長さ（センチ）', 10], ['الطول (سم)', 10], ['길이(cm)', 10],
    ['Довжина, см', 10], ['Довжинасм', 10], ['Length (m)', 1000], ['Länge in m', 1000], ['长度（米）', 1000], ['Length (in)', 25.4], ['Length, inches', 25.4],
    ['ความยาว (มม.)', 1], ['长度毫米', 1], ['लंबाई (मिमी)', 1], ['Μήκος (χιλ.)', 1], ['الطول (مم)', 1], ['Length in mm', 1], ['Довжина', 1], ['Length', 1], ['Länge', 1], ['Lunghezza', 1], ['幅', 1],
  ] as const)('%s: %d mm', (head, mm) => expect(headerUnit(head)).toBe(mm));

  it.each(langs)('in %s: a column in centimetres is not read as millimetres', async (lang) => {
    await setLang(lang);
    const head = [tr`Довжина`, tr`Ширина`, tr`Кількість`];
    const got = parsePaste([[`${head[0]} (cm)`, `${head[1]} (cm)`, head[2]].join('\t'), '60\t40\t2'].join('\n'), []);
    expect(got.kind === 'rows' && got.rows[0]).toMatchObject({ length: 600, width: 400, qty: 2 });
  });
});

describe('a table without headings', () => {
  it.each([['ja', '縦'], ['ko', '세로'], ['en', 'long'], ['uk', 'вздовж']] as const)('in %s with the grain word «%s» keeps its first row', async (lang, word) => {
    await setLang(lang);
    const got = parsePaste(`600\t400\t2\t${word}\n700\t300\t1\t${word}`, []);
    const cells = got.kind === 'rows' ? got.rows.map((r) => r.length) : got.kind === 'needs-mapping' ? got.cells.map((r) => Number(r[0])) : [];
    expect(cells).toEqual([600, 700]);
  });

  it('nor does a list of sheets lose one', async () => {
    await setLang('uk');
    expect(parseStockClipboard('2500\t1250\t3\n2440\t1220\t1').rows).toHaveLength(2);
  });
});

describe('shipped materials and bands named in another language', () => {
  it.each(langs)('in %s: every shipped name is known in every language', async (lang) => {
    await setLang(lang);
    const { materials, bands } = seedSettings();
    const lost: string[] = [];
    for (const from of langs) {
      const there = seedSettings(from);
      for (const [here, list] of [[materials, there.materials], [bands, there.bands]] as const) {
        for (const x of list) if (findItem(here as { id: string; name: string }[], x.name)?.id !== x.id) lost.push(`${from}: ${x.name}`);
      }
    }
    expect(lost).toEqual([]);
  });

  it('a name the person gave wins, and another material is not taken for it', async () => {
    await setLang('en');
    const items = [{ id: 'mdf16', name: 'Our MDF' }, { id: 'x', name: 'МДФ 16 мм' }];
    expect(findItem(items, 'МДФ 16 мм')?.id).toBe('x');
    expect(sameItem(items[0], 'МДФ 18 мм')).toBe(false);
    expect(findItem([{ id: 'a', name: 'ФК 15 мм' }], 'ФК 1,5 мм')).toBeUndefined();
  });

  it('a shipped name is shown in the chosen language, one the person gave as it is', async () => {
    await setLang('en');
    const uk = { id: 'mdf16', name: 'МДФ 16 мм' };
    expect(inChosenLanguage(uk).name).toBe(named('МДФ 16 мм'));
    expect(inChosenLanguage(uk).name).not.toBe(uk.name);
    // Settings hold the Ukrainian name: the person keeps it.
    expect(inChosenLanguage(uk, [{ ...uk }])).toBe(uk);
    const own = { id: 'mdf16', name: 'МДФ склад' };
    expect(inChosenLanguage(own)).toBe(own);
  });
});
