<script lang="ts">
  import {uid} from 'uid';
  import {planCategoryEdit,type CategoryEdit} from '../lib/category-edit';
  import {isTransferCategory} from '../lib/engine';
  import type {AppState,PersistedCategory} from '../lib/types';
  let {data,categories,save,busy}:{data:AppState;categories:PersistedCategory[];save:(edit:CategoryEdit)=>Promise<boolean>;busy:boolean}=$props();
  let mode=$state<CategoryEdit['mode']>('add');
  let id=$state('');
  let name=$state('');
  let color=$state('#398877');
  let newId=$state(uid(11));
  const choices=$derived(categories.filter(c=>!isTransferCategory(c.category)));
  const edit=$derived({mode,id:mode==='add'?newId:id,name,color});
  const preview=$derived.by(()=>{
    try{
      const events=planCategoryEdit(data,edit);
      const count=events.filter(e=>e.type==='TRANSACTION_UPDATED').length;
      return {valid:!!events.length,text:'Kategorie: '+(events.length-count)+' · transakcje: '+count+' · wszystkie konta i daty'};
    }catch(e){return {valid:false,text:(e as Error).message}}
  });
  function reset(){
    name=mode==='move'?data.categories[id]?.category||'':'';
    color=data.categories[id]?.color||'#398877';
  }
  let panel:HTMLDetailsElement;
</script>
<details bind:this={panel}>
  <summary>Zarządzaj kategoriami</summary>
  <div class="flex flex-wrap gap-2 items-center p-3">
    <select aria-label="Operacja na kategoriach" value={mode} onchange={e=>{mode=e.currentTarget.value as CategoryEdit['mode'];reset()}}>
      <option value="add">Dodaj</option><option value="move">Zmień nazwę, rodzica lub kolor</option>
      <option value="merge">Scal z inną</option><option value="delete">Usuń nieużywaną</option>
    </select>
    {#if mode!=='add'}
      <select aria-label="Edytowana kategoria" value={id} onchange={e=>{id=e.currentTarget.value;reset()}}>
        <option value="">Wybierz kategorię</option>
        {#each choices as c}<option value={c.id}>{c.category}</option>{/each}
      </select>
    {/if}
    {#if mode==='merge'}
      <select aria-label="Kategoria docelowa" bind:value={name}>
        <option value="">Scal do…</option>
        {#each choices.filter(c=>c.id!==id) as c}<option value={c.category}>{c.category}</option>{/each}
      </select>
    {:else if mode!=='delete'}
      <input aria-label="Pełna nazwa kategorii" placeholder="Rodzic:Podkategoria" bind:value={name}/>
      <input aria-label="Kolor kategorii" type="color" bind:value={color}/>
    {/if}
    <button disabled={busy||!preview.valid} onclick={async()=>{
      if(mode!=='add'&&!confirm('Zastosować zmianę w całej bazie? '+preview.text))return;
      if(await save(edit)){newId=uid(11);id='';mode='add';reset();panel.open=false;}
    }}>Zastosuj</button>
    <span>{preview.text}</span>
  </div>
</details>
<style>
  details{margin:12px 16px 0;border:1px solid var(--border-subtle);border-radius:7px;background:var(--bg-surface);font-size:13px}
  summary{cursor:pointer;padding:12px;font-weight:600}
  select,input,button{background:var(--bg-elevated);color:inherit;border:1px solid var(--border-strong);padding:5px;border-radius:5px;max-width:100%}
  button:enabled{color:var(--accent-primary-fg);background:var(--accent-primary);cursor:pointer}
  button:disabled{opacity:.5}
  span{font-size:12px;color:var(--text-secondary)}
</style>
