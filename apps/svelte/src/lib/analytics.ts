import { ledgerDay } from './dates';
import {
  type ComputedAccountWithMeta,
  formatMoney,
  isTransferCategory,
  normalizeSearchText,
  parseCategoryAndProject,
  roundCurrency,
} from './engine';
import {
  type Account,
  type AnalyticsBenchmarkUnit,
  type BenchmarkMetric,
  type BenchmarkPoint,
  CRYPTO_CURRENCIES,
  type Currency,
  type CurrencyHistoryData,
  type EnrichedTransaction,
  type Transaction,
} from './types';

export interface CategoryBreakdownItem {
  category: string;
  color: string;
  amount: number;
  share: number;
  count: number;
  prevAmount: number;
  deltaPct: number | null;
}

export interface NetWorthPoint {
  month: string; // YYYY-MM
  label: string;
  total: number;
  fiat: number;
  crypto: number;
}

export interface CurrencyAllocationItem {
  group: string;
  valueInBase: number;
  share: number;
  color: string;
}

export interface TopPayeeItem {
  payee: string;
  total: number;
  count: number;
  avg: number;
  topCategory: string;
}

export interface RecurringExpenseItem {
  payee: string;
  category: string;
  monthlyAmount: number;
  typicalDay: number;
  occurrences: number;
  lastDate: string;
}

export interface MonthSpendingComparison {
  currentMonth: string;
  previousMonth: string;
  current: number;
  previous: number;
  avg6m: number;
  deltaVsAvgPct: number | null;
}

const MONTH_SHORT = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];

function fmtMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  return `${MONTH_SHORT[Number(m) - 1] || m} ${String(y || '').slice(2)}`;
}

function isCrypto(cur: Currency): boolean {
  return (CRYPTO_CURRENCIES as string[]).includes(cur);
}

/** Returns the value at or immediately before `date` (YYYY-MM or YYYY-MM-DD), falling back to earliest point. */
export function lookupBenchmark(series: BenchmarkPoint[] | undefined, date: string): number | null {
  if (!series || series.length === 0) return null;
  const target = date.length === 7 ? `${date}-28` : date;
  let chosen = series[0]!.value;
  for (const pt of series) {
    if (pt.date <= target) chosen = pt.value;
    else break;
  }
  return chosen > 0 ? chosen : null;
}

/** Returns `1 USD = X currency` for `month` (YYYY-MM), falling back to nearest prior month, then live rates. */
export function lookupHistoricalRate(
  historyRates: Record<string, Record<string, number>> | undefined,
  liveRates: Record<string, number>,
  month: string,
  currency: Currency,
): number {
  if (currency === 'USD') return 1;
  if (historyRates) {
    const exact = historyRates[month]?.[currency];
    if (exact && exact > 0) return exact;
    const months = Object.keys(historyRates).sort();
    let prior: number | undefined;
    for (const ym of months) {
      if (ym > month) break;
      const r = historyRates[ym]?.[currency];
      if (r && r > 0) prior = r;
    }
    if (prior) return prior;
  }
  return liveRates[currency] || 1;
}

export function convertAtMonth(
  amount: number,
  from: Currency,
  to: Currency,
  month: string,
  historyRates: Record<string, Record<string, number>> | undefined,
  liveRates: Record<string, number>,
): number {
  if (from === to) return amount;
  const fromRate = lookupHistoricalRate(historyRates, liveRates, month, from);
  const toRate = lookupHistoricalRate(historyRates, liveRates, month, to);
  if (!fromRate || !toRate) return amount;
  return (amount / fromRate) * toRate;
}

/** Formats a PLN-denominated amount into the chosen purchasing power / benchmark unit. */
export function formatBenchmarkAmount(
  amountInBase: number,
  date: string,
  unit: AnalyticsBenchmarkUnit,
  baseCurrency: Currency,
  history: CurrencyHistoryData | null,
  convertBaseToPln: (val: number) => number,
): { value: number; formatted: string } {
  if (unit === 'nominal') {
    return { value: amountInBase, formatted: formatMoney(amountInBase, baseCurrency) };
  }

  const pln = convertBaseToPln(amountInBase);
  const benches = history?.benchmarks;
  const metricMap: Record<Exclude<AnalyticsBenchmarkUnit, 'nominal'>, BenchmarkMetric> = {
    cpi: 'CPI_PL',
    wage: 'WAGE_PL',
    gold: 'GOLD_PLN',
    btc: 'BTC_PLN',
    bigmac: 'BIGMAC_PLN',
  };
  const series = benches?.[metricMap[unit]];
  const atDate = lookupBenchmark(series, date);
  if (!atDate) {
    return { value: amountInBase, formatted: formatMoney(amountInBase, baseCurrency) };
  }

  if (unit === 'cpi') {
    const latest = series && series.length > 0 ? series[series.length - 1]!.value : atDate;
    const realPln = pln * (latest / atDate);
    return {
      value: realPln,
      formatted: `${realPln.toLocaleString('pl-PL', { maximumFractionDigits: 0 })} PLN (dzis.)`,
    };
  }
  if (unit === 'wage') {
    const pct = (pln / atDate) * 100;
    return {
      value: pct,
      formatted: `${pct.toLocaleString('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% śr. pensji`,
    };
  }
  if (unit === 'gold') {
    const grams = pln / atDate;
    return {
      value: grams,
      formatted: `${grams.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} g Au`,
    };
  }
  if (unit === 'btc') {
    const mbtc = (pln / atDate) * 1000;
    return {
      value: mbtc,
      formatted: `${mbtc.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mBTC`,
    };
  }
  const burgers = pln / atDate;
  return {
    value: burgers,
    formatted: `${Math.round(burgers).toLocaleString('pl-PL')} Big Mac`,
  };
}

