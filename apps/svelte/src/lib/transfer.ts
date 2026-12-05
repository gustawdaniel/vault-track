import { isTransferCategory } from './engine';
import type { Transaction } from './types';

/**
 * Which side of a transfer a saved row is. A row that already sits on the target account (a bank inflow turned
 * into a transfer, e.g. a deposit of cash) stays there as the inflow; anything else is the outflow of the source.
 */
export function transferSide(
  edited: Pick<Transaction, 'accountId'> | undefined,
  sourceAccountId: string,
  targetAccountId: string,
): 'source' | 'target' {
  if (edited && edited.accountId === targetAccountId && targetAccountId !== sourceAccountId) return 'target';
  return 'source';
}

/**
 * The other side of a transfer is added for a new transfer, and for a row that becomes a transfer only now
 * (editing an existing transfer leaves its counterpart alone, it is already there).
 */
export function addsCounterpart(edited: Pick<Transaction, 'category'> | undefined, wanted: boolean): boolean {
  if (!wanted) return false;
  return !edited || !isTransferCategory(edited.category);
}
