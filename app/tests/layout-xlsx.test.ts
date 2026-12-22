import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildJob, fullSheetStockId, partNumbers } from '../src/lib/job';
import type { CalcResult, Project } from '../src/lib/model';
import { seedSettings } from '../src/lib/model';
import { parseProject } from '../src/lib/project';
import { buildWorkbook } from '../src/lib/report';
import { testEngine } from './engine';

async function calculated(project: Project): Promise<CalcResult> {
  const job = buildJob(project, 'Normal');
  const solution = await testEngine().solve(job);
  return { job, effort: 'Normal', computedAt: '2026-12-18T10:00:00.000Z', solution, unplaced: solution.unplaced, stale: false, numbers: partNumbers(project) };
}

describe('the XLSX export', () => {
  it('has the stock, numeric sheet numbers, band totals and no total row for one material', async () => {
    const base = parseProject(readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8'));
    const project = { ...base, parts: base.parts.map((p, i) => (i % 4 ? p : { ...p, band: 'pvc04', sides: { l1: true, l2: true, w1: false, w2: false } })) };
    const result = await calculated(project);
    const book = buildWorkbook(project, result, seedSettings());
    const sheet = (name: string) => book.sheets.find((s) => s.name === name)!;
    expect(book.sheets.map((s) => s.name)).toEqual(['Деталі', 'Листи', 'Розміщення', 'Підсумок', 'Кромка']);

    // Stock: the material's «as many as needed» full sheets, with how many were used.
    const stock = sheet('Листи');
    const full = stock.rows.find((r) => r[3] === 'скільки потрібно')!;
    const used = result.solution.stock_use.find((u) => u.stock === fullSheetStockId(project.materials[0].id))!.used;
    expect(full[5]).toBe(used);
    expect(used).toBeGreaterThan(0);

    // Allocation: a number to sort by, the range beside it.
    const alloc = sheet('Розміщення');
    expect(alloc.columns.slice(0, 2).map((c) => c.header)).toEqual(['Лист №', 'Листи']);
    for (const r of alloc.rows) {
      expect(typeof r[0]).toBe('number');
      expect(String(r[1]).startsWith(String(r[0]))).toBe(true);
    }

    // One material: its row is the total, no «Разом» repeating it.
    expect(sheet('Підсумок').rows.map((r) => r[0])).not.toContain('Разом');
    expect(sheet('Підсумок').rows).toHaveLength(1);

    const bands = sheet('Кромка');
    expect(bands.rows).toHaveLength(result.solution.totals.band_length.length);
    expect(bands.rows[0][0]).toBe('ПВХ 0,4 мм');
    expect(bands.rows[0][1]).toBeGreaterThan(0);
  }, 60_000);
});