function isExpenseRow(t: { amount: number; category?: string }): boolean {
  if (t.amount >= 0) return false;
  if (isTransferCategory(t.category)) return false;
  const { categoryName } = parseCategoryAndProject(t.category);
  if (categoryName.startsWith('Other:Clearing') || categoryName.startsWith('Income')) return false;
  return true;
}

/** Category breakdown of expenses with share % and previous-period delta %. */
export function buildCategoryBreakdown(
  allScopedTransactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  dateFrom: string,
  dateTo: string,
): CategoryBreakdownItem[] {
  const inRange = allScopedTransactions.filter(
    (t) => (!dateFrom || t.date >= dateFrom) && (!dateTo || t.date <= dateTo),
  );

  // Determine previous comparison window of equal length when dates are set, else last full month vs prior month.
  let prevFrom = '';
  let prevTo = '';
  if (dateFrom && dateTo) {
    const startMs = Date.parse(`${dateFrom}T00:00:00Z`);
    const endMs = Date.parse(`${dateTo}T00:00:00Z`);
    const span = Math.max(86_400_000, endMs - startMs + 86_400_000);
    prevTo = new Date(startMs - 86_400_000).toISOString().slice(0, 10);
    prevFrom = new Date(startMs - span).toISOString().slice(0, 10);
  }

  const prevByCat = new Map<string, number>();
  if (prevFrom && prevTo) {
    for (const t of allScopedTransactions) {
      if (t.date < prevFrom || t.date > prevTo || !isExpenseRow(t)) continue;
      const key = t.categoryName || 'Bez kategorii';
      prevByCat.set(key, (prevByCat.get(key) || 0) + Math.abs(convert(t.amount, t.currency, baseCurrency)));
    }
  }

  const curByCat = new Map<string, { amount: number; count: number; color: string }>();
  let total = 0;
  for (const t of inRange) {
    if (!isExpenseRow(t)) continue;
    const key = t.categoryName || 'Bez kategorii';
    const val = Math.abs(convert(t.amount, t.currency, baseCurrency));
    total += val;
    const entry = curByCat.get(key) || { amount: 0, count: 0, color: t.categoryColor || '#64748b' };
    entry.amount += val;
    entry.count += 1;
    curByCat.set(key, entry);
  }

  return [...curByCat.entries()]
    .map(([category, info]) => {
      const amount = roundCurrency(info.amount, baseCurrency);
      const prevAmount = roundCurrency(prevByCat.get(category) || 0, baseCurrency);
      const deltaPct = prevAmount > 0.01 ? Math.round(((amount - prevAmount) / prevAmount) * 100) : null;
      return {
        category,
        color: info.color,
        amount,
        share: total > 0 ? Math.round((info.amount / total) * 1000) / 10 : 0,
        count: info.count,
        prevAmount,
        deltaPct,
      };
    })
    .sort((a, b) => b.amount - a.amount);
}

/**
 * Historical Net Worth series (monthly) for the chosen accounts.
 * Always includes closed/hidden accounts belonging to the selected set so historical balances remain accurate.
 */
