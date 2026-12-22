// Pagination of the sawyer's printout (SPEC 6.3): per sheet the drawing with its part list and cut
// sequence, 1 or 2 sheets per A4 page, lists that do not fit continue in the next slot; then the
// summary page. Pages are laid out here, in millimetres, so the page numbers are known before
// anything is drawn; lib/pdf draws them, for the PDF and for «Друк» alike.

import type { ECut } from './engine-types';
import { type SheetGroup, type SheetPartLine } from './report';

export const PAGE = { w: 210, h: 297, margin: 10, bottom: 12 };
/** The page heading (company, job, date) above the slots, mm. */
export const HEAD_H = 9;
/** Usable height of a page in mm (top margin, heading and the footer line taken off). */
export const CONTENT_H = PAGE.h - PAGE.margin - HEAD_H - PAGE.bottom;
export const CONTENT_W = PAGE.w - 2 * PAGE.margin;
/** Height of one table row and of a slot's own header, mm. */
export const ROW_H = 4.4;
export const SLOT_HEADER_H = 17;
export const GAP_H = 4;

export type CutRow = { kind: 'stage'; stage: number } | { kind: 'cut'; n: number; cut: ECut };

export interface Slot {
  group: SheetGroup;
  /** 0 on the slot with the drawing, then 1, 2… for continuations. */
  part: number;
  drawingH: number;
  parts: SheetPartLine[];
  cuts: CutRow[];
}

export interface PrintPage {
  slots: Slot[];
  summary?: boolean;
}

export function cutRows(cuts: ECut[]): CutRow[] {
  const out: CutRow[] = [];
  let stage = -1;
  cuts.forEach((cut, i) => {
    if (cut.stage !== stage) {
      stage = cut.stage;
      out.push({ kind: 'stage', stage });
    }
    out.push({ kind: 'cut', n: i + 1, cut });
  });
  return out;
}

/** The drawing's height in a slot: full width, capped so the lists keep some room. */
export function drawingHeight(sheetW: number, sheetH: number, perPage: 1 | 2): number {
  const slotH = slotHeight(perPage);
  const maxH = perPage === 1 ? 135 : slotH - SLOT_HEADER_H - GAP_H - 8 * ROW_H;
  const byWidth = (CONTENT_W - 12) * (sheetH / Math.max(1, sheetW));
  return Math.min(maxH, byWidth) + 10;
}

export function slotHeight(perPage: 1 | 2): number {
  return perPage === 1 ? CONTENT_H : (CONTENT_H - GAP_H) / 2;
}

/** Rows a list column holds below `used` mm of a slot (its table header counts as one row). */
export function rowsBelow(perPage: 1 | 2, used: number): number {
  return Math.max(3, Math.floor((slotHeight(perPage) - SLOT_HEADER_H - used - GAP_H) / ROW_H) - 1);
}

export interface SheetLists {
  group: SheetGroup;
  parts: SheetPartLine[];
  cuts: CutRow[];
}

/** Splits every sheet into slots and packs the slots into pages, then adds the summary page. */
export function paginate(sheets: SheetLists[], perPage: 1 | 2): PrintPage[] {
  const slots: Slot[] = [];
  for (const s of sheets) {
    const p = s.group.pattern;
    const dh = drawingHeight(p.sheet_width, p.sheet_height, perPage);
    let parts = s.parts;
    let cuts = s.cuts;
    let n = 0;
    do {
      const cap = rowsBelow(perPage, n === 0 ? dh : 0);
      // A stage heading never ends a column on its own.
      let take = Math.min(cap, cuts.length);
      if (take > 0 && take < cuts.length && cuts[take - 1].kind === 'stage') take--;
      slots.push({ group: s.group, part: n, drawingH: n === 0 ? dh : 0, parts: parts.slice(0, cap), cuts: cuts.slice(0, take) });
      parts = parts.slice(cap);
      cuts = cuts.slice(take);
      n++;
    } while (parts.length || cuts.length);
  }
  const pages: PrintPage[] = [];
  for (let i = 0; i < slots.length; i += perPage) pages.push({ slots: slots.slice(i, i + perPage) });
  pages.push({ slots: [], summary: true });
  return pages;
}
