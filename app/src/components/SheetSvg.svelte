<script lang="ts" module>
  /** A free place for the picked part: the leftover it lies in, and the part as it would lie there. */
  export interface Spot {
    leftover: number;
    x: number;
    y: number;
    w: number;
    h: number;
    rotated: boolean;
    /** The part would be turned from how it lies now. */
    turns: boolean;
  }
</script>

<script lang="ts">
  import { tr } from '../lib/i18n.svelte';
  import type { EEdges, EPart, EPattern, EPlacement } from '../lib/engine-types';
  import { mm, number, size } from '../lib/format';
  import type { BandType, PartRow } from '../lib/model';
  import { indexById, sidesShort } from '../lib/report';
  import { CUT_COLOR } from '../lib/catalogue';
  import { sheetView } from '../lib/sheet-view';

  // One sheet drawn to scale in the engine's units (0.1 mm): X along the sheet's length, origin
  // top-left. The same drawing serves the screen (interactive) and the printout.
  interface Props {
    pattern: EPattern;
    patternIndex: number;
    numbers: Record<string, number>;
    jobParts: EPart[];
    rows: PartRow[];
    bands: BandType[];
    grain: boolean;
    showCuts: boolean;
    /** On screen: pixels per 0.1 mm. In print: null, the drawing fills its box. */
    scale: number | null;
    interactive?: boolean;
    dragging?: number | null;
    /** The placement picked by a tap or click, outlined. */
    picked?: number | null;
    /** Where the part being dragged would land: green when the place is free, amber when it is taken
     *  and the engine will look for the nearest one. */
    landing?: { x: number; y: number; w: number; h: number; clear: boolean } | null;
    /** The free places the picked part fits into, each with the part drawn as it would lie. */
    spots?: Spot[];
    onpartdown?: (e: PointerEvent, placement: number) => void;
    onpartturn?: (placement: number) => void;
    onspot?: (spot: Spot) => void;
  }
  let {
    pattern,
    patternIndex,
    numbers,
    jobParts,
    rows,
    bands,
    grain,
    showCuts,
    scale,
    interactive = false,
    dragging = null,
    picked = null,
    landing = null,
    spots = [],
    onpartdown,
    onpartturn,
    onspot,
  }: Props = $props();

  const W = $derived(pattern.sheet_width);
  const H = $derived(pattern.sheet_height);
  const big = $derived(Math.max(W, H));
  const view = $derived(sheetView(pattern));
  const M = $derived(view.unit);
  const fs = $derived(big / 46);
  const band = $derived(big / 260);
  const uid = `s${Math.random().toString(36).slice(2, 8)}`;

  // Lookups by id, shared by every drawing of the same lists (no scan per part).
  const parts = $derived(indexById(jobParts));
  const rowsById = $derived(indexById(rows));
  const bandsById = $derived(indexById(bands));
  const partOf = (id: string) => parts.get(id);
  const rowOf = (id: string) => rowsById.get(id);
  const bandOf = (id: string | null) => (id === null ? undefined : bandsById.get(id));

  function edgesOn(pl: EPlacement): EEdges {
    const e = partOf(pl.part)?.edges ?? { left: null, top: null, right: null, bottom: null };
    // Turned 90° clockwise: what was on the left is now on top.
    return pl.rotated ? { top: e.left, right: e.top, bottom: e.right, left: e.bottom } : e;
  }

  function partTitle(pl: EPlacement): string {
    const n = numbers[pl.part];
    const part = partOf(pl.part);
    const row = rowOf(pl.part);
    const lines = [tr`Деталь №${n ?? '?'}: ${size(pl.rotated ? pl.h : pl.w, pl.rotated ? pl.w : pl.h)} мм`];
    lines.push(pl.rotated ? tr`Повернута на 90° (довжина поперек листа)` : tr`Не повернута (довжина вздовж листа)`);
    // Sides as the card's list and the printout count them: «2Д К», «Д» a long side, «К» a short one.
    if (row?.band) {
      const sides = sidesShort(row);
      if (sides) lines.push(tr`Кромка: ${bandOf(row.band)?.name ?? row.band} (${sides})`);
    }
    if (row?.order) lines.push(tr`Замовлення: ${row.order}`);
    if (row?.client) lines.push(tr`Клієнт: ${row.client}`);
    if (row?.note) lines.push(tr`Примітка: ${row.note}`);
    lines.push(tr`Положення: ${mm(pl.x)} мм від лівого краю, ${mm(pl.y)} мм від верхнього`);
    if (interactive) lines.push(tr`Клацніть, щоб вибрати: з’являться кнопки й вільні місця. Або перетягніть. R — повернути`);
    return lines.join('\n');
  }

  function edgeLines(pl: EPlacement) {
    const e = edgesOn(pl);
    const i = band / 2;
    const out: { x1: number; y1: number; x2: number; y2: number; color: string }[] = [];
    const color = (id: string | null) => bandOf(id)?.color ?? '#c0392b';
    if (e.top) out.push({ x1: pl.x, y1: pl.y + i, x2: pl.x + pl.w, y2: pl.y + i, color: color(e.top) });
    if (e.bottom) out.push({ x1: pl.x, y1: pl.y + pl.h - i, x2: pl.x + pl.w, y2: pl.y + pl.h - i, color: color(e.bottom) });
    if (e.left) out.push({ x1: pl.x + i, y1: pl.y, x2: pl.x + i, y2: pl.y + pl.h, color: color(e.left) });
    if (e.right) out.push({ x1: pl.x + pl.w - i, y1: pl.y, x2: pl.x + pl.w - i, y2: pl.y + pl.h, color: color(e.right) });
    return out;
  }

  const cutLines = $derived(
    pattern.cuts.map((c, i) => {
      const mid = c.at + c.blade / 2;
      const trim = 'Trim' in c.kind;
      return c.line === 'Vertical'
        ? { n: i + 1, x1: mid, y1: c.piece.y, x2: mid, y2: c.piece.y + c.piece.h, trim, stage: c.stage }
        : { n: i + 1, x1: c.piece.x, y1: mid, x2: c.piece.x + c.piece.w, y2: mid, trim, stage: c.stage };
    }),
  );

  function labelSize(pl: EPlacement): number {
    return Math.max(fs * 0.55, Math.min(fs * 1.25, pl.h * 0.42, pl.w * 0.32));
  }

  /** How a part's label is written: the number over the size where both fit; on a narrow strip both on
   *  one line along it (upright on an upright strip); else the number alone. */
  function labelKind(pl: EPlacement, dims: string): 'two' | 'line' | 'number' {
    // A character of the size is about half its height wide.
    const two = pl.h > labelSize(pl) * 2.6 && pl.w > dims.length * 0.54 * dimsSize(pl);
    if (two && dimsSize(pl) > fs * 0.6) return 'two';
    // One line along the part, where its letters come out larger.
    if (Math.max(pl.w, pl.h) > fs * 8.5 && Math.min(pl.w, pl.h) > fs * 0.95) return 'line';
    return two ? 'two' : 'number';
  }

  /** The height of the size under the number. */
  const dimsSize = (pl: EPlacement): number => Math.min(fs * 0.72, labelSize(pl) * 0.62);

  function onSpotKey(e: KeyboardEvent, spot: Spot) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onspot?.(spot);
  }

  const vb = $derived(`${-view.left} ${-view.top} ${view.width} ${view.height}`);
  const widthPx = $derived(scale ? view.width * scale : null);
