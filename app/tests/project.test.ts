import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildJob } from '../src/lib/job';
import { FORMAT_VERSION, type Project, newProject, seedSettings } from '../src/lib/model';
import {
  ProjectFormatError,
  appendProject,
  appendedStockRows,
  parseProject,
  readSession,
  serializeProject,
  sessionText,
  usedBands,
} from '../src/lib/project';
import { addMaterial, addPartRow, addStockRow, setPartField, setUnlimited } from '../src/lib/reducers';

function sample(): Project {
  const s = seedSettings();
  let p = addMaterial(newProject(s), s.materials[2]);
  const r = addPartRow(p, s.materials[2].id, 'along');
  p = r.project;
  p = setPartField(p, r.id, 'length', 600);
  p = setPartField(p, r.id, 'width', 400.5);
  p = setPartField(p, r.id, 'qty', 3);
  p = setPartField(p, r.id, 'band', 'pvc2');
  p = setPartField(p, r.id, 'sides', { l1: true, l2: false, w1: true, w2: false });
  p = setPartField(p, r.id, 'client', 'Іван');
  return { ...p, title: 'Шафа', order: '42' };
}

describe('project file', () => {
  it('round-trips through save and load', () => {
    const p = sample();
    const back = parseProject(serializeProject(p));
    expect(back).toEqual(p);
  });

  it('keeps the last calculation', () => {
    const p = sample();
    const job = buildJob(p, 'Normal');
    const withResult: Project = {
      ...p,
      result: {
        job,
        effort: 'Normal',
        computedAt: '2026-12-18T10:00:00.000Z',
        solution: {
          patterns: [],
          unplaced: [],
          stock_use: [],
          materials: [],
          totals: {} as never,
          stopped_early: false,
          nodes_used: 0,
        },
        unplaced: [{ part: p.parts[0].id, quantity: 1, reason: 'Manual' }],
        stale: false,
        numbers: { [p.parts[0].id]: 1 },
      },
    };
    const back = parseProject(serializeProject(withResult));
    expect(back.result).toEqual(withResult.result);
    // The session puts in the kept text of the result: the same text as a plain JSON.stringify,
    // also when the result object is met again after an edit of a note.
    for (const q of [withResult, { ...withResult, parts: [{ ...withResult.parts[0], note: 'нова' }] }]) {
      const text = sessionText(q, 'C:/a.wwcut', true);
      const plain = JSON.parse(text);
      expect(plain.project.result).toEqual(withResult.result);
      expect(text).toBe(JSON.stringify({ project: { ...plain.project }, filePath: 'C:/a.wwcut', dirty: true }));
      expect(readSession(text).project).toEqual(q);
    }
  });

  it('drops a damaged calculation instead of opening a broken layout', () => {
    const d = JSON.parse(serializeProject(sample()));
    d.result = { job: { parts: [], stock: [] }, solution: { patterns: [] } };
    expect(parseProject(JSON.stringify(d)).result).toBeNull();
  });

  it('writes the format version and the app name', () => {
    const d = JSON.parse(serializeProject(sample()));
    expect(d.format_version).toBe(FORMAT_VERSION);
    expect(d.app).toBe('rozkriy');
  });

  it('refuses a file from a newer version and a file that is not a project', () => {
    expect(() => parseProject(JSON.stringify({ format_version: FORMAT_VERSION + 1 }))).toThrow(ProjectFormatError);
    expect(() => parseProject('{"x":1}')).toThrow(ProjectFormatError);
    expect(() => parseProject('not json')).toThrow(ProjectFormatError);
  });

  it('fills defaults for missing fields', () => {
    const p = parseProject(JSON.stringify({ format_version: 1, parts: [{ id: 'a', material: 'm', length: 10 }] }));
    expect(p.parts[0]).toMatchObject({ id: 'a', width: null, qty: null, grain: 'along', band: '' });
    expect(p.options).toEqual({ minStrip: 0, trimIncludesKerf: true });
    expect(p.result).toBeNull();
  });

  it('reads the review project made from the real 9 mm job', () => {
    const text = readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8');
    const p = parseProject(text);
    expect(p.parts).toHaveLength(36);
    expect(p.parts.every((x) => x.grain === 'any')).toBe(true);
    expect(p.stock[0].rows[0].trim).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });
});

describe('append («Додати»)', () => {
  it('appends rows with new ids and marks the result stale', () => {
    const a = sample();
    const b = sample();
    const joined = appendProject({ ...a, result: null }, b);
    expect(joined.parts).toHaveLength(2);
    expect(new Set(joined.parts.map((x) => x.id)).size).toBe(2);
    expect(joined.materials).toHaveLength(1);
    expect(joined.title).toBe('Шафа');
  });

  it('brings a material the project lacks, with its stock', () => {
    const s = seedSettings();
    const a = addMaterial(newProject(s), s.materials[0]);
    const b = sample();
    const joined = appendProject(a, b);
    expect(joined.materials.map((m) => m.id)).toEqual([s.materials[0].id, s.materials[2].id]);
    expect(joined.stock.map((x) => x.material)).toEqual([s.materials[0].id, s.materials[2].id]);
  });

  it("appends the other file's stock rows for a material both have (T4)", () => {
    const m = seedSettings().materials[2];
    const a = addStockRow(sample(), m.id, m).project;
    let b = addStockRow(sample(), m.id, m).project;
    b = addStockRow(b, m.id, { ...m, length: 1000, width: 500 }).project;
    b = setUnlimited(b, m.id, false);
    const joined = appendProject(a, b);
    const rows = joined.stock.find((x) => x.material === m.id)!.rows;
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    expect(rows[2]).toMatchObject({ length: 1000, width: 500 });
    expect(joined.stock.find((x) => x.material === m.id)!.unlimited).toBe(false);
    expect(appendedStockRows(b)).toBe(2);
    // «скільки потрібно» stays on only when both files have it
    expect(appendProject(a, setUnlimited(b, m.id, true)).stock.find((x) => x.material === m.id)!.unlimited).toBe(true);
  });
});

describe('band types in the file (W2)', () => {
  it('carries the band types its rows use and reads them back', () => {
    const p = sample();
    const bands = usedBands(p, seedSettings().bands);
    expect(bands.map((b) => b.id)).toEqual(['pvc2']);
    const back = parseProject(serializeProject(p, bands));
    expect(back.bands).toEqual(bands);
    expect({ ...back, bands: undefined }).toEqual(p);
  });

  it('writes compact JSON (T15)', () => {
    expect(serializeProject(sample())).not.toContain('\n');
  });
});

describe('the session file (R2, T15)', () => {
  it('holds the project as a value with the file path and the dirty flag', () => {
    const p = sample();
    const text = sessionText(p, 'C:/a.wwcut', true);
    expect(JSON.parse(text).project.format_version).toBe(FORMAT_VERSION);
    const s = readSession(text);
    expect(s).toEqual({ project: p, filePath: 'C:/a.wwcut', dirty: true });
    expect(readSession(sessionText(p, null, false)).dirty).toBe(false);
  });

  it('reads the older form, a project string without the flag, as unsaved', () => {
    const p = sample();
    const s = readSession(JSON.stringify({ project: serializeProject(p), filePath: 'C:/a.wwcut' }));
    expect(s).toEqual({ project: p, filePath: 'C:/a.wwcut', dirty: true });
  });

  it('refuses a damaged session', () => {
    expect(() => readSession('')).toThrow(ProjectFormatError);
    expect(() => readSession('{"project": {"format_version": 99}}')).toThrow(ProjectFormatError);
  });
});
