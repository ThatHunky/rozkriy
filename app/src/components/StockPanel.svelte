<script lang="ts">
  import { number, typedNumber } from '../lib/format';
  import { tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import { materialLoads, stockQtyIsValid, stockSizeIsValid } from '../lib/job';
  import { MAX_MM, MAX_QTY, type MaterialDef, type StockRowDef, type Trim4 } from '../lib/model';
  import { isTableText, parseNumber, parseStockClipboard, stockRowsFromPaste } from '../lib/paste';
  import { keys } from '../lib/platform';
  import { addStockRow, deleteStockRow, setStockRow, setStockTrim, setUnlimited } from '../lib/reducers';
  import Btn from './Btn.svelte';
  import DelBtn from './DelBtn.svelte';

  let { material }: { material: MaterialDef } = $props();

  const stock = $derived(app.project.stock.find((s) => s.material === material.id) ?? { material: material.id, unlimited: true, rows: [] });
  const invalidCount = $derived(materialLoads(app.project).find((l) => l.material.id === material.id)?.invalidStock ?? 0);
  const sides: [keyof Trim4, string, string][] = [
    ['left', tr`Л`, tr`зліва`],
    ['top', tr`В`, tr`зверху`],
    ['right', tr`П`, tr`справа`],
    ['bottom', tr`Н`, tr`знизу`],
  ];

  type SizeField = 'length' | 'width' | 'qty';
  const SIZE_FIELDS: SizeField[] = ['length', 'width', 'qty'];
  const LABELS: Record<SizeField, [string, string]> = {
    length: [tr`Довжина листа, мм`, tr`Розмір листа`],
    width: [tr`Ширина листа, мм`, tr`Розмір листа`],
    qty: [tr`Кількість листів (ціле число)`, tr`Кількість листів`],
  };

  // Text typed into a cell that is not a number: the row stores null (so the calculation leaves the
  // row out) while the cell keeps showing what was typed, in red.
  let typed = $state<Record<string, string>>({});

  const fmt = typedNumber;
  const shown = (r: StockRowDef, f: SizeField) => (r[f] == null && typed[`${r.id}:${f}`] !== undefined ? typed[`${r.id}:${f}`] : fmt(r[f]));
  const LIMITS: Record<SizeField, string> = {
    length: tr`потрібне число мм, більше нуля і не більше ${number(MAX_MM)}`,
    width: tr`потрібне число мм, більше нуля і не більше ${number(MAX_MM)}`,
    qty: tr`потрібне ціле число від 1 до ${number(MAX_QTY)}`,
  };
  const fieldOk = (r: StockRowDef, f: SizeField) => (f === 'qty' ? stockQtyIsValid(r.qty) : stockSizeIsValid(r[f]));

  function onSize(e: Event, r: StockRowDef, f: SizeField) {
    const text = (e.currentTarget as HTMLInputElement).value;
    const v = parseNumber(text);
    const key = `${r.id}:${f}`;
    if (v === null && text.trim() !== '') typed[key] = text;
    else delete typed[key];
    // Stored as read, even 0 or 1,5 sheets: such a row is invalid, marked, and left out of the job.
    const value = v === null ? null : f === 'qty' ? v : Math.round(v * 10) / 10;
    app.edit((p) => setStockRow(p, material.id, r.id, { [f]: value }), () => LABELS[f][1], `stock:${r.id}:${f}`);
  }

  function onTrim(e: Event, r: StockRowDef, side: keyof Trim4) {
    const el = e.currentTarget as HTMLInputElement;
    const text = el.value.trim();
    const v = text === '' ? 0 : parseNumber(text);
    // A trim cannot be empty in the model: a wrong value stays only in the cell, marked.
    const bad = v === null || v < 0 || v > MAX_MM;
    el.classList.toggle('bad', bad);
    el.title = bad ? tr`Обрізка — число мм, від 0 до ${number(MAX_MM)}. Це значення не збережено.` : tr`Обрізка ${sides.find((s) => s[0] === side)![2]}, мм`;
    if (!bad) app.edit((p) => setStockTrim(p, material.id, r.id, side, v), () => tr`Обрізка листа`, `stock:${r.id}:${side}`);
  }

  /** A wrong trim is not kept: on leaving the cell it shows again the trim the calculation uses. */
  function onTrimBlur(e: Event, r: StockRowDef, side: keyof Trim4) {
    const el = e.currentTarget as HTMLInputElement;
    if (!el.classList.contains('bad') || !Number.isFinite(r.trim[side])) return;
    el.value = fmt(r.trim[side]);
    el.classList.remove('bad');
    el.title = tr`Обрізка ${sides.find((s) => s[0] === side)![2]}, мм`;
  }

  function onPaste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    // A single value goes into the cell as usual; rows and columns become stock rows.
    if (!isTableText(text)) return;
    e.preventDefault();
    if (app.busy) {
      app.notify(tr`Зачекайте, поки закінчиться розрахунок, і вставте ще раз.`, 'error');
      return;
    }
    const parsed = parseStockClipboard(text);
    const { rows, skipped } = stockRowsFromPaste(parsed.rows, material);
    const problems = [...parsed.problems, ...skipped].sort((a, b) => a.line - b.line).map((p) => tr`рядок ${p.line}: ${p.message}`);
    if (!rows.length) {
      app.notify(problems.length ? tr`Листи не вставлено: ${problems.slice(0, 3).join('; ')}` : tr`Листи не вставлено: немає рядків.`, 'error');
      return;
    }
    const before = app.project;
    app.edit((p) => {
      let next = p;
      for (const row of rows) {
        const added = addStockRow(next, material.id, material);
        next = setStockRow(added.project, material.id, added.id, { length: row.length, width: row.width, qty: row.qty, trim: row.trim, note: row.note });
      }
      return next;
    }, () => tr`Вставлено листи: ${rows.length}`);
    if (app.project === before) {
      app.notify(tr`Листи не вставлено.`, 'error');
      return;
    }
    const notes = [tr`Вставлено рядків листів: ${rows.length} (${material.name}).`];
    if (parsed.converted) notes.push(tr`Переведено в міліметри: ${parsed.converted.join(', ')}. Перевірте розміри.`);
    if (parsed.ignored.length) notes.push(tr`Пропущено стовпці: ${parsed.ignored.join(', ')}.`);
    if (problems.length) notes.push(tr`Перевірте: ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? '…' : ''}`);
    app.notify(notes.join(' '), problems.length || parsed.converted ? 'warn' : 'info');
  }
