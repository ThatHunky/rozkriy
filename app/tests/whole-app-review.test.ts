// The whole-app review of December 2026: units in the header of a size column, names that differ by a
// decimal comma, cells that start with a quote, counts the engine cannot read, a part put back in
// its place.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rowsToTsv } from '../src/lib/cells';
import { buildJob, stockQtyIsValid } from '../src/lib/job';
import { MAX_QTY, type PartRow, newPartRow, newProject, partIsValid, seedSettings } from '../src/lib/model';
import { type EditState, movePart, sameLayout } from '../src/lib/moves';
import { applyMapping, headerUnit, parsePaste, parseStockClipboard, splitClipboard, stockRowsFromPaste } from '../src/lib/paste';
import { nameKey } from '../src/lib/format';
import { appendProject, parseProject } from '../src/lib/project';
import { addMaterial, insertPasted } from '../src/lib/reducers';
import { testEngine } from './engine';

const settings = seedSettings();
const ply9 = settings.materials.find((m) => m.id === 'ply9')!;

describe('sizes in centimetres or metres', () => {
  it('reads the unit a header names', () => {
    for (const h of ['Довжина', 'Довжина, мм', 'Ширина (мм)', 'Length mm']) expect(headerUnit(h)).toBe(1);
    for (const h of ['Довжина, см', 'Ширина (см)', 'Довжина см.', 'Length [cm]', 'Довжина,\nсм', 'Довжинасм']) expect(headerUnit(h)).toBe(10);
    for (const h of ['Довжина, м', 'Ширина (м)', 'Width, m']) expect(headerUnit(h)).toBe(1000);
  });

  it('converts pasted parts to mm, each column by its own unit, and names the columns', () => {
    const r = parsePaste('Довжина, см\tШирина, м\tКількість\n60,5\t0,4\t2');
    expect(r).toMatchObject({ kind: 'rows', problems: [], converted: ['«Довжина, см»', '«Ширина, м»'] });
    if (r.kind === 'rows') expect(r.rows[0]).toMatchObject({ length: 605, width: 400, qty: 2 });
  });

  it('knows the names with the unit after a space, sheets too', () => {
    const r = parsePaste('Довжина м\tШирина м.\tКількість\n2\t1\t3');
    expect(r).toMatchObject({ kind: 'rows', header: true, rows: [{ length: 2000, width: 1000, qty: 3 }] });
    expect(parseStockClipboard('Довжина м\tШирина (м)\n2,5\t1,25').rows[0]).toMatchObject({ length: 2500, width: 1250 });
  });

  it('leaves millimetres as they are and says nothing', () => {
    const r = parsePaste('Довжина, мм\tШирина\tКількість\n600\t400\t2');
    expect(r).not.toHaveProperty('converted');
    if (r.kind === 'rows') expect(r.rows[0]).toMatchObject({ length: 600, width: 400 });
  });

  it('a size too large after the conversion is a problem, not a cut-off number', () => {
    const r = parsePaste('Довжина, м\tШирина, м\tКількість\n600\t0,4\t2');
    if (r.kind !== 'rows') throw new Error('rows expected');
    expect(r.rows[0].length).toBeNull();
    expect(r.problems[0].message).toContain('завелике');
  });

  it('the column dialog converts by the row of names it skips', () => {
    const header = ['Назва', 'Розмір А, см', 'Розмір Б, см', 'Штук'];
    const r = applyMapping([['дно', '60', '40', '3']], ['note', 'length', 'width', 'qty'], 2, [], header);
    expect(r.rows[0]).toMatchObject({ length: 600, width: 400, qty: 3 });
    expect(r.converted).toEqual(['«Розмір А, см»', '«Розмір Б, см»']);
  });

  it('converts pasted stock sheets and their trims', () => {
    const r = parseStockClipboard('Довжина, м\tШирина, м\tКількість\tОбрізка, см\n2,5\t1,1\t3\t1/1/0/0,5');
    expect(r.problems).toEqual([]);
    expect(r.converted).toHaveLength(3);
    const { rows } = stockRowsFromPaste(r.rows, ply9);
    expect(rows[0]).toMatchObject({ length: 2500, width: 1100, qty: 3, trim: { left: 10, top: 10, right: 0, bottom: 5 } });
  });
});

