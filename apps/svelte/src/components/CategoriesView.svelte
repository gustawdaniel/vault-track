<script lang="ts">
  import CategoryReview from './CategoryReview.svelte';
  import type { Account, PersistedCategory, Transaction } from '../lib/types';
  import type { CategorySuggestion } from '../lib/categorize';

  type Draft = { description: string; keywords: string };
  let {
    trainingCount, learnedSuggestions, acceptHint, transactions, accounts, suggest, open, revise, busy, categories, usage, suggestions, includeUncategorized = $bindable(),
    draftFor, edit, save, apply,
  }: {
    trainingCount:number|null;
    learnedSuggestions:{tx:Transaction;hint:{category:string;support:number}}[];
    acceptHint:(t:Transaction,category:string)=>void;
    revise: (category: string, ids: string[]) => Promise<void>;
    busy: boolean;
    transactions: Transaction[];
    accounts: Record<string, Account>;
    suggest: (tx: Transaction) => CategorySuggestion | null;
    open: (tx: Transaction) => void;
    categories: PersistedCategory[];
    usage: Map<string, number>;
    suggestions: { tx: Transaction; suggestion: CategorySuggestion }[];
    includeUncategorized: boolean;
    draftFor: (category: PersistedCategory) => Draft;
    edit: (category: PersistedCategory, field: keyof Draft, value: string) => void;
    save: (category: PersistedCategory) => Promise<void>;
    apply: () => Promise<void>;
  } = $props();

  let query = $state('');
  let mode = $state<'all' | 'rules' | 'unused'>('all');
  let byUsage = $state(false);
  let page = $state(100);
  const items = $derived(categories.map(cat => {
    const draft = draftFor(cat);
    return {
      cat, draft, count: usage.get(cat.category) ?? 0,
      changed: draft.description !== (cat.description ?? '') || draft.keywords !== (cat.keywords ?? []).join(', '),
    };
  }));
  const visible = $derived.by(() => {
    const term = query.trim().toLowerCase();
    const rows = items.filter(({cat, count}) =>
      (mode !== 'rules' || cat.keywords?.length) && (mode !== 'unused' || !count) &&
      [cat.category, cat.description, ...(cat.keywords ?? [])].some(v => v?.toLowerCase().includes(term)));
    return byUsage ? rows.sort((a,b) => b.count - a.count) : rows;
  });
  const filters = $derived([
    { id: 'all', label: 'Wszystkie', count: items.length },
    { id: 'rules', label: 'Ze słowami', count: items.filter(i => i.cat.keywords?.length).length },
    { id: 'unused', label: 'Bez operacji', count: items.filter(i => !i.count).length },
  ] as const);
</script>

