import { describe, expect, it } from 'vitest';
import {
  buildCashflowSankey,
  buildCategoryBreakdown,
  buildCategoryEvolution,
  buildCurrencyAllocation,
  buildLargestExpenses,
  buildMonthlySeasonality,
  buildMonthSpendingComparison,
  buildNetWorthSeries,
  buildSpendingHeatmap,
  buildTopPayees,
  buildWeekdaySpending,
  detectRecurringExpenses,
  formatBenchmarkAmount,
} from './analytics';
import type { Account, Currency, CurrencyHistoryData, EnrichedTransaction, Transaction } from './types';
import type { ComputedAccountWithMeta } from './engine';

const convert = (amount: number, from: Currency, to: Currency) => {
  const rates: Record<string, number> = { PLN: 4, EUR: 1, USD: 1, BTC: 0.00001 };
  return (amount / (rates[from] || 1)) * (rates[to] || 1);
};

const mkTx = (overrides: Partial<EnrichedTransaction>): EnrichedTransaction => ({
  id: 't1',
  account: 'Main',
  accountId: 'a1',
  amount: -100,
  date: '2026-12-10',
  currency: 'PLN',
  runningBalance: 0,
  category: 'Food:Groceries',
  categoryName: 'Food:Groceries',
  projectName: '',
  categoryColor: '#10b981',
  isTransfer: false,
  ...overrides,
});

