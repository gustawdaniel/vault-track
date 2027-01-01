<script lang="ts">
  import { formatMoney, normalizeSearchText, type ComputedAccountWithMeta } from '../lib/engine';
  import type { Account } from '../lib/types';

  let { accounts, edit, create, links }: {
    links: {vaulttrackAccountId:string|null;lastSyncAt:number|null;error:string|null;status:string;expiresAt:number|null}[];
    accounts: ComputedAccountWithMeta[];
    edit: (account: Account) => void;
    create: () => void;
  } = $props();

  const bankLinks=$derived(new Map(links.map(l=>[l.vaulttrackAccountId,l])));
  function bankIssue(id:string){
    const l=bankLinks.get(id);
    return !!l && (!!l.error || l.status!=='authorized' || !!l.expiresAt && l.expiresAt<Date.now());
  }
  let query = $state('');
  let currency = $state('');
  let bank = $state('');
  let status = $state('active');
  let kind = $state('');
  let sort = $state('name');
  let revealed = $state<string | null>(null);
  const names: Record<string, string> = { Bank:'Bank', Cash:'Gotówka', Invst:'Inwestycje', CCard:'Karty i pożyczki', Other:'Inne' };
  const currencies = $derived([...new Set(accounts.map(a => a.currency))].sort());
  const banks = $derived([...new Set(accounts.map(a => a.bankName).filter((v): v is string => !!v))].sort());
  const kinds = $derived([...new Set(accounts.map(a => a.type))]);
  const rows = $derived.by(() => {
    const term = normalizeSearchText(query);
    const compact = term.replace(/\s/g, '');
    return accounts.filter(a => {
      if (currency && a.currency !== currency || kind && a.type !== kind || bank && a.bankName !== bank) return false;
      if (status === 'active' && a.hidden || status === 'archive' && !a.hidden || status === 'issues' && !a.failedAssertsCount && !bankIssue(a.id)) return false;
      if (!term) return true;
      return normalizeSearchText([a.name,a.bankName,a.accountHolder,a.currency,a.bic,a.notes ?? a.description].join(' ')).includes(term)
        || [a.iban,a.accountNumber,...(a.additionalIbans ?? [])].some(v => v?.replace(/\s/g,'').toLowerCase().includes(compact));
    }).sort((a,b) => {
      if(sort==='recent')return (b.lastTransactionDate||'').localeCompare(a.lastTransactionDate||'');
      if(sort==='owner')return (a.accountHolder||'✦').localeCompare(b.accountHolder||'✦','pl');
      if (sort === 'count') return b.txCount - a.txCount;
      if (sort === 'bank') return (a.bankName || '✦').localeCompare(b.bankName || '✦','pl') || a.name.localeCompare(b.name,'pl');
      return a.name.localeCompare(b.name,'pl');
    });
  });
  const issues = $derived(accounts.filter(a => a.failedAssertsCount || bankIssue(a.id)).length);
</script>

