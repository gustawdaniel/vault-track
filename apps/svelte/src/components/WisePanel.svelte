<script lang="ts">
  import {formatMoney,type ComputedAccountWithMeta} from '../lib/engine';
  import {wiseMonth,type WisePoint} from '../lib/wise';
  import type {Transaction,Assert} from '../lib/types';
  type Entry={accountId:string;currency:string;fixed:boolean;stale:boolean;hooks?:{event:string;received:number}[];history:WisePoint[]};
  type Option={profile:string;type:string;balanceId:string;currency:string};
  let {url,group,accounts,transactions,asserts,draft}:{
    url:string;group:string;accounts:Record<string,ComputedAccountWithMeta>;transactions:Transaction[];asserts:Assert[];
    draft:(id:string,date:string,amount:number)=>void
  }=$props();
  let entries=$state.raw<Entry[]>([]);
  let options=$state.raw<Option[]>([]);
  let choice=$state('');
  let account=$state('');
  let token=$state('');
  let error=$state('');
  let busy=$state(false);
  let canConnect=$state(false);
  let editor=$state(false);
  const selected=$derived(options.find(o=>o.balanceId===choice));
  async function call(path:string,body?:object){
    const res=await fetch(url+'/connectors/wise/'+path,{
      method:body?'POST':'GET',headers:{'X-Sync-Group-ID':group,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)
    });
    if(!res.ok)throw Error(res.status===409?'Ten rachunek jest już podłączony.':'Nie udało się połączyć z Wise.');
    return res.json();
  }
  function reset(){
    token='';choice='';account='';options=[];editor=false;
  }
  async function run(action='balances',id=''){
    if(busy)return;
    busy=true;error='';
    try{
      if(action==='discover'){
        options=(await call(action,{token})).options;
        if(!options.length)error='Brak dostępnych rachunków.';
        return;
      }
      if(action==='connect'&&selected){
        await call(action,{...selected,accountId:account,token});
        reset();
      }
      if(action==='disconnect')await call(action,{accountId:id});
      const data=await call('balances');
      entries=data.accounts;canConnect=data.canConnect;
    }catch(e){error=e instanceof Error?e.message:'Błąd połączenia'}
    finally{busy=false}
  }
  import {onMount} from 'svelte';
  onMount(()=>{void run()});
</script>
<section>
  <header class="flex flex-wrap gap-2 items-center">
    <strong>Wise</strong><small>Bezpośredni odczyt sald</small>
    <button class="ml-auto" disabled={busy} onclick={()=>run()}>{busy?'Pobieram…':'Odśwież'}</button>
    {#if canConnect}<button disabled={busy} onclick={()=>editor?reset():editor=true}>{editor?'Anuluj':'+ Połącz rachunek'}</button>{/if}
  </header>
  {#if editor}
    <div class="flex flex-wrap gap-2 items-center py-3">
      <input type="password" autocomplete="off" placeholder="Token Wise tylko do odczytu" aria-label="Token Wise" bind:value={token} oninput={()=>{options=[];choice='';account=''}}/>
      <button disabled={busy||!token} onclick={()=>run('discover')}>Pobierz profile</button>
      {#if options.length}
        <select aria-label="Rachunek Wise" bind:value={choice} onchange={()=>account=''}>
          <option value="">Wybierz Wise</option>
          {#each options as o}<option value={o.balanceId}>{o.type} · {o.profile} · {o.currency} · …{o.balanceId.slice(-4)}</option>{/each}
        </select>
        <select aria-label="Rachunek VaultTrack" bind:value={account}>
          <option value="">Wybierz VaultTrack</option>
          {#each Object.values(accounts).filter(a=>a.currency===selected?.currency&&!entries.some(e=>e.accountId===a.id)) as a}
            <option value={a.id}>{a.name}</option>
          {/each}
        </select>
        <button disabled={!selected||!account||busy} onclick={()=>run('connect')}>Połącz</button>
      {/if}
    </div>
    <small>Token będzie przechowywany na serwerze w postaci zaszyfrowanej. Każdy profil i rachunek przypisz osobno.</small>
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#each entries as entry (entry.accountId)}
    {@const a=accounts[entry.accountId]}
    {@const point=entry.history[0]}
    {@const month=wiseMonth(entry.history,entry.accountId,transactions,asserts,new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw'}).format(new Date()))}
    <div class="row flex flex-wrap gap-3 items-center">
      {#if a && a.currency===entry.currency && point}
        {@const diff=Math.round((point.worth-a.balance)*100)/100}
        <div><strong>{a.name}</strong><small>{point.state==='INVESTED'?'Inwestowane · ':''}{entry.stale?'Ostatni zapis · ':''}{new Date(point.observed).toLocaleString('pl-PL')}</small></div>
        <div class="ml-auto"><small>Wise</small><span class="mono">{formatMoney(point.worth,a.currency)}</span></div>
        <div><small>Księga</small><span class="mono">{formatMoney(a.balance,a.currency)}</span></div>
        <div><small>Różnica</small><span class="mono" style:color={diff?'var(--warning)':'var(--income)'}>{formatMoney(diff,a.currency,true)}</span></div>
        <small class="w-full">
          {#each entry.hooks??[] as hook}
            <span>{hook.event==='transfers#state-change'?'Płatność':hook.event==='balances#credit'?'Wpłata':'Saldo'} · webhook {new Date(hook.received).toLocaleString('pl-PL')} </span>
          {:else}Brak zarejestrowanych powiadomień Wise.{/each}
        </small>
        {#if month?.delta && !entry.stale}
          <div class="w-full">Niewyjaśniona różnica za {month.end.slice(0,7)} · {formatMoney(month.delta,a.currency,true)}. Najpierw sprawdź kompletność operacji.
            <button onclick={()=>draft(a.id,month.end,month.delta)}>Przygotuj wpis do sprawdzenia</button>
          </div>
        {/if}
      {:else}<span>{entry.currency} · {point?'Sprawdź przypisanie rachunku':'Brak odczytu Wise'}</span>{/if}
      {#if !entry.fixed}<button disabled={busy} onclick={()=>{if(confirm('Odłączyć konto i usunąć jego odczyty Wise?'))void run('disconnect',entry.accountId)}}>Odłącz</button>{/if}
    </div>
  {:else}
    {#if !busy&&!error}<small>Brak połączonych rachunków Wise.</small>{/if}
  {/each}
</section>
<style>
  section{margin:12px 0;padding:14px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-surface);font-size:13px}
  header{margin-bottom:8px}
  small{display:block;color:var(--text-secondary)}
  .row{padding-block:10px;border-top:1px solid var(--border-subtle)}
  button,input,select{color:inherit;background:var(--bg-elevated);border:1px solid var(--border-subtle);padding:6px 9px;border-radius:5px;font:inherit;max-width:100%}
  button:hover{color:var(--accent-primary)}
  p{color:var(--expense)}
</style>
