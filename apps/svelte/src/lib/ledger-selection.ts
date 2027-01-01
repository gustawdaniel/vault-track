import { isTransferCategory } from './engine';
import type { Transaction } from './types';

export function selectableExpense(tx: Transaction) {
  return tx.amount < 0 && !tx.splitId && !tx.transferHash && !isTransferCategory(tx.category);
}

export function selectRange(current: Set<string>, visible: string[], id: string, anchor?: string) {
  const end = visible.indexOf(id);
  if (end < 0) return current;
  const start = anchor ? visible.indexOf(anchor) : -1;
  const next = new Set(current);
  const target = start < 0 ? [id] : visible.slice(Math.min(start,end), Math.max(start,end)+1);
  for (const key of target) {
    if (current.has(id)) next.delete(key);
    else next.add(key);
  }
  return next;
}

export function categoryUpdates(transactions: Transaction[], category: string, single = false) {
  if (!category.trim() || category.includes('/') || isTransferCategory(category)) return [];
  return transactions.filter(tx => selectableExpense(tx) || (single && transactions.length === 1 && !tx.splitId && !tx.transferHash && !isTransferCategory(tx.category))).flatMap(tx => {
    const raw = tx.category ?? '';
    const slash = raw.indexOf('/');
    const next = category + (slash < 0 ? '' : raw.slice(slash));
    if (next === raw) return [];
    return [{ type: 'TRANSACTION_UPDATED' as const, payload: { ...tx, category: next } }];
  });
}
