import { describe, expect, it } from 'vitest';
import { createCategorizer } from './categorize';
import { corrected, reviewExpenses } from './category-review';
import type { Transaction } from './types';

const tx: Transaction = { id:'1', account:'Bank', accountId:'a', amount:-10, date:'2026-03-01', payee:'Bistro', category:'Food/Trip' };
const dining = corrected(tx, {...tx, category:'Restaurants/Trip'}, 123);
const categories = [{category:'Food'}, {category:'Restaurants'}, {category:'Books'}];

describe('manual category decisions', () => {
  it('stores the correction with its transaction, ignoring project changes and transfers', () => {
    expect(dining.categoryCorrections).toEqual([{at:123, payee:'Bistro', direction:'out', from:'Food',to:'Restaurants'}]);
    expect(corrected(tx, {...tx, category:'Food/Other'}).categoryCorrections).toBeUndefined();
    expect(corrected(tx, {...tx, category:'[Cash]'}).categoryCorrections).toBeUndefined();
    expect(corrected(undefined,tx)).toEqual(tx);
    const latest = corrected(dining, {...dining,category:'Books'},124);
    expect(latest.categoryCorrections).toHaveLength(2);
    expect(createCategorizer(categories,[latest])(tx)?.category).toBe('Books');
  });

  it('prioritizes same-direction corrections over imports, but respects explicit rules and conflicting edits', () => {
    const history = [...Array(30).fill(tx), dining];
    const suggest = createCategorizer(categories,history);
    expect(suggest({...tx, payee:'BISTRO BISTRO 12345'})).toMatchObject({reason:'manual',category:'Restaurants'});
    expect(suggest({...tx,amount:10})).toBeNull();
    expect(createCategorizer([{category:'Food',keywords:['bistro']},...categories], history)(tx)?.reason).toBe('keyword');
    expect(createCategorizer(categories,[...history,corrected(tx,{...tx,category:'Books'})])(tx)).toBeNull();
  });

  it('handles memo-only purchases and excludes transfers, splits and bank fees from review', () => {
    const memo = {...tx,id:'2',payee:'',memo:'Bistro'};
    const fixed = corrected(memo,{...memo,category:'Restaurants'});
    const history = [fixed,tx,{...tx,category:'Financial:Bank fees'}, {...tx,splitId:'s'}, {...tx,category:'[Cash]'}];
    const suggest = createCategorizer(categories, history);
    expect(suggest(tx)?.reason).toBe('manual');
    const groups = reviewExpenses(history,suggest);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.entries).toHaveLength(2);
    expect(groups[0]?.target?.category).toBe('Restaurants');
  });
});
