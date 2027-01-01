import { isMeaningfulCategory, merchantKey, type CategorySuggestion } from './categorize';
import { isTransferCategory } from './engine';
import type { Transaction } from './types';
import { selectableExpense } from './ledger-selection';

export function corrected(before: Transaction | undefined, after: Transaction, at = Date.now()): Transaction {
  if (!before || !after.amount || before.id !== after.id) return after;
  const from = before.category?.split('/')[0] ?? '';
  const to = after.category?.split('/')[0] ?? '';
  if (from === to || isTransferCategory(from) || isTransferCategory(to)) return after;
  return {
    ...after,
    categoryCorrections: [...(before.categoryCorrections ?? []), {
      at, payee: after.payee?.trim() || merchantKey('', after.memo), from, to, direction: after.amount < 0 ? 'out' : 'in',
    }],
  };
}

// A bank fee and the underlying purchase can have an identical merchant name.
const bankFees = new Set(['Financial:Bank fees', 'Financial:Transfer fees', 'Financial:Account maintenance']);

export function reviewExpenses(txs: Transaction[], suggest: (t: Transaction) => CategorySuggestion | null) {
  const groups = new Map<string, Transaction[]>();
  for (const tx of txs) {
    const category = tx.category?.split('/')[0];
    if (!selectableExpense(tx) || !isMeaningfulCategory(category) || bankFees.has(category)) continue;
    const merchant = merchantKey(tx.payee, tx.memo);
    if (merchant.length < 3) continue;
    const entries = groups.get(merchant) ?? [];
    entries.push(tx);
    groups.set(merchant, entries);
  }
  return [...groups].flatMap(([merchant, entries]) => {
    const counts = new Map<string, number>();
    for (const tx of entries) {
      const category = tx.category!.split('/')[0]!;
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    const choices = [...counts].sort((a,b) => b[1] - a[1]);
    if (entries.length < 2) return [];
    // Only recommend a review, never silently relabel mixed purchases.
    const proposal = suggest({ ...entries[0]!, payee: merchant, memo: undefined });
    const target = proposal && ['keyword','manual','history'].includes(proposal.reason)
      && isMeaningfulCategory(proposal.category) && !bankFees.has(proposal.category)
      && (proposal.reason !== 'history' || (counts.get(proposal.category) ?? 0) / entries.length >= 0.6)
      ? proposal : null;
    if (choices.length === 1 && (!target || target.reason !== 'keyword' || choices[0]?.[0] === target.category)) return [];
    return [{ merchant, entries, choices, target }];
  }).sort((a,b) => b.entries.length - a.entries.length);
}
