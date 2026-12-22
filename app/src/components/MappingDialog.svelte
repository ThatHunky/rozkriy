<script lang="ts">
  import { tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import { FIELD_LABELS, type Field, type Mapping, headerMapping } from '../lib/paste';
  import Btn from './Btn.svelte';

  // A paste without recognisable headers and more than four columns: the manager says which column
  // is which (SPEC 6.4). The first row can be skipped when it is a header the app did not know.

  const cells = $derived(app.mapping!.cells);
  const width = $derived(Math.max(...cells.map((r) => r.length)));
  // Starts from the app's guess (paste.guessMapping): the first three columns of numbers.
  let mapping = $state<Mapping>(app.mapping!.mapping.slice());
  let skipFirst = $state(!!app.mapping!.skipFirst || headerMapping(app.mapping!.cells[0]) !== null);
  const fields = Object.keys(FIELD_LABELS) as Field[];
  const ready = $derived(mapping.includes('length') && mapping.includes('width') && mapping.includes('qty'));

  // The keyboard starts in the dialog, not in the table cell behind it.
  let box: HTMLDivElement | undefined = $state();
  $effect(() => {
    box?.querySelector('select')?.focus();
  });

  function choose(i: number, v: string) {
    const f = v === '' ? null : (v as Field);
    // One column per field: choosing a field takes it off any other column.
    mapping = mapping.map((x, j) => (j === i ? f : x === f ? null : x));
  }
</script>

<div class="backdrop" role="dialog" aria-modal="true" aria-labelledby="map-title">
  <div class="dialog" bind:this={box}>
    <h2 id="map-title" title={tr`Програма не впізнала назв стовпців у вставлених даних: скажіть, що в якому стовпці, і рядки вставляться`}>{tr`Які це стовпці?`}</h2>
    <p class="muted">{tr`У вставлених даних немає знайомих назв стовпців. Перші три стовпці з числами вже позначено як довжину, ширину і кількість — перевірте. Для кожного стовпця виберіть, що в ньому, або «пропустити». Потрібні щонайменше довжина, ширина і кількість. Можна також додати в Excel рядок назв («Довжина», «Ширина», «Кількість»…) і вставити ще раз.`}</p>
    <div class="scroll">
      <table class="plain">
        <thead>
          <tr>
            {#each Array.from({ length: width }) as _, i (i)}
              <th>
                <select title={tr`Що в стовпці ${i + 1}: виберіть поле деталі або «пропустити», щоб не вставляти стовпець`} value={mapping[i] ?? ''} onchange={(e) => choose(i, e.currentTarget.value)}>
                  <option value="">{tr`пропустити`}</option>
                  {#each fields as f (f)}<option value={f}>{FIELD_LABELS[f]}</option>{/each}
                </select>
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each cells.slice(0, 8) as row, ri (ri)}
            <tr class:skipped={skipFirst && ri === 0}>
              {#each Array.from({ length: width }) as _, i (i)}<td>{row[i] ?? ''}</td>{/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if cells.length > 8}<p class="muted">{tr`… і ще рядків: ${cells.length - 8}`}</p>{/if}
    <label title={tr`Позначте, якщо перший рядок — назви стовпців, а не деталь: його не буде вставлено`}><input type="checkbox" bind:checked={skipFirst} /> {tr`Перший рядок — назви, не вставляти його`}</label>
    <div class="actions">
      <Btn variant="quiet" title={tr`Скасувати вставку (Esc)`} onclick={() => (app.mapping = null)}>{tr`Скасувати`}</Btn>
      <Btn variant="primary" disabled={!ready} title={ready ? tr`Вставити рядки з цими стовпцями` : tr`Виберіть стовпці довжини, ширини і кількості`} onclick={() => app.applyMapping(mapping, skipFirst)}>{tr`Вставити`}</Btn>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgb(36 34 31 / 0.25);
    display: grid;
    place-items: center;
    z-index: 45;
  }

  .dialog {
    background: var(--panel);
    border-radius: 8px;
    padding: 18px 20px;
    max-width: min(1000px, 92vw);
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.2);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .dialog p {
    margin: 0;
  }

  .scroll {
    overflow: auto;
    max-height: 45vh;
  }

  select {
    border: 1px solid var(--line-strong);
    border-radius: 4px;
    padding: 3px;
  }

  .skipped td {
    text-decoration: line-through;
    color: var(--muted);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