</script>

<div
  class="panel stock-panel"
  role="region"
  aria-label={tr`Листи: ${material.name}`}
  tabindex="-1"
  onpaste={onPaste}>
  <h2 title={tr`Листи, з яких розкроюються деталі цього матеріалу`}>{tr`Листи: ${material.name}`}</h2>
  <p class="spec" title={tr`Розмір повного листа, пропил і обрізка задаються в налаштуваннях матеріалу`}>
    {tr`Повний лист ${material.length} × ${material.width} мм · пропил ${material.kerf} мм · обрізка ${material.trim.left}/${material.trim.top}/${material.trim.right}/${material.trim.bottom} мм ${material.grain ? tr`· волокно вздовж довжини` : tr`· без волокна`}`}
  </p>
  <label class="unlimited" title={tr`Брати стільки повних листів, скільки потрібно (як правило так). Вимкніть, щоб різати лише з листів, перелічених нижче.`}>
    <input
      type="checkbox"
      checked={stock.unlimited}
      onchange={(e) => app.edit((p) => setUnlimited(p, material.id, e.currentTarget.checked), () => tr`Повні листи`)} />
    {tr`Повні листи: скільки потрібно`}
  </label>

  <!-- The engine's rule (job.ts priority 1, search.rs Score): a new sheet is opened from these rows
       first, but fewer full sheets is what decides, so a row that saves none may be left whole. -->
  <h3 title={keys(tr`Листи з точною кількістю: інший розмір, залишок чи вже нарізаний лист. Новий лист програма бере спершу із заданих, а повний — коли задані скінчилися або деталь на них не лягає. Головне ж — щоб повних листів пішло якомога менше: якщо заданий лист не зменшує їхньої кількості, розрахунок може залишити його цілим (найчастіше так робить «Розрахувати краще»). Можна вставити з Excel (Ctrl+V).`)}>{tr`Задані листи`}</h3>
  {#if stock.rows.length}
    <table class="plain rows">
      <thead>
        <tr class="group">
          <th colspan="3"></th>
          <th colspan="4" class="trimhead" title={tr`Обрізка країв листа, мм: скільки зрізати зліва (Л), зверху (В), справа (П) і знизу (Н), перш ніж різати деталі`}>{tr`Обрізка, мм`}</th>
          <th></th>
        </tr>
        <tr>
          <th title={tr`Довжина листа, мм (уздовж волокна)`}>{tr`Довж.`}</th>
          <th title={tr`Ширина листа, мм`}>{tr`Шир.`}</th>
          <th title={tr`Скільки таких листів є (ціле число)`}>{tr`Шт`}</th>
          {#each sides as [side, short, long] (side)}
            <th title={tr`Обрізка ${long}, мм (включає пропил)`}>{short}</th>
          {/each}
          <th title={tr`Кошик у рядку видаляє його`}></th>
        </tr>
      </thead>
      <tbody>
        {#each stock.rows as r (r.id)}
          <tr>
            {#each SIZE_FIELDS as f (f)}
              <td>
                <input
                  class:qty={f === 'qty'}
                  class:bad={!fieldOk(r, f)}
                  inputmode="decimal"
                  title={fieldOk(r, f) ? LABELS[f][0] : tr`${LABELS[f][0]}: ${LIMITS[f]}. Рядок не враховується в розрахунку.`}
                  value={shown(r, f)}
                  oninput={(e) => onSize(e, r, f)} />
              </td>
            {/each}
            {#each sides as [side, , long] (side)}
              <td>
                <input
                  class="trim"
                  class:bad={!(Number.isFinite(r.trim[side]) && r.trim[side] >= 0)}
                  inputmode="decimal"
                  title={tr`Обрізка ${long}, мм`}
                  value={fmt(r.trim[side])}
                  oninput={(e) => onTrim(e, r, side)}
                  onblur={(e) => onTrimBlur(e, r, side)} />
              </td>
            {/each}
            <td>
              <DelBtn title={tr`Видалити цей рядок листів`} onclick={() => app.edit((p) => deleteStockRow(p, material.id, r.id), () => tr`Видалено листи`)} />
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if invalidCount}
      <p class="warn small" title={tr`Рядки з порожнім або неправильним розміром, кількістю чи обрізкою не беруться в розрахунок. Виправте червоні клітинки.`}>
        {tr`Не враховуються рядків з помилкою: ${invalidCount}`}
      </p>
    {/if}
  {:else}
    <p class="muted small">{keys(tr`Немає. Додайте, якщо є лист іншого розміру або точна кількість, або вставте таблицю з Excel (Ctrl+V).`)}</p>
  {/if}
  <Btn
    title={tr`Додати рядок листів з точною кількістю (розмір і обрізку можна змінити)`}
    onclick={() => app.edit((p) => addStockRow(p, material.id, material).project, () => tr`Додано листи`)}>{tr`+ Додати листи`}</Btn>
</div>

<style>
  .stock-panel {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .stock-panel:focus {
    outline: none;
  }

  .spec {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.45;
  }

  .unlimited {
    display: flex;
    gap: 8px;
    align-items: center;
    font-weight: 600;
  }

  .rows input {
    width: 50px;
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 2px 4px;
    text-align: end;
  }

  .rows input.trim {
    width: 30px;
  }

  .rows input.qty {
    width: 34px;
  }

  .rows input.bad {
    background: var(--error-soft);
    border-color: var(--error);
  }

  .warn {
    color: var(--error);
  }

  .rows td,
  .rows th {
    padding: 2px 2px;
  }

  .rows tr.group th {
    border-bottom: none;
    padding-bottom: 0;
  }

  .rows th.trimhead {
    text-align: center;
    border-bottom: 1px solid var(--line-strong);
  }

  .small {
    font-size: 12px;
    margin: 0;
  }

  h3 {
    margin-top: 6px;
  }
</style>
