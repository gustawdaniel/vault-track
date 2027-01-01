import type { EnrichedTransaction } from './types';
type Row = {date:string;kind:'transaction';tx:EnrichedTransaction}
  | {date:string;kind:'split';members:EnrichedTransaction[]}
  | {date:string;kind:'assert'};
type Header={kind:'period';date:string;count:number;income:number;expense:number};

export function groupedRows<T extends Row>(rows:T[],mode:string,closed:Set<string>,value:(t:EnrichedTransaction)=>number):Array<T|Header>{
  if(!mode)return rows;
  const result:Array<T|Header>=[];
  let header:Header|undefined;
  for(const row of rows){
    const date=row.date.slice(0,mode==='month'?7:10);
    if(header?.date!==date){
      header={kind:'period',date,count:0,income:0,expense:0};
      result.push(header);
    }
    if(!closed.has(date))result.push(row);
    if(row.kind==='assert')continue;
    header.count++;
    for(const t of row.kind==='split'?row.members:[row.tx]){
      if(t.isTransfer)continue;
      if(t.amount>0)header.income+=value(t);
      else header.expense+=value(t);
    }
  }
  return result;
}
