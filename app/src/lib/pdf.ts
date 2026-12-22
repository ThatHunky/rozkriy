// The sawyer's printout and the client's PDF (SPEC 6.3), made here from the layout data and the
// same on every system: no browser print engine is involved. A4 pages, laid out in millimetres by
// lib/print (so the page numbers are known in advance), drawn with pdf-lib; the font (Noto Sans,
// OFL) is embedded, so Cyrillic prints anywhere. «Друк» opens these same pages.
//
// Speed: the fonts are cut down at build time (assets/fonts/subset_fonts.py: the characters a
// printout can need, no hinting, no OpenType layout tables), each distinct string is measured and
// encoded once per font, and the work yields to the window between pages so it can paint.

import { keepSizes, tr } from './i18n.svelte';
import fontkit from '@pdf-lib/fontkit';
import {
  type PDFFont,
  type PDFHexString,
  type PDFName,
  type PDFPage,
  type PDFRef,
  PDFDocument,
  type RGB,
  beginText,
  concatTransformationMatrix,
  drawObject,
  endText,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setFontAndSize,
  setTextMatrix,
  showText,
} from 'pdf-lib';
import type { EPart, EPattern, EPlacement } from './engine-types';
import { cutCells, dateText, m, m2, mm, pct, size, stageLabel } from './format';
import type { CalcResult, PartRow, Project, Settings } from './model';
import { CONTENT_W, HEAD_H, PAGE, ROW_H, SLOT_HEADER_H, type CutRow, type PrintPage, type Slot, cutRows, paginate, slotHeight } from './print';
import { bandName, materialName, numberSheets, sheetLabel, sheetParts, sidesShort } from './report';
import { UNPLACED_TEXT } from './texts';
import { CUT_COLOR } from './catalogue';
import { canPaint, paint, paintedWidth } from './pdf-canvas';
import regularUrl from '../assets/fonts/NotoSans-Regular.ttf?url';
import boldUrl from '../assets/fonts/NotoSans-Bold.ttf?url';

export interface PdfFonts {
  regular: Uint8Array;
  bold: Uint8Array;
}

export interface PdfInput {
  project: Project;
  result: CalcResult;
  settings: Settings;
  perPage: 1 | 2;
}

const PT = 72 / 25.4;
const C = {
  text: rgb(0.14, 0.13, 0.12),
  muted: rgb(0.43, 0.4, 0.36),
  line: rgb(0.8, 0.77, 0.72),
  accent: rgb(0.18, 0.36, 0.31),
  stage: rgb(0.94, 0.92, 0.88),
  sheet: rgb(0.98, 0.97, 0.95),
  trim: rgb(0.9, 0.88, 0.84),
  waste: rgb(0.96, 0.95, 0.92),
  wood: rgb(0.91, 0.81, 0.61),
  woodEdge: rgb(0.54, 0.42, 0.2),
  // The screen's colour (catalogue.CUT_COLOR): no band's mark is drawn in it.
  cut: hex(CUT_COLOR),
};

function hex(color: string | undefined): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(color ?? '');
  if (!m) return rgb(0.75, 0.22, 0.17);
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Line and paragraph breaks and tabs: printed as a space, the printout's text is one line. */
const BREAKS = /[\t\r\n\u2028\u2029]/;
/** Characters that print nothing: the byte order mark, zero-width spaces and joiners, the word
 *  joiner and the variation selectors (an emoji's U+FE0F). Dropped, not shown as «?». */
const INVISIBLE = /[\uFEFF\u200B-\u200D\u2060\u2066-\u2069\uFE00-\uFE0F]/;

/** Those of them that join letters or keep a size in order (i18n.keepSizes): text the web view draws
 *  needs them. */
const JOINING = /[\u200C\u200D\u2066-\u2069]/;

/** A letter, mark, digit or sign («㈱», «㎜», «＝») of a script the font may lack, which the web view
 *  can draw instead (pdf-canvas). Not a pictograph: a one-colour emoji is a blot. */
const LETTER = /(?!\p{Extended_Pictographic})[\p{L}\p{M}\p{N}\p{P}\p{S}]/u;

/** One embedded font: every distinct string is laid out once for its width and once for its
 *  glyphs, however often it is measured or drawn (pdf-lib lays a string out on every call). */
export class FontCache {
  private readonly widths = new Map<string, number>();
  private readonly cleaned = new Map<string, string>();
  private readonly foreigns = new Map<string, boolean>();
  private readonly stencils = new Map<string, { ref: PDFRef; left: number; bottom: number; width: number; height: number }>();
  private chars: Set<number> | null = null;

  constructor(
    readonly font: PDFFont,
    private readonly bold = false,
  ) {
    const encode = font.encodeText.bind(font);
    const encoded = new Map<string, PDFHexString>();
    font.encodeText = (text: string) => {
      let hex = encoded.get(text);
      if (!hex) {
        hex = encode(text);
        encoded.set(text, hex);
      }
      return hex;
    };
  }

  /** Whether the text has letters this font lacks and the web view can draw. */
  foreign(text: string): boolean {
    let f = this.foreigns.get(text);
    if (f === undefined) {
      const chars = (this.chars ??= new Set(this.font.getCharacterSet()));
      f = canPaint() && [...text].some((ch) => LETTER.test(ch) && !chars.has(ch.codePointAt(0)!));
      this.foreigns.set(text, f);
    }
    return f;
  }

