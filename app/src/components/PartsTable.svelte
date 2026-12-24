<script lang="ts">
  import { compareNames, i18n, keepSizes, tr } from '../lib/i18n.svelte';
  import { tick } from 'svelte';
  import { app } from '../lib/app.svelte';
  import { type NumField, oversize, parseCell, rowsToTsv, sideOfKey } from '../lib/cells';
  import { ask } from '../lib/host';
  import { NOUNS, count, typedNumber } from '../lib/format';
  import { type Grain, type PartRow, type Sides, lengthIsLong, partIsBlank, partIsIncomplete, partIsReady } from '../lib/model';
  import { addPartRow, deleteParts, patchParts, setPartField, setPartsBand, setPartsSides, type PartField } from '../lib/reducers';
  import { isTableText, parseSideCounts, sidesFor } from '../lib/paste';
  import Btn from './Btn.svelte';
  import DelBtn from './DelBtn.svelte';
  import { keys, shortcutKey } from '../lib/platform';
  import { partNumbers } from '../lib/job';

  const parts = $derived(app.project.parts);
  const selected = $derived(new Set(app.selection));
  /** The row a Shift-click range starts from, by id: a sort, a delete or an undo moves rows. */
  let anchor: string | null = null;
  let tableEl: HTMLDivElement;
  /** The last sort, shown (▲/▼) while the rows are still in its order: any edit, paste or undo that
   *  makes new rows takes the mark off. */
  let sorted = $state.raw<{ key: SortKey; desc: boolean; parts: PartRow[] } | null>(null);
  const sortShown = $derived(sorted && sorted.parts === parts ? sorted : null);

  // Editable columns in order, for the keyboard: their index is `data-col`.
  const COLS = ['material', 'length', 'width', 'qty', 'grain', 'band', 'sides', 'order', 'client', 'note'] as const;
  type Col = (typeof COLS)[number];

  const GRAINS: { v: Grain; label: string; title: string }[] = [
    { v: 'along', label: tr`вздовж`, title: tr`Не повертати: довжина деталі йде вздовж волокна листа` },
    { v: 'any', label: tr`байдуже`, title: tr`Можна повертати на 90°, якщо так вигідніше` },
    { v: 'group', label: tr`група`, title: tr`Усі деталі «група» цього матеріалу повертаються разом або жодна` },
  ];

  const fmt = typedNumber;
  const defaultBand = () => app.settings.bands[0]?.id ?? '';

  function set<K extends PartField>(id: string, field: K, value: PartRow[K], label: () => string) {
    app.edit((p) => setPartField(p, id, field, value), label, `cell:${id}:${field}`);
  }

  // A wrong number (0, a fraction of a piece, text, a negative size) is stored as no value, so the
  // row is not ready and is not calculated; the cell keeps the typed text, red (app.cellDrafts).
  const draftKey = (id: string, field: NumField) => `${id}:${field}`;
  const isBad = (r: PartRow, field: NumField) => r[field] == null && draftKey(r.id, field) in app.cellDrafts;
  // The typed text stays while the cell is being typed in: «1,05» is kept as 1,1 mm, and showing
  // «1,1» at once would jump the cursor. Leaving the cell shows the value kept (blurNum).
  const cellText = (r: PartRow, field: NumField) => {
    const k = draftKey(r.id, field);
    return k in app.cellDrafts ? app.cellDrafts[k] : fmt(r[field]);
  };

  function onNum(e: Event, id: string, field: NumField, label: () => string) {
    const el = e.currentTarget as HTMLInputElement;
    const { value, bad } = parseCell(field, el.value);
    const rounded = value !== null && fmt(value) !== el.value.trim();
    app.setCellDraft(draftKey(id, field), bad || rounded ? el.value : null);
    set(id, field, value, label);
  }

  function blurNum(r: PartRow, field: NumField) {
    if (!isBad(r, field)) app.setCellDraft(draftKey(r.id, field), null);
  }

  async function focusCell(row: number, col: number) {
    await tick();
    const el = tableEl?.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`);
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  }

  async function addRow(focusCol = 1) {
    const material = app.activeMaterialId ?? '';
    if (!material) {
      app.notify(tr`Спершу додайте матеріал у завдання.`, 'error');
      return;
    }
    let made = '';
    app.edit((p) => {
      const r = addPartRow(p, material, app.settings.defaults.grain);
      made = r.id;
      return r.project;
    }, () => tr`Новий рядок`);
    const row = app.project.parts.findIndex((p) => p.id === made);
    await focusCell(row, focusCol);
  }

  function onCellKey(e: KeyboardEvent, row: number, col: number) {
    const el = e.currentTarget as HTMLElement;
    const input = el instanceof HTMLInputElement ? el : null;
    const atStart = !input || (input.selectionStart === 0 && input.selectionEnd === 0);
    const atEnd = !input || (input.selectionStart === input.value.length && input.selectionEnd === input.value.length);
    if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.altKey)) {
      e.preventDefault();
      // Typing a list by hand: 600 Tab 400 Tab 2 Enter goes on in the next row's «Довжина», a new
      // row at the end; in a filled row below, Enter keeps the column, as in Excel.
      const enter = e.key === 'Enter';
      if (row + 1 < parts.length) focusCell(row + 1, enter && partIsBlank(parts[row + 1]) ? 1 : col);
      else if (enter) {
        if (partIsBlank(parts[row])) focusCell(row, 1);
        else addRow(1);
      }
    } else if (e.key === 'ArrowUp' && !e.altKey) {
      e.preventDefault();
      if (row > 0) focusCell(row - 1, col);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // On a closed list the side arrows would change its value: here they only move between cells.
      if (el instanceof HTMLSelectElement) e.preventDefault();
      const left = e.key === (i18n.rtl ? 'ArrowRight' : 'ArrowLeft');
      if (left ? atStart && col > 0 : atEnd && col < COLS.length - 1) {
        e.preventDefault();
        focusCell(row, col + (left ? -1 : 1));
      }
    }
  }

  /** The heading of a narrow column: a language whose word is too long for it gets the short one. */
  const narrow = (word: string, short: string) => (word.length > 8 ? short : word);

  function clickRow(e: MouseEvent, i: number) {
    const id = parts[i].id;
    const from = anchor === null ? -1 : parts.findIndex((p) => p.id === anchor);
    if (e.shiftKey && from >= 0) {
      const [a, b] = from < i ? [from, i] : [i, from];
      app.selection = parts.slice(a, b + 1).map((p) => p.id);
    } else if (e.ctrlKey || e.metaKey) {
      app.selection = selected.has(id) ? app.selection.filter((x) => x !== id) : [...app.selection, id];
      anchor = id;
    } else {
      app.selection = selected.size === 1 && selected.has(id) ? [] : [id];
      anchor = id;
    }
  }

  function rowHeadKey(e: KeyboardEvent, i: number) {
    if (e.key === 'Delete') {
      e.preventDefault();
      removeSelected();
    } else if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'a') {
      e.preventDefault();
      app.selection = parts.map((p) => p.id);
    } else if (e.key === 'ArrowDown' && i + 1 < parts.length) {
      e.preventDefault();
      if (e.shiftKey) app.selection = [...new Set([...app.selection, parts[i + 1].id])];
      tableEl.querySelector<HTMLElement>(`[data-head="${i + 1}"]`)?.focus();
    } else if (e.key === 'ArrowUp' && i > 0) {
      e.preventDefault();
      if (e.shiftKey) app.selection = [...new Set([...app.selection, parts[i - 1].id])];
      tableEl.querySelector<HTMLElement>(`[data-head="${i - 1}"]`)?.focus();
    }
  }

  /** The box beside the number: marks one row more, or with Shift all from the last one marked. */
  function markRow(e: MouseEvent & { currentTarget: HTMLInputElement }, i: number) {
    const id = parts[i].id;
    const from = e.shiftKey ? parts.findIndex((p) => p.id === anchor) : -1;
    if (from >= 0) {
      const range = parts.slice(Math.min(from, i), Math.max(from, i) + 1).map((p) => p.id);
      app.selection = [...new Set([...app.selection, ...range])];
    } else {
      app.selection = selected.has(id) ? app.selection.filter((x) => x !== id) : [...app.selection, id];
      anchor = id;
    }
    // The browser has flipped the box by itself; a row that Shift left marked must keep its tick.
    e.currentTarget.checked = selected.has(id);
  }

  const allMarked = $derived(parts.length > 0 && parts.every((p) => selected.has(p.id)));

  /** No question before it: the message says how to bring the rows back. The keyboard goes on from
   *  the row that took the place of the first one deleted. */
  async function removeRows(ids: string[]) {
    const before = app.project;
    const gone = new Set(ids);
    const at = parts.findIndex((p) => gone.has(p.id));
    app.edit((p) => deleteParts(p, gone), () => tr`Видалено рядків: ${ids.length}`);
    if (app.project === before) return;
    app.dropGoneSelection();
    // A warning or an error stays until it is closed: a paste's list of rows to check, for one.
    if (!app.toast || app.toast.kind === 'info') app.notify(keys(tr`Видалено рядків: ${ids.length}. Ctrl+Z — повернути.`));
    await tick();
    tableEl?.querySelector<HTMLElement>(`[data-head="${Math.min(at, parts.length - 1)}"]`)?.focus({ preventScroll: true });
  }

  const removeSelected = () => app.selection.length && removeRows(app.selection);

  function patchSelected(patch: Partial<Omit<PartRow, 'id'>>, label: () => string) {
    app.edit((p) => patchParts(p, app.selection, patch), label);
  }

  // Band and sides go together (reducers.bandRule): marking a side with no band takes the first band
  // type, the last side unmarked drops the band; a band picked with no side marks all four.
  function toggleSide(r: PartRow, side: keyof Sides) {
    const sides = { ...r.sides, [side]: !r.sides[side] };
    app.edit((p) => setPartsSides(p, [r.id], sides, defaultBand()), () => tr`Кромки`);
  }

  /** «Д» or «К» typed on the «Сторони» cell: one more long (short) side, or none after both. */
  function toggleKind(r: PartRow, kind: 'long' | 'short') {
    const ks = sideButtons(r).filter(([, , , k]) => k === kind).map(([k]) => k);
    const off = ks.find((k) => !r.sides[k]);
    const sides = { ...r.sides };
    if (off) sides[off] = true;
    else for (const k of ks) sides[k] = false;
    app.edit((p) => setPartsSides(p, [r.id], sides, defaultBand()), () => tr`Кромки`);
  }

  function focusSide(row: number, side: number) {
    tableEl?.querySelector<HTMLElement>(`[data-row="${row}"][data-col="6"][data-side="${side}"]`)?.focus();
  }

  // The four letters are one stop of Tab (the first letter); the arrows move between them and on to
  // the next cells, Space switches the focused one, «Д»/«К» add a side, Enter goes down.
  function sideKey(e: KeyboardEvent, row: number, side: number, r: PartRow) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const kind = sideOfKey(e);
    if (kind) {
      e.preventDefault();
      toggleKind(r, kind);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = side + (e.key === (i18n.rtl ? 'ArrowRight' : 'ArrowLeft') ? -1 : 1);
      if (next >= 0 && next <= 3) focusSide(row, next);
      else focusCell(row, next < 0 ? 5 : 7);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const to = row + (e.key === 'ArrowUp' ? -1 : 1);
      if (to >= 0 && to < parts.length) focusSide(to, side);
    } else if (e.key === 'Enter') {
      onCellKey(e, row, 6);
    }
  }

  function setBand(r: PartRow, band: string) {
    app.edit((p) => setPartsBand(p, [r.id], band), () => tr`Кромка`, `cell:${r.id}:band`);
  }

  /** The selected rows as a table (SPEC 6.4 headers): pastes into Excel and back here. */
  function selectedTsv(): string {
    const rows = parts.filter((p) => selected.has(p.id));
    return rowsToTsv(rows, app.project.materials, app.settings.bands);
  }

  const copiedText = (n: number) => tr`Скопійовано рядків: ${n}. Їх можна вставити в Excel або в цю таблицю.`;

  // «Копіювати»: the page's own copy (works on a plain-http web page too, unlike the async
  // clipboard), which lands in onCopy below with the rows forced.
  let copyRows = false;
  async function copySelected() {
    if (!app.selection.length) return;
    copyRows = true;
    let done = false;
    try {
      done = document.execCommand('copy');
    } catch {
      done = false;
    } finally {
      copyRows = false;
    }
    if (done) return;
    try {
      await navigator.clipboard.writeText(selectedTsv());
      app.notify(copiedText(app.selection.length));
    } catch (e) {
      app.notify(tr`Не вдалося скопіювати: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  // Ctrl+C with rows selected copies the rows, unless some text is selected (then the usual copy).
  function onCopy(e: ClipboardEvent) {
    if (!app.selection.length || !e.clipboardData) return;
    if (!copyRows) {
      const a = document.activeElement;
      if ((a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) && a.selectionStart !== a.selectionEnd) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString()) return;
    }
    e.preventDefault();
    e.clipboardData.setData('text/plain', selectedTsv());
    app.notify(copiedText(app.selection.length));
  }

  function onPaste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    // A single value goes into the cell as usual; rows and columns become table rows.
    if (!isTableText(text)) return;
    e.preventDefault();
    app.paste(text);
  }

  type SortKey = 'material' | 'length' | 'width' | 'qty' | 'order' | 'client';
  /** The sortable columns: the value sorted on, the header's tooltip, the column's name. */
  const SORTS: Record<SortKey, { get: (p: PartRow) => string | number; tip: string; name: string }> = {
    material: { get: (p) => matName(p.material), tip: tr`Матеріал деталі: вона кладеться лише на листи свого матеріалу`, name: tr`Матеріал` },
    length: { get: (p) => p.length ?? 0, tip: tr`Довжина, мм — розмір уздовж волокна (уздовж довжини листа)`, name: tr`Довжина` },
    width: { get: (p) => p.width ?? 0, tip: tr`Ширина, мм — розмір поперек волокна`, name: tr`Ширина` },
    qty: { get: (p) => p.qty ?? 0, tip: tr`Кількість — скільки однакових деталей, шт`, name: tr`Кількість` },
    order: { get: (p) => p.order, tip: tr`Номер замовлення деталі: друкується в переліку деталей на карті`, name: tr`Замовлення` },
    client: { get: (p) => p.client, tip: tr`Клієнт, для якого деталь: друкується в переліку деталей на карті`, name: tr`Клієнт` },
  };
  const sortTitle = (key: SortKey) =>
    `${SORTS[key].tip}. ${
      sortShown?.key !== key
        ? tr`Клацніть, щоб відсортувати.`
        : sortShown.desc
          ? tr`Відсортовано у зворотному порядку; клацніть, щоб змінити напрямок.`
          : tr`Відсортовано за зростанням; клацніть, щоб змінити напрямок.`
    }`;
  const sortMark = (key: SortKey) => (sortShown?.key === key ? (sortShown.desc ? ' ▼' : ' ▲') : '');
  const ariaSort = (key: SortKey) => (sortShown?.key === key ? (sortShown.desc ? 'descending' : 'ascending') : undefined);

  function sortBy(key: SortKey) {
    const desc = sortShown?.key === key ? !sortShown.desc : false;
    const dir = desc ? -1 : 1;
    const { get } = SORTS[key];
    let changed = false;
    let numbered = false;
    app.edit((p) => {
      const rows = p.parts.slice().sort((a, b) => {
        const x = get(a);
        const y = get(b);
        return (typeof x === 'number' && typeof y === 'number' ? x - y : compareNames(String(x), String(y))) * dir;
      });
      if (rows.every((r, i) => r === p.parts[i])) return p;
      changed = true;
      numbered = !!p.result;
      // The layout stays current (its parts are found by id): only its part numbers, which are the
      // row positions, follow the new order, so the table and the drawings keep the same numbers.
      const next = { ...p, parts: rows };
      return p.result ? { ...next, result: { ...p.result, numbers: partNumbers(next) } } : next;
    }, () => tr`Сортування`);
    sorted = { key, desc, parts: app.project.parts };
    if (changed) {
      app.notify(
        keys([tr`Рядки відсортовано: ${SORTS[key].name} ${desc ? '▼' : '▲'}.`, ...(numbered ? [tr`Номери деталей на картах змінилися.`] : []), tr`Ctrl+Z — повернути.`].join(' ')),
      );
    }
  }

  async function clearAll() {
    const asked = app.project.parts;
    if (!parts.length) return;
    if (!(await ask(keys(tr`Видалити всі деталі з таблиці (${count(parts.length, NOUNS.row)})? Це можна скасувати (Ctrl+Z).`), { okLabel: tr`Видалити всі` }))) return;
    if (app.project.parts !== asked) return; // another job was opened under the question
    app.edit((p) => ({ ...p, parts: [], result: p.result ? { ...p.result, stale: true } : null }), () => tr`Очищено таблицю`);
    app.selection = [];
  }

  // «Д» marks a long side and «К» a short one, judged on the row's own sizes (a 300×600 part's long
  // sides are its width sides), the same letters as the paste, the copy and the printout.
  function sideButtons(r: PartRow): (typeof SIDES)['wide'] {
    return lengthIsLong(r.length, r.width) ? SIDES.long : SIDES.wide;
  }
  type SideButton = [side: keyof Sides, letter: string, title: string, kind: 'long' | 'short'];
  const SIDES: Record<'long' | 'wide', SideButton[]> = {
    long: [
      ['l1', tr`Д`, tr`перша довга сторона (уздовж довжини)`, 'long'],
      ['l2', tr`Д`, tr`друга довга сторона (уздовж довжини)`, 'long'],
      ['w1', tr`К`, tr`перша коротка сторона (уздовж ширини)`, 'short'],
      ['w2', tr`К`, tr`друга коротка сторона (уздовж ширини)`, 'short'],
    ],
    wide: [
      ['l1', tr`К`, tr`перша коротка сторона (уздовж довжини)`, 'short'],
      ['l2', tr`К`, tr`друга коротка сторона (уздовж довжини)`, 'short'],
      ['w1', tr`Д`, tr`перша довга сторона (уздовж ширини)`, 'long'],
      ['w2', tr`Д`, tr`друга довга сторона (уздовж ширини)`, 'long'],
    ],
  };

  const matName = (id: string) => app.project.materials.find((m) => m.id === id)?.name ?? '';
  const bandName = (id: string) => app.settings.bands.find((b) => b.id === id)?.name ?? '';

  // A part bigger than every sheet of its material: a warning on the cell (lib/cells.oversize); the
  // row still counts, and the calculation lists it as not placed.
  const oversized = $derived(new Map(parts.map((r) => [r.id, oversize(r, app.project)])));
  const OVER_NOTE = tr`Рядок усе одно рахується: після розрахунку деталь буде в «Не розміщено».`;
  function numTitle(r: PartRow, field: 'length' | 'width', bad: string, plain: string): string {
    if (isBad(r, field)) return bad;
    const o = oversized.get(r.id)?.[field];
    return o ? `${o}. ${OVER_NOTE}` : plain;
  }

  /** A text cell's tooltip: its whole text first (the narrow column may cut it), then what it is for. */
  function textTitle(value: string, label: string, plain: string): string {
    return value.trim() ? `${label}: ${value}\n${plain}` : plain;
  }
