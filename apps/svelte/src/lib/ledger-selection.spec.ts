import { describe, expect, it } from 'vitest';
import { accountDetails, accountFields } from './account-details';
import { categoryUpdates, selectableExpense, selectRange } from './ledger-selection';
import type { Account, Transaction } from './types';

const sample: Transaction = {
  id: 'a', amount: -90, account: 'Bank', accountId: '1', date: '2026-04-04',
  category: 'Food/Trip/Day1', externalId: 'bank-ref', memo: 'Lunch',
};

describe('ledger selection', () => {
  it('selects and deselects ranges in either direction', () => {
    const visible = ['a','b','c','d'];
    const all = selectRange(new Set(['a','d']), visible,'b','d');
    expect([...all].sort()).toEqual(visible);
    expect([...selectRange(all,visible,'c','a')]).toEqual(['d']);
    expect([...selectRange(new Set(),visible,'b','hidden')]).toEqual(['b']);
  });

  it('updates only expenses, keeping project paths and original bank data', () => {
    const changes = categoryUpdates([sample, {...sample,id:'b',category:'Food:Cafe/Trip/Day1'}], 'Food:Cafe');
    expect(changes).toEqual([{type:'TRANSACTION_UPDATED',payload:{...sample,category:'Food:Cafe/Trip/Day1'}}]);
    expect(sample.category).toBe('Food/Trip/Day1');
    for (const patch of [{splitId:'s'}, {amount:2}, {transferHash:'t'}, {category:'[Bank]'}, {category:'Transfer:Atm'}]) {
      expect(selectableExpense({...sample,...patch})).toBe(false);
    }
    for (const target of ['Transfer', '[Bank]', 'Food/Other', '']) expect(categoryUpdates([sample],target)).toEqual([]);
  });
});

it('keeps old descriptions readable and separates notes from bank identifiers on subsequent edits', () => {
  const account: Account = { id:'a', name:'Bank', currency:'PLN', type:'Bank', description:'Legacy notes' };
  const draft = accountDetails(account);
  expect(draft.notes).toBe('Legacy notes');
  const fields = accountFields({...draft,iban:'pl00 1234',accountNumber:'0012',additionalIbans:'gb01 2345\nlt55 0000',notes:''});
  expect(fields.iban).toBe('PL001234');
  expect(fields.accountNumber).toBe('0012');
  expect(fields.additionalIbans).toEqual(['GB012345','LT550000']);
  expect(accountDetails({...account,...fields}).notes).toBe('');
  expect(accountFields(accountDetails({...account,...fields}))).toEqual(fields);
});