  /** A foreign text as a stencil in the document, made once for every size and colour. */
  stencil(doc: PDFDocument, text: string) {
    let found = this.stencils.get(text);
    if (!found) {
      const { bits, cols, rows, ...place } = paint(text, this.bold);
      const image = doc.context.flateStream(bits, { Type: 'XObject', Subtype: 'Image', Width: cols, Height: rows, ImageMask: true, BitsPerComponent: 1 });
      this.stencils.set(text, (found = { ref: doc.context.register(image), ...place }));
    }
    return found;
  }

  /** The text as this font prints it: breaks and tabs become spaces, invisible characters go, and
   *  a character the font has no glyph for (an emoji, a script the subset leaves out
   *  where nothing can draw it) becomes «?» instead of a box. Goes by code point, so an emoji is one «?». */
  clean(text: string): string {
    let c = this.cleaned.get(text);
    if (c === undefined) {
      const chars = (this.chars ??= new Set(this.font.getCharacterSet()));
      c = '';
      for (const ch of text) {
        if (BREAKS.test(ch)) c += ' ';
        else if (INVISIBLE.test(ch)) c += JOINING.test(ch) ? ch : '';
        else if (chars.has(ch.codePointAt(0)!) || (LETTER.test(ch) && canPaint())) c += ch;
        // A space of another width (the full one of Japanese) is a space.
        else c += /\p{Zs}/u.test(ch) ? ' ' : '?';
      }
      if (!this.foreign(c)) c = c.replace(/[\u200C\u200D\u2066-\u2069]/g, '');
      this.cleaned.set(text, c);
    }
    return c;
  }

  /** Width in points of the text as printed (`clean`); it grows in proportion to the font size. */
  width(text: string, sizePt: number): number {
    let w = this.widths.get(text);
    if (w === undefined) {
      const clean = this.clean(text);
      w = this.foreign(clean) ? paintedWidth(clean, this.bold) : this.font.widthOfTextAtSize(clean, 1000) / 1000;
      this.widths.set(text, w);
    }
    return w * sizePt;
  }
}

/** Cuts a text to a width with an ellipsis: the longest start of it that fits with «…» after it
 *  (at least one character). `width` must grow with the length, as text widths do. */
