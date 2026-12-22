<script lang="ts">
  import { typedNumber } from '../lib/format';
  import { i18n, keepSizes, tr } from '../lib/i18n.svelte';
  // «+ Матеріал»: the catalogue grouped by kind (Фанера ФК, МДФ шпонований, …), each group folded
  // until opened, with a search over names, thicknesses and sizes. A long catalogue stays one short
  // list of groups instead of a select of a hundred lines. Each site material shows its wood's
  // photo with its thickness on it, so rows of one kind still differ at a glance.
  import type { MaterialDef } from '../lib/model';
  import { groupLabel, groupMaterials, materialMatches } from '../lib/catalogue';
  import { SITE_KEYWORDS } from '../lib/site-catalogue';
  import { materialPhoto } from '../lib/material-photos';

  interface Props {
    materials: MaterialDef[];
    onpick: (m: MaterialDef) => void;
  }
  let { materials, onpick }: Props = $props();

  let open = $state(false);
  let query = $state('');
  let root: HTMLElement | undefined = $state();
  let search: HTMLInputElement | undefined = $state();
  /** Groups opened by hand; a search opens every group that has a match, except those folded
   *  during that search. */
  let opened = $state<Set<string>>(new Set());
  let foldedInSearch = $state<Set<string>>(new Set());
  let button: HTMLButtonElement | undefined = $state();

  const found = $derived(query.trim() ? materials.filter((m) => materialMatches(m, query, SITE_KEYWORDS.get(m.id))) : materials);
  const groups = $derived(groupMaterials(found));

  /** Opened near the window's far edge, the list aligns to the button's far side. */
  let alignRight = $state(false);

  function toggle() {
    open = !open;
    if (open) {
      const box = root?.getBoundingClientRect();
      alignRight = !!box && (i18n.rtl ? window.innerWidth - box.right : box.left) + 440 > window.innerWidth;
      query = '';
      queueMicrotask(() => search?.focus());
    }
  }

  /** The photo of a group's header: its first material that has one. */
  function groupPhoto(items: MaterialDef[]): string | undefined {
    for (const m of items) {
      const p = materialPhoto(m.id);
      if (p) return p;
    }
    return undefined;
  }

  const thicknessText = typedNumber;

  function pick(m: MaterialDef) {
    open = false;
    onpick(m);
  }

  function flip(name: string) {
    const searching = !!query.trim();
    const next = new Set(searching ? foldedInSearch : opened);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    if (searching) foldedInSearch = next;
    else opened = next;
  }

  function onSearch() {
    foldedInSearch = new Set();
  }

  function onWindowDown(e: PointerEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }

  function onKey(e: KeyboardEvent) {
    // The search's own keys: Ctrl+Z is its text's undo, not the job's, and F9 or Ctrl+S wait.
    e.stopPropagation();
    if (e.key === 'Escape') {
      open = false;
      button?.focus();
    } else if (e.key === 'Enter' && found.length === 1) {
      e.preventDefault();
      pick(found[0]);
    }
  }
</script>

<svelte:window onpointerdown={onWindowDown} />