</script>

<svelte:document oncopy={onCopy} />

<div class="parts-wrap panel">
  <div class="toolbar">
    <h2 title={keys(tr`Деталі завдання. Вставка з Excel: Ctrl+V у таблиці (за назвами стовпців)`)}>{tr`Деталі`}</h2>
    <div class="right">
      <Btn variant="danger" title={keys(tr`Видалити всі рядки деталей (Ctrl+Z поверне)`)} disabled={!parts.length} onclick={clearAll}>{tr`Видалити всі`}</Btn>
    </div>
  </div>
  <!-- One line kept for the bulk bar whether rows are selected or not: selecting a row never moves
       the table. -->
  <div class="bulkline">
    {#if app.selection.length}
      <div class="bulk" title={tr`Змінити одразу всі вибрані рядки`}>
        <span class="count" title={tr`Скільки рядків вибрано`}>{tr`Вибрано: ${app.selection.length}`}</span>
        <select class="b-mat" title={tr`Змінити матеріал вибраних рядків`} value="" onchange={(e) => (patchSelected({ material: e.currentTarget.value }, () => tr`Матеріал вибраних`), (e.currentTarget.value = ''))}>
          <option value="" disabled>{tr`Матеріал…`}</option>
          {#each app.project.materials as m (m.id)}<option value={m.id}>{keepSizes(m.name)}</option>{/each}
        </select>
        <select title={tr`Змінити волокно вибраних рядків`} value="" onchange={(e) => (patchSelected({ grain: e.currentTarget.value as Grain }, () => tr`Волокно вибраних`), (e.currentTarget.value = ''))}>
          <option value="" disabled>{tr`Волокно…`}</option>
          {#each GRAINS as g (g.v)}<option value={g.v}>{g.label}</option>{/each}
        </select>
        <select
          class="b-band"
          title={tr`Змінити кромку вибраних рядків: рядкам без сторін кромки позначаються всі чотири; «без кромки» знімає й сторони`}
          value=""
          onchange={(e) => {
            const v = e.currentTarget.value;
            app.edit((p) => setPartsBand(p, app.selection, v === '-' ? '' : v), () => tr`Кромка вибраних`);
            e.currentTarget.value = '';
          }}>
          <option value="" disabled>{tr`Кромка…`}</option>
          <option value="-">{tr`без кромки`}</option>
          {#each app.settings.bands as b (b.id)}<option value={b.id}>{keepSizes(b.name)}</option>{/each}
        </select>
        <select title={tr`Кромкувати сторони вибраних рядків: рядкам без кромки ставиться перша кромка з Налаштувань; «жодна» знімає й кромку`} value="" onchange={(e) => {
            const v = e.currentTarget.value;
            // Long and short sides per row, as in a paste (SPEC 6.4): «Д» a long side, «К» a short one.
            const c = parseSideCounts(v === '0' ? '' : v) ?? { long: 0, short: 0 };
            app.edit((p) => setPartsSides(p, app.selection, (r) => sidesFor(c, r.length, r.width), defaultBand()), () => tr`Сторони кромки вибраних`);
            e.currentTarget.value = '';
          }}>
          <option value="" disabled>{tr`Сторони…`}</option>
          <option value="ДДКК">{tr`усі чотири`}</option>
          <option value="ДД">{tr`дві довгі`}</option>
          <option value="КК">{tr`дві короткі`}</option>
          <option value="Д">{tr`одна довга`}</option>
          <option value="0">{tr`жодна`}</option>
        </select>
        <Btn title={keys(tr`Скопіювати вибрані рядки (Ctrl+C) з назвами стовпців: вставляються в Excel або назад у таблицю (Ctrl+V)`)} onclick={copySelected}>{tr`Копіювати`}</Btn>
        <Btn variant="danger" title={tr`Видалити вибрані рядки (Delete на номері рядка)`} onclick={removeSelected}>{tr`Видалити`}</Btn>
        <Btn variant="quiet" title={tr`Прибрати виділення з рядків; самі рядки лишаються в таблиці`} onclick={() => (app.selection = [])}>{tr`Зняти вибір`}</Btn>
      </div>
    {:else}
      <span class="hint muted">{keys(tr`Позначте рядки, щоб змінити, скопіювати або видалити їх разом. Ctrl+V — вставити таблицю з Excel.`)}</span>
    {/if}
  </div>

  <div class="grid" bind:this={tableEl} onpaste={onPaste} role="grid" tabindex="-1" data-testid="parts-grid">
    <!-- Fixed column widths (1366 × 768 laptops: the grid is about 980 px wide): the numbers, lists
         and side letters keep their room, «Замовлення», «Клієнт» and «Примітка» share the rest. A
         text cut short shows whole in its tooltip. -->
    <table>
      <colgroup>
        <col class="c-n" />
        <col class="c-mat" />
        <col class="c-num" />
        <col class="c-num" />
        <col class="c-qty" />
        <col class="c-grain" />
        <col class="c-band" />
        <col class="c-sides" />
        <col class="c-order" />
        <col class="c-client" />
        <col />
        <col class="c-del" />
      </colgroup>
      <thead>
        <tr>
          <th class="n" title={tr`Номер деталі: так вона позначена на карті розкрою`}>
            <input
              type="checkbox"
              title={tr`Вибрати всі рядки, щоб змінити, скопіювати або видалити їх разом`}
              aria-label={tr`Вибрати всі`}
              disabled={!parts.length}
              checked={allMarked}
              indeterminate={app.selection.length > 0 && !allMarked}
              onchange={(e) => (app.selection = e.currentTarget.checked ? parts.map((p) => p.id) : [])}
              onkeydown={(e) => e.key === 'Delete' && removeSelected()} />{tr`№`}
          </th>
          <th title={sortTitle('material')} aria-sort={ariaSort('material')}><button onclick={() => sortBy('material')} title={sortTitle('material')}>{tr`Матеріал`}{sortMark('material')}</button></th>
          <th title={sortTitle('length')} aria-sort={ariaSort('length')}><button onclick={() => sortBy('length')} title={sortTitle('length')}>{narrow(tr`Довжина`, tr`Довж.`)}{sortMark('length')}</button></th>
          <th title={sortTitle('width')} aria-sort={ariaSort('width')}><button onclick={() => sortBy('width')} title={sortTitle('width')}>{narrow(tr`Ширина`, tr`Шир.`)}{sortMark('width')}</button></th>
          <th title={sortTitle('qty')} aria-sort={ariaSort('qty')}><button onclick={() => sortBy('qty')} title={sortTitle('qty')}>{tr`К-сть`}{sortMark('qty')}</button></th>
          <th title={tr`Волокно: «вздовж» — не повертати, «байдуже» — можна повертати, «група» — повертаються разом`}>{tr`Волокно`}</th>
          <th title={tr`Тип кромки (список кромок — у Налаштуваннях)`}>{tr`Кромка`}</th>
          <th title={tr`Які сторони кромкувати: Д — довгі сторони деталі, К — короткі (як у вставці з Excel і на карті). Клавіатурою: пробіл перемикає букву, Д чи К додає сторону, стрілки — між буквами`}>{tr`Сторони`}</th>
          <th title={sortTitle('order')} aria-sort={ariaSort('order')}><button onclick={() => sortBy('order')} title={sortTitle('order')}>{tr`Замовлення`}{sortMark('order')}</button></th>
          <th title={sortTitle('client')} aria-sort={ariaSort('client')}><button onclick={() => sortBy('client')} title={sortTitle('client')}>{tr`Клієнт`}{sortMark('client')}</button></th>
          <th title={tr`Будь-яка примітка до деталі: друкується в переліку деталей на карті`}>{tr`Примітка`}</th>
          <th class="del" title={tr`Кошик у рядку видаляє його`}></th>
        </tr>
      </thead>
      <tbody>
        {#each parts as r, i (r.id)}
          <tr class:sel={selected.has(r.id)} class:invalid={partIsIncomplete(r, app.project)}>
            <td class="n">
              <input
                type="checkbox"
                tabindex="-1"
                title={tr`Позначити рядок ${i + 1}, щоб змінити, скопіювати або видалити його разом з іншими (Shift — усі рядки до нього)`}
                checked={selected.has(r.id)}
                onclick={(e) => markRow(e, i)}
                onkeydown={(e) => rowHeadKey(e, i)} /><button
                class="head"
                data-head={i}
                title={tr`Деталь №${i + 1}: клацніть, щоб вибрати рядок; Delete — видалити вибрані`}
                onclick={(e) => clickRow(e, i)}
                onkeydown={(e) => rowHeadKey(e, i)}>{i + 1}</button>
            </td>
            <td class="matcell">
              <!-- The name wraps in the cell (the list itself would cut «…2500×12»); the list lies
                   over it, its own text hidden. -->
              <div class="matname" aria-hidden="true">{matName(r.material) || tr`— немає в завданні —`}</div>
              <select class="mat" data-row={i} data-col={0} title={tr`Матеріал: ${matName(r.material) || tr`немає в завданні`}. Деталь кладеться лише на листи свого матеріалу`} value={r.material} onchange={(e) => set(r.id, 'material', e.currentTarget.value, () => tr`Матеріал`)} onkeydown={(e) => onCellKey(e, i, 0)}>
                {#each app.project.materials as m (m.id)}<option value={m.id}>{keepSizes(m.name)}</option>{/each}
                {#if !app.project.materials.some((m) => m.id === r.material)}
                  <option value={r.material} disabled>{tr`— немає в завданні —`}</option>
                {/if}
              </select>
            </td>
            <td><input class="numcell" class:bad={isBad(r, 'length')} class:need={r.length == null} class:warn={!!oversized.get(r.id)?.length} inputmode="decimal" data-row={i} data-col={1} title={numTitle(r, 'length', tr`Довжина: потрібне додатне число, мм. Рядок не розраховується.`, tr`Довжина, мм (уздовж волокна)`)} value={cellText(r, 'length')} oninput={(e) => onNum(e, r.id, 'length', () => tr`Довжина`)} onblur={() => blurNum(r, 'length')} onkeydown={(e) => onCellKey(e, i, 1)} /></td>
            <td><input class="numcell" class:bad={isBad(r, 'width')} class:need={r.width == null} class:warn={!!oversized.get(r.id)?.width} inputmode="decimal" data-row={i} data-col={2} title={numTitle(r, 'width', tr`Ширина: потрібне додатне число, мм. Рядок не розраховується.`, tr`Ширина, мм (поперек волокна)`)} value={cellText(r, 'width')} oninput={(e) => onNum(e, r.id, 'width', () => tr`Ширина`)} onblur={() => blurNum(r, 'width')} onkeydown={(e) => onCellKey(e, i, 2)} /></td>
            <td><input class="numcell qty" class:bad={isBad(r, 'qty')} class:need={r.qty == null} inputmode="numeric" data-row={i} data-col={3} title={isBad(r, 'qty') ? tr`Кількість: потрібне ціле число від 1 до 100 000. Рядок не розраховується.` : tr`Кількість, шт`} value={cellText(r, 'qty')} oninput={(e) => onNum(e, r.id, 'qty', () => tr`Кількість`)} onblur={() => blurNum(r, 'qty')} onkeydown={(e) => onCellKey(e, i, 3)} /></td>
            <td>
              <select data-row={i} data-col={4} title={GRAINS.find((g) => g.v === r.grain)?.title} value={r.grain} onchange={(e) => set(r.id, 'grain', e.currentTarget.value as Grain, () => tr`Волокно`)} onkeydown={(e) => onCellKey(e, i, 4)}>
                {#each GRAINS as g (g.v)}<option value={g.v} title={g.title}>{g.label}</option>{/each}
              </select>
            </td>
            <td>
              <select data-row={i} data-col={5} title={r.band ? tr`Кромка: ${bandName(r.band)}` : tr`Без кромки`} value={r.band} onchange={(e) => setBand(r, e.currentTarget.value)} onkeydown={(e) => onCellKey(e, i, 5)}>
                <option value="">—</option>
                {#each app.settings.bands as b (b.id)}<option value={b.id}>{keepSizes(b.name)}</option>{/each}
              </select>
            </td>
            <td class="sides">
              {#each sideButtons(r) as [k, label, what], si (k)}
                <button
                  tabindex={si === 0 ? 0 : -1}
                  class="side"
                  class:on={r.sides[k as keyof Sides]}
                  data-row={i}
                  data-col={6}
                  data-side={si}
                  aria-pressed={r.sides[k as keyof Sides]}
                  title={tr`Кромка: ${what} — ${r.sides[k as keyof Sides] ? tr`є` : tr`немає`}. Клацніть або пробіл — перемкнути; Д чи К — додати довгу чи коротку сторону`}
                  onclick={() => toggleSide(r, k as keyof Sides)}
                  onkeydown={(e) => sideKey(e, i, si, r)}>{label}</button>
              {/each}
            </td>
            <td><input data-row={i} data-col={7} title={textTitle(r.order, tr`Замовлення`, tr`Номер замовлення деталі: друкується в переліку деталей на карті`)} value={r.order} oninput={(e) => set(r.id, 'order', e.currentTarget.value, () => tr`Замовлення`)} onkeydown={(e) => onCellKey(e, i, 7)} /></td>
            <td><input data-row={i} data-col={8} title={textTitle(r.client, tr`Клієнт`, tr`Клієнт, для якого деталь: друкується в переліку деталей на карті`)} value={r.client} oninput={(e) => set(r.id, 'client', e.currentTarget.value, () => tr`Клієнт`)} onkeydown={(e) => onCellKey(e, i, 8)} /></td>
            <td><input data-row={i} data-col={9} title={textTitle(r.note, tr`Примітка`, tr`Будь-яка примітка до деталі: друкується в переліку деталей на карті`)} value={r.note} oninput={(e) => set(r.id, 'note', e.currentTarget.value, () => tr`Примітка`)} onkeydown={(e) => onCellKey(e, i, 9)} /></td>
            <td class="del"><DelBtn title={tr`Видалити рядок ${i + 1}`} testid="delete-row" untabbed onclick={() => removeRows([r.id])} /></td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if !parts.length}
      <p class="empty muted">{keys(tr`Немає деталей. Додайте рядок або вставте таблицю з Excel (Ctrl+V): стовпці за назвами «Довжина», «Ширина», «Кількість»… у будь-якому порядку.`)}</p>
    {/if}
  </div>
  <div class="foot">
    <Btn title={tr`Додати рядок у кінець таблиці (або Enter в останньому рядку: курсор стане в «Довжину» нового)`} onclick={() => addRow()}>{tr`+ Рядок`}</Btn>
    <span class="muted">{tr`Рядків: ${parts.length} · деталей: ${parts.filter((p) => partIsReady(p, app.project)).reduce((a, p) => a + (p.qty ?? 0), 0)}`}</span>
  </div>
</div>

<style>
  .parts-wrap {
    display: flex;
    flex-direction: column;
    min-height: 300px;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 10px 2px;
    flex-wrap: wrap;
  }

  .toolbar h2 {
    margin: 0;
  }

  /* The bulk bar's line, the same height with rows selected or not. */
  .bulkline {
    display: flex;
    align-items: center;
    min-height: 40px;
    padding: 0 10px 4px;
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }

  .bulk {
    display: flex;
    gap: 6px;
    align-items: center;
    background: var(--accent-soft);
    padding: 3px 8px;
    border-radius: var(--radius);
    min-width: 0;
    max-width: 100%;
    white-space: nowrap;
  }

  .bulk .count {
    flex: none;
  }

  .bulk select {
    border: 1px solid var(--line-strong);
    border-radius: 4px;
    padding: 3px;
    background: var(--panel);
    min-width: 0;
    flex: 0 1 auto;
  }

  /* Names reach 60 letters: the list opens wide, the closed box stays short. */
  .bulk select.b-mat,
  .bulk select.b-band {
    width: 160px;
  }

  .hint {
    font-size: 12px;
  }

  .right {
    margin-inline-start: auto;
    display: flex;
    gap: 4px;
  }

  .grid {
    overflow: auto;
    /* The bins' column lies over the end of the grid: a focused cell stops before it. */
    scroll-padding-inline-end: 30px;
    flex: 1;
    outline: none;
  }

  table {
    border-collapse: collapse;
    width: 100%;
    table-layout: fixed;
    /* Below this the text columns would be too narrow to type in: the grid scrolls instead. */
    min-width: 936px;
  }

  /* The box, and a number of four digits. */
  col.c-n {
    width: 56px;
  }

  col.c-del {
    width: 30px;
  }

  /* «ФК 18 мм 2500×1250» on one line; longer names wrap. */
  col.c-mat {
    width: 166px;
  }

  /* «2 096,5» whole. */
  col.c-num {
    width: 63px;
  }

  col.c-qty {
    width: 52px;
  }

  /* «байдуже» whole beside the list's arrow. */
  col.c-grain {
    width: 92px;
  }

  /* «Шпон дуб 1 мм» whole beside the list's arrow; longer names in the tooltip. */
  col.c-band {
    width: 136px;
  }

  col.c-sides {
    width: 96px;
  }

  col.c-order {
    width: 8.2%;
  }

  col.c-client {
    width: 6.3%;
  }

  th {
    position: sticky;
    top: 0;
    background: #faf9f6;
    z-index: 1;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    text-align: start;
    padding: 5px 4px;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  th button {
    border: none;
    background: transparent;
    padding: 0;
    font-weight: 600;
    color: inherit;
  }

  td {
    border-bottom: 1px solid #e6e1d8;
    padding: 0;
  }

  /* Micro-zebra: every other row a shade warmer, so rows stay apart along the line. */
  tbody tr:nth-child(even):not(.sel) td {
    background: #f9f7f3;
  }

  tr.sel td {
    background: var(--select);
  }

  tr.invalid td.n {
    box-shadow: inset 3px 0 0 var(--warn);
  }

  td input,
  td select {
    width: 100%;
    border: 1px solid transparent;
    background: transparent;
    padding: 4px 5px;
    border-radius: 0;
  }

  td input:focus,
  td select:focus {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    background: #fff;
  }

  td input {
    text-overflow: ellipsis;
  }

  /* The material's name in full, wrapped when long; the list lies over it with its text hidden. */
  td.matcell {
    position: relative;
  }

  .matname {
    padding: 4px 22px 4px 5px;
    line-height: 1.3;
    white-space: normal;
    overflow-wrap: anywhere;
    pointer-events: none;
    /* The list's own arrow is hidden with its text: drawn here instead. */
    background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%2324221f' stroke-width='1.6'/%3E%3C/svg%3E") no-repeat right 7px center;
  }

  td select.mat {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    min-width: 0;
    color: transparent;
  }

  td select.mat option {
    color: var(--text);
  }

  td select.mat:focus {
    background: transparent;
  }

  td.matcell:focus-within .matname {
    background-color: #fff;
  }

  td input.numcell {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }


  /* An empty size or quantity the calculation waits for: a box, so it is seen that one types here. */
  td input.need:not(:focus) {
    box-shadow: inset 0 0 0 1px var(--line-strong);
    border-radius: 4px;
    background: #fff;
  }

  :global(td input.bad) {
    background: var(--error-soft) !important;
  }

  /* Bigger than the sheet: a warning, not an error (the row still counts). */
  td input.warn {
    background: var(--warn-soft);
    box-shadow: inset 0 -2px 0 var(--warn);
    color: var(--warn);
    font-weight: 600;
  }

  td.n {
    white-space: nowrap;
  }

  th.n {
    padding-inline-start: 0;
  }

  th.n input,
  td.n input {
    width: 14px;
    height: 14px;
    margin: 0;
    margin-inline: 5px 2px;
    vertical-align: -2px;
    accent-color: var(--accent);
  }

  /* On a narrow window the table scrolls sideways: the bin stays in sight. */
  th.del,
  td.del {
    position: sticky;
    inset-inline-end: 0;
    text-align: center;
  }

  th.del {
    z-index: 2;
  }

  td.del {
    background: var(--panel);
  }

  .head {
    width: calc(100% - 21px);
    border: none;
    background: transparent;
    padding: 4px 0;
    padding-inline-end: 4px;
    text-align: end;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .head:focus {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  td.sides {
    white-space: nowrap;
    padding: 0 4px;
  }

  .side {
    border: 1px solid var(--line-strong);
    background: #fff;
    border-radius: 3px;
    width: 22px;
    padding: 1px 0;
    font-size: 12px;
    /* 5.6 : 1 on white: an unmarked letter is still readable. */
    color: #6d675d;
  }

  .side:focus-visible {
    outline-offset: 1px;
  }

  .side.on {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .empty {
    padding: 20px;
  }

  .foot {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 8px 10px;
    border-top: 1px solid var(--line);
  }
</style>
