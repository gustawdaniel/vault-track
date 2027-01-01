import {expect,it} from 'vitest';
import {ledgerQuery} from './engine';
import {categoryTree} from './category-tree';
import {planCategoryEdit} from './category-edit';
import {groupedRows} from './ledger-groups';
import {categoryUpdates} from './ledger-selection';
import type {AppState,EnrichedTransaction} from './types';

const row={category:'Food:Eating Out',currency:'EUR' as const,account:'Żółty Bank',amount:-104.23,date:'2026-03-31',transfer:false};
const tx:EnrichedTransaction={...row,id:'1',accountId:'a',category:'Food:Eating Out/Trip/Paris',categoryName:row.category,
  runningBalance:0,categoryColor:'#111111',projectName:'Trip/Paris',isTransfer:false};

it('combines normalized quoted fields, inclusive dates, absolute amounts and literal text',()=>{
  const q=ledgerQuery('account:"zolty bank" category:"Food:Eating Out" currency:EUR amount:>=104,23 after:2026-03-01 GitHub before:2026-03-31');
  expect(q.literal).toBe('github');
  expect(q.matches(row)).toBe(true);
  for(const patch of [{date:'2026-04-01'},{amount:-104},{currency:'USD'},{account:'Other'},{category:'Taxi'}])
    expect(q.matches({...row,...patch})).toBe(false);
  expect(ledgerQuery('amount:abc').literal).toBe('amount:abc');
});
it('distinguishes transfers and uncategorized rows',()=>{
  expect(ledgerQuery('is:uncategorized').matches({...row,category:''})).toBe(true);
  expect(ledgerQuery('is:transfer amount:>100').matches({...row,transfer:true})).toBe(true);
  expect(ledgerQuery('is:uncategorized').matches({...row,transfer:true,category:''})).toBe(false);
});
it('compares periods across February, including descendants once and excluding income and transfers',()=>{
  const tree=categoryTree([tx,{...tx,date:'2026-02-28'},{...tx,amount:42},{...tx,isTransfer:true},{...tx,date:'2026-01-28'}],
    [],'2026-03-01','2026-03-31',t=>t.amount*2)!;
  expect(tree.previous).toBe('2026-01-29');
  expect(tree.roots[0]).toMatchObject({name:'Food',sum:208.46,prior:208.46,count:1});
  expect(tree.roots[0]!.bins[11]).toBe(208.46);
  expect(categoryTree([],[],'','',t=>t.amount)).toBeNull();
});
it('totals all split legs in collapsed groups and ignores transfers',()=>{
  const rows=groupedRows([{kind:'split',members:[tx,{...tx,amount:15}],date:tx.date},
    {kind:'transaction',tx:{...tx,isTransfer:true},date:tx.date}],'month',new Set(['2026-03']),t=>t.amount);
  expect(rows).toEqual([{kind:'period',date:'2026-03',income:15,expense:-104.23,count:2}]);
});
it('allows changing income individually without widening bulk selection',()=>{
  const income={...tx,amount:20};
  expect(categoryUpdates([income],'Salary')).toEqual([]);
  expect(categoryUpdates([income],'Salary',true)[0]?.payload.category).toBe('Salary/Trip/Paris');
  expect(categoryUpdates([{...income,transferHash:'x'}],'Salary',true)).toEqual([]);
});
const cat=(id:string,category:string)=>({id,category,order:1,color:'#111111',keywords:[id]});
const state:AppState={categories:{a:cat('a','Food'),b:cat('b',row.category),c:cat('c','Cafe')},
  transactions:{'1':tx},accounts:{},projects:{},presets:{},asserts:{}};
const edit={id:'a',name:'Meals',color:'#223344'};
it('moves a branch without losing the project suffix or mutating the source',()=>{
  const changes=planCategoryEdit(state,{...edit,mode:'move'});
  expect(changes.map(e=>e.payload.category)).toEqual(['Meals','Meals:Eating Out','Meals:Eating Out/Trip/Paris']);
  expect(tx.category).toBe('Food:Eating Out/Trip/Paris');
});
it('guards used nodes, cyclic moves, collisions and transfer targets',()=>{
  for(const name of ['Food:Cafe','Cafe','[Bank]','Transfer:X','A/B','A::B'])
    expect(()=>planCategoryEdit(state,{...edit,mode:'move',name})).toThrow();
  for(const id of ['a','b'])expect(()=>planCategoryEdit(state,{...edit,id,mode:'delete'})).toThrow();
});
it('merges leaf keywords into the destination',()=>{
  const changes=planCategoryEdit(state,{...edit,mode:'merge',id:'b',name:'Cafe'});
  expect(changes[0]?.payload.keywords).toEqual(['c','b']);
  expect(changes[2]?.payload.category).toBe('Cafe/Trip/Paris');
});
