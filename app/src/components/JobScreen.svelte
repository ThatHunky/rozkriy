<script lang="ts">
  import { keepSizes, tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import { parseSettingNumber } from '../lib/cells';
  import { NOUNS, count, number, typedNumber } from '../lib/format';
  import { materialLoads } from '../lib/job';
  import { MAX_MM, type MaterialDef, partIsIncomplete } from '../lib/model';
  import { ask } from '../lib/host';
  import { keys } from '../lib/platform';
  import { addMaterial, deleteParts, removeMaterial, setMinStrip, setProjectField } from '../lib/reducers';
  import Btn from './Btn.svelte';
  import MaterialPicker from './MaterialPicker.svelte';
  import PartsTable from './PartsTable.svelte';
  import StockPanel from './StockPanel.svelte';

  const loads = $derived(materialLoads(app.project));
  const active = $derived(app.project.materials.find((m) => m.id === app.activeMaterialId));
  const available = $derived(app.settings.materials.filter((m) => !app.project.materials.some((x) => x.id === m.id)));
  // A row whose material left the project (an undo) is not calculated either: it counts here.
  const invalid = $derived(app.project.parts.filter((p) => partIsIncomplete(p, app.project)).length);
  const fmt = (v: number) => number(v, 2, 2);

  // «Мін. смуга»: read as the settings' numbers are («3,5»). A wrong entry changes nothing and turns
  // the field red; leaving the field shows the value the calculation uses.
  let stripBad = $state(false);
  const stripText = $derived(typedNumber(app.project.options.minStrip));
  function onStrip(e: Event) {
    const n = parseSettingNumber((e.currentTarget as HTMLInputElement).value);
    stripBad = n === null;
    if (n !== null) app.edit((p) => setMinStrip(p, n), () => tr`Мінімальна смуга`, 'minstrip');
  }
  function onStripBlur(e: Event) {
    if (!stripBad) return;
    stripBad = false;
    (e.currentTarget as HTMLInputElement).value = stripText;
  }

  function addFromCatalogue(m: MaterialDef) {
    app.edit((p) => addMaterial(p, $state.snapshot(m)), () => tr`Додано матеріал ${m.name}`);
    app.activeMaterial = m.id;
  }

  /** A material leaves the job with its parts, after a question that says how many there are. */
  async function remove(id: string, name: string) {
    const asked = app.project.parts;
    const rows = asked.filter((p) => p.material === id);
    if (rows.length) {
      const question = keys(tr`«${name}» має деталі в таблиці: ${count(rows.length, NOUNS.row)}. Прибрати матеріал разом із ними? Це можна скасувати (Ctrl+Z).`);
      if (!(await ask(question, { okLabel: tr`Прибрати разом` }))) return;
      if (app.project.parts !== asked) return; // another job was opened under the question
    }
    app.edit((p) => removeMaterial(deleteParts(p, rows.map((r) => r.id)), id), () => tr`Прибрано матеріал ${name}`);
    app.dropGoneSelection();
    if (app.activeMaterial === id) app.activeMaterial = app.project.materials[0]?.id ?? null;
  }
</script>

<div class="job">
  <section class="head">
    <label class="title" title={tr`Назва завдання: друкується в шапці кожної сторінки`}>
      <span>{tr`Назва завдання`}</span>
      <input
        value={app.project.title}
        placeholder={tr`наприклад, Шафа-купе, кухня`}
        oninput={(e) => app.edit((p) => setProjectField(p, 'title', e.currentTarget.value), () => tr`Назва завдання`, 'title')} />
    </label>
    <label title={tr`Номер замовлення: друкується в шапці карти розкрою`}>
      <span>{tr`Замовлення`}</span>
      <input
        value={app.project.order}
        oninput={(e) => app.edit((p) => setProjectField(p, 'order', e.currentTarget.value), () => tr`Номер замовлення`, 'order')} />
    </label>
    <label title={tr`Клієнт, для якого розкрій: друкується в шапці карти розкрою`}>
      <span>{tr`Клієнт`}</span>
      <input
        value={app.project.client}
        oninput={(e) => app.edit((p) => setProjectField(p, 'client', e.currentTarget.value), () => tr`Клієнт`, 'client')} />
    </label>
    <label
      title={stripBad
        ? tr`Потрібне число мм від 0 до ${number(MAX_MM)}. Це значення не збережено: діє ${stripText} мм.`
        : tr`Найвужча смуга відходу між двома різами, яку пилка ще ріже безпечно; 0 — без обмеження`}>
      <span>{tr`Мін. смуга, мм`}</span>
      <input class="short" class:bad={stripBad} inputmode="decimal" data-testid="min-strip" value={stripText} oninput={onStrip} onblur={onStripBlur} />
    </label>
    <div class="calc">
      <Btn
        title={tr`Швидко: один простий прохід без пошуку кращого варіанта, однакові деталі лягають поруч. Миттєво, але листів може знадобитися більше, ніж у «Розрахувати»`}
        disabled={!!app.busy}
        onclick={() => app.calculate('Quick')}>{tr`Швидко`}</Btn>
      <Btn
        variant="primary"
        testid="calc"
        title={tr`Розрахувати розкрій (F9): звичайний пошук, зазвичай за секунду`}
        disabled={!!app.busy}
        onclick={() => app.calculate('Normal')}>{tr`Розрахувати`} <span class="kbd">F9</span></Btn>
      <Btn
        title={tr`Розрахувати краще (Shift+F9): довший пошук, може зекономити лист; зупиняється Esc`}
        disabled={!!app.busy}
        onclick={() => app.calculate('Thorough')}>{tr`Розрахувати краще`}</Btn>
    </div>
  </section>

  <section class="strip" aria-label={tr`Матеріали завдання`}>
    {#each loads as l (l.material.id)}
      <div
        class="chip"
        class:active={active?.id === l.material.id}
        class:short={l.short}
        role="button"
        tabindex="0"
        title={tr`${l.material.name}: лист ${l.material.length} × ${l.material.width} мм, пропил ${l.material.kerf} мм, ${l.material.grain ? tr`з волокном` : tr`без волокна`}. Клацніть, щоб показати його листи.`}
        onclick={() => (app.activeMaterial = l.material.id)}
        onkeydown={(e) => e.key === 'Enter' && (app.activeMaterial = l.material.id)}>
        <div class="chip-name">{keepSizes(l.material.name)}</div>
        <div class="chip-line" title={tr`Площа заповнених деталей цього матеріалу проти робочої площі одного листа (без обрізки)`}>
          {tr`${l.partsCount} дет. · ${fmt(l.partsArea)} м²`}
          {#if l.unlimited}
            · ≥ {count(l.minSheets, NOUNS.sheet)}
          {:else}
            {tr`· листів ${fmt(l.fixedArea)} м²`}
          {/if}
        </div>
        {#if l.short}
          <div class="chip-warn" title={tr`Заданих листів менше, ніж площа деталей: частина деталей не поміститься`}>{tr`не вистачає листів`}</div>
        {/if}
        {#if l.invalidStock}
          <div class="chip-warn" title={tr`Рядки заданих листів із помилкою (позначені червоним у таблиці листів) у розрахунок не йдуть`}>
            {tr`листів із помилкою: ${l.invalidStock}`}
          </div>
        {/if}
        <button class="chip-x" title={tr`Прибрати «${l.material.name}» із завдання`} onclick={(e) => (e.stopPropagation(), remove(l.material.id, l.material.name))}>×</button>
      </div>
    {/each}
    <MaterialPicker materials={available} onpick={addFromCatalogue} />
  </section>

  <div class="body">
    <aside class="stock">
      {#if active}
        <StockPanel material={active} />
      {:else}
        <p class="muted">{tr`Додайте матеріал, щоб задати листи.`}</p>
      {/if}
    </aside>
    <section class="parts">
      <PartsTable />
      {#if invalid}
        <p class="warnline" title={tr`Рядки без довжини, ширини або кількості, з помилкою в числі чи з матеріалом, якого немає в завданні, не потрапляють у розрахунок`}>
          {tr`Незаповнених рядків: ${invalid}. Вони не враховуються в розрахунку.`}
        </p>
      {/if}
    </section>
  </div>
</div>

<style>
  .job {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
    min-height: 100%;
  }

  .head {
    display: flex;
    gap: 12px;
    align-items: flex-end;
    flex-wrap: wrap;
  }

  .head label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 12px;
    color: var(--muted);
  }

  .head input {
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    padding: 5px 8px;
    min-width: 170px;
    background: var(--panel);
  }

  .head .title input {
    min-width: 300px;
  }

  .head input.short {
    min-width: 0;
    width: 90px;
  }

  .head input.bad {
    border-color: var(--error);
    background: var(--error-soft);
  }

  .calc {
    margin-inline-start: auto;
    display: flex;
    gap: 8px;
  }

  .strip {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: stretch;
  }

  .chip {
    position: relative;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 6px 10px;
    padding-inline-end: 32px;
    cursor: pointer;
    min-width: 190px;
  }

  .chip.active {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .chip.short {
    background: var(--warn-soft);
  }

  .chip-name {
    font-weight: 600;
  }

  .chip-line {
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .chip-warn {
    font-size: 12px;
    color: var(--warn);
    font-weight: 600;
  }

  .chip-x {
    position: absolute;
    top: 3px;
    inset-inline-end: 3px;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font-size: 18px;
    line-height: 1;
  }

  .chip-x:hover {
    border-color: var(--error);
    background: var(--error-soft);
    color: var(--error);
  }

  .body {
    display: grid;
    /* minmax: a wide parts table scrolls inside its panel, never the page sideways. */
    grid-template-columns: 330px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
    flex: 1;
  }

  .warnline {
    color: var(--warn);
    margin: 6px 0 0;
  }
</style>
