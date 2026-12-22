<script lang="ts">
  import { tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import Btn from './Btn.svelte';
  import SupportLinks from './SupportLinks.svelte';
</script>

<!-- Once, on the first start on an account (support.svelte.ts). -->
{#if app.supportOpen}
  <div class="overlay" role="dialog" aria-modal="true" aria-label={tr`Підтримати розробку`} data-testid="support-dialog">
    <div class="box">
      <h3>{tr`Підтримати розробку`}</h3>
      <p>{tr`Якщо «Розкрій» вам допомагає, ви можете підтримати його розробку. Це за бажанням: програма працює однаково і без внеску.`}</p>
      <SupportLinks />
      <p class="muted">{tr`Це вікно більше не з’явиться. Посилання залишаться в «Налаштуваннях».`}</p>
      <div class="actions">
        <Btn variant="primary" title={tr`Закрити і перейти до роботи (Esc)`} onclick={() => (app.supportOpen = false)}>{tr`Зрозуміло`}</Btn>
      </div>
    </div>
  </div>
{/if}

<style>
  /* Under the messages (App's toast), so «скопійовано» is seen over it. */
  .overlay {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.25);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 45;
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

  .actions {
    display: flex;
    justify-content: flex-end;
  }
</style>
