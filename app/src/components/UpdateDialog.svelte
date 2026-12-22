<script lang="ts">
  import { tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import { dateText, number } from '../lib/format';
  import { isWindows } from '../lib/platform';
  import { RELEASES_PAGE } from '../lib/updates.svelte';
  import Btn from './Btn.svelte';

  const u = app.updates;
  const mb = (n: number) => number(n / 1048576, 1);
</script>

{#if u.open && u.info && !app.supportOpen && !app.reading}
  <div class="overlay" role="dialog" aria-modal="true" aria-label={tr`Оновлення програми`} data-testid="update-dialog">
    <div class="box">
      <h3 title={tr`Нова версія програми «Розкрій»`}>{tr`Доступна нова версія ${u.info.version}`}</h3>
      <p class="muted" title={tr`Версія, яка встановлена зараз`}>
        {tr`У вас версія ${u.info.current}${u.info.date ? tr` · випущено ${dateText(u.info.date)}` : ''}`}
      </p>
      {#if u.info.notes}
        <div class="notes" title={tr`Що змінилося в новій версії`}>{u.info.notes}</div>
      {/if}
      {#if u.stage === 'downloading' || u.stage === 'installing'}
        <p title={tr`Хід завантаження оновлення`}>
          {#if u.stage === 'installing'}
            {isWindows
              ? tr`Запускається встановлення. Програма закриється і відкриється знову з тим самим завданням.`
              : tr`Встановлення… Програма перезапуститься з тим самим завданням.`}
          {:else}
            {tr`Завантаження… ${u.progress ? mb(u.progress.done) : '0'}${u.progress?.total ? tr` з ${mb(u.progress.total)}` : ''} МБ`}
          {/if}
        </p>
      {:else if u.consent === 'password'}
        <p data-testid="update-admin-only" title={tr`Програма встановлена для всіх користувачів комп’ютера, тому оновлення дозволяє адміністратор`}>
          {tr`Ваш обліковий запис Windows не адміністратор, тому Windows попросить пароль адміністратора комп’ютера. Поточне завдання буде збережено, і програма закриється перед встановленням. Якщо пароль не ввести, оновлення не встановиться: відкрийте програму знову, завдання на місці.`}
        </p>
        <p class="muted">
          {tr`Можна й попросити адміністратора встановити нову версію. Сторінка версії:`}
          <a
            href={RELEASES_PAGE}
            title={tr`Відкрити в браузері сторінку нової версії: там є файл для встановлення`}
            onclick={(e) => {
              e.preventDefault();
              void u.openReleasePage();
            }}>{RELEASES_PAGE}</a>
        </p>
        <div class="actions">
          <Btn
            variant="quiet"
            title={tr`Не зараз. Про цю версію програма при запуску більше не нагадуватиме; встановити її можна в «Налаштування → Перевірити оновлення»`}
            onclick={() => u.later()}>{tr`Пізніше`}</Btn>
          <Btn
            variant="primary"
            title={app.busy ? tr`Зачекайте, поки закінчиться розрахунок` : tr`Зберегти завдання, завантажити і встановити нову версію. Windows попросить пароль адміністратора`}
            disabled={app.busy !== null}
            onclick={() => u.install()}>{tr`Оновити (потрібен пароль адміністратора)`}</Btn>
        </div>
      {:else}
        <p class="muted">
          {tr`Поточне завдання буде збережено.`}
          {#if isWindows && u.consent === 'confirm'}{tr`Windows попросить дозволу на встановлення — натисніть «Так».`}{/if}
          {tr`Після оновлення програма відкриється з тим самим завданням.`}
        </p>
        <div class="actions">
          <Btn variant="quiet" title={tr`Не зараз: програма запитає знову під час наступного запуску`} onclick={() => u.later()}>{tr`Пізніше`}</Btn>
          <Btn
            variant="primary"
            title={app.busy ? tr`Зачекайте, поки закінчиться розрахунок` : tr`Зберегти завдання, завантажити і встановити нову версію`}
            disabled={app.busy !== null}
            onclick={() => u.install()}>{tr`Оновити зараз`}</Btn>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.25);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 60;
  }

  .box {
    background: var(--panel);
    border-radius: 8px;
    border-top: 4px solid var(--accent);
    padding: 18px 22px;
    width: min(560px, 92vw);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.18);
  }

  h3 {
    margin: 0 0 4px;
  }

  .notes {
    white-space: pre-wrap;
    max-height: 40vh;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 8px 10px;
    margin: 10px 0;
    background: var(--bg);
    user-select: text;
  }

  a {
    color: var(--accent);
    word-break: break-all;
  }

  .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
</style>