<div class="workspace flex flex-col gap-4 p-4">
  <CategoryReview {transactions} {accounts} {suggest} {open} {revise} {busy} {categories} />
  <section class="auto">
    <div class="flex flex-wrap items-center gap-3">
      <h2>Podpowiedzi z historii</h2>
      <span class="secondary">{trainingCount===null?'Przygotowuję model…':trainingCount<0?'Model niedostępny':'Model lokalny · przykładów '+trainingCount.toLocaleString('pl-PL')}</span>
    </div>
    <p class="secondary mt-2">Propozycje dla operacji bez kategorii, których nie rozpoznały reguły. Każdą zatwierdzasz osobno.</p>
    {#if trainingCount!==null && trainingCount>=0 && !learnedSuggestions.length}<p class="mt-2">Brak nowych propozycji.</p>{/if}
    {#if learnedSuggestions.length}
      <div class="overflow-auto max-h-64 mt-3">
        <table class="w-full text-left text-xs">
          <thead><tr><th>Data</th><th>Odbiorca</th><th>Kwota</th><th>Podobne operacje</th><th>Przypisz kategorię</th></tr></thead>
          <tbody>
            {#each learnedSuggestions.slice(0,page) as {tx,hint} (tx.id)}
              <tr><td>{tx.date.slice(0,10)}</td><td><button onclick={()=>open(tx)}>{tx.payee||tx.memo}</button></td>
                <td class="mono">{tx.amount} {accounts[tx.accountId]?.currency||''}</td><td>{hint.support}</td>
                <td><button disabled={busy} onclick={()=>acceptHint(tx,hint.category)}>✓ {hint.category}</button></td></tr>
            {/each}
          </tbody>
        </table>
        {#if learnedSuggestions.length>page}<button onclick={()=>page+=100}>Pokaż więcej</button>{/if}
      </div>
    {/if}
  </section>
  <section class="auto">
    <div class="flex flex-wrap items-center gap-3">
      <h2>Automatyczne kategorie</h2>
      <span class="mono status">{suggestions.length} do uzupełnienia</span>
      <button class="primary ml-auto" disabled={!suggestions.length} onclick={apply}>Uzupełnij wszystkie ({suggestions.length})</button>
    </div>
    <div class="flex flex-wrap items-center gap-x-6 gap-y-2 mt-2 secondary">
      <label class="inline-flex items-center gap-2"><input type="checkbox" bind:checked={includeUncategorized} /> Uwzględnij „Other:Uncategorized”</label>
      <details>
        <summary>Jak działa dopasowanie?</summary>
        <p>Najpierw własne słowa kluczowe, potem zgodne ręczne korekty tego odbiorcy, historia, kod branży i reguły dla znanych sklepów. Sprzeczne korekty wymagają decyzji.</p>
      </details>
    </div>
    {#if suggestions.length}
      <div class="overflow-auto max-h-64 mt-3">
        <table class="w-full text-left text-xs">
          <thead><tr><th>Data</th><th>Odbiorca</th><th>Kwota</th><th>Kategoria</th><th>Dlaczego</th></tr></thead>
          <tbody>
            {#each suggestions.slice(0,page) as {tx,suggestion} (tx.id)}
              <tr><td class="mono">{tx.date.slice(0,10)}</td><td>{tx.payee || tx.memo || '—'}</td>
                <td class="mono text-right">{tx.amount.toFixed(2)}</td><td>{suggestion.category}</td>
                <td class="secondary">{suggestion.reason === 'manual' ? 'Korekta' : suggestion.reason === 'history' ? 'Historia' : suggestion.reason === 'mcc' ? 'Kod branży' : 'Słowo'} · {suggestion.match}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        {#if suggestions.length > page}<button onclick={() => page += 100}>Pokaż kolejne propozycje</button>{/if}
      </div>
    {/if}
  </section>
  <section>
    <div class="toolbar flex flex-wrap items-center gap-2">
      <h2 class="mr-2">Kategorie</h2>
      <input id="category-search" type="search" class="grow min-w-0" aria-label="Szukaj kategorii" placeholder="/   Nazwa, opis lub słowo kluczowe" bind:value={query} />
      {#each filters as f}
        <button aria-pressed={mode === f.id} onclick={() => mode = f.id}>{f.label} <span class="mono">{f.count}</span></button>
      {/each}
      <button aria-pressed={byUsage} onclick={() => byUsage = !byUsage}>↓ Najczęstsze</button>
    </div>
    <div class="row heading secondary"><span>Kategoria</span><span class="text-right">Operacje</span><span>Opis</span><span>Słowa kluczowe po przecinku</span></div>
    {#each visible as {cat, draft, count, changed} (cat.id)}
      <form class={['row', { changed }]} onsubmit={(e) => { e.preventDefault(); if (changed) save(cat); }}>
        <div class="flex items-center gap-2 min-w-0">
          <span class="swatch shrink-0" style:background={cat.color || 'var(--border-strong)'}></span>
          <span class="wrap-anywhere"><span class="secondary">{cat.category.slice(0,cat.category.lastIndexOf(':')+1)}</span><strong>{cat.category.split(':').at(-1)}</strong></span>
        </div>
        <span class="mono text-right secondary">{count}</span>
        <input aria-label={'Opis · ' + cat.category} value={draft.description} oninput={e => edit(cat,'description',e.currentTarget.value)} placeholder="Dodaj opis" />
        <input aria-label={'Słowa kluczowe · ' + cat.category} value={draft.keywords} oninput={e => edit(cat,'keywords',e.currentTarget.value)} placeholder="np. koleo, intercity" />
        <button class={{primary: changed}} disabled={!changed}>Zapisz</button>
      </form>
    {:else}
      <p class="p-5 secondary">{categories.length ? 'Brak pasujących kategorii.' : 'Brak kategorii w lokalnej bazie.'}</p>
    {/each}
  </section>
</div>

<style>
  .workspace { container-type:inline-size; }
  section { background:var(--bg-surface); border:1px solid var(--border-subtle); border-radius:8px; }
  .auto { padding:14px 16px; border-left:3px solid var(--accent-primary); }
  h2 { font-size:16px; letter-spacing:-.02em; }
  .secondary { color:var(--text-secondary); font-size:12px; }
  summary { cursor:pointer; color:var(--accent-primary); }
  .toolbar { padding:14px; }
  input:not([type=checkbox]),button { border:1px solid var(--border-subtle); padding:7px 9px; background:var(--bg-surface); border-radius:var(--radius-btn); font-size:12px; }
  button { font-weight:600; }
  input[type=checkbox] { accent-color:var(--accent-primary); }
  button:hover:not(:disabled),button[aria-pressed=true],.status { background:var(--accent-primary-bg); color:var(--accent-primary); }
  .status { padding:3px 7px; border-radius:4px; font-size:12px; }
  button.primary { background:var(--accent-primary); color:var(--accent-primary-fg); border-color:transparent; }
  button:disabled { background:var(--bg-elevated); color:var(--text-secondary); opacity:.65; cursor:default; }
  .row { display:grid; grid-template-columns:minmax(0,1.15fr) 68px minmax(0,1fr) minmax(0,1.25fr) 64px; align-items:center; gap:12px; padding:6px 14px; border-top:1px solid var(--border-subtle); font-size:13px; }
  .row input:not([type=checkbox]) { min-width:0; width:100%; border-color:transparent; background:transparent; }
  form:hover,form:focus-within { background:var(--bg-hover); }
  form:hover input:not([type=checkbox]),form:focus-within input:not([type=checkbox]) { background:var(--bg-surface); border-color:var(--border-strong); }
  .changed { box-shadow:inset 3px 0 var(--accent-primary); }
  .swatch { width:9px; height:15px; border-radius:2px; }
  .heading,th { font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:.04em; background:var(--bg-elevated); position:sticky; top:0; z-index:1; }
  td,th { padding:6px; white-space:nowrap; }
  @container (max-width:760px) {
    .heading { display:none; }
    form.row { grid-template-columns:1fr auto; gap:5px; padding:10px; }
    form input:first-of-type { grid-column:1/-1; }
    .row input:not([type=checkbox]) { border-color:var(--border-subtle); }
    #category-search { flex-basis:100%; }
    .toolbar { padding:10px; }
  }
  @media(max-width:768px){.workspace { padding:8px 8px 90px; }}
</style>
