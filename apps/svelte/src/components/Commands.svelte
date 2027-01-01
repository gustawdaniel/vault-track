<script lang="ts">
  import { tick } from 'svelte';
  import { normalizeSearchText } from '../lib/engine';
  type Option = {label:string; hint:string; run:()=>void};
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let position=$state('');
  let query = $state('');
  let title = $state('');
  let index = $state(0);
  let items = $state.raw<Option[]>([]);
  const matches = $derived(items.filter(i => normalizeSearchText(i.label+' '+i.hint).includes(normalizeSearchText(query))));
  export async function show(name:string, options:Option[],anchor?:DOMRect) {
    if(anchor && window.innerWidth>720){
      const x=Math.max(8,Math.min(anchor.left,window.innerWidth-400));
      const above=anchor.bottom>window.innerHeight/2;
      const offset=above?'bottom:'+(window.innerHeight-anchor.top+4):'top:'+(anchor.bottom+4);
      position='margin:0;inset:auto;left:'+x+'px;'+offset+'px';
    }else position='';
    title=name; items=options; query=''; index=0;
    await tick();
    dialog.showModal();
    input.focus();
    dialog.querySelector('section')!.scrollTop=0;
  }
  function choose(i:Option) { dialog.close(); i.run(); }
</script>
<dialog bind:this={dialog} closedby="any" style={position} class={{anchored:!!position}} aria-label={title}>
  <header class="flex items-center justify-between px-4 py-2">{title}<button onclick={()=>dialog.close()}>Esc</button></header>
  <input bind:this={input} aria-label="Wyszukaj polecenie" placeholder="Wpisz fragment nazwy…" bind:value={query}
    oninput={()=>index=0} onkeydown={async e=>{
      if(e.key==='Enter' && matches[index] && !e.isComposing){ e.preventDefault();choose(matches[index]); }
      if(['ArrowDown','ArrowUp'].includes(e.key) && matches.length){
        e.preventDefault();
        index=(index+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length;
        await tick();
        dialog.querySelector('.current')?.scrollIntoView({block:'nearest'});
      }
    }}/>
  <section>
    {#each matches as item,i}
      <button class={['flex items-center justify-between gap-3 px-4 py-2',{current:index===i}]} onclick={()=>choose(item)}>
        {item.label}<small>{item.hint}</small>
      </button>
    {:else}<p class="p-4">Brak wyników</p>{/each}
  </section>
</dialog>
<style>
  dialog{width:min(510px,92vw);margin:12vh auto;padding:0;color:var(--text-primary);background:var(--bg-surface);border:1px solid var(--border-strong);border-radius:9px;box-shadow:0 20px 70px #0004}
  dialog::backdrop{background:#07141e66}
  .anchored{width:390px;max-height:48vh}
  .anchored section{max-height:calc(48vh - 100px)}
  .anchored::backdrop{background:transparent}
  section{max-height:52vh;overflow:auto}
  header,small{font:12px var(--font-mono);color:var(--text-secondary)}
  input,button{background:transparent;color:inherit;border:0;font:inherit}
  input,section button{width:100%;text-align:left}
  input{padding:14px 16px;border-block:1px solid var(--border-subtle);outline-color:var(--accent-primary)}
  button:hover,.current{background:var(--bg-active);color:var(--accent-primary)}
</style>
