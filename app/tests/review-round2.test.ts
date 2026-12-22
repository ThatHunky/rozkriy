import { describe, expect, it } from 'vitest';
import { lengthIsLong, newProject, seedSettings } from '../src/lib/model';
import { isTableText, parsePaste, parseSideCounts, sidesFor } from '../src/lib/paste';
import { parseProject, serializeProject } from '../src/lib/project';
import { addMaterial, insertPasted, setPartField } from '../src/lib/reducers';
import { sidesText } from '../src/lib/report';

const settings = seedSettings();
const ply9 = settings.materials.find((m) => m.id === 'ply9')!;

describe('review round 2', () => {
  it('a «Кромки» column that marks no side means no band', () => {
    const r = parsePaste('Довжина\tШирина\tК-сть\tКромка\tКромки\r\n600\t400\t1\tПВХ 2 мм\t0\r\n600\t400\t1\tПВХ 2 мм\t\r\n600\t400\t1\tПВХ 2 мм\tД\r\n');
    if (r.kind !== 'rows') throw new Error(r.kind);
    const { project } = insertPasted(addMaterial(newProject(settings), ply9), r.rows, settings, 'ply9');
    expect(project.parts.map((p) => p.band !== '')).toEqual([false, false, true]);
    expect(project.parts[0].sides).toEqual({ l1: false, l2: false, w1: false, w2: false });
  });

  it('a band with no «Кромки» column still gets all four sides', () => {
    const r = parsePaste('Довжина\tШирина\tК-сть\tКромка\r\n600\t400\t1\tПВХ 2 мм\r\n');
    if (r.kind !== 'rows') throw new Error(r.kind);
    const { project } = insertPasted(addMaterial(newProject(settings), ply9), r.rows, settings, 'ply9');
    expect(project.parts[0].sides).toEqual({ l1: true, l2: true, w1: true, w2: true });
  });

  it('a one-row table with inch marks is still a table', () => {
    expect(isTableText('5"\t3"')).toBe(true);
    expect(isTableText('Фасад 12"\t600\t400\tДвері 3"')).toBe(true);
    expect(isTableText('"x\ty"')).toBe(false);
  });

  it('one rule for the long sides when a size is missing', () => {
    expect(lengthIsLong(null, 600)).toBe(true);
    const s = sidesFor(parseSideCounts('ДД')!, null, 600);
    expect(sidesText({ length: null, width: 600, sides: s } as never)).toBe('Д Д');
  });

  it('a note, client or order edit keeps the layout current', () => {
    let p = addMaterial(newProject(settings), ply9);
    p = { ...p, parts: [{ id: 'a', material: 'ply9', length: 600, width: 400, qty: 1, grain: 'any', band: '', sides: { l1: false, l2: false, w1: false, w2: false }, order: '', client: '', note: '' }] };
    p = { ...p, result: { stale: false } as never };
    expect(setPartField(p, 'a', 'note', 'шафа').result?.stale).toBe(false);
    expect(setPartField(p, 'a', 'length', 700).result?.stale).toBe(true);
  });

  it('a file row with a band and no side, or sides with no band, has no edging', () => {
    let p = addMaterial(newProject(settings), ply9);
    const row = { id: 'a', material: 'ply9', length: 600, width: 400, qty: 1, grain: 'any' as const, order: '', client: '', note: '' };
    p = { ...p, parts: [{ ...row, band: 'pvc2', sides: { l1: false, l2: false, w1: false, w2: false } }, { ...row, id: 'b', band: '', sides: { l1: true, l2: false, w1: false, w2: false } }] };
    const back = parseProject(serializeProject(p, []));
    expect(back.parts[0].band).toBe('');
    expect(back.parts[0].sides).toEqual({ l1: false, l2: false, w1: false, w2: false });
    expect(back.parts[1].sides).toEqual({ l1: false, l2: false, w1: false, w2: false });
  });

});
