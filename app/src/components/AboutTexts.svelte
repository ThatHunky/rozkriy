<script lang="ts">
  import { i18n, tr } from '../lib/i18n.svelte';
  import { app } from '../lib/app.svelte';
  import TextDialog from './TextDialog.svelte';

  // Read only when asked for: what the licence allows, in Ukrainian or English, then the GPL itself,
  // which is in English only; the notices (scripts/notices.mjs) are in English, as the licences are.
  const raw = (m: { default: string }) => m.default;
  async function licence(): Promise<string> {
    const about = i18n.lang === 'uk' ? import('../assets/licence.uk.txt?raw') : import('../assets/licence.en.txt?raw');
    return `${raw(await about)}\n\n${raw(await import('../assets/gpl-3.0.txt?raw'))}`;
  }
  const notices = () => import('../assets/notices.txt?raw').then(raw);
</script>

<!-- Outside the screens, which take no keyboard while it is open (App.svelte). -->
{#if app.reading === 'licence'}
  <TextDialog title={tr`Ліцензія`} text={licence()} lang={i18n.lang === 'uk' ? 'uk' : 'en'} onclose={() => (app.reading = null)} />
{:else if app.reading === 'notices'}
  <TextDialog
    title={tr`Ліцензії відкритих компонентів`}
    intro={tr`У програмі є компоненти з відкритим кодом. Тут їхній перелік, автори та ліцензії (англійською).`}
    text={notices()}
    lang="en"
    onclose={() => (app.reading = null)} />
{/if}
