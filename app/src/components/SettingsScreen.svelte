<script lang="ts">
  import { typedNumber } from '../lib/format';
  import { tick } from 'svelte';
  import { LANGUAGES, type Lang } from '../i18n/languages';
  import logoUrl from '../assets/brand/logo-full.webp';
  import { i18n, tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import { parseSettingNumber } from '../lib/cells';
  import { ask } from '../lib/host';
  import { type BandType, type Grain, type MaterialDef, type Trim4, OFFICE_TRIM, newId } from '../lib/model';
  import { OWN_GROUP, groupLabel, groupMaterials } from '../lib/catalogue';
  import Btn from './Btn.svelte';
  import DelBtn from './DelBtn.svelte';
  import SupportLinks from './SupportLinks.svelte';

  let version = $state<string | null>(null);
  $effect(() => {
    app.updates.version().then((v) => (version = v));
  });

  const sides: [keyof Trim4, string, string][] = [
    ['left', tr`Л`, tr`зліва`],
    ['top', tr`В`, tr`зверху`],
    ['right', tr`П`, tr`справа`],
    ['bottom', tr`Н`, tr`знизу`],
  ];

  // A number field: «2 440» and «4,5» are read as numbers; an empty, wrong or out-of-range entry
  // keeps the old value and turns the field red until it is fixed or left (then it shows the value).
  function onNumber(e: Event, positive: boolean, apply: (n: number) => void) {
    const el = e.currentTarget as HTMLInputElement;
    const n = parseSettingNumber(el.value, positive);
    el.classList.toggle('bad', n === null);
    if (n !== null) apply(n);
  }

  function onNumberBlur(e: Event, value: number) {
    const el = e.currentTarget as HTMLInputElement;
    if (!el.classList.contains('bad')) return;
    el.classList.remove('bad');
    el.value = num(value);
  }

  /** A number as the fields show it, with the language's decimal mark, as the names write it. */
  const num = typedNumber;

  function setMaterial(id: string, patch: Partial<MaterialDef>) {
    app.updateSettings((s) => ({ ...s, materials: s.materials.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
    app.materialChanged(id, $state.snapshot(patch) as Partial<MaterialDef>);
  }

  // Groups opened by hand stay open while the settings are edited (a re-render would fold them).
  let openGroups = $state<Set<string>>(new Set([OWN_GROUP]));
  function keepOpen(name: string, isOpen: boolean) {
    if (isOpen === openGroups.has(name)) return;
    const next = new Set(openGroups);
    if (isOpen) next.add(name);
    else next.delete(name);
    openGroups = next;
  }

  /** The whole window is built again in the new language: the list keeps the keyboard. */
  async function pickLanguage(lang: Lang) {
    await app.setLanguage(lang);
    await tick();
    document.getElementById('language')?.focus();
  }

  function addMaterialDef() {
    const d = app.settings.defaults;
    const m: MaterialDef = { id: newId('m'), name: tr`Новий матеріал`, thickness: 18, length: 2800, width: 2070, kerf: d.kerf, grain: true, trim: { ...d.trim } };
    app.updateSettings((s) => ({ ...s, materials: [...s.materials, m] }));
    keepOpen(OWN_GROUP, true);
    void showNew(m.id);
  }

  function addBand() {
    const b: BandType = { id: newId('b'), name: tr`Нова кромка`, thickness: 1, color: '#2e86c1' };
    app.updateSettings((s) => ({ ...s, bands: [...s.bands, b] }));
    void showNew(b.id);
  }

  /** The new row may be far from its button (a material joins the first group, above all the others):
   *  it is brought into view with its name selected, ready to be typed over. */
  async function showNew(id: string) {
    await tick();
    const el = document.querySelector<HTMLInputElement>(`[data-name="${id}"]`);
    el?.scrollIntoView({ block: 'center' });
    el?.focus();
    el?.select();
  }

  async function removeMaterialDef(m: MaterialDef) {
    // Every material of the open job has its entry here, so Settings can edit it.
    if (app.project.materials.some((x) => x.id === m.id)) {
      app.notify(tr`«${m.name}» є у відкритому завданні: спершу приберіть його із завдання (× на картці матеріалу).`, 'error');
      return;
    }
    if (!(await ask(tr`Видалити «${m.name}» з довідника? Збережені завдання зберігають свою копію.`, { okLabel: tr`Видалити` }))) return;
    app.updateSettings((s) => ({ ...s, materials: s.materials.filter((x) => x.id !== m.id) }));
  }

  function setBand(id: string, patch: Partial<BandType>) {
    app.updateSettings((s) => ({ ...s, bands: s.bands.map((b) => (b.id === id ? { ...b, ...patch } : b)) }));
  }

  async function removeBand(b: BandType) {
    const rows = app.project.parts.filter((r) => r.band === b.id).length;
    if (rows) {
      app.notify(tr`Кромка «${b.name}» стоїть у деталях завдання (рядків: ${rows}): спершу змініть їм кромку.`, 'error');
      return;
    }
    if (!(await ask(tr`Видалити кромку «${b.name}» з довідника? Збережені завдання зберігають свою копію.`, { okLabel: tr`Видалити` }))) return;
    app.retireBand(b);
    app.updateSettings((s) => ({ ...s, bands: s.bands.filter((x) => x.id !== b.id) }));
  }
</script>

<div class="settings">
  <section class="panel language">
    <!-- The word «Language» stays beside the chosen language's own, so anyone can find the way back. -->
    <label title={tr`Мова програми, друкованих карт і файлів Excel. Назви й примітки, які ви ввели самі, не перекладаються.`}>
      <span>{tr`Мова`}{#if i18n.lang !== 'en'}{' '}<span class="muted" lang="en">· Language</span>{/if}</span>
      <select id="language" value={i18n.lang} disabled={!!app.busy} onchange={(e) => pickLanguage(e.currentTarget.value as Lang)}>
        {#each LANGUAGES as l (l.code)}<option value={l.code} lang={l.code}>{l.name}</option>{/each}
      </select></label>
    <img src={logoUrl} alt="WoodWay Expert" width="140" height="60" />
  </section>

  <section class="panel">
    <h2 title={tr`Довідник матеріалів: з нього матеріали додаються в завдання`}>{tr`Матеріали`}</h2>
    <p class="muted note">{tr`Довжина листа — уздовж волокна. Обрізка включає пропил: перша деталь починається на лінії обрізки. Зміни одразу діють і на відкрите завдання.`}</p>
    <!-- One folded table per kind («Фанера ФК», «МДФ шпонований», …); the person's own materials open. -->
    {#each groupMaterials(app.settings.materials, false) as g (g.name)}
      <details class="mgroup" open={openGroups.has(g.name)} ontoggle={(e) => keepOpen(g.name, (e.currentTarget as HTMLDetailsElement).open)}>
        <summary title={tr`Показати або згорнути матеріали групи`}>{groupLabel(g.name)} <span class="muted">· {g.items.length}</span></summary>
        <!-- A folded group's rows are not built: with the site catalogue there are about 200. -->
        {#if openGroups.has(g.name)}
        <table class="plain mats">
          <thead>
            <tr class="group">
              <th colspan="6"></th>
              <th colspan="4" class="trimhead" title={tr`Обрізка країв листа, мм: скільки зрізати зліва (Л), зверху (В), справа (П) і знизу (Н), перш ніж різати деталі`}>{tr`Обрізка, мм`}</th>
              <th></th>
            </tr>
            <tr>
              <th title={tr`Назва матеріалу, як у таблиці деталей`}>{tr`Назва`}</th>
              <th title={tr`Товщина листа, мм (довідково: на розкрій не впливає)`}>{tr`Товщ.`}</th>
              <th title={tr`Довжина повного листа, мм (уздовж волокна)`}>{tr`Довжина`}</th>
              <th title={tr`Ширина повного листа, мм`}>{tr`Ширина`}</th>
              <th title={tr`Пропил — ширина пилки, мм`}>{tr`Пропил`}</th>
              <th title={tr`Чи має матеріал волокно. Без волокна (МДФ, ДСП) деталі можна повертати завжди.`}>{tr`Волокно`}</th>
              {#each sides as [side, short, long] (side)}<th class="trimcol" title={tr`Обрізка ${long}, мм`}>{short}</th>{/each}
              <th title={tr`Кошик у рядку видаляє його`}></th>
            </tr>
          </thead>
          <tbody>
            {#each g.items as mat (mat.id)}
              <tr>
                <td><input class="name" data-name={mat.id} title={tr`Назва матеріалу: так він зветься в таблиці деталей і на друкованих картах`} value={mat.name} oninput={(e) => setMaterial(mat.id, { name: e.currentTarget.value })} /></td>
                <td><input class="n" title={tr`Товщина листа, мм`} value={num(mat.thickness)} oninput={(e) => onNumber(e, false, (n) => setMaterial(mat.id, { thickness: n }))} onblur={(e) => onNumberBlur(e, mat.thickness)} /></td>
                <td><input class="n" title={tr`Довжина листа, мм (більше 0)`} value={num(mat.length)} oninput={(e) => onNumber(e, true, (n) => setMaterial(mat.id, { length: n }))} onblur={(e) => onNumberBlur(e, mat.length)} /></td>
                <td><input class="n" title={tr`Ширина листа, мм (більше 0)`} value={num(mat.width)} oninput={(e) => onNumber(e, true, (n) => setMaterial(mat.id, { width: n }))} onblur={(e) => onNumberBlur(e, mat.width)} /></td>
                <td><input class="n" title={tr`Пропил — ширина пилки, мм`} value={num(mat.kerf)} oninput={(e) => onNumber(e, false, (n) => setMaterial(mat.id, { kerf: n }))} onblur={(e) => onNumberBlur(e, mat.kerf)} /></td>
                <td><input type="checkbox" title={tr`Позначено: матеріал з волокном, деталі «вздовж» не повертаються. Без позначки (МДФ, ДСП) повертаються завжди`} checked={mat.grain} onchange={(e) => setMaterial(mat.id, { grain: e.currentTarget.checked })} /></td>
                {#each sides as [side, , long] (side)}
                  <td><input class="t" title={tr`Обрізка ${long}, мм`} value={num(mat.trim[side])} oninput={(e) => onNumber(e, false, (n) => setMaterial(mat.id, { trim: { ...mat.trim, [side]: n } }))} onblur={(e) => onNumberBlur(e, mat.trim[side])} /></td>
                {/each}
                <td><DelBtn title={tr`Видалити «${mat.name}» з довідника (лише якщо його немає у відкритому завданні)`} onclick={() => removeMaterialDef(mat)} /></td>
              </tr>
            {/each}
          </tbody>
        </table>
        {/if}
      </details>
    {/each}
    <Btn title={tr`Додати матеріал у довідник`} onclick={addMaterialDef}>{tr`+ Матеріал`}</Btn>
  </section>

  <div class="row">
    <section class="panel">
      <h2 title={tr`Типи кромки для стовпця «Кромка»`}>{tr`Кромки`}</h2>
      <table class="plain bands">
        <thead>
          <tr>
            <th title={tr`Назва кромки`}>{tr`Назва`}</th>
            <th title={tr`Товщина кромки, мм (довідково)`}>{tr`Товщ.`}</th>
            <th title={tr`Колір позначки кромки на кресленні`}>{tr`Колір`}</th>
            <th title={tr`Кошик у рядку видаляє його`}></th>
          </tr>
        </thead>
        <tbody>
          {#each app.settings.bands as b (b.id)}
            <tr>
              <td class="bname"><input class="bname" data-name={b.id} title={tr`Назва кромки: ${b.name}. Так вона зветься в таблиці деталей і на друкованих картах`} value={b.name} oninput={(e) => setBand(b.id, { name: e.currentTarget.value })} /></td>
              <td><input class="n" title={tr`Товщина кромки, мм (довідково)`} value={num(b.thickness)} oninput={(e) => onNumber(e, false, (n) => setBand(b.id, { thickness: n }))} onblur={(e) => onNumberBlur(e, b.thickness)} /></td>
              <td><input type="color" title={tr`Колір позначки на кресленні`} value={b.color} oninput={(e) => setBand(b.id, { color: e.currentTarget.value })} /></td>
              <td><DelBtn title={tr`Видалити кромку «${b.name}» з довідника (лише якщо її немає в рядках завдання)`} onclick={() => removeBand(b)} /></td>
            </tr>
          {/each}
        </tbody>
      </table>
      <Btn title={tr`Додати тип кромки`} onclick={addBand}>{tr`+ Кромка`}</Btn>
    </section>

    <section class="panel">
      <h2 title={tr`Значення для нових матеріалів, рядків і завдань`}>{tr`Типові значення`}</h2>
      <div class="form">
        <label title={tr`Пропил для нового матеріалу, мм`}>{tr`Пропил, мм`}
          <input class="n" value={num(app.settings.defaults.kerf)} oninput={(e) => onNumber(e, false, (n) => app.updateSettings((s) => ({ ...s, defaults: { ...s.defaults, kerf: n } })))} onblur={(e) => onNumberBlur(e, app.settings.defaults.kerf)} /></label>
        <label title={tr`Обрізка нового матеріалу: зліва / зверху / справа / знизу, мм`}>{tr`Обрізка, мм`}
          <span class="trims">
            {#each sides as [side, short, long] (side)}
              <input class="t" title={tr`Обрізка ${long}, мм`} placeholder={short} value={num(app.settings.defaults.trim[side])} oninput={(e) => onNumber(e, false, (n) => app.updateSettings((s) => ({ ...s, defaults: { ...s.defaults, trim: { ...s.defaults.trim, [side]: n } } })))} onblur={(e) => onNumberBlur(e, app.settings.defaults.trim[side])} />
            {/each}
          </span>
        </label>
        <label title={tr`Найвужча смуга відходу для нових завдань, мм; 0 — без обмеження`}>{tr`Мін. смуга, мм`}
          <input class="n" value={num(app.settings.defaults.minStrip)} oninput={(e) => onNumber(e, false, (n) => app.updateSettings((s) => ({ ...s, defaults: { ...s.defaults, minStrip: n } })))} onblur={(e) => onNumberBlur(e, app.settings.defaults.minStrip)} /></label>
        <label title={tr`Волокно для нового рядка деталей`}>{tr`Волокно нового рядка`}
          <select value={app.settings.defaults.grain} onchange={(e) => app.updateSettings((s) => ({ ...s, defaults: { ...s.defaults, grain: e.currentTarget.value as Grain } }))}>
            <option value="along">{tr`вздовж`}</option>
            <option value="any">{tr`байдуже`}</option>
          </select></label>
        <label title={tr`Назва фірми в шапці друкованих сторінок і PDF`}>{tr`Назва фірми для друку`}
          <input class="name" value={app.settings.company} oninput={(e) => app.updateSettings((s) => ({ ...s, company: e.currentTarget.value }))} /></label>
        <label title={tr`Скільки листів друкувати на одній сторінці A4`}>{tr`Листів на сторінці`}
          <select value={String(app.settings.print.perPage)} onchange={(e) => app.updateSettings((s) => ({ ...s, print: { ...s.print, perPage: Number(e.currentTarget.value) === 2 ? 2 : 1 } }))}>
            <option value="1">1</option>
            <option value="2">2</option>
          </select></label>
      </div>
      <Btn
        variant="quiet"
        title={tr`Повернути типові значення офісу: пропил 4 мм, обрізка 10 мм зліва і зверху`}
        onclick={() => app.updateSettings((s) => ({ ...s, defaults: { ...s.defaults, kerf: 4, trim: { ...OFFICE_TRIM }, minStrip: 0 } }))}>{tr`Типові значення офісу`}</Btn>
    </section>

    <section class="panel about" data-testid="about">
      <h2 title={tr`Версія програми та оновлення`}>{tr`Про програму`}</h2>
      <p title={tr`Встановлена версія програми «Розкрій»`}>{tr`Версія: ${version ?? tr`не встановлена (режим розробки)`}`}</p>
      {#if app.updates.available}
        <Btn
          title={tr`Запитати, чи вийшла нова версія. Нічого не встановлюється без вашої згоди.`}
          disabled={app.updates.stage === 'checking' || app.updates.stage === 'downloading'}
          onclick={() => app.updates.check(false)}>{app.updates.stage === 'checking' ? tr`Перевірка…` : tr`Перевірити оновлення`}</Btn>
        {#if app.updates.stage === 'found' && !app.updates.open && app.updates.info}
          <Btn variant="primary" title={tr`Показати нову версію і встановити її`} onclick={() => (app.updates.open = true)}>{tr`Є версія ${app.updates.info.version}`}</Btn>
        {/if}
        <p class="muted">{tr`Програма сама перевіряє оновлення під час запуску й щоразу питає, перш ніж встановити.`}</p>
      {/if}
      <Btn testid="licence" title={tr`Показати умови користування програмою`} onclick={() => (app.reading = 'licence')}>{tr`Ліцензія`}</Btn>
      <Btn testid="source" title={tr`Відкрити вихідний код програми в браузері`} onclick={() => app.openPage('code')}>{tr`Вихідний код`}</Btn>
      <Btn testid="notices" title={tr`Показати перелік компонентів з відкритим кодом, їхніх авторів і ліцензії`} onclick={() => (app.reading = 'notices')}>{tr`Ліцензії відкритих компонентів`}</Btn>
      <h2 class="support">{tr`Підтримати розробку`}</h2>
      <p class="muted">{tr`Внесок за бажанням: програма працює однаково і без нього.`}</p>
      <SupportLinks />
    </section>
  </div>
</div>

<style>
  .language {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }

  .language label {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 600;
  }

  .language .muted {
    font-weight: 400;
  }

  .mgroup {
    margin: 4px 0;
  }

  .mgroup > summary {
    cursor: pointer;
    font-weight: 600;
    padding: 4px 0;
  }

  .mgroup > table {
    margin: 2px 0 8px;
  }

  .settings {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 1200px;
  }

  section {
    padding: 12px;
  }

  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }

  .support {
    margin-top: 16px;
  }

  .note {
    font-size: 12px;
    margin: 0 0 8px;
  }

  input {
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 3px 5px;
  }

  input.name {
    width: 200px;
  }

  /* The bands' names take what the table leaves: the site's longest («Шпон сосна американська
     0,5 мм») shows whole at 1366 px. */
  table.bands {
    width: 100%;
  }

  td.bname {
    width: 100%;
  }

  input.bname {
    width: 100%;
    min-width: 200px;
  }

  input.n {
    width: 70px;
    text-align: end;
  }

  input.t {
    width: 44px;
    text-align: end;
  }

  input:global(.bad) {
    background: var(--error-soft);
    border-color: var(--error);
  }

  .mats {
    margin-bottom: 8px;
  }

  /* «Обрізка, мм» over its four columns Л В П Н. */
  .mats tr.group th {
    border-bottom: none;
    padding-bottom: 0;
  }

  .mats th.trimhead {
    text-align: center;
    border-bottom: 1px solid var(--line-strong);
  }

  .mats th.trimcol {
    text-align: center;
  }

  .form {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
    margin-bottom: 8px;
  }

  .form label {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }

  .trims {
    display: flex;
    gap: 4px;
  }

  select {
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 3px;
  }
</style>
