// R5: the clipboard tokenizer (Excel / LibreOffice / Google Sheets TSV, `;` and `,` CSV) and the
// columns a paste does not read. T5: «Кромки» are long and short sides, placed by the row's sizes.
import { describe, expect, it } from 'vitest';
import { detectSeparator, headerField, isTableText, parsePaste, parseSideCounts, sidesFor, splitClipboard } from '../src/lib/paste';

describe('splitClipboard (RFC 4180 style)', () => {
  it('keeps an Alt+Enter cell in its row and unescapes doubled quotes', () => {
    const text = 'Довжина\tШирина\tКількість\tПримітка\r\n600\t400\t2\t"фасад ""А""\nкромка зверху"\r\n700\t300\t1\tok\r\n';
    expect(splitClipboard(text)).toEqual([
      ['Довжина', 'Ширина', 'Кількість', 'Примітка'],
      ['600', '400', '2', 'фасад "А"\nкромка зверху'],
      ['700', '300', '1', 'ok'],
    ]);
  });

  it('reads a quoted cell holding the separator', () => {
    expect(splitClipboard('Довжина;Ширина;Примітка\n600;400;"а; б"', ';')).toEqual([
      ['Довжина', 'Ширина', 'Примітка'],
      ['600', '400', 'а; б'],
    ]);
    expect(splitClipboard('Довжина,Ширина,Кількість\n"600,5",400,2')).toEqual([
      ['Довжина', 'Ширина', 'Кількість'],
      ['600,5', '400', '2'],
    ]);
  });

  it('ends rows at CRLF, LF or a lone CR and ignores the trailing break', () => {
    expect(splitClipboard('a\tb\rc\td\r')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(splitClipboard('a\tb\r\nc\td\n\n')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(splitClipboard('a\tb\n\nc\td')).toEqual([['a', 'b'], [''], ['c', 'd']]);
  });

  it('reads a quote that never closes, or one inside a cell, as plain text', () => {
    expect(splitClipboard('"дуб\t600\n700\t400')).toEqual([
      ['"дуб', '600'],
      ['700', '400'],
    ]);
    expect(splitClipboard('12"\t400\nдуб "А"\t5\n"А" фасад\t6')).toEqual([
      ['12"', '400'],
      ['дуб "А"', '5'],
      ['"А" фасад', '6'],
    ]);
  });

  it('picks tab, then semicolon, then comma, outside quotes', () => {
    expect(detectSeparator('a\tb;c')).toBe('\t');
    expect(detectSeparator('"a\tb";c')).toBe(';');
    expect(detectSeparator('600,5;400')).toBe(';');
    expect(detectSeparator('Довжина,Ширина,Кількість\n600,400,2')).toBe(',');
    expect(detectSeparator('Довжина,Обрізка\n600,10')).toBe(',');
    expect(detectSeparator('600\n400')).toBe('\t');
  });

  it('a comma is a decimal mark unless the first row is a header of known names', () => {
    expect(detectSeparator('1220,5')).toBe('\t');
    expect(detectSeparator('600,400,2\n300,200,1')).toBe('\t');
    expect(detectSeparator('фасад, верх\nполиця')).toBe('\t');
    expect(splitClipboard('1220,5\r\n')).toEqual([['1220,5']]);
  });

  it('tells table data from a single value', () => {
    expect(isTableText('600')).toBe(false);
    expect(isTableText('600\r\n')).toBe(false);
    expect(isTableText('"фасад\nверх"')).toBe(false);
    expect(isTableText('600\t400')).toBe(true);
    expect(isTableText('600\r400')).toBe(true);
    // One line without a tab is text for one cell, separators or not; two lines are a table.
    expect(isTableText('600;400;2')).toBe(false);
    expect(isTableText('Шафа; кухня')).toBe(false);
    expect(isTableText('600;400;2\r\n600;300;1')).toBe(true);
    expect(isTableText('1220,5')).toBe(false);
    expect(isTableText('1220,5\r\n')).toBe(false);
    expect(isTableText('фасад, верх')).toBe(false);
  });
});

describe('parsePaste over the tokenizer', () => {
  it('an Alt+Enter note stays one row, as one line', () => {
    const r = parsePaste('№\tМатеріал\tДовжина, мм\tШирина, мм\tКількість\tПримітка\r\n1\tМДФ 16 мм\t600\t400\t2\t"Фасад\nверхній"\r\n2\tМДФ 16 мм\t500\t300\t1\t\r\n');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.rows.map((x) => [x.length, x.width, x.qty, x.note])).toEqual([
      [600, 400, 2, 'Фасад верхній'],
      [500, 300, 1, ''],
    ]);
    expect(r.problems).toEqual([]);
    expect(r.ignored).toEqual(['№']);
  });

  it('a wrapped header cell «Ширина,↵мм» matches «Ширина»', () => {
    expect(headerField('Ширина,\nмм')).toBe('width');
    expect(headerField('Кількість\n(шт)')).toBe('qty');
    expect(headerField('Довжина\nмм')).toBe('length');
    const r = parsePaste('Довжина\t"Ширина,\nмм"\tКількість\r\n600\t400\t2\r\n700\t300\t1\r\n');
    expect(r.kind === 'rows' && r.rows.map((x) => [x.length, x.width, x.qty])).toEqual([
      [600, 400, 2],
      [700, 300, 1],
    ]);
  });

  it('reports dropped columns: a repeated field, data under no header, unknown names', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tДовжина\t\tКолір\n600\t400\t2\t650\tx\tбілий\t7');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.rows[0]).toMatchObject({ length: 600, width: 400, qty: 2 });
    expect(r.ignored).toEqual(['Довжина (повтор)', 'стовпець 5 без назви', 'Колір', 'стовпець 7 без назви']);
  });

  it('a comma CSV file with a header reads', () => {
    const r = parsePaste('Довжина,Ширина,Кількість\n600,400,2\n"300,5",200,1\n');
    expect(r.kind === 'rows' && r.rows.map((x) => [x.length, x.width, x.qty])).toEqual([
      [600, 400, 2],
      [300.5, 200, 1],
    ]);
  });

  it('zero is not «не число»', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\n600\t0\t2');
    expect(r.kind === 'rows' && r.problems[0].message).toContain('більше нуля');
  });
});

