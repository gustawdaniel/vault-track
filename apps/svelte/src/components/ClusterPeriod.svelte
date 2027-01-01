<script lang="ts">
  import { formatMoney } from '../lib/engine';
  import type { Currency } from '../lib/types';

  let { from, to, years, total, currency, onRange }: {
    from: string;
    to: string;
    years: string[];
    total: number;
    currency: Currency;
    onRange: (from: string, to: string) => void;
  } = $props();

  const display = (day: string) => day.split('-').reverse().join('.');
</script>

<div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-x-0 border-y border-solid border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs">
  <span class="font-semibold">Okres klastrów</span>
  <span class="mono">{from ? display(from) : 'Początek historii'} – {to ? display(to) : 'Koniec historii'}</span>
  <select
    class="rounded-md! border border-solid border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
    aria-label="Ustaw okres całej analityki"
    value=""
    onchange={(event) => {
      const year = event.currentTarget.value;
      if (year === 'all') onRange('', '');
      else if (year) onRange(year + '-01-01', year + '-12-31');
      event.currentTarget.value = '';
    }}
  >
    <option value="" disabled>Ustaw rok analizy</option>
    {#each years as year}
      <option value={year}>{year}</option>
    {/each}
    <option value="all">Cała historia</option>
  </select>
  <span class="ml-auto">Wydatki w okresie <strong class="mono text-sm">{formatMoney(total, currency)}</strong></span>
</div>
