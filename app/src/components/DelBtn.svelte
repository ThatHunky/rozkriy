<script lang="ts">
  // The bin that deletes a row, the same in every table: a plain «×» reads as «close».
  interface Props {
    title: string;
    onclick: (e: MouseEvent) => void;
    /** Out of Tab's way, where rows are typed in one after another and Delete does the same. */
    untabbed?: boolean;
    testid?: string;
  }
  let { title, onclick, untabbed = false, testid }: Props = $props();

  /** A double-click is one deletion: its second click would land on the next row's bin, which has
   *  just come under the pointer. */
  const once = (e: MouseEvent) => {
    if (e.detail <= 1) onclick(e);
  };
</script>

<button type="button" class="delbtn" tabindex={untabbed ? -1 : undefined} {title} aria-label={title} data-testid={testid} onclick={once}>
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"
    ><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.6 6.5v4.5M9.4 6.5v4.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg>
</button>

<style>
  .delbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 24px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
  }

  .delbtn:hover {
    border-color: var(--error);
    background: var(--error-soft);
    color: var(--error);
  }
</style>
