<script lang="ts">
  // The WoodWay Expert mark, drawn from the company's logo (every curve in it is an arc of one
  // radius), so it stays sharp at any size and scaling of the screen.
  let { size = 26 }: { size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 588 588" aria-hidden="true">
  <circle cx="294" cy="294" r="294" fill="#0f6037" />
  <g fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round">
    <path d="M294 588V86.5A207.5 207.5 0 0 0 94.5 242" stroke-linejoin="miter" stroke-miterlimit="4" />
    <path d="M251 493.5A205.5 205.5 0 0 1 88.5 287.5A205.5 205.5 0 0 1 294 493" />
    <path d="M294 377A205.5 205.5 0 0 1 461.5 172.5A205.5 205.5 0 0 1 337 493.5" />
  </g>
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
