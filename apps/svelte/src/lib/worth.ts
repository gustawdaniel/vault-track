import {roundCurrency} from './engine';
import {ledgerDay} from './dates';
import type {Account,Transaction,Currency} from './types';

// Reconstruct closing balances at a single set of FX rates.
export function worthSeries(rows:Transaction[],accounts:Record<string,Account>,scope:string[],end:string,convert:(n:number,c:string)=>number){
  const selected=new Set(scope);
  const day=86400000;
  const start=Date.parse(end)-30*day;
  const values=Array<number>(31).fill(0);
  let count=0;
  for(const t of rows){
    const a=accounts[t.accountId];
    if(!a || (selected.size?!selected.has(a.id):a.hidden)) continue;
    const index=Math.max(0,(Date.parse(ledgerDay(t))-start)/day);
    if(!Number.isInteger(index)||index>30)continue;
    values[index]+=convert(t.amount,a.currency);
    count++;
  }
  for(let i=1;i<values.length;i++)values[i]+=values[i-1];
  return {values,count,delta:values[30]-values[0]};
}

export function worthRate(rates:Record<string,number>,from:string,to:string){
  if(from===to)return 1;
  const source=from==='USD'?1:rates[from];
  const target=to==='USD'?1:rates[to];
  if(!Number.isFinite(source)||source<=0||!Number.isFinite(target)||target<=0)return null;
  return target/source;
}

export function valuation(accounts:(Account & {balance:number})[],scope:string[],rates:Record<string,number>,to:Currency){
  const selected=new Set(scope);
  const missing=new Set<string>();
  let total=0;
  const entries=accounts.filter(a=>a.balance!==0 && (selected.size?selected.has(a.id):!a.hidden)).map(a=>{
    const rate=worthRate(rates,a.currency,to);
    if(rate===null){
      for(const c of [a.currency,to])if(worthRate(rates,c,'USD')===null)missing.add(c);
    }else total+=a.balance*rate;
    return {account:a,rate,value:rate===null?null:a.balance*rate};
  }).sort((a,b)=>Math.abs(b.value??0)-Math.abs(a.value??0));
  return {entries,missing:[...missing],total:missing.size?null:roundCurrency(total,to)};
}
