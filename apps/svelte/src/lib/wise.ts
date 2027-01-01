import {ledgerDay} from './dates';
import type {Assert,Transaction} from './types';
export type WisePoint={day:string;worth:number;state:string;observed:number};
export function wiseMonth(points:WisePoint[],id:string,rows:Transaction[],asserts:Assert[],today:string){
  const end=new Date(Date.parse(today.slice(0,7)+'-01')-86400000).toISOString().slice(0,10);
  const start=new Date(Date.parse(end.slice(0,7)+'-01')-86400000).toISOString().slice(0,10);
  const close=(date:string)=>points.find(p=>p.day===date&&
    new Intl.DateTimeFormat('pl-PL',{timeZone:'Europe/Warsaw',hour:'2-digit',minute:'2-digit'}).format(p.observed)==='23:59');
  const final=close(end);
  if(!final||final.state!=='INVESTED')return null;
  const opening=close(start)?.worth??asserts.find(a=>a.accountId===id&&a.date===start)?.value;
  if(opening==null)return null;
  let cents=Math.round(final.worth*100)-Math.round(opening*100);
  for(const t of rows){
    if(t.accountId!==id||ledgerDay(t)<=start||ledgerDay(t)>end)continue;
    if(t.bookingDate===null)return null;
    cents-=Math.round(t.amount*100);
  }
  return {end,delta:cents/100};
}
