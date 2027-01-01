<script lang="ts">
  import type { PersistedCategory } from '../lib/types';
  import { isTransferCategory } from '../lib/engine';
  let { count, total, categories, busy, onApply, onClear }: {
    count: number;
    total: string;
    categories: PersistedCategory[];
    busy: boolean;
    onApply: (category: string) => Promise<void>;
    onClear: () => void;
  } = $props();

  let category = $state('');
  const choices = $derived(categories.filter(c => !isTransferCategory(c.category) && !c.category.includes('/')));
  const valid = $derived(choices.some(c => c.category === category));
</script>

<div class="batch flex flex-wrap items-center gap-2 px-4 py-2" role="group" aria-label="Zmiana kategorii wydatków">
  <strong aria-live="polite">Zaznaczono {count} · <span class="mono">{total}</span></strong>
  <input type="search" class="grow min-w-0" list="batch-categories" aria-label="Wspólna kategoria" placeholder="Wybierz kategorię…" bind:value={category} disabled={busy} />
  <datalist id="batch-categories">
    {#each choices as c (c.id)}<option value={c.category}></option>{/each}
  </datalist>
  <button class="apply" disabled={busy || !valid} onclick={() => onApply(category)}>Zmień kategorię ({count})</button>
  <button disabled={busy} onclick={onClear}>Odznacz</button>
</div>

<style>
  .batch { background:var(--bg-active); border-block-end:1px solid var(--border-subtle); }
  input,button { padding:7px 10px; background:var(--bg-surface); border:1px solid var(--border-strong); border-radius:var(--radius-btn); font-size:13px; }
  input { max-width:440px; }
  .apply { background:var(--accent-primary); color:var(--accent-primary-fg); border-color:transparent; font-weight:600; }
  button:disabled { opacity:.55; cursor:default; }
  @media(max-width:768px) {
    .batch { position:sticky; top:0; z-index:12; padding:8px; }
    input { width:45%; }
  }
</style>
