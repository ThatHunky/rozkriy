<script lang="ts">
  import { i18n, tr } from '../lib/i18n.svelte';
  import type { Snippet } from 'svelte';
  import { app } from '../lib/app.svelte';
  import type { EPattern } from '../lib/engine-types';
  import { NOUNS, count, cutCells, cutStages, m, mm, pct, size, stageLabel } from '../lib/format';
  import { bandName, bandShortName, materialName, sheetParts, sidesShort } from '../lib/report';
  import { sheetView } from '../lib/sheet-view';
  import SheetSvg, { type Spot } from './SheetSvg.svelte';

  interface Props {
    pattern: EPattern;
    index: number;
    label: string;
    copies: number;
    /** Which sheet of a «×N» pattern this card is («Усі листи»), from 0. */
    copy?: number;
    scale: number;
    /** The drawing on the card's whole width, its tables under it (a large «Масштаб»). */
    stacked?: boolean;
    dragging: number | null;
    /** A dragged part is over this sheet: the card is outlined as where it would land. */
    over?: boolean;
    picked: number | null;
    /** The picked part's buttons, shown beside it on the drawing. */
    tools?: Snippet;
    landing?: { x: number; y: number; w: number; h: number; clear: boolean } | null;
    spots?: Spot[];
    onpartdown: (e: PointerEvent, placement: number) => void;
    onpartturn: (placement: number) => void;
    onspot?: (spot: Spot) => void;
    /** Draw at once (the first cards on screen); the others are drawn when they come near. */
    eager?: boolean;
  }
  let { pattern, index, label, copies, copy = 0, scale, stacked = false, dragging, over = false, picked, tools, landing = null, spots = [], onpartdown, onpartturn, onspot, eager = false }: Props = $props();

  const result = $derived(app.project.result!);
  const material = $derived(result.job.materials.find((x) => x.id === pattern.material));
  const work = $derived(pattern.work_area.w * pattern.work_area.h);
  const waste = $derived(work > 0 ? ((work - pattern.stats.parts_area) * 100) / work : 0);
  // Through the arrays themselves: a move that left this sheet alone recomputes nothing here.
  const placements = $derived(pattern.placements);
  const cuts = $derived(pattern.cuts);
  const parts = $derived(app.project.parts);
  const lines = $derived(sheetParts(placements, parts, result.numbers));
  const stages = $derived(cutStages(cuts));
  let partsOpen = $state(true);
  let cutsOpen = $state(true);

  // A long job has 20–30 sheets of a few hundred nodes each. A card off screen shows only its
  // header and a box of about its height; the drawing and the lists are made when the card comes
  // within a screen or so of the view, and are kept from then on (also while a part is dragged).
  let card: HTMLElement | undefined = $state();
  let shown = $state(false);
  // Drawn once, it stays drawn, also when `eager` was only for a moment.
  $effect(() => {
    if (eager) shown = true;
  });
  const visible = $derived(shown || eager || typeof IntersectionObserver === 'undefined');
  const estimate = $derived.by(() => {
    const big = Math.max(pattern.sheet_width, pattern.sheet_height);
    const drawing = (pattern.sheet_height + big * 0.096) * scale + 8;
    const list = (lines.length + cuts.length + stages.length + 6) * 22.5 + 40;
    const wide = !stacked;
    return Math.round(wide ? Math.max(drawing, list) : drawing + list);
  });

  /** The element that scrolls the cards: the observer's root, so its margin counts. */
  function scroller(el: HTMLElement): Element | null {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if (o === 'auto' || o === 'scroll') return p;
    }
    return null;
  }

  $effect(() => {
    if (visible || !card) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) shown = true;
      },
      { root: scroller(card), rootMargin: '1200px 0px' },
    );
    io.observe(card);
    return () => io.disconnect();
  });
  // The picked part's buttons: above the part, or under it when there is no room above, or inside a
  // part as tall as the sheet; never past the drawing's sides.
  let toolsW = $state(0);
  let toolsH = $state(0);
  const toolsAt = $derived.by(() => {
    const pl = picked === null ? undefined : placements[picked];
    if (!pl) return null;
    const view = sheetView(pattern);
    const top = (view.top + pl.y) * scale;
    const bottom = top + pl.h * scale;
    const gap = 7;
    const y = top - toolsH - gap >= 0 ? top - toolsH - gap : bottom + gap + toolsH <= view.height * scale ? bottom + gap : top + gap;
    const middle = (view.left + pl.x + pl.w / 2) * scale;
    return { x: Math.max(0, Math.min(middle - toolsW / 2, view.width * scale - toolsW)), y };
  });

  const trim = $derived({
    left: pattern.work_area.x,
    top: pattern.work_area.y,
    right: pattern.sheet_width - pattern.work_area.x - pattern.work_area.w,
    bottom: pattern.sheet_height - pattern.work_area.y - pattern.work_area.h,
  });
</script>

