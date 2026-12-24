<script lang="ts">
  import { tr } from '../lib/i18n.svelte';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { app } from '../lib/app.svelte';
  import type { EPart, EPattern, EPlacement, ESolution } from '../lib/engine-types';
  import { NOUNS, dateTimeText, m, m2, nameHasSize, pct, plural, size } from '../lib/format';
  import { hasPartsToCut } from '../lib/job';
  import type { Landed, MoveRequest, MoveSource, MoveTarget } from '../lib/moves';
  import { allowedTurns, grabOffset, placementIndex, stockUsed } from '../lib/moves';
  import { materialName, numberSheets, sheetLabel } from '../lib/report';
  import { EFFORT_LABEL, UNPLACED_TEXT } from '../lib/texts';
  import Btn from './Btn.svelte';
  import { keys, shortcutKey } from '../lib/platform';
  import { inTauri } from '../lib/host';
  import { ZOOMS } from '../lib/model';
  import { freeSpots, snapDrop } from '../lib/sheet-view';
  import SheetCard from './SheetCard.svelte';
  import type { Spot } from './SheetSvg.svelte';
  import { patternIds, patternKeys } from '../lib/card-keys';

  const result = $derived(app.project.result!);
  const sol = $derived(result.solution);
  const groups = $derived(numberSheets(sol));
  const byMaterial = $derived(
    result.job.materials
      .map((mat) => ({ id: mat.id, groups: groups.filter((g) => g.pattern.material === mat.id) }))
      .filter((x) => x.groups.length || result.unplaced.some((u) => partOf(u.part)?.material === x.id)),
  );

  /** One scale for every drawing, so a part dragged between cards keeps its size. «Масштаб» sets
   *  it: a step of the usual 640 px, or «За шириною», the card's whole width. */
  const DRAW_W = 640;
  const zoom = $derived(app.settings.view.zoom);
  let cardsWidth = $state(0);
  const drawW = $derived(zoom === 0 ? Math.max(320, cardsWidth - 30) : DRAW_W * zoom);
  const scale = $derived(
    drawW / Math.max(1, ...sol.patterns.map((p) => p.sheet_width + Math.max(p.sheet_width, p.sheet_height) * 0.096)),
  );
  /** The drawing takes the card's width, its tables under it, when both do not fit side by side
   *  (the tables need about 320 px, the card's gap and padding about 42). */
  const stacked = $derived(zoom === 0 || (cardsWidth > 0 && drawW + 362 > cardsWidth));
  const steps = ZOOMS as readonly number[];
  const zoomStep = (dir: 1 | -1) => {
    if (zoom === 0) {
      // From «За шириною» a step down is the largest step smaller than the fitted size.
      if (dir === 1) return;
      const smaller = steps.filter((z) => DRAW_W * z < drawW);
      setZoom(smaller.length ? smaller[smaller.length - 1] : steps[0]);
      return;
    }
    const at = Math.max(0, steps.indexOf(zoom));
    setZoom(steps[Math.max(0, Math.min(steps.length - 1, at + dir))]);
  };
  const setZoom = (z: number) => app.updateSettings((s) => ({ ...s, view: { ...s.view, zoom: z } }));

  const partsById = $derived(new Map(result.job.parts.map((p) => [p.id, p])));
  const partOf = (id: string): EPart | undefined => partsById.get(id);
  /** The ways a part may lie, as typed first (moves.ts): `pl` is the piece on a sheet, `copies` of its
   *  pattern (one of a «×N» pattern leaves its twins as they lie). */
  const turnsOf = (id: string, pl: EPlacement | null = null, copies = 1): boolean[] =>
    allowedTurns({ job: result.job, patterns: sol.patterns, unplaced: result.unplaced }, id, copies > 1 ? null : pl);
  /** Why a part cannot be turned: a few words beside the button, and a sentence. */
  const blockedTurn = (p: EPart | undefined): { short: string; long: string } =>
    typeof p?.rotation === 'object'
      ? { short: tr`лежить як уся група`, long: tr`Деталь із групи повертається лише разом з усією групою.` }
      : { short: tr`волокно вздовж`, long: tr`Деталь не можна повертати: волокно вздовж. Змініть «Волокно» на «байдуже» в таблиці й перерахуйте.` };

  // ---------------------------------------------------------------------------------------------
  // Dragging. Pointer events, not HTML drag and drop: the ghost is drawn at the drawings' scale and
  // the drop point is converted into the target sheet's coordinates.
  // ---------------------------------------------------------------------------------------------

  interface Drag {
    source: MoveSource;
    part: EPart;
    /** Size on the sheet in 0.1 mm as it lies now (after R). */
    w: number;
    h: number;
    rotated: boolean;
    turned: boolean;
    grabX: number;
    grabY: number;
    x: number;
    y: number;
    started: boolean;
    startX: number;
    startY: number;
    over: string | null;
    /** The way it may lie, as typed first. */
    turns: boolean[];
    /** Its place on the sheet under the pointer, with the magnet (sheet-view.ts snapDrop). */
    landing: { pattern: number; copy: number; x: number; y: number; w: number; h: number; clear: boolean } | null;
    /** Over a sheet of another material. */
    wrong: boolean;
    /** R was pressed on a part that cannot turn. */
    refusedTurn: boolean;
  }

  /** How near an edge pulls a dragged part, in pixels of the screen. */
  const MAGNET_PX = 10;

  let drag = $state<Drag | null>(null);
  /** The part tapped or clicked: its buttons and its free places, so that everything a drag does can be
   *  done with clicks. It belongs to one layout (`sol`): places in another one mean nothing, so an
   *  undo or a recalculation lets go of it, while a move takes hold of the part again (`hold`). */
  type Pick = { part: string; sol: ESolution } & ({ kind: 'sheet'; pattern: number; copy: number; placement: number } | { kind: 'unplaced' });
  let held = $state.raw<Pick | null>(null);
  const picked = $derived.by((): Pick | null => {
    if (!held || held.sol !== sol) return null;
    if (held.kind === 'unplaced') return result.unplaced.some((u) => u.part === held?.part) ? held : null;
    // «Унікальні» shows one card for all copies of a sheet.
    return held.copy > 0 && !app.showAll ? { ...held, copy: 0 } : held;
  });
  const pickedPlacement = $derived(picked?.kind === 'sheet' ? sol.patterns[picked.pattern]?.placements[picked.placement] : undefined);
  /** How the unplaced parts were turned by hand, by part: they go on a sheet that way. */
  let laid = $state<Record<string, boolean>>({});
  const laidTurn = (id: string, turns = turnsOf(id)): boolean => (laid[id] !== undefined && turns.includes(laid[id]) ? laid[id] : (turns[0] ?? false));
  /** The picked part: how it lies now, and the ways it may. */
  const hand = $derived.by(() => {
    const part = picked ? partOf(picked.part) : undefined;
    if (!picked || !part) return null;
    const turns = turnsOf(part.id, pickedPlacement ?? null, picked.kind === 'sheet' ? sol.patterns[picked.pattern].copies : 1);
    const rotated = pickedPlacement ? pickedPlacement.rotated : laidTurn(part.id, turns);
    return { part, rotated, turns, canTurn: turns.includes(!rotated) };
  });
  // Any new layout (move, undo, redo, calculation) drops the part under the pointer and a drag under
  // way: their places are in the old layout.
  $effect(() => {
    // A sheet that a move, an undo or a redo changed is a new card: drawn at once, or it would blink
    // and the page jump. A calculation changes them all, and those wait for their turn (SheetCard).
    const changed = sol.patterns.filter((p) => !lastPatterns.has(p));
    lastPatterns = new Set(sol.patterns);
    fresh = new Set(changed.length <= MAX_FRESH ? changed : []);
    hovered = null;
    untrack(() => drag) && finish();
  });
  let lastPatterns = new Set<EPattern>();
  /** The sheets the last step changed: a move touches the one it takes from and the one it puts on, and
   *  splits each off its «×N». */
  let fresh = $state.raw(new Set<EPattern>());
  const MAX_FRESH = 4;
  /** A drag has just ended: the click that follows it must not let go of the part (`letGo`). */
  let dropped = false;
  let hovered: { pattern: number; copy: number; placement: number } | null = null;
  /** The sheet a drag started on: its pattern and, in «Усі листи», which copy. */
  let dragCopy = 0;
  const draggingIn = (index: number, copy: number): number | null =>
    drag && drag.started && drag.source.kind === 'sheet' && drag.source.pattern === index && dragCopy === copy ? drag.source.placement : null;

  function startFromSheet(e: PointerEvent, pattern: number, copy: number, placement: number) {
    if (e.button !== 0 || app.busy) return;
    const pl = sol.patterns[pattern].placements[placement];
    const part = partOf(pl.part);
    if (!part) return;
    const rect = (e.currentTarget as SVGGElement).querySelector('rect')!.getBoundingClientRect();
    dragCopy = copy;
    begin(e, { kind: 'sheet', pattern, placement, part: pl.part }, part, pl.w, pl.h, pl.rotated, e.clientX - rect.left, e.clientY - rect.top);
  }

  function startFromUnplaced(e: PointerEvent, partId: string) {
    if (e.button !== 0 || app.busy) return;
    const part = partOf(partId);
    if (!part) return;
    const rotated = laidTurn(partId);
    begin(e, { kind: 'unplaced', part: partId }, part, rotated ? part.height : part.width, rotated ? part.width : part.height, rotated, 8, 8);
  }

  /** The piece a drag or a pick is about, as a pick of the layout shown now. */
  const pickOf = (s: MoveSource, part: string, copy: number): Pick =>
    s.kind === 'sheet' ? { kind: 'sheet', pattern: s.pattern, copy, placement: s.placement, part, sol } : { kind: 'unplaced', part, sol };

  function begin(e: PointerEvent, source: MoveSource, part: EPart, w: number, h: number, rotated: boolean, gx: number, gy: number) {
    e.preventDefault();
    dragPointer = e.pointerId;
    const pat = source.kind === 'sheet' ? sol.patterns[source.pattern] : null;
    const turns = turnsOf(part.id, pat && source.kind === 'sheet' ? pat.placements[source.placement] : null, pat?.copies ?? 1);
    drag = { source, part, w, h, rotated, turned: false, grabX: gx, grabY: gy, x: e.clientX, y: e.clientY, started: false, startX: e.clientX, startY: e.clientY, over: null, turns, landing: null, wrong: false, refusedTurn: false };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function dropTarget(x: number, y: number): Element | null {
    for (const el of document.elementsFromPoint(x, y)) {
      const t = el.closest('[data-drop]');
      if (t) return t;
    }
    return null;
  }

  function onMove(e: PointerEvent) {
    if (!drag || e.pointerId !== dragPointer) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.started && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
      drag.started = true;
      // The part stays chosen wherever the drag ends, also when the move is refused.
      held = pickOf(drag.source, drag.part.id, dragCopy);
    }
    if (drag.started) markOver();
  }

  /** What the pointer is over: a sheet (with its copy in «Усі листи», and where on it the part would
   *  land), «Не розміщено» or a new sheet. */
  function markOver() {
    if (!drag) return;
    const t = dropTarget(drag.x, drag.y);
    const copy = t?.closest('[data-copy]')?.getAttribute('data-copy') ?? '0';
    drag.over = !t
      ? null
      : t.getAttribute('data-drop') === 'sheet'
        ? `sheet:${t.getAttribute('data-pattern')}:${copy}`
        : `${t.getAttribute('data-drop')}:${t.getAttribute('data-stock') ?? ''}`;
    drag.landing = null;
    drag.wrong = false;
    if (!(t instanceof SVGSVGElement)) return;
    const pattern = Number(t.getAttribute('data-pattern'));
    const pat = sol.patterns[pattern];
    drag.wrong = pat?.material !== drag.part.material;
    const ctm = t.getScreenCTM();
    if (drag.wrong || !ctm) return;
    const [gx, gy] = grabOffset(drag);
    const at = new DOMPoint(drag.x - gx, drag.y - gy).matrixTransform(ctm.inverse());
    const src = drag.source;
    const own = src.kind === 'sheet' && src.pattern === pattern && Number(copy) === dragCopy ? src.placement : -1;
    const kerf = result.job.materials.find((x) => x.id === pat.material)?.kerf ?? 0;
    const spot = snapDrop(pat.work_area, pat.placements.filter((_, i) => i !== own), pat.leftovers, kerf, drag.w, drag.h, [at.x, at.y], MAGNET_PX / scale);
    drag.landing = { pattern, copy: Number(copy), ...spot, w: drag.w, h: drag.h };
  }

  /** While a part is dragged near an edge the page scrolls, every frame (also with the pointer
   *  held still): up and down near the top or bottom of the scrolling area, so a far sheet can be
   *  reached, and sideways in a drawing wider than its card (a large «Масштаб»). */
  let scrollFrame = 0;
  function autoScroll() {
    scrollFrame = 0;
    if (!drag) return;
    if (drag.started) {
      const moved = edgeScroll(drag.x, drag.y) || pageScroll(drag.y);
      if (moved) markOver();
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  /** Faster the nearer the edge: up to about 25 px a frame at the very edge. */
  const EDGE = 56;
  const speed = (depth: number) => Math.ceil(Math.min(EDGE, depth) / 2.2);

  function pageScroll(y: number): boolean {
    const box = layoutEl?.closest('main');
    if (!(box instanceof HTMLElement) || box.scrollHeight <= box.clientHeight) return false;
    const r = box.getBoundingClientRect();
    const before = box.scrollTop;
    if (y < r.top + EDGE) box.scrollTop -= speed(r.top + EDGE - y);
    else if (y > r.bottom - EDGE) box.scrollTop += speed(y - (r.bottom - EDGE));
    return box.scrollTop !== before;
  }

  function edgeScroll(x: number, y: number): boolean {
    const box = document
      .elementsFromPoint(x, y)
      .map((el) => el.closest('[data-hscroll]'))
      .find((el) => el);
    if (!(box instanceof HTMLElement) || box.scrollWidth <= box.clientWidth) return false;
    const r = box.getBoundingClientRect();
    const before = box.scrollLeft;
    const edge = 40;
    if (x < r.left + edge) box.scrollLeft -= Math.ceil((r.left + edge - x) / 2);
    else if (x > r.right - edge) box.scrollLeft += Math.ceil((x - (r.right - edge)) / 2);
    return box.scrollLeft !== before;
  }

  function finish() {
    if (drag?.started) dropped = true;
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    drag = null;
  }

  // Only the pointer that took the part ends the drag (a second finger on a touch screen does not).
  let dragPointer = -1;
  function onCancel(e: PointerEvent) {
    if (e.pointerId === dragPointer) finish();
  }
  // Leaving the screen mid-drag leaves no listeners behind.
  onDestroy(finish);

  // Esc (App.svelte, after its dialogs): a drag under way is dropped nowhere, else the pick goes.
  onMount(() => {
    app.cancelPick = () => {
      if (drag) {
        finish();
        return true;
      }
      if (picked) {
        held = null;
        return true;
      }
      return false;
    };
    return () => (app.cancelPick = null);
  });

  let layoutEl: HTMLDivElement | undefined = $state();

  /** «Деталь №7 переміщено на лист 6.»: the sheet it lies on after the move (moves renumber sheets). */
  function movedText(partId: string, landed: Landed): string {
    const g = numberSheets(app.project.result!.solution)[landed.pattern];
    return tr`Деталь ${app.partName(partId)} переміщено на лист ${g.from}.`;
  }

  /** Takes hold of the part again where the move put it, so it can be turned or moved on at once. */
  async function hold(part: string, landed: Landed | null, before: ESolution, copy: number) {
    const after = app.project.result?.solution;
    if (!after || !landed) {
      held = null;
      return;
    }
    const placement = placementIndex(after.patterns[landed.pattern], landed.placement);
    held = placement < 0 ? null : { kind: 'sheet', pattern: landed.pattern, copy: after === before ? copy : 0, placement, part, sol: after };
    if (after === before) return;
    await tick();
    // A new sheet can be made below the view.
    layoutEl?.querySelector('g.part.picked')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** What a move is called in «Скасувати: …» and in its message. */
  const LABEL = {
    moved: (id: string) => tr`Деталь ${app.partName(id)} переміщено`,
    turned: (id: string) => tr`Деталь ${app.partName(id)} повернуто`,
    off: (id: string) => tr`Деталь ${app.partName(id)} знято з листа`,
  };

  /** Every change of the layout made here: the move, the part held again, the message. */
  async function run(req: MoveRequest, part: string, copy: number, label: string, told: boolean): Promise<boolean> {
    const before = sol;
    if (!(await app.move(req, label))) return false;
    const { landed } = app;
    await hold(part, landed, before, copy);
    // A part put back where it was changes nothing: no message.
    if (told && app.project.result?.solution !== before) {
      app.notify(keys(`${landed ? movedText(part, landed) : `${label}.`} ${tr`Ctrl+Z — скасувати.`}`));
    }
    return true;
  }

  async function onUp(e: PointerEvent) {
    if (e.pointerId !== dragPointer || !drag) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.started) markOver();
    const d = drag;
    const copy = dragCopy;
    finish();
    if (!d.started) {
      // A tap or a click: pick the part (tap again to let go).
      const s = d.source;
      const again =
        picked?.part === d.part.id &&
        (s.kind === 'sheet' ? picked.kind === 'sheet' && picked.pattern === s.pattern && picked.copy === copy && picked.placement === s.placement : picked.kind === 'unplaced');
      held = again ? null : pickOf(s, d.part.id, copy);
      return;
    }
    hovered = null;
    const over = d.over ?? '';
    const kind = over.slice(0, over.indexOf(':'));
    const id = over.slice(over.indexOf(':') + 1);
    let target: MoveTarget;
    if (kind === 'sheet') {
      const [pattern, at] = id.split(':').map(Number);
      target = { kind: 'sheet', pattern, otherCopy: d.source.kind === 'sheet' && d.source.pattern === pattern && at !== copy };
    } else if (kind === 'unplaced') {
      if (d.source.kind === 'unplaced') return;
      target = { kind: 'unplaced' };
    } else if (kind === 'new') {
      target = { kind: 'new', stock: id };
    } else return;
    // The orientation it shows. An unplaced part nobody turned may lie either way: the engine tries it
    // as shown first, then turned (cutting may leave too thin a strip beside it one way only).
    const asked = d.source.kind === 'sheet' || d.turned || laid[d.part.id] !== undefined;
    const drop: [number, number] | null = d.landing ? [d.landing.x, d.landing.y] : null;
    await run({ source: d.source, target, drop, rotated: asked ? d.rotated : null }, d.part.id, copy, target.kind === 'unplaced' ? LABEL.off(d.part.id) : LABEL.moved(d.part.id), true);
  }

  /** A click on an empty place of a sheet lets go of the picked part. */
  function letGo(e: MouseEvent) {
    const t = e.target as Element;
    if (!dropped && t.closest('svg.sheet') && !t.closest('.part, .spot')) held = null;
  }

  async function turn(pattern: number, copy: number, placement: number) {
    const pl = sol.patterns[pattern]?.placements[placement];
    if (!pl || app.busy) return;
    held = pickOf({ kind: 'sheet', pattern, placement }, pl.part, copy);
    if (!turnsOf(pl.part, pl, sol.patterns[pattern].copies).includes(!pl.rotated)) {
      app.refusal = blockedTurn(partOf(pl.part)).long;
      return;
    }
    await run({ source: { kind: 'sheet', pattern, placement, part: pl.part }, target: { kind: 'sheet', pattern }, drop: [pl.x, pl.y], rotated: !pl.rotated }, pl.part, copy, LABEL.turned(pl.part), false);
  }

  /** «Повернути» and R for the picked part: on its sheet, or in the hand before it goes on one. */
  function turnPicked() {
    if (!picked || !hand) return;
    if (picked.kind === 'sheet') void turn(picked.pattern, picked.copy, picked.placement);
    else turnUnplaced(picked.part);
  }

  function turnUnplaced(id: string) {
    const turns = turnsOf(id);
    const now = laidTurn(id, turns);
    if (turns.includes(!now)) laid[id] = !now;
    else app.refusal = blockedTurn(partOf(id)).long;
  }

  async function takeOff() {
    const p = picked;
    if (p?.kind !== 'sheet' || app.busy) return;
    await run({ source: { kind: 'sheet', pattern: p.pattern, placement: p.placement, part: p.part }, target: { kind: 'unplaced' }, drop: null, rotated: null }, p.part, p.copy, LABEL.off(p.part), true);
  }

  /** The picked part put on a sheet or a new one by a click. While more pieces of an unplaced part are
   *  left, the next click places the next one. */
  async function put(target: MoveTarget, drop: [number, number] | null, rotated: boolean | null) {
    const p = picked;
    if (!p || app.busy) return;
    const source: MoveSource = p.kind === 'sheet' ? { kind: 'sheet', pattern: p.pattern, placement: p.placement, part: p.part } : { kind: 'unplaced', part: p.part };
    const ok = await run({ source, target, drop, rotated }, p.part, p.kind === 'sheet' ? p.copy : 0, LABEL.moved(p.part), true);
    const now = app.project.result;
    if (ok && p.kind === 'unplaced' && now?.unplaced.some((u) => u.part === p.part)) held = { kind: 'unplaced', part: p.part, sol: now.solution };
  }

  function putOnSpot(pattern: number, copy: number, s: Spot) {
    void put({ kind: 'sheet', pattern, otherCopy: picked?.kind === 'sheet' && picked.pattern === pattern && picked.copy !== copy }, [s.x, s.y], nobodyTurned() && !s.rotated ? null : s.rotated);
  }

  /** The picked part comes from «Не розміщено» and was not turned there: it may lie either way. */
  const nobodyTurned = (): boolean => picked?.kind === 'unplaced' && laid[picked.part] === undefined;

  function putOnNew(stock: string, material: string) {
    if (!hand) app.notify(tr`Спершу клацніть деталь на листі або в «Не розміщено», тоді новий лист. Або перетягніть деталь сюди.`);
    else if (hand.part.material !== material) app.notify(tr`Деталь ${app.partName(hand.part.id)} — з іншого матеріалу: ${materialName(app.project, hand.part.material)}.`);
    else void put({ kind: 'new', stock }, null, nobodyTurned() ? null : hand.rotated);
  }

  /** The free places of a sheet the picked part fits into: as it lies now, else turned. */
  function spotsOn(pat: EPattern): Spot[] {
    if (!hand || drag?.started || app.busy || pat.material !== hand.part.material) return [];
    const { part, rotated, turns } = hand;
    const ways = [rotated, !rotated].filter((t) => turns.includes(t));
    return [...freeSpots(pat.leftovers, part, ways)].map(([leftover, turned]) => {
      const { x, y } = pat.leftovers[leftover];
      return { leftover, x, y, w: turned ? part.height : part.width, h: turned ? part.width : part.height, rotated: turned, turns: turned !== rotated };
    });
  }
  /** The picked part's sheet; of a «×N» card a change takes one of the N identical sheets. */
  const pickedWhere = $derived.by(() => {
    if (picked?.kind !== 'sheet') return tr`не розміщено`;
    const g = groups[picked.pattern];
    if (app.showAll) return tr`Лист ${g.from + picked.copy}`;
    return g.pattern.copies > 1 ? tr`${sheetLabel(g)} (зміниться один із ${g.pattern.copies} однакових)` : sheetLabel(g);
  });
  /** Said on both buttons that calculate again, once parts were moved by hand. */
  const movesNote = $derived(result.original ? ` ${tr`Переміщення вручну буде замінено новим розкроєм (Ctrl+Z поверне їх).`}` : '');

  /** What to do with the picked part, with the sheets its free places are on (some are out of view). */
  const pickHint = $derived.by(() => {
    if (!hand) return '';
    const on = groups.filter((g) => spotsOn(g.pattern).length > 0).map((g) => (g.from === g.to ? `${g.from}` : `${g.from}–${g.to}`));
    if (!on.length) return tr`На листах немає вільного місця для неї: клацніть «Новий лист» або звільніть місце.`;
    const where = on.length > 6 ? `${on.slice(0, 6).join(', ')}…` : on.join(', ');
    return on.length > 1 || where.includes('–')
      ? tr`Вільні місця (зелені) — на листах ${where}: клацніть місце, щоб покласти її туди, або перетягніть.`
      : tr`Вільні місця (зелені) — на листі ${where}: клацніть місце, щоб покласти її туди, або перетягніть.`;
  });

  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    // Behind a dialog or a message nothing moves.
    if (app.updates.open || app.mapping || app.refusal || app.busy) return;
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT')) return;
    if (e.key === 'Delete' && picked?.kind === 'sheet' && !drag) {
      e.preventDefault();
      void takeOff();
      return;
    }
    if (shortcutKey(e) !== 'r') return;
    if (drag && drag.started) {
      e.preventDefault();
      if (!drag.turns.includes(!drag.rotated)) {
        drag.refusedTurn = true;
        return;
      }
      drag.rotated = !drag.rotated;
      drag.turned = !drag.turned;
      [drag.w, drag.h] = [drag.h, drag.w];
      markOver();
    } else if (picked) {
      // The picked part first: it is the one with the buttons, wherever the pointer is.
      e.preventDefault();
      turnPicked();
    } else if (hovered) {
      e.preventDefault();
      void turn(hovered.pattern, hovered.copy, hovered.placement);
    }
  }

  function onOver(e: PointerEvent) {
    const g = (e.target as Element | null)?.closest?.('g.part');
    const svg = g?.closest('svg[data-pattern]');
    hovered =
      g && svg
        ? { pattern: Number(svg.getAttribute('data-pattern')), copy: Number(svg.closest('[data-copy]')?.getAttribute('data-copy') ?? 0), placement: Number(g.getAttribute('data-placement')) }
        : null;
  }

  /** What the dragged part would do if it were let go now. */
  const dragHint = $derived.by(() => {
    if (!drag?.started) return '';
    if (drag.wrong) return tr`Це лист з іншого матеріалу: сюди не можна.`;
    if (drag.landing) return drag.landing.clear ? tr`Відпустіть — стане на місце зеленого контуру.` : tr`Тут зайнято: програма поставить деталь на найближче вільне місце.`;
    if (drag.over?.startsWith('new')) return tr`Відпустіть — деталь ляже на новий лист.`;
    if (drag.over?.startsWith('unplaced')) return drag.source.kind === 'unplaced' ? tr`Перетягніть на лист.` : tr`Відпустіть — деталь буде знято з листа.`;
    return tr`Перетягніть на лист, на «Новий лист» або в «Не розміщено».`;
  });

  /** An unplaced part drawn small, as it will lie: its sides within 34 px. */
  const thumb = (p: EPart, turned: boolean): { w: number; h: number } => {
    const k = 34 / Math.max(p.width, p.height, 1);
    const [w, h] = [Math.max(4, p.width * k), Math.max(4, p.height * k)];
    return turned ? { w: h, h: w } : { w, h };
  };

  // New sheets a part can be dropped onto: per material, the rows with items left.
  const newTargets = $derived(
    result.job.stock
      .filter((s) => s.quantity === 'Unlimited' || stockUsed(sol.patterns, s.id) < s.quantity.Fixed)
      .map((s) => {
        const name = materialName(app.project, s.material);
        return {
          stock: s.id,
          material: s.material,
          name,
          size: size(s.width, s.height),
          // The size once: not again after a material name that already says it.
          showSize: !nameHasSize(name, s.width, s.height),
          left: s.quantity === 'Unlimited' ? null : s.quantity.Fixed - stockUsed(sol.patterns, s.id),
        };
      }),
  );

  // Cards are keyed by their pattern object, not its place: a move that inserts a sheet mid-list
  // leaves every other card (its open sections, its drawing) with its own sheet (lib/card-keys).
  const idOf = patternIds();
  const patternKey = $derived(patternKeys(sol.patterns, idOf));
  const cards = $derived(
    (app.showAll
      ? groups.flatMap((g) =>
          Array.from({ length: g.pattern.copies }, (_, k) => ({ key: `${patternKey[g.index]}-${k}`, g, copy: k, label: tr`Лист ${g.from + k}`, copies: 1 })),
        )
      : // The same key as the first card of «Усі листи», so switching keeps the cards already drawn.
        groups.map((g) => ({ key: `${patternKey[g.index]}-0`, g, copy: 0, label: sheetLabel(g), copies: g.pattern.copies }))
    ).map((c, pos) => ({ ...c, pos })),
  );
  /** Cards drawn at once on opening; the rest when they come near the view (SheetCard). */
  const EAGER_CARDS = 3;

  const unplacedCount = $derived(result.unplaced.reduce((a, u) => a + u.quantity, 0));
</script>

<svelte:window onkeydown={onKey} />

<div class="layout" bind:this={layoutEl} onpointerdowncapture={() => (dropped = false)} onclick={letGo} onpointerover={onOver} onpointerleave={() => (hovered = null)} role="presentation">
  <div class="top">
    {#if result.stale}
      <div class="stale" title={tr`Таблиці змінено після розрахунку; карти нижче — для попередніх даних`}>
        {#if hasPartsToCut(app.project)}
          {tr`Дані змінились після розрахунку. Карти нижче — для попередніх даних.`}
          <Btn variant="primary" title={tr`Розрахувати заново з поточними даними (F9)`} onclick={() => app.calculate('Normal')}>{tr`Перерахувати`}</Btn>
        {:else}
          {tr`Немає жодної заповненої деталі. Карти нижче — для попередніх даних.`}
          <Btn variant="primary" title={tr`Немає жодної заповненої деталі: потрібні довжина, ширина і кількість.`} onclick={() => (app.screen = 'job')} testid="to-parts">{tr`До таблиці деталей`}</Btn>
        {/if}
      </div>
    {/if}
    <div class="toolbar">
      <div class="seg" role="group" aria-label={tr`Показ листів`}>
        <Btn pressed={!app.showAll} title={tr`Однакові листи показано один раз з позначкою «×N»`} onclick={() => (app.showAll = false)}>{tr`Унікальні`}</Btn>
        <Btn pressed={app.showAll} title={tr`Кожен лист окремою карткою`} onclick={() => (app.showAll = true)}>{tr`Усі листи`}</Btn>
      </div>
      <Btn pressed={app.showCuts} title={tr`Показати або сховати лінії різів з їхніми номерами`} onclick={() => (app.showCuts = !app.showCuts)}>{tr`Лінії різів`}</Btn>
      <span class="sep" aria-hidden="true"></span>
      <div class="seg" role="group" aria-label={tr`Розрахунок`}>
        <Btn
          title={keys(`${tr`Розрахувати розкрій заново (F9).`}${movesNote}`)}
          disabled={!!app.busy}
          onclick={() => app.calculate('Normal')}>{tr`Перерахувати`}</Btn>
        <Btn
          title={keys(`${tr`Розрахувати краще (Shift+F9): довший пошук, може зекономити лист; зупиняється Esc.`}${movesNote}`)}
          disabled={!!app.busy}
          onclick={() => app.calculate('Thorough')}>{tr`Розрахувати краще`}</Btn>
      </div>
      {#if result.original}
        <Btn
          title={keys(tr`Деталі на картах змінено вручну після розрахунку. Скинути зміни: повернути розкрій, як його розрахувала програма; усі переміщення, повороти й зняті з листа деталі скасовуються разом (Ctrl+Z поверне їх)`)}
          disabled={!!app.busy}
          onclick={() => app.resetMoves()}
          testid="reset-moves">{tr`Скинути зміни`}</Btn>
      {/if}
      <div class="zoom" role="group" aria-label={tr`Масштаб`} title={tr`Масштаб карт розкрою на екрані (на друк не впливає)`}>
        <span>{tr`Масштаб`}</span>
        <Btn variant="quiet" title={tr`Зменшити карти`} disabled={zoom === ZOOMS[0]} onclick={() => zoomStep(-1)}>−</Btn>
        <select title={tr`Масштаб карт: «За шириною» — на всю ширину вікна`} value={String(zoom)} onchange={(e) => setZoom(Number(e.currentTarget.value))}>
          {#each ZOOMS as z (z)}<option value={String(z)}>{Math.round(z * 100)} %</option>{/each}
          <option value="0">{tr`За шириною`}</option>
        </select>
        <Btn variant="quiet" title={tr`Збільшити карти`} disabled={zoom === 0 || zoom === steps[steps.length - 1]} onclick={() => zoomStep(1)}>+</Btn>
      </div>
      <span class="spacer"></span>
      <label class="perpage" title={tr`Скільки листів друкувати на одній сторінці A4`}>
        {tr`На сторінці`}
        <select value={String(app.settings.print.perPage)} onchange={(e) => app.updateSettings((s) => ({ ...s, print: { ...s.print, perPage: Number(e.currentTarget.value) === 2 ? 2 : 1 } }))}>
          <option value="1">{tr`1 лист`}</option>
          <option value="2">{tr`2 листи`}</option>
        </select>
      </label>
      <Btn title={tr`Надрукувати карти розкрою для пилки (Ctrl+P): сторінки відкриються як PDF у програмі перегляду, звідти — друк`} onclick={() => app.print()}>{tr`Друк`}</Btn>
      <Btn title={tr`Зберегти ті самі сторінки у файл PDF (для клієнта), без принтера`} onclick={() => app.savePdf()} testid="save-pdf">{tr`Зберегти PDF`}</Btn>
      {#if inTauri}
        <Btn title={tr`Експорт у Excel: деталі, розміщення по листах, підсумок`} onclick={() => app.exportXlsx()}>Excel</Btn>
      {/if}
    </div>

    <div class="tiles">
      <div class="tile" title={tr`Скільки листів використано (усі матеріали)`}><b>{sol.totals.stock_items}</b><span>{plural(sol.totals.stock_items, NOUNS.sheet)}</span></div>
      <div class="tile" title={tr`Площа всіх розміщених деталей, м²`}><b>{m2(sol.totals.parts_area)}</b><span>{tr`м² деталей`}</span></div>
      <div class="tile" title={tr`Відходи: робоча площа листів без деталей (пропил і залишки), у відсотках`}><b>{pct(sol.totals.waste_percent)}</b><span>{tr`відходи`}</span></div>
      <div class="tile" title={tr`Сумарна довжина різів (без обрізки країв), м`}><b>{m(sol.totals.cut_length)}</b><span>{tr`м різів`}</span></div>
      <div class="tile" title={tr`Кількість різів (без обрізки країв)`}><b>{sol.totals.cut_count}</b><span>{plural(sol.totals.cut_count, NOUNS.cut)}</span></div>
      <div class="tile" class:bad={unplacedCount > 0} title={tr`Деталі, які не розміщено на листах`}><b>{unplacedCount}</b><span>{tr`не розміщено`}</span></div>
    </div>
    {#if result.job.materials.length > 1}
      <table class="plain permat">
        <thead>
          <tr>
            <th title={tr`Матеріал, з якого ріжуться листи цього рядка`}>{tr`Матеріал`}</th>
            <th class="num" title={tr`Листів цього матеріалу`}>{tr`Листів`}</th>
            <th class="num" title={tr`Площа деталей, м²`}>{tr`Деталі, м²`}</th>
            <th class="num" title={tr`Відходи, %`}>{tr`Відходи`}</th>
            <th class="num" title={tr`Довжина різів, м`}>{tr`Різи, м`}</th>
            <th class="num" title={tr`Кількість різів`}>{tr`Різів`}</th>
            <th class="num" title={tr`Не розміщено деталей`}>{tr`Не розміщено`}</th>
          </tr>
        </thead>
        <tbody>
          {#each sol.materials as mt (mt.material)}
            <tr>
              <td>{materialName(app.project, mt.material)}</td>
              <td class="num">{mt.totals.stock_items}</td>
              <td class="num">{m2(mt.totals.parts_area)}</td>
              <td class="num">{pct(mt.totals.waste_percent)}</td>
              <td class="num">{m(mt.totals.cut_length)}</td>
              <td class="num">{mt.totals.cut_count}</td>
              <td class="num">{mt.totals.unplaced_count}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    <p class="help muted">{keys(tr`Клацніть деталь: біля неї з’являться кнопки «Повернути» і «Зняти з листа», а вільні місця, куди вона стає, позеленіють — клацніть таке місце, щоб перекласти її туди. Або просто перетягніть деталь: на інше місце, на інший лист того ж матеріалу, на новий лист чи в «Не розміщено». Ctrl+Z — скасувати.`)}</p>
  </div>

  <div class="main">
    <div class="cards" bind:clientWidth={cardsWidth}>
      <!-- What the picked or dragged part can do now, at the top of the view however far down its sheet
           is: a sticky strip of no height of its own, so it shifts nothing when it comes and goes. -->
      <div class="pickanchor">
        {#if drag?.started}
          <div class="pickbar dragging" data-testid="dragbar">
            <span><b>{tr`Деталь ${app.partName(drag.part.id)}`}</b> {tr`${size(drag.part.width, drag.part.height)} мм. ${dragHint}`}</span>
            <span class="keysline" class:refused={drag.refusedTurn}>
              {#if drag.turns.includes(!drag.rotated)}<kbd>R</kbd> {tr`повернути`}{:else}{tr`не повертається: ${blockedTurn(drag.part).short}`}{/if}
              <kbd>Esc</kbd> {tr`скасувати`}
            </span>
          </div>
        {:else if picked && hand}
          <div class="pickbar" data-testid="pickbar">
            <span title={tr`Вибрана деталь: що з нею можна зробити`}>
              <b>{tr`Деталь ${app.partName(hand.part.id)}`}</b>
              {tr`${size(hand.part.width, hand.part.height)} мм · ${pickedWhere}${hand.rotated ? tr` · повернута` : ''}. ${pickHint}`}
            </span>
            <Btn variant="quiet" title={tr`Відпустити деталь: кнопки й зелені місця зникнуть (Esc)`} onclick={() => (held = null)}>×</Btn>
          </div>
        {/if}
      </div>
      {#snippet tools()}
        {#if hand}
          <div class="parttools" role="toolbar" aria-label={tr`Вибрана деталь`} data-testid="part-tools">
            <Btn
              title={hand.canTurn ? tr`Повернути деталь на 90° на тому ж місці (R)` : blockedTurn(hand.part).long}
              disabled={!hand.canTurn || app.busy !== null}
              onclick={turnPicked}>{@render turnIcon()} {tr`Повернути`}</Btn>
            {#if !hand.canTurn}<span class="why">{blockedTurn(hand.part).short}</span>{/if}
            <Btn
              title={tr`Зняти деталь з листа в «Не розміщено» (Delete); звідти її можна покласти на будь-який лист`}
              disabled={app.busy !== null}
              onclick={takeOff}>{tr`Зняти з листа`}</Btn>
          </div>
        {/if}
      {/snippet}
      {#each byMaterial as bm (bm.id)}
        <h2 class="mat" title={tr`Матеріал: нижче — його листи по порядку`}>{materialName(app.project, bm.id)}</h2>
        {#each cards.filter((c) => c.g.pattern.material === bm.id) as c (c.key)}
          <SheetCard
            pattern={c.g.pattern as EPattern}
            index={c.g.index}
            label={c.label}
            copies={c.copies}
            copy={c.copy}
            {scale}
            {stacked}
            dragging={draggingIn(c.g.index, c.copy)}
            over={!!drag?.started && drag.over === `sheet:${c.g.index}:${c.copy}`}
            picked={picked?.kind === 'sheet' && picked.pattern === c.g.index && picked.copy === c.copy ? picked.placement : null}
            tools={drag?.started ? undefined : tools}
            landing={drag?.landing && drag.landing.pattern === c.g.index && drag.landing.copy === c.copy ? drag.landing : null}
            spots={spotsOn(c.g.pattern)}
            onspot={(s) => putOnSpot(c.g.index, c.copy, s)}
            onpartdown={(e, p) => startFromSheet(e, c.g.index, c.copy, p)}
            onpartturn={(p) => turn(c.g.index, c.copy, p)}
            eager={c.pos < EAGER_CARDS || fresh.has(c.g.pattern)} />
        {/each}
      {/each}
    </div>

    <aside class="side">
      <div class="panel unplaced" class:over={drag?.over?.startsWith('unplaced')} data-drop="unplaced" data-testid="unplaced">
        <h2 title={tr`Деталі, що не потрапили на листи. Перетягніть деталь сюди, щоб зняти її з листа, або звідси на лист.`}>{tr`Не розміщено (${unplacedCount})`}</h2>
        {#if result.unplaced.length}
          <ul>
            {#each result.unplaced as u, i (i)}
              {@const p = partOf(u.part)}
              {@const turns = turnsOf(u.part)}
              {@const turned = laidTurn(u.part, turns)}
              <li>
                <button
                  class="upart"
                  class:picked={picked?.kind === 'unplaced' && picked.part === u.part}
                  title={tr`Деталь ${app.partName(u.part)}: ${UNPLACED_TEXT[u.reason]}. Клацніть, щоб побачити вільні місця для неї, або перетягніть на лист.`}
                  onpointerdown={(e) => startFromUnplaced(e, u.part)}
                  onclick={(e) => {
                    // From the keyboard only: the pointer's click is the end of its own press (onUp).
                    if (e.detail === 0 && !app.busy) held = { kind: 'unplaced', part: u.part, sol };
                  }}>
                  <span class="thumbbox" aria-hidden="true">
                    {#if p}<span class="thumb" style:width="{thumb(p, turned).w}px" style:height="{thumb(p, turned).h}px"></span>{/if}
                  </span>
                  <span><b>{app.partName(u.part)}</b> {tr`${p ? size(p.width, p.height) : ''} мм × ${u.quantity} шт`}</span>
                  <span class="muted">{p ? materialName(app.project, p.material) : ''}{turned ? tr` · повернута` : ''}</span>
                  <span class="reason">{UNPLACED_TEXT[u.reason]}</span>
                </button>
                {#if turns.length > 1}
                  <button class="uturn" title={tr`Повернути деталь на 90°, перш ніж класти її на лист`} aria-label={tr`Повернути деталь ${app.partName(u.part)}`} onclick={() => turnUnplaced(u.part)}>{@render turnIcon()}</button>
                {/if}
              </li>
            {/each}
          </ul>
        {:else}
          <p class="muted">{tr`Усі деталі розміщено.`}</p>
        {/if}
      </div>
      {#if newTargets.length}
        <div class="panel newsheets">
          <h3 title={tr`Перетягніть деталь на новий лист або виберіть її й клацніть тут`}>{tr`Новий лист`}</h3>
          {#each newTargets as t (t.stock)}
            <button class="newsheet" class:over={drag?.over === `new:${t.stock}`} class:ready={hand?.part.material === t.material} disabled={!!app.busy} data-drop="new" data-stock={t.stock} title={tr`Новий лист ${t.size} мм${t.left === null ? '' : tr` (залишилось ${t.left})`}, ${t.name}: перетягніть сюди деталь цього матеріалу або виберіть її й клацніть тут`} onclick={() => putOnNew(t.stock, t.material)}>
              + {t.name}{#if t.showSize}{' · '}<span class="nowrap">{t.size}</span>{/if}{#if t.left !== null}{' '}<span class="nowrap">{tr`(залишилось ${t.left})`}</span>{/if}
            </button>
          {/each}
        </div>
      {/if}
      <p class="muted calcinfo" title={tr`Як і коли розраховано`}>
        {EFFORT_LABEL[result.effort] ?? EFFORT_LABEL.Normal}, {dateTimeText(result.computedAt)}.
        {sol.stopped_early ? tr`Зупинено за часом.` : ''}
      </p>
    </aside>
  </div>
</div>

{#if drag && drag.started}
  <div
    class="ghost"
    style:transform="translate({drag.x - grabOffset(drag)[0]}px, {drag.y - grabOffset(drag)[1]}px)"
    style:width="{drag.w * scale}px"
    style:height="{drag.h * scale}px">
    <span>{app.partName(drag.part.id)}{drag.rotated ? ' ↻' : ''}</span>
  </div>
{/if}

{#snippet turnIcon()}
  <svg class="turnicon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"
    ><path d="M13.2 8.6a5.3 5.3 0 1 1-1.7-4.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><path d="M12.9 1.2v3.9H9z" fill="currentColor" /></svg>
{/snippet}

<style>
  .layout {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .stale {
    display: flex;
    gap: 12px;
    align-items: center;
    background: var(--warn-soft);
    color: var(--warn);
    border: 1px solid #ecd3a5;
    border-radius: var(--radius);
    padding: 6px 10px;
    font-weight: 600;
    margin-bottom: 8px;
  }

  /* One line at 1366 px, «Скинути зміни» and the desktop's «Excel» included. */
  .toolbar {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
  }

  .seg {
    display: flex;
  }

  .seg :global(.btn:first-child) {
    border-start-end-radius: 0;
    border-end-end-radius: 0;
  }

  .seg :global(.btn:last-child) {
    border-start-start-radius: 0;
    border-end-start-radius: 0;
    margin-inline-start: -1px;
  }

  .spacer {
    flex: 1;
  }

  .sep {
    width: 1px;
    align-self: stretch;
    margin: 2px 4px;
    background: var(--line, #d8d4cc);
  }

  .zoom {
    display: flex;
    gap: 4px;
    align-items: center;
    font-size: 13px;
  }

  .perpage {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--muted);
  }

  .perpage select {
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    padding: 4px;
    background: var(--panel);
  }

  .tiles {
    display: flex;
    gap: 10px;
    margin-top: 10px;
    flex-wrap: wrap;
  }

  .tile {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 8px 14px;
    min-width: 120px;
    display: flex;
    flex-direction: column;
  }

  .tile b {
    font-size: 20px;
    font-variant-numeric: tabular-nums;
  }

  .tile span {
    color: var(--muted);
    font-size: 12px;
  }

  .tile.bad {
    background: var(--warn-soft);
    border-color: #ecd3a5;
  }

  .permat {
    margin-top: 8px;
    max-width: 820px;
    background: var(--panel);
  }

  .help {
    font-size: 12px;
    margin: 8px 0 0;
  }

  .main {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 290px;
    gap: 14px;
    align-items: start;
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .mat {
    margin: 6px 0 0;
  }

  .side {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .unplaced {
    padding: 10px;
    min-height: 120px;
  }

  .unplaced.over,
  .newsheet.over {
    outline: 2px dashed var(--accent);
    background: var(--accent-soft);
  }

  .unplaced ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 50vh;
    overflow: auto;
  }

  .pickanchor {
    position: sticky;
    top: 0;
    height: 0;
    z-index: 6;
    /* No gap of the column for a strip of no height. */
    margin-bottom: -12px;
  }

  .pickbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    margin-top: 4px;
    border: 1px solid var(--accent);
    border-radius: var(--radius);
    background: var(--accent-soft);
    box-shadow: 0 4px 14px rgb(0 0 0 / 0.16);
  }

  .pickbar span {
    margin-inline-end: auto;
  }

  /* The pointer goes through the strip to the sheet under it. */
  .pickbar.dragging {
    pointer-events: none;
    background: #fff;
  }

  .pickbar .keysline {
    margin-inline-end: 0;
    color: var(--muted);
    font-size: 12.5px;
  }

  .pickbar .keysline.refused {
    color: var(--error);
    font-weight: 600;
  }

  kbd {
    font: inherit;
    font-size: 11px;
    border: 1px solid var(--line-strong);
    border-radius: 3px;
    padding: 0 4px;
    margin-inline-start: 6px;
    background: var(--panel);
  }

  /* Beside the picked part, on the drawing. */
  .parttools {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    background: var(--panel);
    border: 1px solid var(--accent);
    border-radius: 8px;
    box-shadow: 0 3px 12px rgb(0 0 0 / 0.22);
    font-size: 13px;
  }

  .parttools :global(.btn) {
    border-color: transparent;
    padding: 4px 9px;
  }

  .parttools :global(.btn:hover:not(:disabled)) {
    background: var(--accent-soft);
  }

  .parttools .why {
    color: var(--warn);
    font-size: 12px;
    padding-inline-end: 6px;
    border-inline-end: 1px solid var(--line);
    white-space: nowrap;
  }

  .turnicon {
    flex: none;
  }

  .unplaced li {
    display: flex;
    gap: 4px;
  }

  .thumbbox {
    grid-row: 1 / span 3;
    width: 38px;
    display: grid;
    place-items: center;
  }

  .thumb {
    background: var(--wood);
    border: 1px solid var(--wood-edge);
  }

  .uturn {
    flex: none;
    width: 32px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--accent);
    display: grid;
    place-items: center;
  }

  .uturn:hover,
  .upart:hover {
    border-color: var(--accent);
  }

  .upart {
    touch-action: none;
    flex: 1;
    min-width: 0;
    text-align: start;
    border: 1px solid var(--line);
    background: #fffaf0;
    border-radius: var(--radius);
    padding: 6px 8px;
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0 8px;
    cursor: grab;
    font-size: 12.5px;
  }

  .upart.picked {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: var(--accent-soft);
  }

  .upart .muted,
  .upart .reason {
    grid-column: 2;
  }

  .reason {
    color: var(--warn);
  }

  .newsheets {
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .newsheet {
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius);
    padding: 10px;
    color: var(--accent);
    font-size: 12.5px;
    background: transparent;
    text-align: start;
  }

  /* The picked part can go here: the same green as the free places on the sheets. */
  .newsheet.ready {
    border-color: #2f7d5f;
    background: rgb(47 125 95 / 0.1);
  }

  .newsheet:hover:not(:disabled) {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  /* A size never breaks inside it («2 800 × 2 070» stays on one line). */
  .newsheet .nowrap {
    white-space: nowrap;
  }

  .calcinfo {
    font-size: 12px;
  }

  /* Moved with a transform, not left/top: a pointer move then needs no layout of the page. */
  .ghost {
    position: fixed;
    left: 0;
    top: 0;
    pointer-events: none;
    background: rgb(226 199 147 / 0.55);
    border: 2px solid var(--accent);
    z-index: 60;
    display: grid;
    place-items: center;
    font-weight: 700;
    color: #3b2d12;
    font-size: 12px;
    min-width: 14px;
    min-height: 14px;
  }
</style>
