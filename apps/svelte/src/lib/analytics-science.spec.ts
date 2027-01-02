import { clusterPeriod, inAnalyticsRange, lastDays } from './analytics-range';
import { describe, expect, it } from 'vitest';
import {
  buildBootstrapForecast,
  buildBurnPaceCurve,
  buildExpenseDistribution,
  buildSpendingClusters,
  buildSpendingDriftAndAnomalies,
} from './analytics-science';
import { buildSankeyGroupDrilldown } from './analytics';
import type { EnrichedTransaction } from './types';

const convert = (amount: number) => amount;

function mkTx(partial: Partial<EnrichedTransaction> & { id: string; date: string; amount: number }): EnrichedTransaction {
  return {
    accountId: 'a1',
    account: 'mBank',
    currency: 'PLN',
    isTransfer: false,
    categoryName: partial.category || 'Food:Groceries',
    projectName: '',
    categoryColor: '#64748b',
    runningBalance: 0,
    ...partial,
  };
}

describe('analytics-science engine', () => {
  it('computes CashDroid Burn Pace curve with historical median and IQR band', () => {
    const txs: EnrichedTransaction[] = [
      // Prior month 1: 100 on day 5, 200 on day 15
      mkTx({ id: '1', date: '2026-10-05', amount: -100 }),
      mkTx({ id: '2', date: '2026-10-15', amount: -200 }),
      // Prior month 2: 200 on day 5, 400 on day 15
      mkTx({ id: '3', date: '2026-11-05', amount: -200 }),
      mkTx({ id: '4', date: '2026-11-15', amount: -400 }),
      // Current month: 300 by day 10
      mkTx({ id: '5', date: '2026-12-05', amount: -150 }),
      mkTx({ id: '6', date: '2026-12-10', amount: -150 }),
    ];
    const burn = buildBurnPaceCurve(txs, 'PLN', convert, '2026-12-10');
    expect(burn.targetMonth).toBe('2026-12');
    expect(burn.baselineMonths).toBe(2);
    expect(burn.currentDay).toBe(10);
    expect(burn.points).toHaveLength(31);
    expect(burn.currentTotal).toBe(300);
    expect(burn.medianAtCurrentDay).toBe(150);
    expect(burn.deltaPct).toBe(100);
    expect(burn.points[10]!.current).toBeNull(); // day 11 is future
  });

  it('detects statistically significant lifestyle drift and MAD outliers', () => {
    const txs: EnrichedTransaction[] = [
      // Baseline 3 months: Food ~ 500/mo, Dining ~ 200/mo
      mkTx({ id: 'b1', date: '2026-01-10', amount: -500, category: 'Food:Groceries' }),
      mkTx({ id: 'b2', date: '2026-02-10', amount: -520, category: 'Food:Groceries' }),
      mkTx({ id: 'b3', date: '2026-03-10', amount: -480, category: 'Food:Groceries' }),
      // Recent 3 months: Food jumps sharply to ~ 1200/mo
      mkTx({ id: 'r1', date: '2026-04-10', amount: -1150, category: 'Food:Groceries' }),
      mkTx({ id: 'r2', date: '2026-05-10', amount: -1220, category: 'Food:Groceries' }),
      mkTx({ id: 'r3', date: '2026-06-10', amount: -1250, category: 'Food:Groceries' }),
      // Regular small groceries + one massive anomaly
      mkTx({ id: 'g1', date: '2026-06-11', amount: -50, category: 'Transport:Taxi', payee: 'Uber' }),
      mkTx({ id: 'g2', date: '2026-06-12', amount: -55, category: 'Transport:Taxi', payee: 'Uber' }),
      mkTx({ id: 'g3', date: '2026-06-13', amount: -48, category: 'Transport:Taxi', payee: 'Uber' }),
      mkTx({ id: 'g4', date: '2026-06-14', amount: -52, category: 'Transport:Taxi', payee: 'Uber' }),
      mkTx({ id: 'g5', date: '2026-06-15', amount: -51, category: 'Transport:Taxi', payee: 'Uber' }),
      mkTx({ id: 'g6', date: '2026-06-16', amount: -1800, category: 'Transport:Taxi', payee: 'Charter Flight' }),
    ];

    const res = buildSpendingDriftAndAnomalies(txs, 'PLN', convert);
    const foodDrift = res.drifts.find((d) => d.category === 'Food');
    expect(foodDrift).toBeDefined();
    expect(foodDrift!.significant).toBe(true);
    expect(foodDrift!.direction).toBe('up');
    expect(res.anomalies.length).toBeGreaterThanOrEqual(1);
    expect(res.anomalies[0]!.payee).toBe('Charter Flight');
    expect(res.anomalies[0]!.zScore).toBeGreaterThanOrEqual(3.5);
  });

  it('computes ECDF percentiles, Gini index, and ticket tiers', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: '1', date: '2026-12-01', amount: -10 }),
      mkTx({ id: '2', date: '2026-12-02', amount: -20 }),
      mkTx({ id: '3', date: '2026-12-03', amount: -50 }),
      mkTx({ id: '4', date: '2026-12-04', amount: -100 }),
      mkTx({ id: '5', date: '2026-12-05', amount: -2000 }),
    ];
    const dist = buildExpenseDistribution(txs, 'PLN', convert);
    expect(dist.count).toBe(5);
    expect(dist.p50).toBe(50);
    expect(dist.gini).toBeGreaterThan(0.6);
    expect(dist.ecdf.length).toBe(5);
    expect(dist.tiers).toHaveLength(4);
  });

  it('runs deterministic empirical bootstrap forecast with ordered quantiles', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: 'i1', date: '2026-07-01', amount: 10000, category: 'Income:Salary', categoryName: 'Income:Salary' }),
      mkTx({ id: 'e1', date: '2026-07-10', amount: -6000 }),
      mkTx({ id: 'i2', date: '2026-08-01', amount: 10000, category: 'Income:Salary', categoryName: 'Income:Salary' }),
      mkTx({ id: 'e2', date: '2026-08-10', amount: -7000 }),
      mkTx({ id: 'i3', date: '2026-09-01', amount: 10000, category: 'Income:Salary', categoryName: 'Income:Salary' }),
      mkTx({ id: 'e3', date: '2026-09-10', amount: -5000 }),
      mkTx({ id: 'i4', date: '2026-10-01', amount: 10000, category: 'Income:Salary', categoryName: 'Income:Salary' }),
      mkTx({ id: 'e4', date: '2026-10-10', amount: -6500 }),
    ];
    const fc1 = buildBootstrapForecast(txs, 50000, 'PLN', convert, 6, 200);
    const fc2 = buildBootstrapForecast(txs, 50000, 'PLN', convert, 6, 200);
    expect(fc1.points).toHaveLength(7);
    expect(fc1.probGrowth).toBe(100);
    expect(fc1.points[6]!.p50).toBe(fc2.points[6]!.p50); // deterministic seed
    expect(fc1.points[6]!.p10).toBeLessThanOrEqual(fc1.points[6]!.p50);
    expect(fc1.points[6]!.p50).toBeLessThanOrEqual(fc1.points[6]!.p90);
  });

  it('clusters spending habits via TF-IDF cosine similarity and builds co-occurrence graph', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: '1', date: '2026-11-02', amount: -120, payee: 'Lidl Supermarket', category: 'Food:Groceries' }),
      mkTx({ id: '2', date: '2026-11-09', amount: -140, payee: 'Lidl Market', category: 'Food:Groceries' }),
      mkTx({ id: '3', date: '2026-11-16', amount: -130, payee: 'Biedronka Groceries', category: 'Food:Groceries' }),
      mkTx({ id: '4', date: '2026-11-02', amount: -85, payee: 'OpenAI ChatGPT Cloud', category: 'Tech:AI' }),
      mkTx({ id: '5', date: '2026-11-09', amount: -90, payee: 'Anthropic Claude Cloud', category: 'Tech:AI' }),
      mkTx({ id: '6', date: '2026-11-16', amount: -60, payee: 'Hetzner Cloud Server', category: 'Tech:Hosting' }),
    ];
    const res = buildSpendingClusters(txs, 'PLN', convert, 8);
    expect(res.clusters.length).toBeGreaterThanOrEqual(2);
    expect(res.totalSpend).toBe(625);
    const limited = buildSpendingClusters(txs, 'PLN', convert, 1);
    expect(limited.clusters.some(c => c.name === 'Pozostałe wydatki')).toBe(true);
    expect(limited.clusters.flatMap(c => c.ids).sort()).toEqual(txs.map(t => t.id));
    for (const group of limited.clusters.flatMap(c => [c, ...c.topPayees])) {
      const rows = txs.filter(t => group.ids.includes(t.id));
      expect(rows.reduce((sum, t) => sum - t.amount, 0)).toBe(group.total);
    }
    expect(res.edges.length).toBeGreaterThanOrEqual(1); // co-occurred in 3 shared weeks
    for (const c of res.clusters) {
      expect(c.x).toBeGreaterThan(0);
      expect(c.x).toBeLessThan(1);
      expect(c.y).toBeGreaterThan(0);
      expect(c.y).toBeLessThan(1);
    }
  });

  it('builds 3-column Sankey group drill-down (Group -> Subcategories -> Payees)', () => {
    const txs: EnrichedTransaction[] = [
      mkTx({ id: '1', date: '2026-12-01', amount: -300, payee: 'Lidl', category: 'Food:Groceries' }),
      mkTx({ id: '2', date: '2026-12-02', amount: -150, payee: 'Wolt', category: 'Food:Dining' }),
      mkTx({ id: '3', date: '2026-12-03', amount: -50, payee: 'Lidl', category: 'Food:Coffee' }),
      mkTx({ id: '4', date: '2026-12-04', amount: -500, payee: 'Rent', category: 'Home:Rent' }),
    ];
    const drill = buildSankeyGroupDrilldown(txs, 'Food', 'PLN', convert);
    expect(drill.groupName).toBe('Food');
    expect(drill.total).toBe(500);
    expect(drill.shareOfExpense).toBe(50);
    expect(drill.subcategories).toHaveLength(3);
    expect(drill.payees).toHaveLength(2); // Lidl & Wolt
    expect(drill.links.length).toBe(3);
  });
});

