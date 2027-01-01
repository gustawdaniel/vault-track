<script lang="ts">
  import type { CategorySuggestion } from '../lib/categorize';
  import { reviewExpenses } from '../lib/category-review';
  import { formatMoney, normalizeSearchText } from '../lib/engine';
  import type { Account, Transaction, PersistedCategory } from '../lib/types';

  import { isMeaningfulCategory } from '../lib/categorize';
  let { transactions, accounts, suggest, open, revise, busy, categories }: {
    revise: (category: string, ids: string[]) => Promise<void>;
    busy: boolean;
    categories: PersistedCategory[];
    transactions: Transaction[];
    accounts: Record<string,Account>;
    suggest: (tx: Transaction) => CategorySuggestion | null;
    open: (tx: Transaction) => void;
  } = $props();

  const params = new URLSearchParams(location.search);
  const preset = params.get('review') ?? '';
  let view = $state<'issues' | 'log' | null>(preset ? 'issues' : null);
  let query = $state(preset);
  let expanded = $state(preset);
  let selected = $state<string[]>([]);
  let target = $state('');
  const available = $derived(categories.filter(c => isMeaningfulCategory(c.category) && !c.category.includes('/')));
  const requested = $derived(available.find(c => c.category === params.get('propose'))?.category);

  const groups = $derived(reviewExpenses(transactions, suggest));
  const active = $derived(groups.find(g => g.merchant === expanded));
  const destination = $derived(target || (expanded === preset ? requested : null) || active?.target?.category || '');
  const different = $derived(active?.entries.filter(t => t.category?.split('/')[0] !== destination) ?? []);
  const ids = $derived(different.filter(t => selected.includes(t.id)).map(t => t.id));
  const term = $derived(normalizeSearchText(query));

  const log = $derived(transactions.flatMap(tx => (tx.categoryCorrections ?? []).map(change => ({ tx, change })))
    .sort((a,b) => b.change.at - a.change.at));
  const matches = (text: string) => !term || normalizeSearchText(text).includes(term);
  const filtered = $derived(groups.filter(g => matches(g.merchant + ' ' + g.choices.map(([name]) => name).join(' '))));
  const corrections = $derived(log.filter(({change}) => matches([change.payee,change.from,change.to].join(' '))));
  const reason = { keyword: 'Słowo kluczowe', manual: 'Ręczna korekta', history: 'Historia', mcc: 'Branża', default: 'Reguła' };

  function toggle(next: 'issues' | 'log') {
    view = view === next ? null : next;
    query = '';
    expand('');
  }
  function expand(name: string) {
    expanded = name;
    target = '';
    selected = [];
  }
</script>

