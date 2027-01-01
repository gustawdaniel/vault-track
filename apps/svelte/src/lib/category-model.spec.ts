import {it,expect} from 'vitest';
import {personalModel} from './category-model';
import type {Transaction} from './types';
const t:Transaction={id:'1',account:'Test',accountId:'a',payee:'Test Cafe',memo:'Coffee and cakes',date:'2026-01-02',category:'Food:Cafe/Trip',amount:-42};
const b={...t,id:'2'};
const category='Food:Cafe';
it('learns local descriptions and preserves direction',()=>{
  const model=personalModel([t,b],[category]);
  expect(model.predict({...t,payee:'Test Cafe Downtown'})?.category).toBe(category);
  expect(model.predict({...t,amount:42})).toBeNull();
  expect(model.predict({...t,payee:'',memo:''})).toBeNull();
});
it('does not learn split, transfer or deleted categories or guess with only one match',()=>{
  const model=personalModel([t,{...b,splitId:'a'},{...b,transferHash:'x'},{...b,category:'Old'}],[category]);
  expect(model.count).toBe(1);
  expect(model.predict(t)).toBeNull();
});
it('abstains when evidence conflicts or a manual correction exists',()=>{
  expect(personalModel([t,{...b,category:'Other'}],[category,'Other']).predict(t)).toBeNull();
  expect(personalModel([t,{...b,categoryCorrections:[{at:1,from:'Old',to:category,direction:'out',payee:'Test Cafe'}]}],[category]).predict(t)).toBeNull();
});
