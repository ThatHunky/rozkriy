import { describe, expect, it } from 'vitest';
import { exportFileName } from '../src/lib/format';

const at = new Date(2026, 11, 21, 9, 5, 7);
const job = (title = '', order = '', client = '') => ({ title, order, client });

describe('exportFileName', () => {
  it('names the job and the calculation time', () => {
    expect(exportFileName(job('Кухня', '1234', 'Петренко'), null, 'pdf', at)).toBe('Кухня 1234 Петренко 21.12.2026 09-05-07.pdf');
  });
  it('prefers the project file name', () => {
    expect(exportFileName(job('Кухня'), 'D:\\Заказы\\шафа-купе.wwcut', 'xlsx', at)).toBe('шафа-купе 21.12.2026 09-05-07.xlsx');
  });
  it('falls back to «Розкрій» and never repeats a word', () => {
    expect(exportFileName(job(), null, 'pdf', at)).toBe('Розкрій 21.12.2026 09-05-07.pdf');
    expect(exportFileName(job('1234', '1234'), null, 'pdf', null)).toBe('1234.pdf');
  });
  it('drops what Windows forbids in a name, and trailing dots', () => {
    expect(exportFileName(job('A/B: "C"?.'), null, 'wwcut', null)).toBe('A B C.wwcut');
  });
  it('never proposes a Windows device name or half an emoji', () => {
    expect(exportFileName(job('NUL'), null, 'wwcut', null)).toBe('NUL_.wwcut');
    expect(exportFileName(job('com1'), null, 'pdf', null)).toBe('com1_.pdf');
    const name = exportFileName(job(`${'x'.repeat(59)}😀😀`), null, 'pdf', null);
    expect(name).toBe(`${'x'.repeat(59)}😀.pdf`);
  });
  it('tells two calculations of the same minute apart by the second', () => {
    const a = exportFileName(job('Кухня'), null, 'pdf', new Date(2026, 11, 21, 9, 5, 7));
    const b = exportFileName(job('Кухня'), null, 'pdf', new Date(2026, 11, 21, 9, 5, 48));
    expect(a).toBe('Кухня 21.12.2026 09-05-07.pdf');
    expect(b).toBe('Кухня 21.12.2026 09-05-48.pdf');
    // Nothing Windows forbids in a file name, the time included.
    expect(a).not.toMatch(/[\\/:*?"<>|]/);
  });
  it('keeps a long name short', () => {
    expect(exportFileName(job('x'.repeat(100)), null, 'pdf', null)).toBe(`${'x'.repeat(60)}.pdf`);
  });
});
