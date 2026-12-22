import { describe, expect, it } from 'vitest';
import {
  applyMapping,
  headerField,
  headerMapping,
  parseGrain,
  parseNumber,
  parsePaste,
  parseSides,
  splitClipboard,
} from '../src/lib/paste';

describe('splitClipboard', () => {
  it('splits Excel tab-separated rows and drops the trailing newline', () => {
    expect(splitClipboard('a\tb\r\nc\td\r\n')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('accepts semicolon-separated text', () => {
    expect(splitClipboard('600;400;2\n300;200;1')).toEqual([
      ['600', '400', '2'],
      ['300', '200', '1'],
    ]);
  });
});

describe('values', () => {
  it('reads comma or dot decimals and spaced thousands', () => {
    expect(parseNumber('1 220')).toBe(1220);
    expect(parseNumber('600,5')).toBe(600.5);
    expect(parseNumber('600.5')).toBe(600.5);
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('12x')).toBeNull();
  });

  it('reads the grain words', () => {
    expect(parseGrain('вздовж')).toBe('along');
    expect(parseGrain('Байдуже')).toBe('any');
    expect(parseGrain('група')).toBe('group');
    expect(parseGrain('free')).toBe('any');
    expect(parseGrain('???')).toBeNull();
  });

  it('reads banded sides as letters', () => {
    expect(parseSides('Д Д К К')).toEqual({ l1: true, l2: true, w1: true, w2: true });
    expect(parseSides('Д')).toEqual({ l1: true, l2: false, w1: false, w2: false });
    expect(parseSides('ДДШ')).toEqual({ l1: true, l2: true, w1: true, w2: false });
    expect(parseSides('')).toEqual({ l1: false, l2: false, w1: false, w2: false });
    expect(parseSides('2')).toEqual({ l1: true, l2: true, w1: false, w2: false });
    expect(parseSides('xyz')).toBeNull();
  });
});

describe('header mapping', () => {
  it('knows Ukrainian headers, English synonyms and spelling variants', () => {
    expect(headerField('Довжина')).toBe('length');
    expect(headerField('  ширина ')).toBe('width');
    expect(headerField('К-сть')).toBe('qty');
    expect(headerField('Qty')).toBe('qty');
    expect(headerField('Кромки')).toBe('sides');
    expect(headerField('Кромка')).toBe('band');
    expect(headerField('Номер замовлення')).toBe('order');
    expect(headerField('Колір')).toBeNull();
  });

  it('maps columns by name in any order', () => {
    const r = parsePaste('Кількість\tШирина\tПримітка\tДовжина\n2\t400\tполиця\t600\n1\t300,5\t\t800');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.header).toBe(true);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ length: 600, width: 400, qty: 2, note: 'полиця' });
    expect(r.rows[1]).toMatchObject({ length: 800, width: 300.5, qty: 1, note: '' });
    expect(r.problems).toEqual([]);
  });

  it('reports the columns it does not know and keeps the rest', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tКолір\n600\t400\t2\tбілий');
    expect(r.kind === 'rows' && r.ignored).toEqual(['Колір']);
  });

  it('reads material, grain, band and sides columns', () => {
    const r = parsePaste('Матеріал;Довжина;Ширина;Кількість;Волокно;Кромка;Кромки;Замовлення;Клієнт\nФанера 9 мм;600;400;2;байдуже;ПВХ 2 мм;Д Д;123;Іван');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.rows[0]).toMatchObject({
      material: 'Фанера 9 мм',
      grain: 'any',
      band: 'ПВХ 2 мм',
      sides: { l1: true, l2: true, w1: false, w2: false },
      order: '123',
      client: 'Іван',
    });
  });

  it('headers with units, as the app\'s own Excel export writes them', () => {
    expect(headerField('Довжина, мм')).toBe('length');
    expect(headerField('Ширина (мм)')).toBe('width');
    expect(headerField('Длина, мм')).toBe('length');
    expect(headerField('Кількість, шт')).toBe('qty');
    const r = parsePaste('№\tМатеріал\tДовжина, мм\tШирина, мм\tКількість\n1\tФанера 9 мм\t600\t400\t2');
    expect(r.kind === 'rows' && r.rows[0]).toMatchObject({ length: 600, width: 400, qty: 2 });
  });

  it('a «Поворот» column means the opposite of «Волокно»', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tПоворот\n600\t400\t1\tтак\n600\t400\t1\tні');
    expect(r.kind === 'rows' && r.rows.map((x) => x.grain)).toEqual(['any', 'along']);
  });

  it('grain words match whole, not by their first letters', () => {
    expect(parseGrain('10')).toBeNull();
    expect(parseGrain('все равно')).toBe('any');
  });

  it('problems name the pasted line, blank lines included', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\n\n600\tx\t1');
    expect(r.kind === 'rows' && r.problems.map((p) => p.line)).toEqual([3]);
    const q = parsePaste('\n600\t400\t1\n\n600\tx\t1');
    expect(q.kind === 'rows' && q.problems.map((p) => p.line)).toEqual([4]);
  });

  it('a first row with numbers is not a header', () => {
    expect(headerMapping(['600', '400', '2'])).toBeNull();
  });

  it('flags bad numbers with their line', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\n600\tш400\t2\n500\t300\t1,5');
    expect(r.kind === 'rows' && r.problems.map((p) => p.line)).toEqual([2, 3]);
  });
});

describe('a paste without headers', () => {
  it('takes three columns as length, width, quantity', () => {
    const r = parsePaste('600\t400\t2\n300\t200\t1');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.header).toBe(false);
    expect(r.rows.map((x) => [x.length, x.width, x.qty])).toEqual([
      [600, 400, 2],
      [300, 200, 1],
    ]);
  });

  it('takes four columns with the grain last', () => {
    const r = parsePaste('600\t400\t2\tбайдуже');
    expect(r.kind === 'rows' && r.rows[0].grain).toBe('any');
  });

  it('ignores empty trailing columns Excel adds', () => {
    const r = parsePaste('600\t400\t2\t\t\n300\t200\t1\t\t');
    expect(r.kind).toBe('rows');
  });

  it('asks for a mapping when wider than four columns', () => {
    const r = parsePaste('A1\t600\t400\t2\tдуб\tx');
    expect(r.kind).toBe('needs-mapping');
  });

  it('asks for a mapping when narrower than three columns', () => {
    expect(parsePaste('600\t400').kind).toBe('needs-mapping');
  });

  it('applies a chosen mapping', () => {
    const { rows, problems } = applyMapping([['A1', '600', '400', '2', 'дуб']], [null, 'length', 'width', 'qty', 'note']);
    expect(problems).toEqual([]);
    expect(rows[0]).toMatchObject({ length: 600, width: 400, qty: 2, note: 'дуб' });
  });

  it('an empty clipboard is empty', () => {
    expect(parsePaste('\n\n').kind).toBe('empty');
  });
});