describe('«Кромки»: long and short sides (SPEC 6.4)', () => {
  it('counts letters and digits', () => {
    expect(parseSideCounts('Д Д К К')).toEqual({ long: 2, short: 2 });
    expect(parseSideCounts('ДДШ')).toEqual({ long: 2, short: 1 });
    expect(parseSideCounts('1')).toEqual({ long: 1, short: 0 });
    expect(parseSideCounts('2')).toEqual({ long: 2, short: 0 });
    expect(parseSideCounts('3')).toEqual({ long: 2, short: 1 });
    expect(parseSideCounts('4')).toEqual({ long: 2, short: 2 });
    expect(parseSideCounts('')).toEqual({ long: 0, short: 0 });
    expect(parseSideCounts('ДДД')).toBeNull();
    expect(parseSideCounts('xyz')).toBeNull();
  });

  it('puts the long sides on Довжина when it is the longer size, else on Ширина', () => {
    expect(sidesFor({ long: 2, short: 0 }, 600, 400)).toEqual({ l1: true, l2: true, w1: false, w2: false });
    expect(sidesFor({ long: 2, short: 0 }, 300, 600)).toEqual({ l1: false, l2: false, w1: true, w2: true });
    expect(sidesFor({ long: 1, short: 1 }, 300, 600)).toEqual({ l1: true, l2: false, w1: true, w2: false });
    expect(sidesFor({ long: 2, short: 1 }, 500, 500)).toEqual({ l1: true, l2: true, w1: true, w2: false });
  });

  it('a pasted row uses its own sizes, whatever the column order', () => {
    const r = parsePaste('Кромки\tДовжина\tШирина\tКількість\nД Д\t300\t600\t1\n2\t300\t600\t1\nД Д\t600\t300\t1\n3\t300\t600\t1');
    expect(r.kind).toBe('rows');
    if (r.kind !== 'rows') return;
    expect(r.rows.map((x) => x.sides)).toEqual([
      { l1: false, l2: false, w1: true, w2: true },
      { l1: false, l2: false, w1: true, w2: true },
      { l1: true, l2: true, w1: false, w2: false },
      { l1: true, l2: false, w1: true, w2: true },
    ]);
    expect(r.problems).toEqual([]);
  });

  it('without both sizes the long sides are unknown: Довжина is assumed and it is reported', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tКромки\n300\t\t1\tД');
    expect(r.kind === 'rows' && r.rows[0].sides).toEqual({ l1: true, l2: false, w1: false, w2: false });
    expect(r.kind === 'rows' && r.problems.map((p) => p.line)).toEqual([2]);
  });
});
