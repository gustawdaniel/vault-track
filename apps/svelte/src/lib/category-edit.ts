import { isTransferCategory } from './engine';
import type { AppEvent, AppState } from './types';

export type CategoryEdit = {mode:'add'|'move'|'merge'|'delete'; id:string; name:string; color:string};
export function planCategoryEdit(state:AppState, edit:CategoryEdit) {
  const events:Pick<AppEvent,'type'|'payload'>[]=[];
  const {mode,id,color}=edit;
  const name=edit.name.split(':').map(p=>p.trim()).join(':');
  const list=Object.values(state.categories);
  const target=list.find(c=>c.category===name);
  if(mode!=='delete' && (name.includes('/') || !name.split(':').every(Boolean) || isTransferCategory(name)))
    throw Error('Podaj nazwę bez ukośnika i bez pustych poziomów. Transfery są zastrzeżone.');
  if(mode==='add'){
    if(target||state.categories[id])throw Error('Kategoria już istnieje.');
    events.push({type:'CATEGORY_CREATED',payload:{id,category:name,color,order:1+Math.max(0,...list.map(c=>c.order||0))}});
    return events;
  }
  const source=state.categories[id];
  if(!source || isTransferCategory(source.category))throw Error('Wybierz kategorię do edycji.');
  const old=source.category;
  const nested=(path:string)=>path.startsWith(old+':');
  const belongs=(path:string)=>path===old||nested(path);
  const rename=(path:string)=>belongs(path)?name+path.slice(old.length):path;
  const txs=Object.values(state.transactions);
  if(mode!=='move' && (list.some(c=>nested(c.category)) || txs.some(t=>nested((t.category||'').split('/')[0]))))
    throw Error('Najpierw przenieś podkategorie.');
  if(mode==='delete'){
    if(txs.some(t=>t.category?.split('/')[0]===old))throw Error('Używaną kategorię możesz scalić z inną.');
    return [{type:'CATEGORY_DELETED' as const,payload:{id}}];
  }
  if(mode==='merge'){
    if(!target||target.id===id)throw Error('Wybierz inną kategorię docelową.');
    events.push({type:'CATEGORY_UPDATED',payload:{...target,
      keywords:[...new Set([...(target.keywords||[]),...(source.keywords||[])])],
      description:[...new Set([target.description,source.description].filter(Boolean))].join(' · ')
    }},{type:'CATEGORY_DELETED',payload:{id}});
  }else{
    if(nested(name))throw Error('Nie można przenieść kategorii do jej podkategorii.');
    for(const c of list.filter(c=>belongs(c.category))){
      const category=rename(c.category);
      if(list.some(x=>x.id!==c.id && x.category===category))throw Error('Nazwa jest zajęta. Użyj scalania.');
      const nextColor=c.id===id?color:c.color;
      if(category!==c.category || nextColor!==c.color)
        events.push({type:'CATEGORY_UPDATED',payload:{...c,category,color:nextColor}});
    }
  }
  if(old!==name)for(const tx of txs){
    const path=tx.category?.split('/')[0];
    if(!path || !belongs(path))continue;
    const payload={...tx,category:rename(path)+tx.category!.slice(path.length)};
    if(tx.categoryCorrections)payload.categoryCorrections=tx.categoryCorrections.map(c=>({...c,from:rename(c.from),to:rename(c.to)}));
    events.push({type:'TRANSACTION_UPDATED',payload});
  }
  return events;
}
