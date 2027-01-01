import type { EnrichedTransaction, PersistedCategory } from './types';

const day=86400000;
export function categoryTree(rows:EnrichedTransaction[], categories:PersistedCategory[], from:string,to:string, value:(t:EnrichedTransaction)=>number){
  const start=Date.parse(from),end=Date.parse(to)+day;
  const span=end-start;
  if(!(span>0)) return null;
  const previous=new Date(start-span).toISOString().slice(0,10);
  const nodes=new Map<string,{name:string;children:Set<string>;sum:number;prior:number;count:number;bins:number[];color:string}>();
  const roots=new Set<string>();
  function branch(path:string,color:string,amount=0,time=0){
    let siblings=roots;
    let name='';
    for(const part of path.split(':')){
      name=name?name+':'+part:part;
      siblings.add(name);
      let node=nodes.get(name);
      if(!node){
        node={name,children:new Set(),sum:0,prior:0,count:0,bins:Array(12).fill(0),color};
        nodes.set(name,node);
      }
      if(name===path && color)node.color=color;
      if(amount && time>=start){
        node.sum+=amount;
        node.count++;
        node.bins[Math.floor(12*(time-start)/span)]+=amount;
      }else node.prior+=amount;
      siblings=node.children;
    }
  }
  for(const cat of categories) branch(cat.category,cat.color);
  for(const t of rows){
    if(t.isTransfer || t.amount>=0 || !t.categoryName)continue;
    const time=Date.parse(t.date.slice(0,10));
    if(time>=start-span && time<end)branch(t.categoryName,t.categoryColor,-value(t),time);
  }
  function sorted(keys:Set<string>){
    return [...keys].map(k=>nodes.get(k)!).sort((a,b)=>b.sum-a.sum || a.name.localeCompare(b.name,'pl'));
  }
  return {roots:sorted(roots),sorted,previous,until:new Date(start-day).toISOString().slice(0,10)};
}