describe('names that differ by a decimal comma', () => {
  it('nameKey keeps the mark between digits and nothing else', () => {
    expect(nameKey('ФК 1,5 мм')).not.toBe(nameKey('ФК 15 мм'));
    expect(nameKey('ФК 1,5 мм')).toBe(nameKey('фк 1.5мм'));
    expect(nameKey('ПВХ, біла.')).toBe(nameKey('ПВХ біла'));
  });

  it('a 1,5 mm material never lands on the 15 mm sheets', () => {
    const fk15 = { ...ply9, id: 'fk15', name: 'ФК 15 мм 2500×1250' };
    const s = { ...settings, materials: [fk15] };
    const r = parsePaste('Матеріал\tДовжина\tШирина\tКількість\nФК 1,5 мм 2500×1250\t600\t400\t2\nФК 15 мм (2500×1250)\t600\t400\t2');
    if (r.kind !== 'rows') throw new Error('rows expected');
    const out = insertPasted(addMaterial(newProject(s), fk15), r.rows, s, 'fk15');
    expect(out.createdMaterials).toEqual(['ФК 1,5 мм 2500×1250']);
    expect(out.project.parts[0].material).not.toBe('fk15');
    expect(out.project.parts[1].material).toBe('fk15');
  });

  it('a stock row of another thickness is not added', () => {
    const { rows, skipped } = stockRowsFromPaste(parseStockClipboard('Матеріал\tДовжина\tШирина\nФанера 0,9 мм\t1000\t500').rows, { ...ply9, name: 'Фанера 09 мм' });
    expect(rows).toEqual([]);
    expect(skipped).toHaveLength(1);
  });
});

describe('copied cells that start with a quote', () => {
  it('come back as they were and never take in the next cell', () => {
    const p = addMaterial(newProject(settings), ply9);
    const cells: Partial<PartRow>[] = [
      { client: '"Дуб', note: 'фасад"' },
      { client: '"Дуб"', note: '"""' },
      { client: 'ТОВ "Дуб"', note: '2" дюйми' },
    ];
    const parts = cells.map((c) => ({ ...newPartRow('ply9', 'along'), length: 600, width: 400, qty: 1, ...c }));
    const tsv = rowsToTsv(parts, p.materials, settings.bands);
    const read = splitClipboard(tsv);
    expect(read).toHaveLength(4);
    const r = parsePaste(tsv);
    if (r.kind !== 'rows') throw new Error('rows expected');
    expect(r.rows.map(({ client, note }) => ({ client, note }))).toEqual(cells);
  });
});

describe('«Додати з файлу» with nothing to add', () => {
  it('returns the same project: no undo step, no stale calculation', () => {
    const base = addMaterial(newProject(settings), ply9);
    expect(appendProject(base, { ...newProject(settings), stock: [], materials: [], parts: [] })).toBe(base);
    expect(appendProject(base, addMaterial(newProject(settings), ply9))).toBe(base);
    expect(appendProject(base, { ...base, parts: [newPartRow('ply9', 'along')] }).parts).toHaveLength(1);
  });
});

describe('counts the engine cannot read', () => {
  it('are refused in the sheets and in the parts, typed or from a file', () => {
    expect(stockQtyIsValid(MAX_QTY)).toBe(true);
    expect(stockQtyIsValid(MAX_QTY + 1)).toBe(false);
    expect(stockQtyIsValid(5_000_000_000)).toBe(false);
    expect(partIsValid({ ...newPartRow('ply9', 'along'), length: 600, width: 400, qty: 5_000_000_000 })).toBe(false);
  });

  it('are a problem in a stock paste', () => {
    const r = parseStockClipboard('2500\t1250\t380501234567');
    expect(r.rows[0].qty).toBeNull();
    expect(r.problems[0].message).toContain('забагато');
  });
});

describe('a part put back in its place', () => {
  it('leaves the layout as it was, though the engine orders the rebuilt tree its own way', async () => {
    const engine = testEngine();
    const text = readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8');
    const job = buildJob(parseProject(text), 'Normal');
    const sol = await engine.solve(job);
    const start: EditState = { job, patterns: sol.patterns, unplaced: [] };
    let reordered = 0;
    for (const [pattern, p] of start.patterns.entries()) {
      const placement = p.placements.length - 1;
      const { x, y, rotated } = p.placements[placement];
      const out = await movePart(engine, start, { source: { kind: 'sheet', pattern, placement }, target: { kind: 'sheet', pattern }, drop: [x, y], rotated }, (id) => id);
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(sameLayout(out.state, start)).toBe(true);
      if (JSON.stringify(out.state.patterns) !== JSON.stringify(start.patterns)) reordered += 1;
    }
    expect(reordered).toBeGreaterThan(0);
  });

  it('a real move is another layout', () => {
    const p = { stock: 's', copies: 1, placements: [{ part: 'a', x: 0, y: 0, w: 10, h: 5, rotated: false }] } as unknown as EditState['patterns'][number];
    const moved = { ...p, placements: [{ ...p.placements[0], x: 1 }] };
    expect(sameLayout({ patterns: [p], unplaced: [] }, { patterns: [{ ...p }], unplaced: [] })).toBe(true);
    expect(sameLayout({ patterns: [p], unplaced: [] }, { patterns: [moved], unplaced: [] })).toBe(false);
    expect(sameLayout({ patterns: [p], unplaced: [] }, { patterns: [{ ...p, copies: 2 }], unplaced: [] })).toBe(false);
  });
});