<div class="picker" bind:this={root}>
  <button bind:this={button} type="button" class="add" title={tr`Додати матеріал із довідника в завдання`} aria-expanded={open} onclick={toggle}>{tr`+ Матеріал`}</button>
  {#if open}
    <div class="pop panel" class:right={alignRight} role="dialog" aria-label={tr`Вибір матеріалу`} tabindex="-1" onkeydown={onKey}>
      <input
        bind:this={search}
        bind:value={query}
        oninput={onSearch}
        class="search"
        placeholder={tr`Пошук: «ФК 18», «дуб 19», «2800», артикул…`}
        title={tr`Пошук за назвою, товщиною, розміром листа, ґатунком або артикулом із сайту. Enter — додати, якщо знайдено один.`} />
      <div class="list">
        {#each groups as g (g.name)}
          {@const isOpen = query.trim() ? !foldedInSearch.has(g.name) : opened.has(g.name) || groups.length === 1}
          {@const headPhoto = groupPhoto(g.items)}
          <section class="group">
            <button type="button" class="head" aria-expanded={isOpen} title={isOpen ? tr`Згорнути групу` : tr`Показати матеріали групи`} onclick={() => flip(g.name)}>
              <span class="arrow">{isOpen ? '▾' : '▸'}</span>
              {#if headPhoto}<img class="gphoto" src={headPhoto} alt="" width="20" height="20" />{:else}<span class="gphoto none"></span>{/if}
              <span class="gname">{groupLabel(g.name)}</span>
              <span class="count muted">{g.items.length}</span>
            </button>
            {#if isOpen}
              <ul>
                {#each g.items as m (m.id)}
                  {@const photo = materialPhoto(m.id)}
                  <li>
                    <button type="button" class="item" title={tr`Додати «${m.name}» у завдання: лист ${m.length} × ${m.width} мм, товщина ${m.thickness} мм${m.skus?.length ? tr`; артикул ${m.skus.join(', ')}` : ''}`} onclick={() => pick(m)}>
                      <span class="thumb" class:none={!photo}>
                        {#if photo}<img src={photo} alt="" width="32" height="32" />{/if}
                        <span class="thick">{thicknessText(m.thickness)}</span>
                      </span>
                      <span class="iname">{keepSizes(m.name)}</span>
                      <span class="size muted">{keepSizes(`${m.length} × ${m.width}`)}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {:else}
          <p class="muted empty">{materials.length ? tr`Нічого не знайдено.` : tr`Усі матеріали довідника вже в завданні.`}</p>
        {/each}
      </div>
      <p class="hint muted">{tr`Довідник матеріалів — у «Налаштуваннях».`}</p>
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
  }

  .add {
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius);
    background: transparent;
    padding: 6px 10px;
    color: var(--accent);
    cursor: pointer;
  }

  .pop {
    position: absolute;
    z-index: 30;
    top: calc(100% + 4px);
    inset-inline-start: 0;
    width: min(430px, calc(100vw - 24px));
    max-height: min(70vh, 560px);
    display: flex;
    flex-direction: column;
    padding: 8px;
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.14);
  }

  .pop.right {
    inset-inline: auto 0;
  }

  .search {
    width: 100%;
    box-sizing: border-box;
    margin-bottom: 6px;
  }

  .list {
    overflow-y: auto;
    min-height: 0;
  }

  .head {
    display: flex;
    width: 100%;
    gap: 6px;
    align-items: center;
    border: 0;
    background: transparent;
    padding: 5px 4px;
    text-align: start;
    cursor: pointer;
    font-weight: 600;
    border-radius: 4px;
  }

  .head:hover,
  .item:hover {
    background: var(--accent-soft);
  }

  .gname {
    flex: 1;
  }

  .arrow {
    width: 1em;
  }

  ul {
    list-style: none;
    margin: 0 0 4px;
    padding: 0 0 0 18px;
  }

  .gphoto {
    width: 20px;
    height: 20px;
    flex: none;
    border-radius: 3px;
    object-fit: cover;
  }

  .gphoto.none {
    background: var(--line);
  }

  .item {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 8px;
    border: 0;
    background: transparent;
    padding: 4px 6px;
    text-align: start;
    cursor: pointer;
    border-radius: 4px;
  }

  .iname {
    flex: 1;
  }

  /* The wood's photo with the thickness on it; a hand-added material gets the same box, plain. */
  .thumb {
    position: relative;
    width: 32px;
    height: 32px;
    flex: none;
    border-radius: 4px;
    overflow: hidden;
    background: var(--line);
  }

  .thumb img {
    display: block;
    width: 100%;
    height: 100%;
  }

  .thick {
    position: absolute;
    inset-inline-end: 0;
    bottom: 0;
    padding: 0 3px;
    border-start-start-radius: 4px;
    background: rgba(0, 0, 0, 0.62);
    color: #fff;
    font-size: 10px;
    font-weight: 600;
    line-height: 13px;
    font-variant-numeric: tabular-nums;
  }

  .thumb.none .thick {
    background: transparent;
    color: var(--muted);
    inset: 0;
    display: grid;
    place-items: center;
    padding: 0;
    font-size: 11px;
  }

  .size {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .empty,
  .hint {
    margin: 6px 4px 0;
    font-size: 12px;
  }
</style>
