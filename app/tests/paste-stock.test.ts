// T2: pasting stock rows (SPEC 6.2, 6.4) — parsed by the same tokenizer, built for one material.
import { describe, expect, it } from 'vitest';
import { seedSettings } from '../src/lib/model';
import { parseStockClipboard, stockHeaderField, stockRowsFromPaste } from '../src/lib/paste';

const ply9 = seedSettings().materials.find((m) => m.id === 'ply9')!;

describe('parseStockClipboard', () => {
  it('without a header: length, width, quantity', () => {
    const r = parseStockClipboard('2 440\t1220\t3\r\n1500\t800,5\t1\r\n');
    expect(r.header).toBe(false);
    expect(r.problems).toEqual([]);
    expect(r.rows.map((x) => [x.length, x.width, x.qty])).toEqual([
      [2440, 1220, 3],
      [1500, 800.5, 1],
    ]);
  });

  it('without a header, two columns are sizes (one sheet each); four are refused with a hint', () => {
    expect(parseStockClipboard('1500\t800\n900\t600').rows.map((x) => x.qty)).toEqual([undefined, undefined]);
    const r = parseStockClipboard('1500\t800\t1\t10');
    expect(r.rows).toEqual([]);
    expect(r.problems[0].message).toContain('Довжина');
  });

  it('headers in any order, a four-value trim, per-side trims winning over it', () => {
    const r = parseStockClipboard('Кількість;Обрізка (Л/В/П/Н);Довжина, мм;Ширина;Обрізка справа;Примітка\n2;10/10/0/0;1500;800;5;"залишок\nз 12-го"');
    expect(r.header).toBe(true);
    expect(r.problems).toEqual([]);
    expect(r.ignored).toEqual([]);
    expect(r.rows[0]).toMatchObject({ length: 1500, width: 800, qty: 2, trim: { left: 10, top: 10, right: 5, bottom: 0 }, note: 'залишок з 12-го' });
  });

  it('one trim value means every side', () => {
    const r = parseStockClipboard('Довжина\tШирина\tОбрізка\n1500\t800\t8');
    expect(r.rows[0].trim).toEqual({ left: 8, top: 8, right: 8, bottom: 8 });
  });

  it('knows the side letters and words', () => {
    expect(stockHeaderField('Л')).toBe('trimLeft');
    expect(stockHeaderField('Обрізка зверху, мм')).toBe('trimTop');
    expect(stockHeaderField('П')).toBe('trimRight');
    expect(stockHeaderField('знизу')).toBe('trimBottom');
    expect(stockHeaderField('Шт')).toBe('qty');
    expect(stockHeaderField('Пріоритет')).toBe('priority');
  });

  it('bad cells are problems and stay null (invalid), never floored', () => {
    const r = parseStockClipboard('Довжина\tШирина\tКількість\n1500\t800\t1,5\n0\t800\t2\n1500\t\t1\nабв\t800\t1');
    expect(r.rows).toHaveLength(4);
    expect(r.rows.map((x) => [x.length, x.width, x.qty])).toEqual([
      [1500, 800, null],
      [null, 800, 2],
      [1500, null, 1],
      [null, 800, 1],
    ]);
    expect(r.problems.map((p) => p.line)).toEqual([2, 3, 4, 5]);
  });

  it('reports «Пріоритет», unknown and repeated columns instead of dropping them silently', () => {
    const r = parseStockClipboard('Довжина\tШирина\tПріоритет\tКолір\tШирина\n1500\t800\t1\tбілий\t700');
    expect(r.rows[0]).toMatchObject({ length: 1500, width: 800 });
    expect(r.ignored).toEqual(['Колір', 'Ширина (повтор)', 'Пріоритет (у листів немає пріоритету)']);
  });

  it('one comma-decimal value is not a row', () => {
    const r = parseStockClipboard('1220,5\r\n');
    expect(r.rows).toEqual([]);
  });

  it('a comma CSV with a header reads, quoted decimals included', () => {
    const r = parseStockClipboard('Довжина,Ширина,Кількість\n"600,5",400,2');
    expect(r.rows.map((x) => [x.length, x.width, x.qty])).toEqual([[600.5, 400, 2]]);
  });

  it('an empty paste has no rows and no problems', () => {
    expect(parseStockClipboard('\r\n\r\n')).toEqual({ rows: [], problems: [], ignored: [], header: false });
  });
});

describe('stockRowsFromPaste', () => {
  it('missing columns take the material defaults; bad cells stay null', () => {
    const r = parseStockClipboard('Ширина\tКількість\n800\t2\n600\t1,5');
    const { rows, skipped } = stockRowsFromPaste(r.rows, ply9);
    expect(skipped).toEqual([]);
    expect(rows.map((x) => [x.length, x.width, x.qty])).toEqual([
      [ply9.length, 800, 2],
      [ply9.length, 600, null],
    ]);
    expect(rows[0].trim).toEqual(ply9.trim);
    expect(rows[0].trim).not.toBe(ply9.trim);
    expect(new Set(rows.map((x) => x.id)).size).toBe(2);
  });

  it('rows of another material are not added and are reported by line', () => {
    const r = parseStockClipboard('Матеріал\tДовжина\tШирина\tКількість\nфанера 9 мм\t1500\t800\t1\nМДФ 16 мм\t1500\t800\t1\n\t900\t600\t1');
    const { rows, skipped } = stockRowsFromPaste(r.rows, ply9);
    expect(rows.map((x) => x.length)).toEqual([1500, 900]);
    expect(skipped.map((p) => p.line)).toEqual([3]);
    expect(skipped[0].message).toContain('МДФ 16 мм');
  });
});
