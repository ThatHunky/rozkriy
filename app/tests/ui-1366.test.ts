// The small screen fixes found at 1366 px: the effort's words under the maps, the paste dialog's
// name for the sides column, a size said once and never broken inside a number.
import { describe, expect, it } from 'vitest';
import { copyHeaders } from '../src/lib/cells';
import { mm, nameHasSize, size } from '../src/lib/format';
import { FIELD_LABELS, headerField, parsePaste } from '../src/lib/paste';
import { bandShortName } from '../src/lib/report';
import { EFFORT_LABEL } from '../src/lib/texts';

describe('the line under the maps says how the layout was calculated', () => {
  it('has its own words for each effort', () => {
    expect(EFFORT_LABEL.Quick).toBe('Швидкий розрахунок');
    expect(EFFORT_LABEL.Normal).toBe('Звичайний розрахунок');
    expect(EFFORT_LABEL.Thorough).toBe('Ретельний розрахунок');
    expect(new Set(Object.values(EFFORT_LABEL)).size).toBe(3);
  });
});

describe('the sides column is «Сторони», as the parts table names it', () => {
  it('is offered so in the column dialog and copied so', () => {
    expect(FIELD_LABELS.sides).toBe('Сторони');
    expect(copyHeaders()).toContain('Сторони');
    expect(copyHeaders()).not.toContain('Кромки');
  });

  it('still reads both header spellings', () => {
    expect(headerField('Сторони')).toBe('sides');
    expect(headerField('Кромки')).toBe('sides');
    for (const head of ['Сторони', 'Кромки']) {
      const r = parsePaste(`Довжина\tШирина\tКількість\t${head}\n600\t400\t1\tД Д\n`);
      if (r.kind !== 'rows') throw new Error('not read as rows');
      expect(r.rows[0].sides).toEqual({ l1: true, l2: true, w1: false, w2: false });
    }
  });

  it('names the column in its own words when a cell is wrong', () => {
    const r = parsePaste('Довжина\tШирина\tКількість\tСторони\n600\t400\t1\tщось\n');
    if (r.kind !== 'rows') throw new Error('not read as rows');
    expect(r.problems.map((p) => p.message)).toContain('«Сторони»: невідоме значення «щось»');
  });
});

describe('sizes on screen', () => {
  it('group thousands with a no-break space, so a number never breaks', () => {
    expect(mm(28000)).toBe('2\u00a0800');
    expect(size(28000, 20700)).toBe('2\u00a0800 × 2\u00a0070');
    expect(size(28000, 20700)).not.toMatch(/\d \d/);
  });

  it('are found in a material name that already says them', () => {
    expect(nameHasSize('ФК 18 мм 2500×1250', 25000, 12500)).toBe(true);
    expect(nameHasSize('ФК 18 мм 2500×1250', 12500, 25000)).toBe(true);
    expect(nameHasSize('МДФ шпон. дуб 19 мм 2800 x 2070', 28000, 20700)).toBe(true);
    expect(nameHasSize('МДФ 19 2 800 × 2 070', 28000, 20700)).toBe(true);
    expect(nameHasSize('МДФ 19 2800×2070', 28000, 20700)).toBe(true);
  });

  it('are not taken for another size or a thickness', () => {
    // A remnant of a material named after the full sheet: its own size is still shown.
    expect(nameHasSize('ФК 18 мм 2500×1250', 20000, 12500)).toBe(false);
    expect(nameHasSize('Новий матеріал', 28000, 20700)).toBe(false);
    expect(nameHasSize('ФК 18 мм 12500×1250', 25000, 12500)).toBe(false);
    expect(nameHasSize('ФК 18 мм 2500×12500', 25000, 12500)).toBe(false);
  });
});

describe('a band in a narrow column', () => {
  it('drops the «Шпон» most bands share, and keeps any other name', () => {
    expect(bandShortName('Шпон сосна американська 0,5 мм')).toBe('сосна американська 0,5 мм');
    expect(bandShortName('Шпон дуб 1 мм')).toBe('дуб 1 мм');
    expect(bandShortName('ПВХ 2 мм')).toBe('ПВХ 2 мм');
    expect(bandShortName('Шпон')).toBe('Шпон');
    expect(bandShortName('Шпонована кромка')).toBe('Шпонована кромка');
  });
});
