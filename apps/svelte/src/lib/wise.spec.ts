import {expect,it} from 'vitest';
import {wiseMonth,type WisePoint} from './wise';
import type {Transaction,Assert} from './types';
const point:WisePoint={day:'2026-12-31',state:'INVESTED',observed:Date.parse('2026-12-31T22:59:00Z'),worth:73.57};
const a:Assert={id:'a',accountId:'eur',value:7.76,date:'2026-11-30'};
const movement=(amount:number,date:string):Transaction=>({accountId:'eur',account:'EUR',amount,date,id:date});
const rows=[movement(100,'2026-12-02'),movement(-34.34,'2026-12-06'),movement(-11,'2027-01-01')];
const check=(p:WisePoint,tx:Transaction[])=>wiseMonth([p],'eur',tx,[a],'2027-01-01');
it('uses month-end values, excludes January and accounts for already posted returns',()=>{
  expect(check(point,rows)?.delta).toBe(.15);
  expect(check(point,[...rows,movement(.15,'2026-12-31')])?.delta).toBe(0);
});
it('does not propose income for partial observations, pending transactions or cash balances',()=>{
  expect(check({...point,observed:point.observed-120000},rows)).toBeNull();
  expect(check({...point,state:'NOT_INVESTED'},rows)).toBeNull();
  expect(check(point,[{...rows[0],bookingDate:null}])).toBeNull();
  expect(wiseMonth([point],'eur',rows,[],'2027-01-01')).toBeNull();
});
