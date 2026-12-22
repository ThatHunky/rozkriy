<script lang="ts">
  import type { Snippet } from 'svelte';
  import { keys } from '../lib/platform';

  // Every button says what it does in plain Ukrainian: `title` is required.
  interface Props {
    title: string;
    onclick?: (e: MouseEvent) => void;
    variant?: 'primary' | 'quiet' | 'danger' | '';
    disabled?: boolean;
    pressed?: boolean;
    testid?: string;
    children: Snippet;
  }
  let { title, onclick, variant = '', disabled = false, pressed, testid, children }: Props = $props();
</script>

<button
  type="button"
  class="btn {variant}"
  class:on={pressed}
  title={keys(title)}
  {disabled}
  aria-pressed={pressed}
  data-testid={testid}
  {onclick}>{@render children()}</button>

<style>
  .on {
    background: var(--accent-soft);
    border-color: var(--accent);
  }
</style>