<section>
  <div class="flex flex-wrap items-center gap-2 p-3">
    <button aria-expanded={view === 'issues'} onclick={() => toggle('issues')}>Różne kategorie u odbiorcy <b class="mono">{groups.length}</b></button>
    <button aria-expanded={view === 'log'} onclick={() => toggle('log')}>Historia korekt <b class="mono">{log.length}</b></button>
    {#if view}
      <input id="review-search" class="grow min-w-0" type="search" aria-label="Przeszukaj korekty i odbiorców" placeholder="Odbiorca lub kategoria" bind:value={query} />
    {/if}
  </div>
  {#if view}
    <div class="list">
      {#if view === 'issues'}
        <p>Wydatki z całej historii. Sprawdź propozycje przed zmianą. Ten sam sklep może pasować do kilku kategorii.</p>
        {#each filtered as group (group.merchant)}
          <button class="group" aria-expanded={expanded === group.merchant}
            onclick={() => expand(expanded === group.merchant ? '' : group.merchant)}>
            <strong>{expanded === group.merchant ? '−' : '+'} {group.merchant}</strong> · {group.entries.length} op.
            <span class="counts">{group.choices.map(([name,n]) => name + ' × ' + n).join(' · ')}</span>
            {#if group.merchant === preset && requested}
              <span class="proposal">Twoja propozycja → {requested}</span>
            {:else if group.target}
              <span class="proposal">{reason[group.target.reason]} → {group.target.category}</span>
            {:else}
              <span>Brak jednoznacznej propozycji</span>
            {/if}
          </button>
          {#if expanded === group.merchant}
            <div class="actions flex flex-wrap items-center gap-2 p-2">
              <select aria-label="Kategoria docelowa" value={destination} onchange={e => {target = e.currentTarget.value; selected = [];}}>
                <option disabled value="">Wybierz kategorię</option>
                {#each available as c (c.id)}<option value={c.category}>{c.category}</option>{/each}
              </select>
              <button disabled={!destination || !different.length || busy}
                onclick={() => selected = ids.length === different.length ? [] : different.map(t => t.id)}>
                {ids.length === different.length && ids.length ? 'Odznacz' : 'Zaznacz różne (' + different.length + ')'}
              </button>
              <button class="apply" disabled={!ids.length || busy || !available.some(c => c.category === destination)}
                onclick={async () => { await revise(destination, ids); selected = []; }}>
                Zmień zaznaczone ({ids.length})
              </button>
            </div>
            {#each group.entries as tx (tx.id)}
              <div class="flex items-center pl-3">
                <input type="checkbox" aria-label={'Zaznacz ' + tx.date} value={tx.id} bind:group={selected}
                  disabled={busy || !destination || tx.category?.split('/')[0] === destination} />
                <button class="entry" onclick={() => open(tx)}>
                  <span class="mono">{tx.date.slice(0,10)}</span>
                  <span>{tx.payee || tx.memo}</span>
                  <span class={{proposal: !!destination && destination !== tx.category?.split('/')[0]}}>{tx.category}</span>
                  <strong class="mono">{formatMoney(tx.amount,accounts[tx.accountId]?.currency ?? 'PLN')}</strong>
                  <span>Edytuj →</span>
                </button>
              </div>
            {/each}
          {/if}
        {:else}
          <p>Brak pasujących rozbieżności.</p>
        {/each}
      {:else}
        <p>Ręczne zmiany kategorii zapisane od wprowadzenia dziennika. Kliknij wpis, aby otworzyć operację.</p>
        {#each corrections as { tx, change }}
          <button class="entry" onclick={() => open(tx)}>
            <span class="mono">{new Date(change.at).toLocaleString('pl-PL')}</span>
            <strong>{change.payee || tx.memo || 'Bez odbiorcy'}</strong>
            <span>{change.from || 'Bez kategorii'}</span>
            <span class="proposal">→ {change.to || 'Bez kategorii'}</span>
          </button>
        {:else}
          <p>Brak pasujących korekt.</p>
        {/each}
      {/if}
    </div>
  {/if}
</section>

<style>
  section { border:1px solid var(--border-subtle); border-radius:8px; background:var(--bg-surface); font-size:13px; }
  button,input,select { font-size:13px; background:var(--bg-surface); border:1px solid var(--border-subtle); border-radius:var(--radius-btn); padding:7px 10px; }
  button[aria-expanded=true],button:hover { background:var(--accent-primary-bg); color:var(--accent-primary); }
  b { color:var(--accent-primary); margin-left:6px; }
  .list { overflow:auto; max-height:50vh; }
  .group,.entry,p { padding:10px 14px; border-top:1px solid var(--border-subtle); line-height:1.6; overflow-wrap:anywhere; }
  .group { display:block; width:100%; text-align:left; border-width:1px 0 0; border-radius:0; }
  .actions { background:var(--bg-elevated); position:sticky; top:0; z-index:1; }
  .apply:enabled { color:var(--accent-primary-fg); background:var(--accent-primary); }
  button:disabled { opacity:.55; cursor:default; }
  input[type=checkbox] { accent-color:var(--accent-primary); }
  select { max-width:100%; }
  .counts { margin-inline:12px; }
  .counts,p { color:var(--text-secondary); font-size:12px; }
  .proposal { color:var(--accent-primary); font-weight:600; }
  .entry { display:flex; flex-wrap:wrap; width:100%; align-items:center; gap:4px 18px; border-width:1px 0 0; border-radius:0; text-align:left; }
  .entry :last-child { margin-left:auto; }
  .mono { font-size:12px; }
</style>
