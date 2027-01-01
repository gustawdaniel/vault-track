import {openDB} from 'idb';
import {ALL_CURRENCIES} from './types';

export type Quote={rate:number;date:string;fetched:number};
export type Quotes=Record<string,Quote>;
export const refreshMs=15*60*1000;
const day=86400000;
function validDate(date:string,now:number){
  const time=Date.parse(date);
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===date&&time<=now;
}
export function mergeQuotes(previous:Quotes,batch:Quotes,now=Date.now()){
  const result:Quotes={};
  for(const currency of ALL_CURRENCIES){
    if(currency==='USD')continue;
    for(const q of [previous[currency],batch[currency]]){
      if(!q||!Number.isFinite(q.rate)||q.rate<=0||!validDate(q.date,now)||
         !Number.isFinite(q.fetched)||q.fetched<=0||q.fetched>now+60000)continue;
      const old=result[currency];
      if(!old||q.date>old.date||(q.date===old.date&&q.fetched>=old.fetched))result[currency]=q;
    }
  }
  return result;
}
export function parseQuotes(data:{base:string;date:string;rates:Record<string,number>},now=Date.now()){
  if(data?.base!=='USD'||!data.rates)throw Error('Nieprawidłowa baza kursów');
  const batch=mergeQuotes({},Object.fromEntries(Object.entries(data.rates)
    .map(([c,rate])=>[c,{rate,date:data.date,fetched:now}])),now);
  if(!Object.keys(batch).length)throw Error('Brak poprawnych kursów');
  return batch;
}
export function rateStatus(quotes:Quotes,currencies:string[],now:number){
  const needed=[...new Set(currencies)].filter(c=>c!=='USD');
  const used=needed.map(c=>quotes[c]).filter(Boolean);
  const oldest=used.map(q=>q.date).sort()[0]||'';
  const fetched=used.length?Math.min(...used.map(q=>q.fetched)):0;
  return {oldest,fetched,stale:!!oldest&&(now-Date.parse(oldest)>=2*day||now-fetched>=2*day),
    missing:needed.filter(c=>!quotes[c])};
}

// Separate database: the public quotes never enter the synchronized event log.
async function database(){
  return openDB('vt-fx',1,{upgrade(db){db.createObjectStore('quotes')}});
}
export async function readQuotes(){
  const db=await database();
  try{return mergeQuotes({},await db.get('quotes','USD')??{})}
  finally{db.close()}
}
export async function saveQuotes(quotes:Quotes){
  const db=await database();
  try{
    const tx=db.transaction('quotes','readwrite');
    const merged=mergeQuotes(await tx.store.get('USD')??{},quotes);
    await tx.store.put(merged,'USD');
    await tx.done;
    return merged;
  }finally{db.close()}
}