describe('analytics engine', () => {
  it('excludes transfers from category breakdown and computes MoM delta', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: '1', date: '2026-11-10', amount: -200, category: 'Food:Groceries', categoryName: 'Food:Groceries' }),
      mkTx({ id: '2', date: '2026-12-10', amount: -300, category: 'Food:Groceries', categoryName: 'Food:Groceries' }),
      mkTx({ id: '3', date: '2026-12-12', amount: -500, category: '[Other]', categoryName: '[Other]', isTransfer: true }),
    ];
    const rows = buildCategoryBreakdown(txs, 'PLN', convert, '2026-12-01', '2026-12-31');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amount).toBe(300);
    expect(rows[0]!.prevAmount).toBe(200);
    expect(rows[0]!.deltaPct).toBe(50);
  });

  it('includes hidden/closed accounts in historical Net Worth using historical FX', () => {
    const accounts: Account[] = [
      { id: 'closed', name: 'Old EUR', type: 'Bank', currency: 'EUR', hidden: true },
      { id: 'active', name: 'PLN', type: 'Bank', currency: 'PLN', hidden: false },
    ];
    const txs: Transaction[] = [
      { id: '1', accountId: 'closed', account: 'Old EUR', amount: 100, date: '2026-01-10' },
      { id: '2', accountId: 'closed', account: 'Old EUR', amount: -100, date: '2026-02-10' },
      { id: '3', accountId: 'active', account: 'PLN', amount: 500, date: '2026-02-10' },
    ];
    const historyRates = {
      '2026-01': { USD: 1, EUR: 1, PLN: 4.5 },
      '2026-02': { USD: 1, EUR: 1, PLN: 4.0 },
    };
    const series = buildNetWorthSeries(accounts, txs, ['closed', 'active'], 'PLN', historyRates, { PLN: 4, EUR: 1 }, '', '');
    // Span is 32 days (<= 45d), so adaptive Net Worth emits daily points
    expect(series).toHaveLength(32);
    expect(series[0]!.total).toBe(450); // 2026-01-10: 100 EUR * 4.5
    const feb1 = series.find((p) => p.month === '2026-02-01');
    expect(feb1?.total).toBe(400); // 2026-02-01: 100 EUR * 4.0 (historical FX)
    expect(series[series.length - 1]!.total).toBe(500); // 2026-02-10: closed account at 0, active at 500
  });

  it('converts amounts to CPI, wage, gold, BTC, and Big Mac benchmarks', () => {
    const history: CurrencyHistoryData = {
      rates: {},
      benchmarks: {
        CPI_PL: [{ date: '2020-01-01', value: 100 }, { date: '2026-01-01', value: 150 }],
        WAGE_PL: [{ date: '2026-01-01', value: 8000 }],
        GOLD_PLN: [{ date: '2026-01-01', value: 400 }],
        BTC_PLN: [{ date: '2026-01-01', value: 400000 }],
        BIGMAC_PLN: [{ date: '2026-01-01', value: 20 }],
      },
    };
    expect(formatBenchmarkAmount(100, '2020-06-01', 'cpi', 'PLN', history, (v) => v).value).toBeCloseTo(150);
    expect(formatBenchmarkAmount(800, '2026-06-01', 'wage', 'PLN', history, (v) => v).value).toBeCloseTo(10);
    expect(formatBenchmarkAmount(800, '2026-06-01', 'gold', 'PLN', history, (v) => v).value).toBeCloseTo(2);
    expect(formatBenchmarkAmount(400, '2026-06-01', 'btc', 'PLN', history, (v) => v).value).toBeCloseTo(1);
    expect(formatBenchmarkAmount(200, '2026-06-01', 'bigmac', 'PLN', history, (v) => v).value).toBeCloseTo(10);
  });

  it('detects recurring monthly expenses and ignores one-offs', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: '1', date: '2026-09-15', amount: -50, payee: 'Nju Mobile' }),
      mkTx({ id: '2', date: '2026-10-15', amount: -50, payee: 'Nju Mobile' }),
      mkTx({ id: '3', date: '2026-11-15', amount: -50, payee: 'Nju Mobile' }),
      mkTx({ id: '4', date: '2026-12-15', amount: -50, payee: 'Nju Mobile' }),
      mkTx({ id: '5', date: '2026-12-18', amount: -999, payee: 'OneOff Electronics' }),
    ];
    const rec = detectRecurringExpenses(txs, 'PLN', convert, '2026-12-30');
    expect(rec).toHaveLength(1);
    expect(rec[0]!.payee).toBe('Nju Mobile');
    expect(rec[0]!.monthlyAmount).toBe(50);
  });

  it('computes currency allocation, top payees, and month spending comparison', () => {
    const accounts: ComputedAccountWithMeta[] = [
      { id: 'a1', name: 'PLN', type: 'Bank', currency: 'PLN', balance: 400, txCount: 1, failedAssertsCount: 0 },
      { id: 'a2', name: 'EUR', type: 'Bank', currency: 'EUR', balance: 100, txCount: 1, failedAssertsCount: 0 },
    ];
    const alloc = buildCurrencyAllocation(accounts, [], 'PLN', convert);
    expect(alloc.map((a) => [a.group, a.share])).toEqual([['PLN', 50], ['EUR', 50]]);

    const txs = [
      mkTx({ id: '1', date: '2026-11-10', amount: -200, payee: 'Lidl' }),
      mkTx({ id: '2', date: '2026-12-10', amount: -100, payee: 'Lidl' }),
    ];
    expect(buildTopPayees(txs, 'PLN', convert)[0]!.total).toBe(300);
    const cmp = buildMonthSpendingComparison(txs, 'PLN', convert, '2026-12-30');
    expect(cmp.current).toBe(100);
    expect(cmp.previous).toBe(200);
    expect(cmp.avg6m).toBe(200);
    expect(cmp.deltaVsAvgPct).toBe(-50);
  });

  it('builds stacked category evolution, balanced cashflow sankey, weekday rhythm, and largest expenses', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: 'inc1', date: '2026-11-05', amount: 5000, category: 'Income:Salary', categoryName: 'Income:Salary' }),
      mkTx({ id: 'e1', date: '2026-11-09', amount: -400, category: 'Food:Groceries', categoryName: 'Food:Groceries', payee: 'Lidl' }), // Mon
      mkTx({ id: 'e2', date: '2026-12-07', amount: -600, category: 'Food:Eating out', categoryName: 'Food:Eating out', payee: 'Viwok' }), // Mon
      mkTx({ id: 'e3', date: '2026-12-12', amount: -1500, category: 'Housing:Rent', categoryName: 'Housing:Rent', payee: 'Landlord' }), // Sat
    ];

    const evo = buildCategoryEvolution(txs, 'PLN', convert, 'month', 'group');
    expect(evo.periods).toHaveLength(2);
    expect(evo.categories.map((c) => c.name)).toEqual(['Housing', 'Food']);
    expect(evo.periods[0]!.values['Food']).toBe(400);
    expect(evo.periods[1]!.values['Housing']).toBe(1500);

    const sankey = buildCashflowSankey(txs, 'PLN', convert);
    expect(sankey.totalIncome).toBe(5000);
    expect(sankey.totalExpense).toBe(2500);
    expect(sankey.netSavings).toBe(2500);
    expect(sankey.targets[0]!.kind).toBe('savings');
    expect(sankey.targets[0]!.amount).toBe(2500);

    const wk = buildWeekdaySpending(txs, 'PLN', convert);
    expect(wk).toHaveLength(7);
    expect(wk[0]!.total).toBe(1000); // Mon: 400 + 600
    expect(wk[5]!.total).toBe(1500); // Sat: 1500

    const top = buildLargestExpenses(txs, 'PLN', convert, 2);
    expect(top.map((t) => t.id)).toEqual(['e3', 'e2']);

    // 30-day range resolves to 30 continuous daily buckets (even with empty days)
    const evo30 = buildCategoryEvolution(txs, 'PLN', convert, 'auto', 'group', 6, 40, '2026-12-01', '2026-12-30');
    expect(evo30.resolvedGrouping).toBe('day');
    expect(evo30.periods).toHaveLength(30);

    // Heatmap computes zero-spend days and streak
    const hm = buildSpendingHeatmap(txs, 'PLN', convert, '2026-12-01', '2026-12-15', 18, '2026-12-15');
    expect(hm.totalDays).toBe(15);
    expect(hm.zeroSpendDays).toBe(13);
    expect(hm.longestZeroStreak).toBe(6);

    // Seasonality & Pareto concentration
    const seas = buildMonthlySeasonality(txs, 'PLN', convert);
    expect(seas.months).toHaveLength(12);
    expect(seas.peakMonth).toBe('gru');
    expect(seas.paretoTop10Share).toBeGreaterThan(50);
  });
});
