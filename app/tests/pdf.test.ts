import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildJob, partNumbers } from '../src/lib/job';
import { seedSettings } from '../src/lib/model';
import { buildPdf } from '../src/lib/pdf';
import { parseProject } from '../src/lib/project';
import { testEngine } from './engine';

const font = (name: string) => new Uint8Array(readFileSync(new URL(`../src/assets/fonts/${name}`, import.meta.url)));

describe('the PDF printout', () => {
  it('draws every sheet and the summary of the real 9 mm job, fonts embedded', async () => {
    const project = parseProject(readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8'));
    const job = buildJob(project, 'Normal');
    const solution = await testEngine().solve(job);
    const result = { job, effort: 'Normal' as const, computedAt: '2026-12-18T10:00:00.000Z', solution, unplaced: solution.unplaced, stale: false, numbers: partNumbers(project) };
    const fonts = { regular: font('NotoSans-Regular.ttf'), bold: font('NotoSans-Bold.ttf') };
    for (const perPage of [1, 2] as const) {
      const t0 = Date.now();
      const bytes = await buildPdf({ project: { ...project, result }, result, settings: seedSettings(), perPage }, fonts);
      console.log(`perPage ${perPage}: ${Date.now() - t0} ms, ${bytes.length} bytes`);
      const doc = await PDFDocument.load(bytes);
      const sheets = solution.patterns.length;
      expect(doc.getPageCount()).toBeGreaterThanOrEqual(Math.ceil(sheets / perPage) + 1);
      const [w, h] = [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()];
      expect(Math.round((w * 25.4) / 72)).toBe(210);
      expect(Math.round((h * 25.4) / 72)).toBe(297);
      // Two embedded subset fonts (about 130 KB each) and the drawings.
      expect(bytes.length).toBeLessThan(2_000_000);
      if (perPage === 1) writeOut(bytes);
    }
  }, 60_000);

  it('keeps a summary with many unplaced parts on one page', async () => {
    const base = parseProject(readFileSync(new URL('../../docs/review/2026-12-mvp/real-plywood-9mm.wwcut', import.meta.url), 'utf8'));
    // Two sheets for 236 parts: most of them stay unplaced.
    const project = { ...base, stock: base.stock.map((m) => ({ ...m, unlimited: false, rows: [{ ...m.rows[0], qty: 2 }] })) };
    const job = buildJob(project, 'Normal');
    const solution = await testEngine().solve(job);
    expect(solution.unplaced.length).toBeGreaterThan(12);
    const result = { job, effort: 'Normal' as const, computedAt: '2026-12-18T10:00:00.000Z', solution, unplaced: solution.unplaced, stale: false, numbers: partNumbers(project) };
    const bytes = await buildPdf({ project: { ...project, result }, result, settings: seedSettings(), perPage: 2 }, { regular: font('NotoSans-Regular.ttf'), bold: font('NotoSans-Bold.ttf') });
    const doc = await PDFDocument.load(bytes);
    // The sheets (a full sheet's tables may continue on another page) and one summary page.
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(Math.ceil(solution.patterns.length / 2) + 1);
    expect(doc.getPageCount()).toBeLessThanOrEqual(solution.patterns.length * 2 + 1);
    const out = process.env.ROZKRIY_PDF_OUT2;
    if (out) writeFileSync(out, bytes);
  }, 60_000);
});

function writeOut(bytes: Uint8Array) {
  const out = process.env.ROZKRIY_PDF_OUT;
  if (out) writeFileSync(out, bytes);
}
