// Text the printout's own font has no letters for (Chinese, Japanese, Korean, Thai, Hindi, Arabic),
// set by the web view, which has the system's fonts and joins and orders their letters, and put on
// the page as a sharp one-colour stencil. Such text looks as the computer's fonts do and cannot be
// searched for in the PDF; bundled fonts for all of them would be some 60 MB.

import { i18n } from './i18n.svelte';

/** The height the text is drawn at, px: 920 dpi in the tables, 430 in the largest heading. */
const EM = 96;
/** Room around the letters, in ems: marks above and below, a slanted first letter. */
const ABOVE = 1.25;
const BELOW = 0.6;
const SIDE = 0.15;

export interface Stencil {
  /** One bit a pixel, rows padded to whole bytes, 0 where there is ink. */
  bits: Uint8Array;
  cols: number;
  rows: number;
  /** The picture's place around the start of the baseline, in ems. */
  left: number;
  bottom: number;
  width: number;
  height: number;
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
let context: Context | null | undefined;

function canvas(): Context | null {
  if (context === undefined) {
    context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  }
  return context;
}

/** Whether there is a web view to draw with (not in the tests, which run without a page). */
export const canPaint = (): boolean => canvas() !== null;

/** The screen's own fonts (app.css), which go by the language. */
let fonts = { lang: '', family: '' };

function prepare(c: Context, bold: boolean) {
  if (fonts.lang !== i18n.lang) fonts = { lang: i18n.lang, family: getComputedStyle(document.documentElement).fontFamily };
  c.font = `${bold ? 700 : 400} ${EM}px ${fonts.family}`;
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  c.direction = i18n.rtl ? 'rtl' : 'ltr';
}

/** The width of a text in ems. */
export function paintedWidth(text: string, bold: boolean): number {
  const c = canvas()!;
  prepare(c, bold);
  return c.measureText(text).width / EM;
}

export function paint(text: string, bold: boolean): Stencil {
  const c = canvas()!;
  const cols = Math.ceil((paintedWidth(text, bold) + 2 * SIDE) * EM);
  const rows = Math.ceil((ABOVE + BELOW) * EM);
  c.canvas.width = cols;
  c.canvas.height = rows;
  prepare(c, bold);
  c.fillStyle = '#000';
  c.fillText(text, SIDE * EM, ABOVE * EM);
  const { data } = c.getImageData(0, 0, cols, rows);
  const stride = Math.ceil(cols / 8);
  const bits = new Uint8Array(stride * rows).fill(0xff);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (data[(y * cols + x) * 4 + 3] > 127) bits[y * stride + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return { bits, cols, rows, left: -SIDE, bottom: -(rows / EM - ABOVE), width: cols / EM, height: rows / EM };
}