describe('TF-IDF reporting period', () => {
  const hosting = [
    mkTx({ id: 'old', date: '2025-12-31', amount: -19800, payee: 'Cloud Hosting Server' }),
    mkTx({ id: 'jan', date: '2026-01-01', amount: -120, payee: 'Cloud Hosting Server' }),
    mkTx({ id: 'dec', date: '2026-12-31T23:59:00', amount: -80, payee: 'Cloud Hosting Server' }),
    mkTx({ id: 'dns', date: '2026-06-02', amount: -50, payee: 'Cloud Hosting DNS' }),
  ];

  it('uses the latest annual bucket without mixing similarly named recipients', () => {
    const { from, to } = clusterPeriod('', '', true, '2026');
    const report = buildSpendingClusters(inAnalyticsRange(hosting, from, to), 'PLN', convert);
    expect(report.totalSpend).toBe(250);
    expect(report.clusters[0]?.topPayees).toEqual([
      { name: 'Cloud Hosting Server', total: 200, count: 2, ids:['jan','dec'] },
      { name: 'Cloud Hosting DNS', total: 50, count: 1, ids:['dns'] },
    ]);
  });

  it('preserves explicit bounds, including an open end and the full history', () => {
    expect(clusterPeriod('2025-01-01', '2025-12-31', true, '2026')).toEqual({
      from: '2025-01-01', to: '2025-12-31',
    });
    expect(inAnalyticsRange(hosting, '', '2025-12-31')).toHaveLength(1);
    expect(inAnalyticsRange(hosting, '2026-06-01', '')).toHaveLength(2);
    const all = clusterPeriod('', '', false, '2026');
    expect(buildSpendingClusters(inAnalyticsRange(hosting, all.from, all.to), 'PLN', convert).totalSpend).toBe(20050);
  });

  it('ends 1R on the local calendar day even shortly after midnight', () => {
    const range = lastDays(365, new Date(2026, 11, 31, 0, 5));
    expect(range).toEqual(['2026-01-01', '2026-12-31']);
    expect(buildSpendingClusters(inAnalyticsRange(hosting, ...range), 'PLN', convert).totalSpend).toBe(250);
  });
});