<div class="directory">
  <header class="flex flex-wrap items-center gap-3">
    <h1>Rachunki</h1>
    <span class="mono muted">{rows.length} / {accounts.length}</span>
    {#if issues}<button class="issues" onclick={() => status = 'issues'}>Do sprawdzenia · {issues}</button>{/if}
    <button class="primary ml-auto" onclick={create}>+ Konto</button>
  </header>
  <div class="tools flex flex-wrap gap-2">
    <input id="account-search" type="search" aria-label="Szukaj rachunku" placeholder="/   Nazwa, numer, właściciel lub opis" bind:value={query} />
    <select aria-label="Stan rachunku" bind:value={status}>
      <option value="active">Aktywne</option><option value="archive">Archiwum</option><option value="all">Wszystkie</option><option value="issues">Do sprawdzenia</option>
    </select>
    <select aria-label="Typ rachunku" bind:value={kind}><option value="">Wszystkie typy</option>
      {#each kinds as k}<option value={k}>{names[k] ?? k}</option>{/each}
    </select>
    <select aria-label="Bank" bind:value={bank}><option value="">Wszystkie banki</option>
      {#each banks as b}<option value={b}>{b}</option>{/each}
    </select>
    <select aria-label="Waluta rachunku" bind:value={currency}><option value="">Waluty</option>
      {#each currencies as c}<option value={c}>{c}</option>{/each}
    </select>
    <select aria-label="Sortowanie rachunków" bind:value={sort}>
      <option value="name">Nazwa A–Z</option><option value="bank">Według banku</option><option value="owner">Według właściciela</option><option value="recent">Ostatnia operacja</option><option value="count">Najwięcej operacji</option>
    </select>
    <button onclick={() => { query = currency = bank = kind = ''; status = 'all'; revealed = null; }}>Wyczyść</button>
  </div>
  <div class="line labels"><span>Rachunek / typ</span><span>Bank / właściciel</span><span>Numer</span><span class="text-right">Operacje</span><span class="text-right">Saldo</span></div>
  {#each rows as a (a.id)}
    {@const link=bankLinks.get(a.id)}
    {@const number = a.iban || a.accountNumber}
    <div class="line record">
      <div>
        <button class="name" onclick={() => edit(a)}>{a.name}</button>
        <small>{names[a.type] ?? a.type} · {a.currency}{a.hidden ? ' · Archiwum' : ''}</small>
      </div>
      <div class="institution">{a.bankName || '—'}<small>{a.accountHolder || ''}</small>
        {#if link?.lastSyncAt}<small>Sync banku · {new Date(link.lastSyncAt).toLocaleDateString('pl-PL')}</small>{/if}
        {#if bankIssue(a.id)}<small class="negative">Sprawdź połączenie z bankiem</small>{/if}</div>
      <div class="number">
        {#if number}
          <button class="mono" aria-label={(revealed === a.id ? 'Ukryj numer ' : 'Pokaż numer ') + a.name}
            aria-pressed={revealed === a.id} onclick={() => revealed = revealed === a.id ? null : a.id}>
            {revealed === a.id ? number : '•••• ' + number.slice(-4)}
          </button>
        {:else}<span class="muted">—</span>{/if}
      </div>
      <div class="activity text-right"><span class="mono">{a.txCount}</span><small>{a.lastTransactionDate || '—'}</small></div>
      <div class="balance text-right">
        <strong class="mono" class:negative={a.balance < 0}>{formatMoney(a.balance,a.currency)}</strong>
        <small>Assert · {a.lastAssertDate || 'brak'}</small>
        {#if a.failedAssertsCount}<small class="negative">Rozbieżności · {a.failedAssertsCount}</small>{/if}
      </div>
      <button class="edit" aria-label={'Edytuj ' + a.name} onclick={() => edit(a)}>Edytuj</button>
    </div>
  {:else}
    <p class="p-5 muted">Brak rachunków spełniających te warunki.</p>
  {/each}
</div>

<style>
  .directory { container-type:inline-size; background:var(--bg-surface); min-height:100%; }
  header { padding:18px 20px 12px; }
  h1 { font-size:20px; letter-spacing:-.03em; }
  .tools { padding:0 20px 14px; }
  .tools input { flex:1 1 235px; min-width:0; }
  input,select,button { background:var(--bg-surface); border:1px solid var(--border-subtle); padding:7px 10px; border-radius:var(--radius-btn); font-size:12px; max-width:100%; }
  button:hover { color:var(--accent-primary); border-color:var(--accent-primary); }
  button.primary { background:var(--accent-primary); color:var(--accent-primary-fg); font-weight:600; }
  .line { display:grid; grid-template-columns: minmax(0,1.3fr) minmax(0,1.25fr) minmax(0,1fr) 82px minmax(0,1.1fr) auto; align-items:center; gap:12px; padding:10px 20px; border-top:1px solid var(--border-subtle); overflow-wrap:anywhere; }
  .labels { background:var(--bg-elevated); color:var(--text-secondary); position:sticky; top:0; font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:.06em; }
  .labels::after { content:''; width:55px; }
  .record { font-size:13px; }
  .record:hover,.record:focus-within { background:var(--bg-hover); }
  .name,.number button { padding:2px 0; background:none; border:none; text-align:left; overflow-wrap:anywhere; }
  .name { font-weight:600; font-size:14px; }
  .mono { font-size:12px; }
  small,.muted { display:block; font-size:12px; color:var(--text-muted); }
  .negative,.issues { color:var(--expense); }
  .issues { background:var(--expense-bg); }
  @container(max-width:800px) {
    .labels { display:none; }
    .record { grid-template-columns:1fr auto; gap:6px; padding:12px; }
    .balance { grid-area:1/2; }
    .activity { grid-area:2/2; }
    .activity span::after { content:' op.'; }
    .edit { justify-self:end; }
    header,.tools { padding:10px 12px; }
    .tools select { flex:1 1 40%; min-width:0; }
    .tools input { flex-basis:100%; }
  }
  @media(max-width:768px){.directory { padding-bottom:90px; }}
</style>