export function fitText(s: string, maxW: number, width: (t: string) => number): string {
  if (width(s) <= maxW) return s;
  let lo = 1;
  let hi = s.length - 1;
  const fits = (n: number) => width(`${s.slice(0, n).trimEnd()}…`) <= maxW;
  if (hi < lo || !fits(lo)) return `${s.slice(0, 1)}…`;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, lo).trimEnd()}…`;
}

/** The end of a name that must not be lost: its size with the thickness before it, or the thickness
 *  alone, in the units the names are written with (tests/pdf-names.test.ts). */
const NAME_SIZE = (() => {
  const n = String.raw`\d+(?:[.,]\d+)?`;
  const unit = String.raw`\s*(?:мм|mm|مم|มม\.|मिमी)`;
  return new RegExp(`(?:(?:${n}${unit}[,،\\s]+)?${n}\\s*[×xх]\\s*${n}(?:${unit})?|${n}${unit})$`, 'u');
})();

/** A material's name cut to a width without cutting its size: «Столярна плита шпон. г… 19 мм
 *  2800×2070». A name with no size at its end is cut as any text. */
export function fitName(name: string, maxW: number, width: (t: string) => number): string {
  if (width(name) <= maxW) return name;
  // Cut without the marks that hold a size in order in Arabic (keepSizes), which go back in below.
  const s = name.replace(/[\u2066-\u2069]/g, '');
  return keepSizes(fitPlainName(s, maxW, width));
}

function fitPlainName(s: string, maxW: number, width: (t: string) => number): string {
  const tail = NAME_SIZE.exec(s);
  if (!tail || tail.index === 0) return fitText(s, maxW, width);
  const end = ` ${tail[0]}`;
  const head = s.slice(0, tail.index).trimEnd();
  if (width(`${head.slice(0, 1)}…${end}`) > maxW) return fitText(s, maxW, width);
  return `${fitText(head, maxW - width(end), width)}${end}`;
}

/** One page with millimetre coordinates from the top-left corner. */
class Sheet {
  /** The page's resource name of each font. pdf-lib's drawText adds a new name for every string
   *  drawn in a font passed to it, thousands per page; one per font is enough. */
  private readonly keys = new Map<FontCache, PDFName>();
  private readonly images = new Map<PDFRef, PDFName>();

  constructor(
    readonly page: PDFPage,
    readonly f: { r: FontCache; b: FontCache },
  ) {}

  private fontKey(f: FontCache): PDFName {
    let key = this.keys.get(f);
    if (!key) {
      key = this.page.node.newFontDictionary(f.font.name, f.font.ref);
      this.keys.set(f, key);
    }
    return key;
  }

  /** One line of text at a point in PDF units (`turned`: running upwards, 90° anticlockwise), as
   *  the font prints it (`FontCache.clean`). */
  draw(t: string, xPt: number, yPt: number, sizePt: number, f: FontCache, color: RGB, turned = false) {
    const text = f.clean(t);
    if (!turned && f.foreign(text)) {
      const { ref, left, bottom, width, height } = f.stencil(this.page.doc, text);
      let key = this.images.get(ref);
      if (!key) this.images.set(ref, (key = this.page.node.newXObject('Text', ref)));
      this.page.pushOperators(
        pushGraphicsState(),
        setFillingColor(color),
        concatTransformationMatrix(width * sizePt, 0, 0, height * sizePt, xPt + left * sizePt, yPt + bottom * sizePt),
        drawObject(key),
        popGraphicsState(),
      );
      return;
    }
    this.page.pushOperators(
      pushGraphicsState(),
      beginText(),
      setFillingColor(color),
      setFontAndSize(this.fontKey(f), sizePt),
      turned ? setTextMatrix(0, 1, -1, 0, xPt, yPt) : setTextMatrix(1, 0, 0, 1, xPt, yPt),
      showText(f.font.encodeText(text)),
      endText(),
      popGraphicsState(),
    );
  }

  private y(top: number): number {
    return (PAGE.h - top) * PT;
  }

  width(text: string, sizePt: number, bold = false): number {
    return (bold ? this.f.b : this.f.r).width(text, sizePt) / PT;
  }

  /** Text with its baseline placed so that `top` is the top of a line of `sizePt`. One too wide for
   *  `maxW` is set smaller, down to `minPt` where given, and only then cut. */
  text(s: string, x: number, top: number, sizePt: number, o: { bold?: boolean; color?: RGB; align?: 'left' | 'right' | 'center'; maxW?: number; minPt?: number } = {}) {
    // Composed form: a letter typed as a base and a combining mark (й, ї) has its own glyph. Then
    // what the font prints of it, before it is cut to a width: a «?» is measured as a «?».
    let t = (o.bold ? this.f.b : this.f.r).clean(s.normalize('NFC'));
    if (o.maxW !== undefined) {
      if (o.minPt !== undefined) {
        const fits = Math.floor(((sizePt * o.maxW) / this.width(t, sizePt, o.bold)) * 10) / 10;
        const pt = Math.max(o.minPt, Math.min(sizePt, fits));
        // On the baseline of the line it stands in.
        top += ((sizePt - pt) * 0.8) / PT;
        sizePt = pt;
      }
      t = this.fit(t, sizePt, o.maxW, o.bold);
    }
    const w = this.width(t, sizePt, o.bold);
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    this.draw(t, left * PT, this.y(top + (sizePt * 0.8) / PT), sizePt, o.bold ? this.f.b : this.f.r, o.color ?? C.text);
  }

  /** Cuts a text to a width with an ellipsis. */
  fit(s: string, sizePt: number, maxW: number, bold = false): string {
    return fitText(s, maxW, (t) => this.width(t, sizePt, bold));
  }

  rect(x: number, top: number, w: number, h: number, o: { fill?: RGB; stroke?: RGB; width?: number; dash?: number[] }) {
    this.page.drawRectangle({
      x: x * PT,
      y: this.y(top + h),
      width: w * PT,
      height: h * PT,
      color: o.fill,
      borderColor: o.stroke,
      borderWidth: o.stroke ? (o.width ?? 0.2) * PT : 0,
      borderDashArray: o.dash?.map((d) => d * PT),
    });
  }

  line(x1: number, y1: number, x2: number, y2: number, color: RGB, width: number, dash?: number[]) {
    this.page.drawLine({
      start: { x: x1 * PT, y: this.y(y1) },
      end: { x: x2 * PT, y: this.y(y2) },
      thickness: width * PT,
      color,
      dashArray: dash?.map((d) => d * PT),
    });
  }

  /** An SVG path in millimetres, its origin at (x, top). */
  path(d: string, x: number, top: number, color: RGB, width: number) {
    // pdf-lib scales the path before it sets the line width, so the width is in millimetres too.
    this.page.drawSvgPath(d, { x: x * PT, y: this.y(top), scale: PT, borderColor: color, borderWidth: width });
  }
}

interface Ctx {
  input: PdfInput;
  total: number;
  date: string;
  /** The job's parts by id. */
  parts: Map<string, EPart>;
}

let fontCache: Promise<PdfFonts> | null = null;

/** The bundled fonts, fetched once from the app's own assets. */
export function pdfFonts(): Promise<PdfFonts> {
  fontCache ??= (async () => {
    const get = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());
    const [regular, bold] = await Promise.all([get(regularUrl), get(boldUrl)]);
    return { regular, bold };
  })();
  fontCache.catch(() => (fontCache = null));
  return fontCache;
}

export async function buildPdf(input: PdfInput, fonts: PdfFonts): Promise<Uint8Array> {
  const { project, result, settings, perPage } = input;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // Whole fonts, already cut down at build time: pdf-lib's own subsetting loses Cyrillic glyphs of
  // Noto Sans (seen on 2026-12-18).
  const r = new FontCache(await doc.embedFont(fonts.regular));
  const b = new FontCache(await doc.embedFont(fonts.bold), true);
  const title = project.title || tr`Карта розкрою`;
  doc.setTitle(title);
  doc.setAuthor(settings.company);
  doc.setCreator(tr`Розкрій`);
  doc.setProducer(tr`Розкрій`);
  doc.setCreationDate(new Date(result.computedAt || Date.now()));

  const groups = numberSheets(result.solution);
  const pages = paginate(
    groups.map((g) => ({ group: g, parts: sheetParts(g.pattern.placements, project.parts, result.numbers), cuts: cutRows(g.pattern.cuts) })),
    perPage,
  );
  const ctx: Ctx = { input, total: pages.length, date: dateText(result.computedAt), parts: new Map(result.job.parts.map((x) => [x.id, x])) };
  // The window gets a turn every few tens of milliseconds: it paints the busy overlay and stays
  // responsive while a long printout is drawn.
  let since = now();
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const s = new Sheet(doc.addPage([PAGE.w * PT, PAGE.h * PT]), { r, b });
    head(s, ctx);
    if (p.summary) summary(s, ctx, groups);
    else drawSlots(s, ctx, p);
    foot(s, ctx, i + 1, title);
    if (now() - since > 30) {
      await nextTask();
      since = now();
    }
  }
  return doc.save();
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The smallest size a «Кромка» cell is printed at on one line, pt. */
export const EDGE_MIN_PT = 6;
/** A table cell on two lines (a heading, a long band name): both fit one row. */
export const SMALL_PT = 5.6;

/** The smallest a long heading or band name is set, pt; one longer still is cut. */
const HEAD_MIN_PT = 4.5;

/** A cell drawn at its own size, on one line or two (two only at SMALL_PT or less). */
export interface TextCell {
  lines: string[];
  pt: number;
}

/** The «Кромка» cell, whole where it can be: the sides and the band's name on one line at the
 *  table's size; else on one line a little smaller (down to EDGE_MIN_PT); else on two lines at
 *  SMALL_PT, the sides and the first words on the first, or a little smaller still (HEAD_MIN_PT) so
 *  that a thickness at the end is not lost. Only a name too long even for that ends in «…». `width(text, pt)` in the same unit as `maxW`. */
export function edgeLines(sides: string, band: string, maxW: number, width: (t: string, pt: number) => number, pt = TABLE_PT): TextCell {
  const one = sides ? `${sides} ${band}` : band;
  const w = width(one, pt);
  if (w <= maxW) return { lines: [one], pt };
  // Text widths grow in proportion to the size; a hair is kept for rounding.
  const fitPt = Math.floor(((pt * maxW) / w) * 10) / 10;
  if (fitPt >= EDGE_MIN_PT) return { lines: [one], pt: fitPt };
  const small = (t: string) => width(t, SMALL_PT);
  const words = band.split(/\s+/).filter(Boolean);
  let first = sides;
  let i = 0;
  for (; i < words.length; i++) {
    const t = first ? `${first} ${words[i]}` : words[i];
    if (small(t) > maxW) break;
    first = t;
  }
  const rest = words.slice(i).join(' ');
  const least = Math.floor(((SMALL_PT * maxW) / Math.max(small(rest), 1e-6)) * 10) / 10;
  if (rest && least < SMALL_PT && least >= HEAD_MIN_PT) return { lines: first ? [first, rest] : [rest], pt: least };
  if (!first) return { lines: [fitText(rest, maxW, small)], pt: SMALL_PT };
  return { lines: rest ? [first, fitText(rest, maxW, small)] : [first], pt: SMALL_PT };
}

/** A column's heading: on one line at the table's size; else on two at SMALL_PT, broken where the
 *  longer line is shortest («Замовлення, / примітка»); else on one line as small as it must be. */
export function headLines(head: string, maxW: number, width: (t: string, pt: number) => number, pt = TABLE_PT): TextCell {
  if (width(head, pt) <= maxW) return { lines: [head], pt };
  let best: { lines: string[]; w: number } | null = null;
  for (const m of head.matchAll(/ /g)) {
    const lines = [head.slice(0, m.index), head.slice(m.index + 1)];
    const w = Math.max(...lines.map((t) => width(t, SMALL_PT)));
    if (!best || w < best.w) best = { lines, w };
  }
  if (best && best.w <= maxW) return { lines: best.lines, pt: SMALL_PT };
  const one = Math.floor(((pt * maxW) / width(head, pt)) * 10) / 10;
  if (!best || one >= SMALL_PT) return { lines: [head], pt: Math.max(HEAD_MIN_PT, one) };
  return { lines: best.lines, pt: Math.max(HEAD_MIN_PT, Math.floor(((SMALL_PT * maxW) / best.w) * 10) / 10) };
}

/** A text broken into lines at its spaces, or between any letters where its script writes none. */
export function wrapText(text: string, maxW: number, width: (t: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.match(/\S+\s*/gu) ?? []) {
    for (const piece of width(word.trimEnd()) > maxW ? [...word] : [word]) {
      if (line && width((line + piece).trimEnd()) > maxW) {
        lines.push(line.trimEnd());
        line = '';
      }
      line += piece;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function edgeCell(s: Sheet, part: PartRow | undefined, settings: Settings, w: number, sizePt: number): TextCell | string {
  if (!part?.band) return '';
  return edgeLines(sidesShort(part), bandName(settings, part.band).normalize('NFC'), w, (t, pt) => s.width(t, pt), sizePt);
}

function head(s: Sheet, ctx: Ctx) {
  const { project, settings } = ctx.input;
  const top = PAGE.margin;
  const job = [project.title || tr`Карта розкрою`, project.order && tr`замовлення ${project.order}`, project.client].filter(Boolean).join(' · ');
  s.text(settings.company, PAGE.margin, top, 9, { bold: true, color: C.accent, maxW: 40 });
  s.text(job, PAGE.w / 2, top, 9, { bold: true, align: 'center', maxW: 100 });
  s.text(ctx.date, PAGE.w - PAGE.margin, top, 9, { align: 'right' });
  s.line(PAGE.margin, top + 5.2, PAGE.w - PAGE.margin, top + 5.2, C.accent, 0.3);
}

function foot(s: Sheet, ctx: Ctx, n: number, title: string) {
  const top = PAGE.h - PAGE.bottom + 4;
  s.line(PAGE.margin, top - 1.5, PAGE.w - PAGE.margin, top - 1.5, C.line, 0.2);
  s.text(title, PAGE.margin, top, 7.5, { color: C.muted, maxW: 120 });
  s.text(tr`Сторінка ${n} з ${ctx.total}`, PAGE.w - PAGE.margin, top, 7.5, { color: C.muted, align: 'right' });
}

function drawSlots(s: Sheet, ctx: Ctx, page: PrintPage) {
  const { input } = ctx;
  const h = slotHeight(input.perPage);
  page.slots.forEach((slot, i) => drawSlot(s, ctx, slot, PAGE.margin + HEAD_H + i * (h + 4)));
}

function drawSlot(s: Sheet, ctx: Ctx, slot: Slot, top: number) {
  const { project, result, settings } = ctx.input;
  const p = slot.group.pattern;
  const x0 = PAGE.margin;
  const mat = result.job.materials.find((x) => x.id === p.material);
  const trim = {
    left: p.work_area.x,
    top: p.work_area.y,
    right: p.sheet_width - p.work_area.x - p.work_area.w,
    bottom: p.sheet_height - p.work_area.y - p.work_area.h,
  };

  // Heading: «Лист 4», ×N, continuation, then the sheet's data.
  const label = sheetLabel(slot.group);
  s.text(label, x0, top + 1, 13, { bold: true });
  let x = x0 + s.width(label, 13, true) + 3;
  if (p.copies > 1) {
    const t = `×${p.copies}`;
    const w = s.width(t, 10, true) + 3;
    s.rect(x, top + 1.4, w, 5.2, { fill: C.accent });
    s.text(t, x + 1.5, top + 1.8, 10, { bold: true, color: rgb(1, 1, 1) });
    x += w + 3;
  }
  if (slot.part > 0) s.text(tr`(продовження)`, x, top + 2.2, 10, { color: C.muted });
  const meta = tr`${materialName(project, p.material)} · лист ${size(p.sheet_width, p.sheet_height)} мм · обрізка ${mm(trim.left)}/${mm(trim.top)}/${mm(trim.right)}/${mm(trim.bottom)} мм (л/в/п/н) · пропил ${mm(mat?.kerf ?? 0)} мм · деталей ${p.stats.parts_count}`;
  s.text(meta, x0, top + 8.5, 8, { color: C.muted, maxW: CONTENT_W, minPt: 6 });

  let y = top + SLOT_HEADER_H;
  if (slot.part === 0) {
    drawSheet(s, ctx, p, x0, y, CONTENT_W, slot.drawingH, mat?.has_grain ?? false);
    y += slot.drawingH;
  }

  const colW = (CONTENT_W - 4) / 2;
  const cols = partCols();
  if (slot.parts.length) {
    table(
      s,
      x0,
      y,
      cols,
      slot.parts.map((l) => ({
        cells: [
          String(l.number),
          size(l.length * 10, l.width * 10),
          String(l.count),
          l.turned ? String(l.turned) : '',
          edgeCell(s, l.part, settings, cols[4].w - 2 * CELL_PAD, TABLE_PT),
          [l.part?.order, l.part?.client, l.part?.note].filter(Boolean).join(' · '),
        ],
      })),
    );
  }
  if (slot.cuts.length) {
    table(
      s,
      x0 + colW + 4,
      y,
      cutCols(),
      slot.cuts.map((row: CutRow) => {
        if (row.kind === 'stage') return { band: stageLabel(row.stage) };
        const c = cutCells(row.cut);
        return { cells: [String(row.n), c.piece, c.kind, c.offset, c.length] };
      }),
    );
  }
}

export interface Col {
  head: string;
  w: number;
  right?: boolean;
  /** A material's name: cut before its size, never through it (fitName). */
  name?: boolean;
  /** Set smaller, down to EDGE_MIN_PT, before anything is cut: what the sawyer sets the saw by. */
  shrink?: boolean;
}

/** The part list of a printed sheet, half the page wide. «№» and «Шт» hold three digits, «Кромка»
 *  the sides and a band name («2Д 2К ПВХ 0,4 мм»); «Замовлення» gets the rest. */
export const partCols = (): Col[] => [
  { head: tr`№`, w: 7 },
  { head: tr`Розмір, мм`, w: 23, right: true },
  { head: tr`Шт`, w: 7, right: true },
  { head: tr`Пов.`, w: 8, right: true },
  { head: tr`Кромка`, w: 26 },
  { head: tr`Замовлення, примітка`, w: (CONTENT_W - 4) / 2 - 71 },
];

/** The cut sequence beside it. */
export const cutCols = (): Col[] => [
  { head: tr`№`, w: 7 },
  { head: tr`Шматок, мм`, w: 24 },
  { head: tr`Різ`, w: 23, shrink: true },
  { head: tr`Відступ, мм`, w: 24, right: true, shrink: true },
  { head: tr`Довж.`, w: (CONTENT_W - 4) / 2 - 78, right: true },
];

/** The summary's table of materials, the page's width (190 mm). */
export const summaryCols = (): Col[] => [
  { head: tr`Матеріал`, w: 49.5, name: true },
  { head: tr`Листів`, w: 12, right: true },
  { head: tr`Площа листів, м²`, w: 26.5, right: true },
  { head: tr`Деталей`, w: 14.5, right: true },
  { head: tr`Площа деталей, м²`, w: 29, right: true },
  { head: tr`Відходи`, w: 14, right: true },
  { head: tr`Різи, м`, w: 12.5, right: true },
  { head: tr`Різів`, w: 9, right: true },
  { head: tr`Не розміщено`, w: 23, right: true },
];

type Row = { cells: (string | TextCell)[] } | { band: string };

export const TABLE_PT = 7.5;
export const CELL_PAD = 1;

function table(s: Sheet, x: number, top: number, cols: Col[], rows: Row[], sizePt = TABLE_PT) {
  const total = cols.reduce((a, c) => a + c.w, 0);
  const pad = CELL_PAD;
  const cell = (text: string, col: Col, cx: number, y: number, o: { bold?: boolean; color?: RGB; pt?: number } = {}) => {
    const pt = o.pt ?? sizePt;
    // A material's name is set smaller before anything of it is cut.
    const t = col.name ? fitName(text.normalize('NFC'), col.w - 2 * pad, (v) => s.width(v, EDGE_MIN_PT, o.bold)) : text;
    const minPt = col.shrink || col.name ? EDGE_MIN_PT : undefined;
    if (col.right) s.text(t, cx + col.w - pad, y, pt, { ...o, align: 'right', maxW: col.w - 2 * pad, minPt });
    else s.text(t, cx + pad, y, pt, { ...o, maxW: col.w - 2 * pad, minPt });
  };
  let cx = x;
  for (const c of cols) {
    const h = headLines(c.head, c.w - 2 * pad, (t, pt) => s.width(t, pt), sizePt);
    if (h.lines.length === 2) {
      h.lines.forEach((line, k) => cell(line, c, cx, top + 0.15 + k * (h.pt / PT) * 1.05, { color: C.muted, pt: h.pt }));
    } else {
      cell(h.lines[0], c, cx, top + 1 + ((sizePt - h.pt) * 0.8) / PT, { color: C.muted, pt: h.pt });
    }
    cx += c.w;
  }
  s.line(x, top + ROW_H, x + total, top + ROW_H, C.line, 0.3);
  let y = top + ROW_H;
  for (const r of rows) {
    if ('band' in r) {
      s.rect(x, y, total, ROW_H, { fill: C.stage });
      s.text(r.band, x + pad, y + 1, sizePt, { bold: true, maxW: total - 2 * pad });
    } else {
      cx = x;
      r.cells.forEach((t, i) => {
        if (typeof t === 'string') cell(t, cols[i], cx, y + 1);
        else if (t.lines.length > 1) t.lines.slice(0, 2).forEach((line, k) => cell(line, cols[i], cx, y + 0.15 + k * (t.pt / PT) * 1.05, { pt: t.pt }));
        // One line at its own size, set on the same baseline as the row's other cells.
        else cell(t.lines[0] ?? '', cols[i], cx, y + 1 + ((sizePt - t.pt) * 0.8) / PT, { pt: t.pt });
        cx += cols[i].w;
      });
      s.line(x, y + ROW_H, x + total, y + ROW_H, C.line, 0.1);
    }
    y += ROW_H;
  }
}

/** The sheet to scale, fitted into the box with room for the overall dimensions. */
function drawSheet(s: Sheet, ctx: Ctx, p: EPattern, bx: number, by: number, bw: number, bh: number, grain: boolean) {
  const { result, settings } = ctx.input;
  const W = p.sheet_width;
  const H = p.sheet_height;
  const mx = 10; // mm left for the height dimension
  const my = 7; // mm above for the width dimension, and below for the grain note
  const k = Math.min((bw - mx - 2) / W, (bh - my - 5) / H);
  const ox = bx + mx + (bw - mx - 2 - W * k) / 2;
  const oy = by + my;
  const X = (v: number) => ox + v * k;
  const Y = (v: number) => oy + v * k;

  s.rect(X(0), Y(0), W * k, H * k, { fill: C.trim, stroke: rgb(0.55, 0.51, 0.44), width: 0.3 });
  s.rect(X(p.work_area.x), Y(p.work_area.y), p.work_area.w * k, p.work_area.h * k, { fill: C.sheet });
  for (const l of p.leftovers) {
    s.rect(X(l.x), Y(l.y), l.w * k, l.h * k, { fill: C.waste, stroke: C.line, width: 0.15, dash: [0.8, 0.6] });
    const t = size(l.w, l.h);
    if (s.width(t, 6) < l.w * k - 2 && l.h * k > 3.2) s.text(t, X(l.x + l.w / 2), Y(l.y + l.h / 2) - 1.1, 6, { color: C.muted, align: 'center' });
  }

  const partOf = (id: string) => ctx.parts.get(id);
  const bandColor = (id: string | null) => hex(settings.bands.find((b) => b.id === id)?.color);
  for (const pl of p.placements) drawPart(s, pl, X, Y, k, result.numbers[pl.part], partOf(pl.part)?.edges, bandColor);

  // Cut lines with their numbers.
  p.cuts.forEach((c, i) => {
    const mid = c.at + c.blade / 2;
    const trim = 'Trim' in c.kind;
    const dash = trim ? [1, 0.7] : undefined;
    if (c.line === 'Vertical') {
      s.line(X(mid), Y(c.piece.y), X(mid), Y(c.piece.y + c.piece.h), C.cut, 0.25, dash);
      s.text(String(i + 1), X(mid) + 0.5, Y(c.piece.y) + 0.3, 5, { color: C.cut });
    } else {
      s.line(X(c.piece.x), Y(mid), X(c.piece.x + c.piece.w), Y(mid), C.cut, 0.25, dash);
      s.text(String(i + 1), X(c.piece.x) + 0.5, Y(mid) - 2.2, 5, { color: C.cut });
    }
  });

  // Overall dimensions.
  const dy = Y(0) - 3.5;
  s.line(X(0), dy, X(W), dy, C.muted, 0.2);
  s.line(X(0), dy - 1.2, X(0), dy + 1.2, C.muted, 0.2);
  s.line(X(W), dy - 1.2, X(W), dy + 1.2, C.muted, 0.2);
  s.text(mm(W), X(W / 2), dy - 4, 8, { align: 'center' });
  const dx = X(0) - 3.5;
  s.line(dx, Y(0), dx, Y(H), C.muted, 0.2);
  s.line(dx - 1.2, Y(0), dx + 1.2, Y(0), C.muted, 0.2);
  s.line(dx - 1.2, Y(H), dx + 1.2, Y(H), C.muted, 0.2);
  const ht = mm(H);
  // Turned 90°, the text runs upwards from its start: start half its length below the middle.
  s.draw(ht, (dx - 1.2) * PT, (PAGE.h - (Y(H / 2) + s.width(ht, 8) / 2)) * PT, 8, s.f.r, C.text, true);
  if (grain) {
    const gx = X(W);
    const gy = Y(H) + 1.2;
    s.text(tr`волокно`, gx - 9, gy, 6, { color: C.muted, align: 'right' });
    // A double-headed arrow along the sheet's length.
    s.path('M 0 1.2 L 7 1.2 M 0 1.2 L 1.2 0.4 M 0 1.2 L 1.2 2 M 7 1.2 L 5.8 0.4 M 7 1.2 L 5.8 2', gx - 7.5, gy + 0.2, C.muted, 0.2);
  }
}

function drawPart(
  s: Sheet,
  pl: EPlacement,
  X: (v: number) => number,
  Y: (v: number) => number,
  k: number,
  n: number | undefined,
  edges: { left: string | null; top: string | null; right: string | null; bottom: string | null } | undefined,
  bandColor: (id: string | null) => RGB,
) {
  const x = X(pl.x);
  const y = Y(pl.y);
  const w = pl.w * k;
  const h = pl.h * k;
  s.rect(x, y, w, h, { fill: C.wood, stroke: C.woodEdge, width: 0.2 });
  if (edges) {
    // Turned 90° clockwise: what was on the left is now on top.
    const e = pl.rotated ? { top: edges.left, right: edges.top, bottom: edges.right, left: edges.bottom } : edges;
    const t = 0.6;
    if (e.top) s.line(x, y + t / 2, x + w, y + t / 2, bandColor(e.top), t);
    if (e.bottom) s.line(x, y + h - t / 2, x + w, y + h - t / 2, bandColor(e.bottom), t);
    if (e.left) s.line(x + t / 2, y, x + t / 2, y + h, bandColor(e.left), t);
    if (e.right) s.line(x + w - t / 2, y, x + w - t / 2, y + h, bandColor(e.right), t);
  }
  const label = String(n ?? '?');
  const fs = Math.max(4.5, Math.min(11, (h / 0.353) * 0.42, (w / 0.353) * 0.3));
  const lw = s.width(label, fs, true);
  const turnW = pl.rotated ? (fs * 0.353) * 0.9 : 0;
  const showSize = h > fs * 0.353 * 2.6 && w > 16;
  const ty = y + h / 2 - (fs * 0.353) / 2 - (showSize ? 1.4 : 0);
  s.text(label, x + w / 2 - turnW / 2, ty, fs, { bold: true, align: 'center' });
  if (pl.rotated) {
    // ↻: an open circle with an arrowhead, after the number.
    const r = fs * 0.353 * 0.28;
    const cx = x + w / 2 - turnW / 2 + lw / 2 + r + 0.6;
    const cy = ty + fs * 0.353 * 0.5;
    s.path(`M ${r} 0 A ${r} ${r} 0 1 1 0 ${-r} M 0 ${-r} L ${r * 0.6} ${-r * 1.5} M 0 ${-r} L ${r * 0.6} ${-r * 0.4}`, cx, cy, C.text, 0.25);
  }
  if (showSize) {
    s.text(size(pl.rotated ? pl.h : pl.w, pl.rotated ? pl.w : pl.h), x + w / 2, ty + fs * 0.353 + 0.6, Math.min(7, fs * 0.65), { color: C.muted, align: 'center', maxW: w - 1 });
  }
}

function summary(s: Sheet, ctx: Ctx, groups: ReturnType<typeof numberSheets>) {
  const { project, result, settings } = ctx.input;
  let y = PAGE.margin + HEAD_H;
  s.text(tr`Підсумок`, PAGE.margin, y, 16, { bold: true });
  y += 9;
  const mats = result.solution.materials;
  const rows: Row[] = mats.map((mt) => ({
    cells: [
      materialName(project, mt.material),
      String(mt.totals.stock_items),
      m2(mt.totals.stock_area),
      String(mt.totals.parts_count),
      m2(mt.totals.parts_area),
      pct(mt.totals.waste_percent),
      m(mt.totals.cut_length),
      String(mt.totals.cut_count),
      String(mt.totals.unplaced_count),
    ],
  }));
  if (mats.length > 1) {
    const t = result.solution.totals;
    rows.push({ cells: [tr`Разом`, String(t.stock_items), m2(t.stock_area), String(t.parts_count), m2(t.parts_area), pct(t.waste_percent), m(t.cut_length), String(t.cut_count), String(t.unplaced_count)] });
  }
  table(
    s,
    PAGE.margin,
    y,
    [
      // Every heading whole at 8 pt, half a millimetre to spare (tests/pdf-fonts); the
      // material's name gives the room, cut before its size when it must be.
      ...summaryCols(),
    ],
    rows,
    8,
  );
  y += (rows.length + 1) * ROW_H + 8;

  const sheetRows: Row[] = groups.map((g) => {
    const wa = g.pattern.work_area.w * g.pattern.work_area.h;
    return {
      cells: [
        sheetLabel(g),
        materialName(project, g.pattern.material),
        size(g.pattern.sheet_width, g.pattern.sheet_height),
        String(g.pattern.copies),
        String(g.pattern.stats.parts_count),
        pct(wa > 0 ? ((wa - g.pattern.stats.parts_area) * 100) / wa : 0),
      ],
    };
  });
  const bandRows: Row[] = result.solution.totals.band_length.map(([b, len]) => ({ cells: [bandName(settings, b), m(len)] }));
  const unplacedRows: Row[] = result.unplaced.map((u) => {
    const p = ctx.parts.get(u.part);
    return { cells: [String(result.numbers[u.part] ?? ''), p ? materialName(project, p.material) : '', p ? size(p.width, p.height) : '', String(u.quantity), UNPLACED_TEXT[u.reason]] };
  });

  // The summary is one page. Rows are shared out so every section shows, a cut list ending with
  // «… ще N»: the unplaced parts first (they need action), then the bands, the sheets take the rest.
  const FINE_H = 10;
  const limit = PAGE.h - PAGE.bottom - FINE_H;
  const sections = [sheetRows, bandRows, unplacedRows].filter((r) => r.length).length;
  // Each section's heading, table head and one row are set aside first.
  let free = Math.max(0, Math.floor((limit - y - sections * (6 + 2 * ROW_H + 8)) / ROW_H));
  const share = (want: number, cap: number) => {
    const n = Math.max(0, Math.min(want, cap, free));
    free -= n;
    return n;
  };
  const nUnplaced = 1 + share(unplacedRows.length - 1, 11);
  const nBands = 1 + share(bandRows.length - 1, 7);
  const nSheets = 1 + share(sheetRows.length - 1, Infinity);
  const extra = share(Math.max(0, unplacedRows.length - nUnplaced), Infinity);
  const cut = (list: Row[], n: number, width: number): Row[] => {
    if (list.length <= n) return list;
    n = Math.max(1, n);
    const rest = list.length - (n - 1);
    return [...list.slice(0, n - 1), { cells: [tr`… ще ${rest}`, ...Array(width - 1).fill('')] }];
  };
  const section = (title: string, cols: Col[], list: Row[]) => {
    if (!list.length) return;
    s.text(title, PAGE.margin, y, 11, { bold: true });
    y += 6;
    table(s, PAGE.margin, y, cols, list, 8);
    y += (list.length + 1) * ROW_H + 8;
  };

  section(
    tr`Листи`,
    [
      { head: tr`Номери листів`, w: 23, shrink: true },
      { head: tr`Матеріал`, w: 86, name: true },
      { head: tr`Розмір, мм`, w: 22, right: true },
      { head: tr`Листів`, w: 12, right: true },
      { head: tr`Деталей на листі`, w: 26, right: true },
      { head: tr`Відходи`, w: 21, right: true },
    ],
    cut(sheetRows, nSheets, 6),
  );
  section(tr`Кромка`, [{ head: tr`Кромка`, w: 50 }, { head: tr`Довжина, м`, w: 30, right: true }], cut(bandRows, nBands, 2));
  const unplacedCount = result.unplaced.reduce((a, u) => a + u.quantity, 0);
  section(
    tr`Не розміщено: ${unplacedCount}`,
    [
      { head: tr`№`, w: 10 },
      { head: tr`Матеріал`, w: 40, name: true },
      { head: tr`Розмір, мм`, w: 30, right: true },
      { head: tr`Шт`, w: 12, right: true },
      { head: tr`Причина`, w: 98, shrink: true },
    ],
    cut(unplacedRows, nUnplaced + extra, 5),
  );

  const fine = [
    tr`Розміри в міліметрах.`,
    tr`Довжина деталі — уздовж волокна (уздовж довжини листа).`,
    tr`Відступ різу — від краю шматка, який ріжуть.`,
    // As the layout was calculated: the option may have changed since.
    result.job.options.trim_includes_kerf ? tr`Обрізка включає пропил.` : tr`Пропил — понад обрізку.`,
    ...(bandRows.length ? [tr`Кромка: Д — довга сторона, К — коротка, 2Д — обидві довгі.`] : []),
  ].join(' ');
  // Two lines at 8 pt; a longer language gets more and smaller ones in the same room.
  let pt = 8;
  let lines = wrapText(fine, CONTENT_W, (t) => s.width(t, pt));
  while (pt > 5 && lines.length * pt * 0.5 > 8) {
    pt -= 0.5;
    lines = wrapText(fine, CONTENT_W, (t) => s.width(t, pt));
  }
  lines.forEach((t, i) => s.text(t, PAGE.margin, Math.min(y, limit) + i * pt * 0.5, pt, { color: C.muted }));
}
