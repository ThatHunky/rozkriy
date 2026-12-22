// Cell entries, settings numbers, copied rows, ids, the band rule and which rows are ready.
import { describe, expect, it } from 'vitest';
import { copyHeaders, parseCell, parseSettingNumber, rowsToTsv } from '../src/lib/cells';
import { type PartRow, newId, newPartRow, newProject, partIsIncomplete, seedSettings } from '../src/lib/model';
import { parsePaste } from '../src/lib/paste';
import { addMaterial, bandRule, insertPasted, setPartsBand, setPartsSides } from '../src/lib/reducers';

const settings = seedSettings();
const all = { l1: true, l2: true, w1: true, w2: true };
const none = { l1: false, l2: false, w1: false, w2: false };

describe('a number typed into the parts table (R10)', () => {
  it('stores a wrong entry as no value, never as the previous one', () => {
    for (const t of ['0', '1,5', 'abc', '-3']) expect(parseCell('qty', t)).toEqual({ value: null, bad: true });
    for (const t of ['0', '-600', 'x', '6o0']) expect(parseCell('length', t)).toEqual({ value: null, bad: true });
    expect(parseCell('qty', '')).toEqual({ value: null, bad: false });
    expect(parseCell('qty', '3')).toEqual({ value: 3, bad: false });
    expect(parseCell('length', '600,46')).toEqual({ value: 600.5, bad: false });
    expect(parseCell('width', '1 220')).toEqual({ value: 1220, bad: false });
  });
});

describe('a number typed into Settings (T11)', () => {
  it('reads spaces and commas; refuses empty, text and negatives', () => {
    expect(parseSettingNumber('2 440', true)).toBe(2440);
    expect(parseSettingNumber('4,5')).toBe(4.5);
    expect(parseSettingNumber('0')).toBe(0);
    expect(parseSettingNumber('0', true)).toBeNull();
    expect(parseSettingNumber('')).toBeNull();
    expect(parseSettingNumber('-1')).toBeNull();
    expect(parseSettingNumber('abc')).toBeNull();
  });
});

describe('copied rows (Ctrl+C)', () => {
  const p0 = addMaterial(newProject(settings), settings.materials[2]);
  const rows: PartRow[] = [
    { ...newPartRow('ply9', 'along'), length: 600.5, width: 400, qty: 2, band: 'pvc2', sides: { l1: true, l2: true, w1: true, w2: false }, order: '42', client: 'Іван', note: 'з\tтабом\nі рядком' },
    { ...newPartRow('ply9', 'group'), length: 300, width: 200, qty: 1 },
  ];

  it('has the paste headers in the table order', () => {
    expect(rowsToTsv([], p0.materials, settings.bands).split('\r\n')[0].split('\t')).toEqual(copyHeaders());
    expect(copyHeaders()).toEqual(['Матеріал', 'Довжина', 'Ширина', 'Кількість', 'Волокно', 'Кромка', 'Сторони', 'Замовлення', 'Клієнт', 'Примітка']);
  });

  it('pastes back into the table as the same rows', () => {
    const r = parsePaste(rowsToTsv(rows, p0.materials, settings.bands));
    if (r.kind !== 'rows') throw new Error(r.kind);
    expect(r.problems).toEqual([]);
    const back = insertPasted(p0, r.rows, settings, 'ply9').project.parts;
    const strip = (x: PartRow) => ({ ...x, id: '' });
    expect(back.map(strip)).toEqual(rows.map((x) => strip({ ...x, note: x.note.replace(/[\t\n]+/g, ' ') })));
  });
});

describe('ids (R11)', () => {
  it('never repeat, also across a counter wrap within one millisecond', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200_000; i++) seen.add(newId('p'));
    expect(seen.size).toBe(200_000);
    expect(newId('p')).toMatch(/^p[0-9a-z]+-[0-9a-z]+-[0-9a-z]{10}$/);
  });
});

describe('band and sides go together (W3)', () => {
  it('a band with no side marks all four; sides with no band take the default band', () => {
    expect(bandRule({ band: 'pvc2', sides: none }, 'pvc04')).toEqual({ band: 'pvc2', sides: all });
    expect(bandRule({ band: '', sides: { ...none, l1: true } }, 'pvc04')).toEqual({ band: 'pvc04', sides: { ...none, l1: true } });
    expect(bandRule({ band: '', sides: { ...none, l1: true } }, '')).toEqual({ band: '', sides: none });
  });

  it('for rows: picking a band, setting sides, clearing either', () => {
    let p = addMaterial(newProject(settings), settings.materials[2]);
    p = { ...p, parts: [{ ...newPartRow('ply9', 'along'), length: 1, width: 1, qty: 1 }] };
    const id = p.parts[0].id;
    p = setPartsBand(p, [id], 'pvc2');
    expect(p.parts[0].sides).toEqual(all);
    p = setPartsSides(p, [id], { ...none, w1: true }, 'pvc04');
    expect(p.parts[0]).toMatchObject({ band: 'pvc2', sides: { ...none, w1: true } });
    p = setPartsSides(p, [id], none, 'pvc04');
    expect(p.parts[0]).toMatchObject({ band: '', sides: none });
    p = setPartsSides(p, [id], { ...none, l2: true }, 'pvc04');
    expect(p.parts[0]).toMatchObject({ band: 'pvc04', sides: { ...none, l2: true } });
    p = setPartsBand(p, [id], '');
    expect(p.parts[0]).toMatchObject({ band: '', sides: none });
  });

  it('paste: sides without a band column take the default band; an unknown band marks no side', () => {
    const p = addMaterial(newProject(settings), settings.materials[2]);
    const r = parsePaste('Довжина\tШирина\tКількість\tКромки\n600\t400\t1\tД Д\n');
    if (r.kind !== 'rows') throw new Error(r.kind);
    expect(insertPasted(p, r.rows, settings, 'ply9').project.parts[0]).toMatchObject({ band: settings.bands[0].id });
    const u = parsePaste('Довжина\tШирина\tКількість\tКромка\tКромки\n600\t400\t1\tНевідома\tД Д\n');
    if (u.kind !== 'rows') throw new Error(u.kind);
    expect(insertPasted(p, u.rows, settings, 'ply9').project.parts[0]).toMatchObject({ band: '', sides: none });
  });
});

describe('rows that are not ready (R6, R10)', () => {
  it('a row whose material is not in the project counts as not ready', () => {
    const p = addMaterial(newProject(settings), settings.materials[2]);
    const ok = { ...newPartRow('ply9', 'along'), length: 600, width: 400, qty: 1 };
    expect(partIsIncomplete(ok, p)).toBe(false);
    expect(partIsIncomplete({ ...ok, material: 'gone' }, p)).toBe(true);
    expect(partIsIncomplete({ ...ok, qty: null }, p)).toBe(true);
    expect(partIsIncomplete(newPartRow('gone', 'along'), p)).toBe(false);
  });
});
