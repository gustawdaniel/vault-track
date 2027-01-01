import {it,expect} from 'vitest';
import {worthSeries,valuation} from './worth';
import type {Account,Transaction} from './types';

const accounts:Record<string,Account>={
  a:{id:'a',name:'A',currency:'PLN',type:'Bank'},
  b:{id:'b',name:'B',currency:'EUR',type:'Bank',hidden:true},
};
function tx(accountId:string,date:string,amount:number,bookingDate?:string):Transaction {
  return {id:date,accountId,account:accountId,date,amount,bookingDate};
}
const rows=[tx('a','2024-01-02',20),tx('a','2024-01-31',-5),tx('a','2024-01-30',10,'2024-02-29'),
  tx('b','2024-02-01',-8),tx('a','2024-03-01',90)];
const series=(ids:string[])=>worthSeries(rows,accounts,ids,'2024-02-29',(n,c)=>c==='EUR'?4*n:n);
it('uses booking day, includes opening balances, skips future and hidden accounts',()=>{
  const {values,delta,count}=series([]);
  expect(values).toHaveLength(31);
  expect(values[0]).toBe(20);
  expect(values[29]).toBe(15);
  expect(values[30]).toBe(25);
  expect(delta).toBe(5);
  expect(count).toBe(3);
});
it('respects explicit account selection at constant exchange rates',()=>{
  expect(series(['b']).delta).toBe(-32);
  expect(series(['a','b']).delta).toBe(-27);
  expect(series(['missing']).values.every(v=>v===0)).toBe(true);
});

const balances=[{...accounts.a!,balance:200},{...accounts.b!,balance:10},
  {id:'coin',name:'Coin',currency:'BTC' as const,type:'Invst' as const,balance:0.5}];
it('withholds the total if a nonzero balance lacks a verified quote',()=>{
  for(const BTC of [0,-1,NaN,Infinity]){
    expect(valuation(balances,[],{PLN:4,BTC},'PLN').total).toBeNull();
  }
  expect(valuation(balances,[],{},'PLN').missing).toEqual(['BTC','PLN']);
  expect(valuation(balances,['a'],{},'PLN').total).toBe(200);
});
it('converts crypto via units per USD and uses only selected accounts',()=>{
  const rates={BTC:1/50000,PLN:4,EUR:0.8};
  expect(valuation(balances,[],rates,'PLN').total).toBe(100200);
  expect(valuation(balances,['b','a'],rates,'PLN').total).toBe(250);
  expect(valuation(balances,['coin'],rates,'USD').total).toBeCloseTo(25000);
});
