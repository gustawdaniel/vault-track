import {merchantKey,mccOf,isMeaningfulCategory} from './categorize';
import {normalizeSearchText} from './engine';
import type {Transaction} from './types';

type Sample=Pick<Transaction,'payee'|'memo'|'accountId'|'amount'>;
export function label(t:Transaction,allowed:Set<string>){
  const c=t.category?.split('/')[0]?.trim();
  return !t.splitId&&!t.transferHash&&t.amount&&isMeaningfulCategory(c)&&allowed.has(c)?c:null;
}
export function features(t:Sample){
  const name=merchantKey(t.payee,t.memo);
  const fields=new Map<string,number>();
  const sign=t.amount<0?'-':'+';
  function add(k:string,value:number){fields.set(sign+k,value)}
  if(name)add('merchant:'+name,2);
  const mcc=mccOf(t);
  if(mcc)add('mcc:'+mcc,2);
  for(const word of normalizeSearchText(name+' '+(t.memo||'')).match(/\p{L}{3,}/gu)?.slice(0,40)||[]){
    add('word:'+word,1.5);
    for(let i=0;i+3<=word.length;i++)add('tri:'+word.slice(i,i+3),0.45);
  }
  if(fields.size){
    add('account:'+t.accountId,0.65);
    add('amount:'+Math.floor(Math.log2(Math.abs(t.amount)||1)),0.5);
  }
  return fields;
}
type Vector=[number,number][];
export function trainSimilarity(rows:Transaction[],allowed:Set<string>){
  const dictionary=new Map<string,number>();
  const counts:number[]=[];
  const samples:{category:string;vector:Vector}[]=[];
  function vector(t:Sample,training:boolean){
    const v:Vector=[];
    for(const [k,weight] of features(t)){
      let i=dictionary.get(k);
      if(i===undefined && training){i=dictionary.size;dictionary.set(k,i);counts.push(0)}
      if(i===undefined)continue;
      if(training)counts[i]++;
      v.push([i,weight]);
    }
    return v;
  }
  for(const t of rows){
    const category=label(t,allowed);
    if(category)samples.push({category,vector:vector(t,true)});
  }
  function normalize(v:Vector){
    let norm=0;
    for(const pair of v){
      pair[1]*=1+Math.log((1+samples.length)/(1+counts[pair[0]]));
      norm+=pair[1]**2;
    }
    if(norm)for(const p of v)p[1]/=Math.sqrt(norm);
    return v;
  }
  const index:Vector[]=counts.map(()=>[]);
  samples.forEach(({vector},i)=>{
    for(const [term,x] of normalize(vector))index[term].push([i,x]);
  });
  const encode=(t:Sample)=>normalize(vector(t,false));
  function nearest(t:Sample){
    const scores=new Float64Array(samples.length);
    for(const [term,x] of encode(t))for(const [i,y] of index[term])scores[i]+=x*y;
    const top:number[]=[];
    for(let i=0;i<scores.length;i++){
      if(scores[i]<=0||top.length===7&&scores[i]<=scores[top[6]])continue;
      let j=0;
      while(j<top.length&&scores[top[j]]>=scores[i])j++;
      top.splice(j,0,i);
      if(top.length>7)top.pop();
    }
    if(!top.length)return null;
    const votes=new Map<string,number>();
    let total=0;
    for(const i of top){
      const c=samples[i].category;
      const weight=scores[i]**4;
      votes.set(c,(votes.get(c)||0)+weight);
      total+=weight;
    }
    const [category,weight]=[...votes].sort((a,b)=>b[1]-a[1])[0];
    return {category,similarity:scores[top[0]],share:weight/total,support:top.filter(i=>samples[i].category===category).length};
  }
  return {samples,encode,nearest,size:dictionary.size};
}

export type ModelHint={category:string;support:number};
export function confidentHint(k:ReturnType<ReturnType<typeof trainSimilarity>['nearest']>):ModelHint|null{
  return k && k.similarity>=0.7 && k.share>=0.85 && k.support>=2
    ? {category:k.category,support:k.support}:null;
}

export function personalModel(rows:Transaction[],categories:string[]){
  const allowed=new Set(categories);
  const model=trainSimilarity(rows,allowed);
  const manual=new Set<string>();
  const key=(t:Sample)=>Math.sign(t.amount)+'|'+merchantKey(t.payee,t.memo);
  for(const t of rows){
    if(t.categoryCorrections?.length)manual.add(key(t));
  }
  function predict(t:Sample){
    if(!t.amount||manual.has(key(t))||!merchantKey(t.payee,t.memo))return null;
    return confidentHint(model.nearest(t));
  }
  return {predict,count:model.samples.length};
}
