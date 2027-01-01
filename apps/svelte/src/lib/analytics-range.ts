import type { EnrichedTransaction } from './types';

export function inAnalyticsRange(txs: EnrichedTransaction[], from: string, to: string) {
  return txs.filter((tx) => {
    const day = tx.date.slice(0, 10);
    return (!from || day >= from) && (!to || day <= to);
  });
}

export function clusterPeriod(from: string, to: string, annual: boolean, latestYear?: string) {
  // Annual charts have several buckets. A single cluster graph needs one explicit year.
  if (!from && !to && annual && latestYear) {
    return { from: latestYear + '-01-01', to: latestYear + '-12-31' };
  }
  return { from, to };
}

export function lastDays(days: number, today = new Date()) {
  const localDay = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
  const start = new Date(today);
  start.setDate(start.getDate() - days + 1);
  return [localDay(start), localDay(today)] as const;
}