<article class="card panel" class:stacked class:over data-testid="sheet-card" data-copy={copy} bind:this={card}>
  <header>
    <div class="title">
      <h3 title={tr`Номери листів цього розкрою`}>{label}</h3>
      {#if copies > 1}
        <span class="copies" title={tr`Цей розкрій повторюється на ${copies} однакових листах`}>×{copies}</span>
      {/if}
      <span class="muted" title={tr`Матеріал і розмір листа, мм`}>{materialName(app.project, pattern.material)} · {size(pattern.sheet_width, pattern.sheet_height)}</span>
    </div>
    <div class="figs">
      <span title={tr`Деталей на одному листі`}>{tr`${pattern.stats.parts_count} дет.`}</span>
      <span title={tr`Відходи: робоча площа листа без площі деталей (пропил і залишки), у відсотках`}>{tr`відходи ${pct(waste)}`}</span>
      <span title={tr`Сумарна довжина різів на одному листі (без обрізки країв), м`}>{tr`різи ${m(pattern.stats.cut_length)} м`}</span>
      <span title={tr`Кількість різів на одному листі (без обрізки країв)`}>{count(pattern.stats.cut_count, NOUNS.cut)}</span>
    </div>
  </header>

  {#if !visible}
    <div class="later" style:height="{estimate}px" aria-hidden="true"></div>
  {:else}
  <!-- Left to right in every language: the sheet is, and so are the places read off it. -->
  <div class="drawing" dir="ltr" data-hscroll>
    <SheetSvg
      {pattern}
      patternIndex={index}
      numbers={result.numbers}
      jobParts={result.job.parts}
      rows={app.project.parts}
      bands={app.settings.bands}
      grain={material?.has_grain ?? false}
      showCuts={app.showCuts}
      {scale}
      interactive
      {dragging}
      {picked}
      {landing}
      {spots}
      onpartdown={(e, p) => onpartdown(e, p)}
      onpartturn={(p) => onpartturn(p)}
      onspot={(s) => onspot?.(s)} />
    {#if tools && toolsAt}
      <div class="tools" style:left="{toolsAt.x}px" style:top="{toolsAt.y}px" dir={i18n.rtl ? 'rtl' : 'ltr'} style:visibility={toolsW ? 'visible' : 'hidden'} bind:offsetWidth={toolsW} bind:offsetHeight={toolsH}>
        {@render tools()}
      </div>
    {/if}
  </div>
  <div class="lists">
    <details bind:open={partsOpen}>
      <summary title={tr`Деталі, що лежать на цьому листі`}>{tr`Деталі на листі (${lines.reduce((a, l) => a + l.count, 0)})`}</summary>
      {#if partsOpen}
      <table class="plain">
        <thead>
          <tr>
            <th title={tr`Номер деталі в таблиці`}>{tr`№`}</th>
            <th title={tr`Довжина × ширина, мм, як у таблиці`}>{tr`Розмір`}</th>
            <th title={tr`Скільки таких деталей на одному листі`}>{tr`Шт`}</th>
            <th title={tr`Пов. — повернуто: скільки з них лежить повернутими на 90°`}>{tr`Пов.`}</th>
            <th title={tr`Кромка і скільки сторін кромкувати: Д — довга сторона, К — коротка, 2Д — обидві довгі (як у друкованій карті)`}>{tr`Кромка`}</th>
            <th title={tr`Замовлення, клієнт і примітка рядка деталі`}>{tr`Замовлення, примітка`}</th>
          </tr>
        </thead>
        <tbody>
          {#each lines as l (l.partId)}
            <tr>
              <td class="num">{l.number}</td>
              <td class="num nowrap">{size(l.length * 10, l.width * 10)}</td>
              <td class="num">{l.count}</td>
              <td class="num">{l.turned || ''}</td>
              <!-- One line, as on the printout: the sides whole, the band's name cut to the column; the
                   tooltip says it all. -->
              <td class="edgecell" title={l.part?.band ? tr`Кромка: ${bandName(app.settings, l.part.band)}, сторони: ${sidesShort(l.part)} (Д — довга, К — коротка)` : ''}>
                {#if l.part?.band}<div class="edge"><span class="sides">{sidesShort(l.part)}</span> {bandShortName(bandName(app.settings, l.part.band))}</div>{/if}
              </td>
              <td class="note">{[l.part?.order, l.part?.client, l.part?.note].filter(Boolean).join(' · ')}{l.part ? '' : tr` (рядок видалено)`}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      {/if}
    </details>

    <details bind:open={cutsOpen}>
      <summary title={tr`Що і в якому порядку різати: спершу обрізка, далі етапи; відстані від краю шматка, який ріжуть (по упору)`}>
        {tr`Послідовність різів (${cuts.length})`}
      </summary>
      {#if cutsOpen}
      <table class="plain cuts">
        <thead>
          <tr>
            <th title={tr`Номер різу (також на кресленні)`}>{tr`№`}</th>
            <th title={tr`Шматок, який ріжуть: довжина × ширина, мм`}>{tr`Шматок`}</th>
            <th title={tr`Поздовжній — уздовж довжини листа; поперечний — поперек`}>{tr`Різ`}</th>
            <th title={tr`Відстань від краю шматка до різу, мм (на скільки ставити упор)`}>{tr`Відступ`}</th>
            <th title={tr`Довжина різу, мм`}>{tr`Довжина`}</th>
          </tr>
        </thead>
        <tbody>
          {#each stages as s (s.stage)}
            <tr class="stage"><td colspan="5">{stageLabel(s.stage)}</td></tr>
            {#each s.cuts as { n, cut } (n)}
              {@const c = cutCells(cut)}
              <tr>
                <td class="num">{n}</td>
                <td class="num nowrap">{c.piece}</td>
                <td>{c.kind}</td>
                <td class="num nowrap" title={c.inAir ? tr`Обрізка вужча за пилку: пилка йде частково в повітрі, відступ 0` : ''}>{c.offset}</td>
                <td class="num">{c.length}</td>
              </tr>
            {/each}
          {/each}
        </tbody>
      </table>
      {/if}
    </details>

    {#if pattern.leftovers.length}
      <details>
        <summary title={tr`Залишки листа після розкрою, від найбільшого`}>{tr`Залишки (${pattern.leftovers.length})`}</summary>
        <p class="leftovers">
          {#each pattern.leftovers.slice(0, 12) as l, i (i)}<span title={tr`Розмір залишку, мм`}>{size(l.w, l.h)}</span>{/each}
          {#if pattern.leftovers.length > 12}<span class="muted">{tr`… ще ${pattern.leftovers.length - 12}`}</span>{/if}
        </p>
      </details>
    {/if}
    <p class="meta muted" title={tr`Обрізка країв цього листа і ширина пилки`}>
      {tr`Обрізка: зліва ${mm(trim.left)}, зверху ${mm(trim.top)}, справа ${mm(trim.right)}, знизу ${mm(trim.bottom)} мм · пропил ${mm(material?.kerf ?? 0)} мм`}
      {#if material?.has_grain}{tr`· волокно вздовж довжини листа`}{/if}
    </p>
  </div>
  {/if}
</article>

<style>
  .card {
    padding: 12px;
    display: grid;
    grid-template-columns: auto minmax(320px, 1fr);
    grid-template-rows: auto 1fr;
    gap: 8px 16px;
  }

  header {
    grid-column: 1 / -1;
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    flex-wrap: wrap;
  }

  .title {
    display: flex;
    gap: 10px;
    align-items: baseline;
  }

  .title h3 {
    margin: 0;
    font-size: 15px;
  }

  .copies {
    background: var(--accent);
    color: #fff;
    border-radius: 10px;
    padding: 0 8px;
    font-weight: 700;
  }

  .figs {
    display: flex;
    gap: 14px;
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .later {
    grid-column: 1 / -1;
  }

  .lists {
    min-width: 0;
    font-size: 12.5px;
  }

  details {
    margin-bottom: 6px;
  }

  summary {
    font-weight: 600;
    cursor: pointer;
    padding: 2px 0;
  }

  td.nowrap {
    white-space: nowrap;
  }

  /* The «Кромка» cell on one line. It shares the width with the notes (max-width: 0 lets the table
     narrow it rather than overflow): the band's name ends in «…» only where the column is narrow,
     as in the list beside a drawing at 1366 px (about 340 px). */
  td.edgecell {
    width: 40%;
    max-width: 0;
  }

  .edge {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .edge .sides {
    font-weight: 600;
  }

  /* A long word in a note wraps rather than push the table out of its column. */
  td.note {
    overflow-wrap: anywhere;
  }

  /* Tighter cells: the two tables fit the narrow column at 1366 px, and «2 490 × 1 240» and
     «600 від верх.» stay on one line. */
  .lists th,
  .lists td {
    padding: 3px 4px;
  }

  .cuts {
    font-size: 12px;
  }

  .lists .cuts th,
  .lists .cuts td {
    padding: 3px;
  }

  /* Where a dragged part would land. */
  .card.over {
    outline: 3px dashed var(--accent);
    outline-offset: 2px;
    background: #f7fbf9;
  }

  .cuts .stage td {
    background: #f5f2ec;
    font-weight: 600;
    font-size: 12px;
  }

  .leftovers {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    margin: 4px 0;
    font-variant-numeric: tabular-nums;
  }

  .meta {
    font-size: 12px;
    margin: 6px 0 0;
  }

  .card.stacked {
    grid-template-columns: minmax(0, 1fr);
  }

  /** A drawing wider than the card (a large «Масштаб» in a narrow window) scrolls within it. */
  .drawing {
    position: relative;
    min-width: 0;
    overflow-x: auto;
  }

  .tools {
    position: absolute;
    z-index: 2;
    width: max-content;
  }

</style>
