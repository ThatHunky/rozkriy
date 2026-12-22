<script lang="ts">
  import { tr } from '../lib/i18n.svelte';
  import Btn from './Btn.svelte';

  // A long text to read: the program's licence, the open-source notices.
  interface Props {
    title: string;
    intro?: string;
    /** The text; `lang` is its own language, which need not be the program's. */
    text: Promise<string>;
    lang: string;
    onclose: () => void;
  }
  let { title, intro, text, lang, onclose }: Props = $props();

  // Modal: App.svelte keeps the keyboard out of the screens behind it. Closed, it gives the keyboard
  // back to the button that opened it, once that takes it again.
  function focus(el: HTMLElement) {
    const from = document.activeElement;
    el.focus();
    return { destroy: () => void setTimeout(() => from instanceof HTMLElement && from.isConnected && from.focus()) };
  }
</script>

<div class="overlay" role="dialog" aria-modal="true" aria-label={title} data-testid="text-dialog" tabindex="-1" use:focus>
  <div class="box">
    <h3>{title}</h3>
    {#if intro}<p class="muted">{intro}</p>{/if}
    {#await text}
      <p class="muted">{tr`Завантаження…`}</p>
    {:then t}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <pre dir="ltr" {lang} tabindex="0">{t}</pre>
    {:catch e}
      <p>{e instanceof Error ? e.message : String(e)}</p>
    {/await}
    <div class="actions">
      <Btn variant="primary" title={tr`Закрити (Esc)`} onclick={onclose}>{tr`Закрити`}</Btn>
    </div>
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.25);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 45;
    outline: none;
  }

  .box {
    background: var(--panel);
    border-radius: 8px;
    border-top: 4px solid var(--accent);
    padding: 18px 22px;
    width: min(860px, 92vw);
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.18);
  }

  h3 {
    margin: 0 0 4px;
  }

  pre {
    flex: 1;
    min-height: 0;
    overflow: auto;
    margin: 6px 0 12px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--bg);
    font-family: inherit;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
  }
</style>
