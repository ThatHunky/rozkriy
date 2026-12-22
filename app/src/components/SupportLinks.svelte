<script lang="ts">
  import { i18n, tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import { AUTHOR, JAR_CARD, SUPPORT_PAGES, type SupportPage } from '../lib/support.svelte';
  import Btn from './Btn.svelte';

  const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

  function open(e: MouseEvent, page: SupportPage) {
    e.preventDefault();
    void app.openPage(page);
  }

  // Without the spaces: some banks' fields take sixteen characters and no more.
  async function copyCard() {
    try {
      await navigator.clipboard.writeText(JAR_CARD.replaceAll(' ', ''));
      app.notify(tr`Номер картки скопійовано.`);
    } catch (e) {
      app.notify(tr`Не вдалося скопіювати: ${errText(e)}`, 'error');
    }
  }
</script>

<!-- The developer, their site and the ways to support the program: in the notice of the first start and in Settings. -->
<dl data-testid="support-links">
  <dt>{tr`Розробник`}</dt>
  <dd><bdi>{i18n.lang === 'uk' ? AUTHOR.uk : AUTHOR.other}</bdi> <a dir="ltr" href={SUPPORT_PAGES.site} title={tr`Відкрити сайт розробника в браузері`} onclick={(e) => open(e, 'site')}>dobrovolskyi.com.ua</a></dd>
  <dt>{tr`Банка monobank`}</dt>
  <dd><a dir="ltr" href={SUPPORT_PAGES.jar} title={tr`Відкрити Банку в браузері`} onclick={(e) => open(e, 'jar')}>{SUPPORT_PAGES.jar.replace('https://', '')}</a></dd>
  <dt>{tr`Номер картки Банки`}</dt>
  <dd>
    <span class="card" dir="ltr">{JAR_CARD}</span>
    <Btn title={tr`Скопіювати номер картки`} onclick={copyCard}>{tr`Скопіювати`}</Btn>
  </dd>
</dl>

<style>
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 6px 14px;
    align-items: center;
    margin: 10px 0;
  }

  dt {
    color: var(--muted);
  }

  dd {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
  }

  a {
    color: var(--accent);
    overflow-wrap: anywhere;
  }

  .card {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    user-select: text;
  }
</style>
