<script lang="ts">
  import type { Currency,EnrichedTransaction,PersistedCategory } from '../lib/types';
  import {categoryTree} from '../lib/category-tree';
  let {rows,categories,currency,convert,money,drill}:{
    rows:EnrichedTransaction[];categories:PersistedCategory[];currency:Currency;
    convert:(n:number,a:string,b:string)=>number;money:(n:number,c:Currency)=>string;
    drill:(c:string,from:string,to:string)=>void;
  }=$props();
  const today=new Date();
  const iso=(offset:number)=>new Date(Date.UTC(today.getFullYear(),today.getMonth(),today.getDate()-offset)).toISOString().slice(0,10);
  let from=$state(iso(364)),to=$state(iso(0));
  let expanded=$state<string[]>([]);
  let all=$state(false);
  const tree=$derived(categoryTree(rows,categories,from,to,t=>convert(t.amount,t.currency,currency)));
</script>
<details open>
  <summary>Wydatki według kategorii</summary>
  <div class="flex flex-wrap gap-2 items-center px-3 py-2">
    {#each [30,90,365] as n}
      <button class:active={from===iso(n-1)&&to===iso(0)} onclick={()=>{from=iso(n-1);to=iso(0)}}>{n} dni</button>
    {/each}
    <input type="date" aria-label="Od" bind:value={from}/> – <input type="date" aria-label="Do" bind:value={to}/>
    <label><input type="checkbox" bind:checked={all}/> Pokaż też nieużywane</label>
  </div>
  {#if tree}
    <div class="px-3 pb-2 muted">Wybrane konta · bez transferów i wpisów bez nazwy kategorii · porównanie z {tree.previous} – {tree.until}</div>
    <div class="scroll">
      <div class="line muted"><span>Kategoria</span><span>Operacje</span><span>Przebieg</span><span>Wydatki</span><span>Poprzednio</span><span>Zmiana</span></div>
      {#snippet branch(nodes:NonNullable<typeof tree>['roots'],level:number)}
        {#each nodes.filter(n=>all||n.count||n.prior) as node (node.name)}
          {@const open=expanded.includes(node.name)}
          {@const peak=Math.max(...node.bins,1)}
          {@const children=tree!.sorted(node.children).filter(n=>all||n.count||n.prior)}
          <div class="line" class:child={level>0}>
            <button class="name" style:padding-left={level*18+4+'px'} onclick={()=>children.length?expanded=open?expanded.filter(x=>x!==node.name):[...expanded,node.name]:drill(node.name,from,to)}>
              {children.length?(open?'▾':'▸'):'·'} <i style:background={node.color}></i>{node.name.split(':').at(-1)}
            </button>
            <span>{node.count}</span>
            <svg viewBox="0 0 72 22" aria-label="Wydatki w 12 częściach okresu">
              {#each node.bins as bin,i}<rect x={6*i} y={22-21*bin/peak} width="4" height={21*bin/peak} fill={node.color||'currentColor'}><title>{money(bin,currency)}</title></rect>{/each}
            </svg>
            <button title="Otwórz w księdze" onclick={()=>drill(node.name,from,to)}>{money(node.sum,currency)}</button>
            <button class="muted" onclick={()=>drill(node.name,tree!.previous,tree!.until)}>{money(node.prior,currency)}</button>
            <span style:color={node.sum>node.prior?'var(--expense)':node.sum<node.prior?'var(--income)':''}>{node.prior?((node.sum/node.prior-1)*100).toFixed(1)+'%':node.sum?'nowa':'—'}</span>
          </div>
          {#if open}{@render branch(children,level+1)}{/if}
        {:else}<p class="p-3">Brak wydatków w tych okresach.</p>{/each}
      {/snippet}
      {@render branch(tree.roots,0)}
    </div>
  {:else}<p class="p-3">Wybierz prawidłowy zakres dat.</p>{/if}
</details>
<style>
  details{margin:16px 16px 0;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:7px;font-size:12px}
  summary{cursor:pointer;padding:12px;font-weight:650;font-size:14px}
  button,input{color:inherit;background:transparent;font:inherit;border:1px solid var(--border-subtle);padding:4px 7px;border-radius:5px}
  button{cursor:pointer;text-align:inherit}
  button:hover,.active{color:var(--accent-primary);background:var(--accent-primary-bg)}
  .scroll{overflow:auto;max-height:42vh}
  .line{display:grid;grid-template-columns:minmax(180px,1fr) 70px 72px 145px 145px 75px;align-items:center;text-align:right;font:12px var(--font-mono);gap:10px;padding:4px 12px;min-width:765px;border-top:1px solid var(--border-subtle)}
  .line:hover,.child{background:var(--bg-hover)}
  .line button{border:0}
  .muted{color:var(--text-secondary)}
  .line.muted{position:sticky;top:0;background:var(--bg-elevated);padding-block:8px}
  .line>*:first-child{text-align:left;font-family:inherit}
  .name{font-weight:600;overflow-wrap:anywhere}
  i{display:inline-block;width:7px;height:7px;border-radius:2px;margin:0 7px}
</style>
