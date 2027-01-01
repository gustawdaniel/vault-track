import type { Account } from './types';

export function accountDetails(account?: Account) {
  return {
    bankName: account?.bankName ?? '',
    accountHolder: account?.accountHolder ?? '',
    accountNumber: account?.accountNumber ?? '',
    iban: account?.iban ?? '',
    bic: account?.bic ?? '',
    additionalIbans: (account?.additionalIbans ?? []).join('\n'),
    notes: account?.notes ?? account?.description ?? '',
  };
}

export function accountFields(draft: ReturnType<typeof accountDetails>) {
  const clean = (s: string) => s.replace(/\s/g, '').toUpperCase();
  const iban = clean(draft.iban);
  const accountNumber = draft.accountNumber.trim();
  const additionalIbans = draft.additionalIbans.split(/[\n,;]/).map(clean).filter(Boolean);
  const notes = draft.notes.trim();
  // Deployed bank connectors still look up transfers in the old description column.
  const numbers = [iban, accountNumber, ...additionalIbans].filter(Boolean);
  return {
    bankName: draft.bankName.trim() || undefined,
    accountHolder: draft.accountHolder.trim() || undefined,
    iban: iban || undefined,
    accountNumber: accountNumber || undefined,
    bic: clean(draft.bic) || undefined,
    additionalIbans: additionalIbans.length ? additionalIbans : undefined,
    notes,
    description: [notes, ...numbers].filter(Boolean).join('\n') || undefined,
  };
}