export function buildNetWorthSeries(
  accounts: Account[],
  transactions: Transaction[],
  selectedAccountIds: string[],
  baseCurrency: Currency,
  historyRates: Record<string, Record<string, number>> | undefined,
  liveRates: Record<string, number>,
  dateFrom: string,
  dateTo: string,
  maxPoints = 60,
): NetWorthPoint[] {
  const scopeSet = selectedAccountIds.length > 0 ? new Set(selectedAccountIds) : null;
  const scopedAccounts = scopeSet ? accounts.filter((a) => scopeSet.has(a.id)) : accounts;
  if (scopedAccounts.length === 0) return [];
  const accById = new Map(scopedAccounts.map((a) => [a.id, a]));

  // Aggregate monthly net deltas per account
  const deltasByMonth = new Map<string, Map<string, number>>();
  let minMonth = '';
  let maxMonth = '';
  for (const tx of transactions) {
    if (!accById.has(tx.accountId)) continue;
    const day = ledgerDay(tx);
    if (!/^\d{4}-\d{2}/.test(day)) continue;
    const ym = day.slice(0, 7);
    if (!minMonth || ym < minMonth) minMonth = ym;
    if (!maxMonth || ym > maxMonth) maxMonth = ym;
    let m = deltasByMonth.get(ym);
    if (!m) {
      m = new Map();
      deltasByMonth.set(ym, m);
    }
    m.set(tx.accountId, (m.get(tx.accountId) || 0) + tx.amount);
  }
  if (!minMonth || !maxMonth) return [];

  const startYm = dateFrom ? dateFrom.slice(0, 7) : minMonth;
  const endYm = dateTo ? dateTo.slice(0, 7) : maxMonth;

  // Walk every month from minMonth through endYm so running balances start accurately
  const runningByAcc = new Map<string, number>();
  const points: NetWorthPoint[] = [];
  let [y, m] = minMonth.split('-').map(Number) as [number, number];
  const [ey, em] = endYm.split('-').map(Number) as [number, number];

  while (y < ey || (y === ey && m <= em)) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    const monthDeltas = deltasByMonth.get(ym);
    if (monthDeltas) {
      for (const [accId, delta] of monthDeltas) {
        runningByAcc.set(accId, (runningByAcc.get(accId) || 0) + delta);
      }
    }

    if (ym >= startYm) {
      let fiat = 0;
      let crypto = 0;
      for (const [accId, bal] of runningByAcc) {
        if (Math.abs(bal) < 1e-9) continue;
        const acc = accById.get(accId);
        if (!acc) continue;
        const val = convertAtMonth(bal, acc.currency, baseCurrency, ym, historyRates, liveRates);
        if (isCrypto(acc.currency)) crypto += val;
        else fiat += val;
      }
      points.push({
        month: ym,
        label: fmtMonthLabel(ym),
        total: roundCurrency(fiat + crypto, baseCurrency),
        fiat: roundCurrency(fiat, baseCurrency),
        crypto: roundCurrency(crypto, baseCurrency),
      });
    }

    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }

  if (points.length <= maxPoints) return points;
  // Evenly downsample long multi-year series while always keeping the first and last month
  const step = (points.length - 1) / (maxPoints - 1);
  return Array.from({ length: maxPoints }, (_, i) => points[Math.round(i * step)]!);
}

const ALLOC_COLORS: Record<string, string> = {
  PLN: '#4f46e5',
  EUR: '#10b981',
  USD: '#0ea5e9',
  GBP: '#8b5cf6',
  Krypto: '#f59e0b',
  Inne: '#64748b',
};

