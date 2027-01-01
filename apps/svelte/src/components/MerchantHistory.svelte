<script lang="ts">
  import type {Transaction,Account} from '../lib/types';
  import {merchantKey} from '../lib/categorize';
  import {formatMoney} from '../lib/engine';
  let {rows,accounts,edit}:{rows:Transaction[];accounts:Record<string,Account>;edit:(t:Transaction)=>void}=$props();
  let dialog:HTMLDialogElement;
  let key=$state('');
  let name=$state('');
  let limit=$state(60);
  export function show(t:Transaction){
    key=merchantKey(t.payee,t.memo);
    name=t.payee||key;
    limit=60;
    dialog.showModal();
    dialog.scrollTop=0;
  }
  const matches=$derived(key?rows.filter(t=>merchantKey(t.payee,t.memo)===key).sort((a,b)=>b.date.localeCompare(a.date)):[]);
</script>
<dialog bind:this={dialog} closedby="any" aria-label="Historia kontrahenta" onclose={()=>key=''}>
  <header class="p-4">
    <div class="flex items-center justify-between gap-2"><strong>{name}</strong><button aria-label="Zamknij historię" onclick={()=>dialog.close()}>✕</button></div>
    <small>Wszystkie konta i daty · Operacje ({matches.length})</small>
  </header>
  {#each matches.slice(0,limit) as t (t.id)}
    <button class="entry flex flex-col gap-1 p-4" onclick={()=>{dialog.close();edit(t)}}>
      <span class="flex justify-between gap-2"><span>{t.date.slice(0,10)}</span>
        <strong class="mono" style:color={t.amount<0?'var(--expense)':'var(--income)'}>{formatMoney(t.amount,accounts[t.accountId]?.currency||'PLN')}</strong>
      </span>
      {t.payee || t.memo}
      <small>{t.account} · {t.category||'Bez kategorii'}</small>
    </button>
  {/each}
  {#if matches.length>limit}<button class="entry p-4" onclick={()=>limit+=60}>Pokaż więcej</button>{/if}
</dialog>
<style>
  dialog{width:min(420px,96vw);height:100dvh;max-height:100dvh;inset:0 0 0 auto;margin:0;padding:0;border:none;border-left:1px solid var(--border-subtle);background:var(--bg-surface);color:var(--text-primary);overflow:auto;overflow-wrap:anywhere}
  dialog::backdrop{background:var(--backdrop-bg)}
  header{position:sticky;top:0;background:var(--bg-elevated)}
  header button{padding:5px}
  small{color:var(--text-secondary);font-size:12px}
  .entry{width:100%;font-size:13px;border-bottom:1px solid var(--border-subtle);text-align:left}
  .entry>span{width:100%}
  button:hover{background:var(--bg-hover)}
</style>
