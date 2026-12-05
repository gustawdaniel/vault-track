import { describe, expect, it } from 'vitest';
import { addsCounterpart, transferSide } from './transfer';

describe('transferSide', () => {
  it('a new transfer is written on the source account', () => {
    expect(transferSide(undefined, 'cash', 'bank')).toBe('source');
  });

  it('a bank inflow turned into a transfer from cash stays on the bank account', () => {
    expect(transferSide({ accountId: 'bank' }, 'cash', 'bank')).toBe('target');
  });

  it('a row on the source account stays the outflow', () => {
    expect(transferSide({ accountId: 'bank' }, 'bank', 'cash')).toBe('source');
  });

  it('a row moved to another account by hand is the outflow of the chosen source', () => {
    expect(transferSide({ accountId: 'other' }, 'cash', 'bank')).toBe('source');
  });
});

describe('addsCounterpart', () => {
  it('for a new transfer when asked', () => {
    expect(addsCounterpart(undefined, true)).toBe(true);
    expect(addsCounterpart(undefined, false)).toBe(false);
  });

  it('for a row that becomes a transfer now', () => {
    expect(addsCounterpart({ category: 'Housing:Utilities' }, true)).toBe(true);
    expect(addsCounterpart({ category: undefined }, true)).toBe(true);
  });

  it('not again for a row that is already a transfer', () => {
    expect(addsCounterpart({ category: '[Gotówka]' }, true)).toBe(false);
  });
});