export function buildCurrencyAllocation(
  accounts: ComputedAccountWithMeta[],
  selectedAccountIds: string[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
): CurrencyAllocationItem[] {
  const scopeSet = selectedAccountIds.length > 0 ? new Set(selectedAccountIds) : null;
  const sums = new Map<string, number>();
  let total = 0;

  for (const acc of accounts) {
    if (scopeSet && !scopeSet.has(acc.id)) continue;
    if (acc.balance <= 0) continue;
    const val = convert(acc.balance, acc.currency, baseCurrency);
    if (val <= 0) continue;
    const group = isCrypto(acc.currency)
      ? 'Krypto'
      : ['PLN', 'EUR', 'USD', 'GBP'].includes(acc.currency)
        ? acc.currency
        : 'Inne';
    sums.set(group, (sums.get(group) || 0) + val);
    total += val;
  }

  return [...sums.entries()]
    .map(([group, val]) => ({
      group,
      valueInBase: roundCurrency(val, baseCurrency),
      share: total > 0 ? Math.round((val / total) * 1000) / 10 : 0,
      color: ALLOC_COLORS[group] || '#64748b',
    }))
    .sort((a, b) => b.valueInBase - a.valueInBase);
}

export function buildTopPayees(
  transactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  limit = 10,
): TopPayeeItem[] {
  const map = new Map<string, { display: string; total: number; count: number; cats: Map<string, number> }>();
  for (const t of transactions) {
    if (!isExpenseRow(t)) continue;
    const rawPayee = (t.splitId ? t.splitId.split('###')[0] : t.payee)?.trim() || t.memo?.trim();
    if (!rawPayee) continue;
    const key = normalizeSearchText(rawPayee).slice(0, 40);
    if (!key) continue;
    const val = Math.abs(convert(t.amount, t.currency, baseCurrency));
    const entry = map.get(key) || { display: rawPayee, total: 0, count: 0, cats: new Map() };
    entry.total += val;
    entry.count += 1;
    const cat = t.categoryName || 'Bez kategorii';
    entry.cats.set(cat, (entry.cats.get(cat) || 0) + 1);
    map.set(key, entry);
  }

  return [...map.values()]
    .map((e) => {
      const topCategory = [...e.cats.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      return {
        payee: e.display,
        total: roundCurrency(e.total, baseCurrency),
        count: e.count,
        avg: roundCurrency(e.total / e.count, baseCurrency),
        topCategory,
      };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}

export function detectRecurringExpenses(
  transactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  today = new Date().toISOString().slice(0, 10),
): RecurringExpenseItem[] {
  const cutoffMs = Date.parse(`${today}T00:00:00Z`) - 365 * 86_400_000;
  const cutoff = new Date(cutoffMs).toISOString().slice(0, 10);

  const byPayee = new Map<string, Array<{ date: string; amount: number; display: string; category: string }>>();
  for (const t of transactions) {
    if (t.date < cutoff || t.date > today || !isExpenseRow(t) || t.splitId) continue;
    const display = (t.payee || '').trim();
    const key = normalizeSearchText(display).slice(0, 32);
    if (!key || key.length < 3) continue;
    const list = byPayee.get(key) || [];
    list.push({
      date: t.date,
      amount: Math.abs(convert(t.amount, t.currency, baseCurrency)),
      display,
      category: t.categoryName || 'Bez kategorii',
    });
    byPayee.set(key, list);
  }

  const recurring: RecurringExpenseItem[] = [];
  for (const entries of byPayee.values()) {
    // Group by YYYY-MM: recurring monthly bills appear at most ~1-2x/month across >= 3 distinct months
    const months = new Set(entries.map((e) => e.date.slice(0, 7)));
    if (months.size < 3 || entries.length > months.size * 1.5) continue;

    const sortedAmounts = entries.map((e) => e.amount).sort((a, b) => a - b);
    const median = sortedAmounts[Math.floor(sortedAmounts.length / 2)]!;
    if (median < 5) continue;
    const withinBand = entries.filter((e) => Math.abs(e.amount - median) / median <= 0.2).length;
    if (withinBand / entries.length < 0.7) continue;

    const sortedDates = entries.slice().sort((a, b) => a.date.localeCompare(b.date));
    const days = sortedDates.map((e) => Number(e.date.slice(8, 10)));
    const typicalDay = days.sort((a, b) => a - b)[Math.floor(days.length / 2)] || 1;
    const last = sortedDates[sortedDates.length - 1]!;

    recurring.push({
      payee: last.display,
      category: last.category,
      monthlyAmount: roundCurrency(median, baseCurrency),
      typicalDay,
      occurrences: months.size,
      lastDate: last.date,
    });
  }

  return recurring.sort((a, b) => b.monthlyAmount - a.monthlyAmount).slice(0, 12);
}

export function buildMonthSpendingComparison(
  transactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  today = new Date().toISOString().slice(0, 10),
): MonthSpendingComparison {
  const curYm = today.slice(0, 7);
  const [y, m] = curYm.split('-').map(Number) as [number, number];
  const shiftMonth = (delta: number) => {
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  const prevYm = shiftMonth(-1);
  const prev6 = new Set([shiftMonth(-1), shiftMonth(-2), shiftMonth(-3), shiftMonth(-4), shiftMonth(-5), shiftMonth(-6)]);

  let current = 0;
  let previous = 0;
  let sum6 = 0;
  const activeMonths6 = new Set<string>();

  for (const t of transactions) {
    if (!isExpenseRow(t)) continue;
    const ym = t.date.slice(0, 7);
    const val = Math.abs(convert(t.amount, t.currency, baseCurrency));
    if (ym === curYm) current += val;
    if (ym === prevYm) previous += val;
    if (prev6.has(ym)) {
      sum6 += val;
      activeMonths6.add(ym);
    }
  }

  const avg6m = activeMonths6.size > 0 ? sum6 / activeMonths6.size : 0;
  const deltaVsAvgPct = avg6m > 0.01 ? Math.round(((current - avg6m) / avg6m) * 100) : null;

  return {
    currentMonth: curYm,
    previousMonth: prevYm,
    current: roundCurrency(current, baseCurrency),
    previous: roundCurrency(previous, baseCurrency),
    avg6m: roundCurrency(avg6m, baseCurrency),
    deltaVsAvgPct,
  };
}