</script>

<svg
  class="sheet"
  class:interactive
  viewBox={vb}
  style:--cut={CUT_COLOR}
  width={widthPx ?? '100%'}
  height={scale ? view.height * scale : '100%'}
  preserveAspectRatio="xMidYMid meet"
  data-drop="sheet"
  data-pattern={patternIndex}
  role="img"
  aria-label={tr`Лист ${size(W, H)} мм`}>
  <defs>
    <pattern id="{uid}-trim" patternUnits="userSpaceOnUse" width={big / 90} height={big / 90} patternTransform="rotate(45)">
      <rect width={big / 90} height={big / 90} fill="#e7e1d6" />
      <line x1="0" y1="0" x2="0" y2={big / 90} stroke="#c9bfae" stroke-width={big / 400} />
    </pattern>
    <pattern id="{uid}-waste" patternUnits="userSpaceOnUse" width={big / 70} height={big / 70} patternTransform="rotate(45)">
      <rect width={big / 70} height={big / 70} fill="#f7f4ee" />
      <line x1="0" y1="0" x2="0" y2={big / 70} stroke="#ddd5c6" stroke-width={big / 500} />
    </pattern>
    <pattern id="{uid}-grain" patternUnits="userSpaceOnUse" width={big / 8} height={big / 110}>
      <rect width={big / 8} height={big / 110} fill="#e9cf9b" />
      <path d={`M0 ${big / 220} q ${big / 32} ${-big / 600} ${big / 16} 0 t ${big / 16} 0`} stroke="#dcbd84" stroke-width={big / 900} fill="none" />
    </pattern>
  </defs>

  <title>{tr`Лист ${size(W, H)} мм, робоча площа ${size(pattern.work_area.w, pattern.work_area.h)} мм`}</title>

  <!-- the sheet: trimmed strips hatched, the work area plain -->
  <rect x="0" y="0" width={W} height={H} fill="url(#{uid}-trim)" stroke="#8d8270" stroke-width={big / 700} />
  <rect x={pattern.work_area.x} y={pattern.work_area.y} width={pattern.work_area.w} height={pattern.work_area.h} fill="#fbf8f2" />

  {#each pattern.leftovers as l, li (li)}
    <g class="leftover">
      <title>{tr`Залишок ${size(l.w, l.h)} мм (${number((l.w * l.h) / 1e8, 3)} м²)`}</title>
      <rect x={l.x} y={l.y} width={l.w} height={l.h} fill="url(#{uid}-waste)" />
      {#if l.w > fs * 7 && l.h > fs * 1.6}
        <text x={l.x + l.w / 2} y={l.y + l.h / 2} font-size={fs * 0.7} class="ltext">{size(l.w, l.h)}</text>
      {/if}
    </g>
  {/each}

  {#each pattern.placements as pl, pi (pi)}
    {@const n = numbers[pl.part]}
    {@const ls = labelSize(pl)}
    {@const dims = size(pl.rotated ? pl.h : pl.w, pl.rotated ? pl.w : pl.h)}
    {@const kind = labelKind(pl, dims)}
    {@const cx = pl.x + pl.w / 2}
    {@const cy = pl.y + pl.h / 2}
    <g
      class="part"
      class:dragging={dragging === pi}
      class:picked={picked === pi}
      data-placement={pi}
      onpointerdown={interactive ? (e) => onpartdown?.(e, pi) : undefined}
      oncontextmenu={interactive ? (e) => (e.preventDefault(), onpartturn?.(pi)) : undefined}
      role={interactive ? 'button' : undefined}>
      <title>{partTitle(pl)}</title>
      <rect x={pl.x} y={pl.y} width={pl.w} height={pl.h} fill={grain ? `url(#${uid}-grain)` : '#e4cf9f'} stroke="#8a6a33" stroke-width={big / 900} />
      {#each edgeLines(pl) as e, ei (ei)}
        <line x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} stroke={e.color} stroke-width={band} />
      {/each}
      {#if kind === 'line'}
        <text x={cx} y={cy} font-size={Math.min(fs * 0.8, Math.min(pl.w, pl.h) * 0.6)} transform={pl.h > pl.w ? `rotate(-90 ${cx} ${cy})` : undefined}
          ><tspan class="pnum">{n ?? '?'}{pl.rotated ? '↻' : ''}</tspan><tspan class="pdim" dx={fs * 0.4} font-size="86%">{dims}</tspan></text>
      {:else}
        <text x={cx} y={cy - (kind === 'two' ? ls * 0.35 : 0)} font-size={ls} class="pnum">{n ?? '?'}{pl.rotated ? '↻' : ''}</text>
        {#if kind === 'two'}
          <text x={cx} y={cy + ls * 0.75} font-size={dimsSize(pl)} class="pdim">{dims}</text>
        {/if}
      {/if}
    </g>
  {/each}

  {#if showCuts}
    {#each cutLines as c (c.n)}
      <line x1={c.x1} y1={c.y1} x2={c.x2} y2={c.y2} class="cut" class:trimcut={c.trim} stroke-width={big / 600} stroke-dasharray={c.trim ? `${big / 120} ${big / 160}` : 'none'}>
        <title>{tr`Різ ${c.n} (етап ${c.stage})`}</title>
      </line>
      <text x={c.x1} y={c.y1} font-size={fs * 0.55} class="cutn" dx={c.x1 === c.x2 ? fs * 0.2 : fs * 0.3} dy={c.x1 === c.x2 ? fs * 0.7 : -fs * 0.2}>{c.n}</text>
    {/each}
  {/if}

  <!-- The picked part's free places, over the cut lines: a click puts the part there. -->
  {#each spots as s (s.leftover)}
    {@const l = pattern.leftovers[s.leftover]}
    {@const plus = Math.min(fs * 1.4, s.w * 0.5, s.h * 0.5)}
    <g class="spot" role="button" tabindex="0" aria-label={tr`Покласти деталь сюди: вільне місце ${size(l.w, l.h)} мм`} onclick={() => onspot?.(s)} onkeydown={(e) => onSpotKey(e, s)}>
      <title>{tr`Клацніть, щоб покласти вибрану деталь сюди${s.turns ? tr` (деталь повернеться на 90°)` : ''}. Вільне місце ${size(l.w, l.h)} мм`}</title>
      <rect class="place" x={l.x} y={l.y} width={l.w} height={l.h} />
      <rect class="shape" x={s.x} y={s.y} width={s.w} height={s.h} stroke-width={big / 450} stroke-dasharray={`${big / 110} ${big / 190}`} />
      <path class="plus" d={`M${s.x + s.w / 2 - plus / 2} ${s.y + s.h / 2} h${plus} M${s.x + s.w / 2} ${s.y + s.h / 2 - plus / 2} v${plus}`} stroke-width={big / 330} />
    </g>
  {/each}

  {#if landing}
    <rect class="landing" class:taken={!landing.clear} x={landing.x} y={landing.y} width={landing.w} height={landing.h} stroke-width={big / 320} stroke-dasharray={landing.clear ? 'none' : `${big / 90} ${big / 150}`} />
  {/if}

  <!-- overall dimensions -->
  <g class="dim" stroke-width={big / 1000}>
    <line x1="0" y1={-M * 0.55} x2={W} y2={-M * 0.55} />
    <line x1="0" y1={-M * 0.8} x2="0" y2={-M * 0.3} />
    <line x1={W} y1={-M * 0.8} x2={W} y2={-M * 0.3} />
    <text x={W / 2} y={-M * 0.7} font-size={fs} class="dtext">{mm(W)}</text>
    <line x1={-M * 0.55} y1="0" x2={-M * 0.55} y2={H} />
    <line x1={-M * 0.8} y1="0" x2={-M * 0.3} y2="0" />
    <line x1={-M * 0.8} y1={H} x2={-M * 0.3} y2={H} />
    <text x={-M * 0.7} y={H / 2} font-size={fs} class="dtext" transform={`rotate(-90 ${-M * 0.7} ${H / 2})`}>{mm(H)}</text>
  </g>
  {#if grain}
    <text x={W} y={H + M * 0.25} font-size={fs * 0.7} class="grainnote" text-anchor="end">{tr`волокно ⟷`}</text>
  {/if}
</svg>

<style>
  .sheet {
    display: block;
    user-select: none;
  }

  .part rect {
    transition: opacity 0.12s;
  }

  .interactive .part {
    cursor: grab;
    /* A finger drags the part instead of scrolling the page. */
    touch-action: none;
  }

  .part.picked {
    scroll-margin: 60px 0 20px;
  }

  .part.picked rect {
    stroke: #2f5d50;
    stroke-width: 0.6%;
    filter: brightness(1.08);
  }

  .spot {
    cursor: pointer;
  }

  .spot .place {
    fill: rgb(47 125 95 / 0.13);
  }

  .spot .shape {
    fill: rgb(47 125 95 / 0.12);
    stroke: #2f7d5f;
  }

  .spot .plus {
    stroke: #2f7d5f;
    stroke-linecap: round;
    fill: none;
  }

  .spot:hover .shape,
  .spot:focus-visible .shape {
    fill: rgb(47 125 95 / 0.34);
    stroke-dasharray: none;
  }

  .spot:focus {
    outline: none;
  }

  .landing {
    fill: rgb(47 125 95 / 0.22);
    stroke: #2f7d5f;
    pointer-events: none;
  }

  .landing.taken {
    fill: rgb(154 91 0 / 0.14);
    stroke: #9a5b00;
  }

  .interactive .part:hover rect {
    filter: brightness(1.06);
    stroke: #2f5d50;
  }

  .part.dragging {
    opacity: 0.3;
  }

  text {
    dominant-baseline: middle;
    text-anchor: middle;
    font-family: var(--font);
    pointer-events: none;
  }

  .pnum {
    font-weight: 700;
    fill: #3b2d12;
  }

  .pdim {
    fill: #5d4a25;
  }

  .ltext {
    fill: #a59b8a;
  }

  .cut {
    stroke: var(--cut);
    opacity: 0.85;
    pointer-events: none;
  }

  .cut.trimcut {
    stroke: #7d7466;
  }

  .cutn {
    fill: var(--cut);
    text-anchor: start;
    font-weight: 600;
  }

  .dim line {
    stroke: #6d675d;
  }

  .dtext {
    fill: #3d3a35;
    font-weight: 600;
  }

  .grainnote {
    fill: #8d8270;
    text-anchor: end;
  }
</style>
