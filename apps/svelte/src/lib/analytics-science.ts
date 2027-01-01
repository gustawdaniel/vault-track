import type { Currency } from './types';
import type { EnrichedTransaction } from './types';
import { isTransferCategory, parseCategoryAndProject, roundCurrency } from './engine';
import { EDITORIAL_PALETTE } from './analytics';

function isExpense(t: { amount: number; category?: string }): boolean {
  if (t.amount >= 0) return false;
  if (isTransferCategory(t.category)) return false;
  const { categoryName } = parseCategoryAndProject(t.category);
  if (categoryName.startsWith('Other:Clearing') || categoryName.startsWith('Income')) return false;
  return true;
}

function isIncome(t: { amount: number; category?: string }): boolean {
  if (t.amount <= 0) return false;
  if (isTransferCategory(t.category)) return false;
  const { categoryName } = parseCategoryAndProject(t.category);
  if (categoryName.startsWith('Other:Clearing')) return false;
  return true;
}

function topGroup(cat: string): string {
  if (!cat) return 'Inne';
  const idx = cat.indexOf(':');
  return idx >= 0 ? cat.slice(0, idx) : cat;
}

/** Linear-interpolated quantile on a pre-sorted ascending array. */
export function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return quantile(s, 0.5);
}

/** Median Absolute Deviation (robust dispersion estimator). */
export function madOf(values: number[], med = medianOf(values)): number {
  if (values.length === 0) return 0;
  return medianOf(values.map((v) => Math.abs(v - med)));
}

/* ============================================================================
 * 1. CASHDROID BURN PACE CURVE (Day 1..31 cumulative spend vs historical IQR)
 * ============================================================================ */

export interface BurnPacePoint {
  day: number; // 1..31
  current: number | null; // null for future days in active month
  p25: number;
  median: number;
  p75: number;
}

export interface BurnPaceData {
  targetMonth: string; // YYYY-MM
  currentDay: number;
  baselineMonths: number;
  points: BurnPacePoint[];
  currentTotal: number;
  medianAtCurrentDay: number;
  projectedMonthEnd: number;
  medianMonthEnd: number;
  deltaPct: number | null;
  finding: string;
}

export function buildBurnPaceCurve(
  allScopedTransactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  referenceDate?: string,
): BurnPaceData {
  const expenses = allScopedTransactions.filter(
    (t) => isExpense(t) && /^\d{4}-\d{2}-\d{2}/.test(t.date),
  );
  if (expenses.length === 0) {
    return {
      targetMonth: '',
      currentDay: 1,
      baselineMonths: 0,
      points: [],
      currentTotal: 0,
      medianAtCurrentDay: 0,
      projectedMonthEnd: 0,
      medianMonthEnd: 0,
      deltaPct: null,
      finding: 'Za mało wydatków, aby wyznaczyć krzywą tempa spalania.',
    };
  }

  let latestDate = referenceDate && /^\d{4}-\d{2}-\d{2}/.test(referenceDate) ? referenceDate.slice(0, 10) : '';
  if (!latestDate) {
    for (const t of expenses) {
      const d = t.date.slice(0, 10);
      if (d > latestDate) latestDate = d;
    }
  }
  const targetMonth = latestDate.slice(0, 7);
  const currentDay = Math.min(31, Math.max(1, Number(latestDate.slice(8, 10)) || 1));

  // Group daily totals per YYYY-MM
  const byMonth = new Map<string, number[]>();
  for (const t of expenses) {
    const ym = t.date.slice(0, 7);
    if (ym > targetMonth) continue;
    const dom = Math.min(31, Math.max(1, Number(t.date.slice(8, 10)) || 1));
    let arr = byMonth.get(ym);
    if (!arr) {
      arr = new Array(31).fill(0);
      byMonth.set(ym, arr);
    }
    arr[dom - 1] = arr[dom - 1]! + Math.abs(convert(t.amount, t.currency, baseCurrency));
  }

  // Convert each month's daily array to cumulative
  const cumByMonth = new Map<string, number[]>();
  for (const [ym, daily] of byMonth) {
    const cum: number[] = [];
    let acc = 0;
    for (let i = 0; i < 31; i++) {
      acc += daily[i]!;
      cum.push(acc);
    }
    cumByMonth.set(ym, cum);
  }

  // Pick up to 12 most recent prior months as baseline
  const priorMonths = [...cumByMonth.keys()]
    .filter((ym) => ym < targetMonth)
    .sort()
    .slice(-12);

  const curCum = cumByMonth.get(targetMonth) || new Array(31).fill(0);
  const points: BurnPacePoint[] = [];
  for (let d = 1; d <= 31; d++) {
    const baseVals = priorMonths.map((ym) => cumByMonth.get(ym)![d - 1]!).sort((a, b) => a - b);
    points.push({
      day: d,
      current: d <= currentDay ? roundCurrency(curCum[d - 1]!, baseCurrency) : null,
      p25: roundCurrency(quantile(baseVals, 0.25), baseCurrency),
      median: roundCurrency(quantile(baseVals, 0.5), baseCurrency),
      p75: roundCurrency(quantile(baseVals, 0.75), baseCurrency),
    });
  }

  const currentTotal = points[currentDay - 1]?.current ?? 0;
  const medianAtCurrentDay = points[currentDay - 1]?.median ?? 0;
  const medianMonthEnd = points[30]?.median ?? 0;
  const deltaPct =
    medianAtCurrentDay > 1
      ? Math.round(((currentTotal - medianAtCurrentDay) / medianAtCurrentDay) * 100)
      : null;

  // Pace projection: scale median month-end by current pace ratio (or linear if no baseline)
  const projectedMonthEnd =
    medianAtCurrentDay > 1 && medianMonthEnd > 0
      ? roundCurrency((currentTotal / medianAtCurrentDay) * medianMonthEnd, baseCurrency)
      : roundCurrency((currentTotal / Math.max(1, currentDay)) * 30, baseCurrency);

  let finding: string;
  if (priorMonths.length < 2) {
    finding = `Miesiąc ${targetMonth} (dzień ${currentDay}.) — potrzeba co najmniej 2 wcześniejszych miesięcy, by wyznaczyć korytarz porównawczy p25–p75.`;
  } else if (deltaPct === null) {
    finding = `Dzień ${currentDay}. w ${targetMonth}: brak bazy porównawczej na ten dzień miesiąca.`;
  } else if (currentTotal > (points[currentDay - 1]?.p75 ?? 0) && deltaPct > 8) {
    finding = `Dzień ${currentDay}. (${targetMonth}): wydajesz o +${deltaPct}% szybciej niż mediana z ${priorMonths.length} mies. (powyżej górnego kwartyla p75).`;
  } else if (currentTotal < (points[currentDay - 1]?.p25 ?? 0) && deltaPct < -8) {
    finding = `Dzień ${currentDay}. (${targetMonth}): tempo o ${deltaPct}% niższe niż typowe (poniżej dolnego kwartyla p25 — duży zapas budżetowy).`;
  } else {
    finding = `Dzień ${currentDay}. (${targetMonth}): wydatki mieszczą się w typowym korytarzu p25–p75 (${deltaPct >= 0 ? '+' : ''}${deltaPct}% vs mediana z ${priorMonths.length} mies.).`;
  }

  return {
    targetMonth,
    currentDay,
    baselineMonths: priorMonths.length,
    points,
    currentTotal: roundCurrency(currentTotal, baseCurrency),
    medianAtCurrentDay: roundCurrency(medianAtCurrentDay, baseCurrency),
    projectedMonthEnd,
    medianMonthEnd: roundCurrency(medianMonthEnd, baseCurrency),
    deltaPct,
    finding,
  };
}

/* ============================================================================
 * 2. LEXIDRIFT SCIENTIFIC DRIFT & ROBUST MAD ANOMALY DETECTOR
 * ============================================================================ */

export interface CategoryDriftItem {
  category: string;
  baselineAvg: number; // monthly average in first half
  recentAvg: number; // monthly average in second half
  delta: number;
  deltaPct: number;
  tStat: number;
  significant: boolean; // |t| >= 1.96 & >= 3 months total & meaningful diff
  direction: 'up' | 'down' | 'flat';
}

export interface ExpenseAnomalyItem {
  id: string;
  date: string;
  payee: string;
  category: string;
  amount: number;
  categoryMedian: number;
  zScore: number; // modified MAD z-score
  ratioToMedian: number;
}

export interface DriftAndAnomaliesData {
  baselineMonths: number;
  recentMonths: number;
  drifts: CategoryDriftItem[];
  anomalies: ExpenseAnomalyItem[];
  driftFinding: string;
  anomalyFinding: string;
}

export function buildSpendingDriftAndAnomalies(
  transactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
): DriftAndAnomaliesData {
  const expenses = transactions.filter((t) => isExpense(t) && /^\d{4}-\d{2}-\d{2}/.test(t.date));
  if (expenses.length === 0) {
    return {
      baselineMonths: 0,
      recentMonths: 0,
      drifts: [],
      anomalies: [],
      driftFinding: 'Brak wydatków do analizy dryfu.',
      anomalyFinding: 'Brak transakcji do detekcji anomalii.',
    };
  }

  // --- A. Category Lifestyle Drift (Welch t-test on monthly series: first half vs second half) ---
  const monthSet = new Set<string>();
  const catMonthMap = new Map<string, Map<string, number>>();
  for (const t of expenses) {
    const ym = t.date.slice(0, 7);
    monthSet.add(ym);
    const grp = topGroup(t.categoryName || 'Inne');
    const val = Math.abs(convert(t.amount, t.currency, baseCurrency));
    let mm = catMonthMap.get(grp);
    if (!mm) {
      mm = new Map();
      catMonthMap.set(grp, mm);
    }
    mm.set(ym, (mm.get(ym) || 0) + val);
  }

  const months = [...monthSet].sort();
  const splitIdx = Math.floor(months.length / 2);
  const baseMonths = months.slice(0, splitIdx);
  const recMonths = months.slice(splitIdx);

  const mean = (arr: number[]) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);
  const variance = (arr: number[], m: number) =>
    arr.length > 1 ? arr.reduce((s, v) => s + (v - m) * (v - m), 0) / (arr.length - 1) : 0;

  const drifts: CategoryDriftItem[] = [];
  if (baseMonths.length >= 2 && recMonths.length >= 2) {
    for (const [cat, mm] of catMonthMap) {
      const a = baseMonths.map((ym) => mm.get(ym) || 0);
      const b = recMonths.map((ym) => mm.get(ym) || 0);
      const ma = mean(a);
      const mb = mean(b);
      if (ma < 10 && mb < 10) continue;
      const va = variance(a, ma);
      const vb = variance(b, mb);
      const se = Math.sqrt(va / a.length + vb / b.length);
      const tStat = se > 1e-6 ? (mb - ma) / se : mb !== ma ? Math.sign(mb - ma) * 3 : 0;
      const delta = mb - ma;
      const deltaPct = ma > 1 ? Math.round((delta / ma) * 100) : mb > 0 ? 100 : 0;
      const significant = Math.abs(tStat) >= 1.96 && Math.abs(deltaPct) >= 15;
      drifts.push({
        category: cat,
        baselineAvg: roundCurrency(ma, baseCurrency),
        recentAvg: roundCurrency(mb, baseCurrency),
        delta: roundCurrency(delta, baseCurrency),
        deltaPct,
        tStat: Math.round(tStat * 100) / 100,
        significant,
        direction: delta > 1 ? 'up' : delta < -1 ? 'down' : 'flat',
      });
    }
    drifts.sort((a, b) => Number(b.significant) - Number(a.significant) || Math.abs(b.tStat) - Math.abs(a.tStat));
  }

  // --- B. Robust Outliers via Modified Z-Score (Median + MAD per category, fallback global) ---
  const amountsByGroup = new Map<string, number[]>();
  const allAmounts: number[] = [];
  const enrichedExp = expenses.map((t) => {
    const val = Math.abs(convert(t.amount, t.currency, baseCurrency));
    const grp = topGroup(t.categoryName || 'Inne');
    let arr = amountsByGroup.get(grp);
    if (!arr) {
      arr = [];
      amountsByGroup.set(grp, arr);
    }
    arr.push(val);
    allAmounts.push(val);
    return { t, val, grp };
  });

  const globalMed = medianOf(allAmounts);
  const globalMad = Math.max(madOf(allAmounts, globalMed), 1);
  const groupStats = new Map<string, { med: number; mad: number }>();
  for (const [grp, arr] of amountsByGroup) {
    if (arr.length >= 5) {
      const med = medianOf(arr);
      const mad = madOf(arr, med);
      groupStats.set(grp, { med, mad: mad > 0.5 ? mad : Math.max(med * 0.25, 1) });
    }
  }

  const anomalies: ExpenseAnomalyItem[] = [];
  for (const { t, val, grp } of enrichedExp) {
    const stat = groupStats.get(grp) || { med: globalMed, mad: globalMad };
    if (val <= stat.med * 2.2) continue;
    const zScore = (0.6745 * (val - stat.med)) / Math.max(stat.mad, 1);
    if (zScore >= 3.5) {
      anomalies.push({
        id: t.id,
        date: t.date.slice(0, 10),
        payee: t.payee || t.memo || '(bez opisu)',
        category: t.categoryName || grp,
        amount: roundCurrency(val, baseCurrency),
        categoryMedian: roundCurrency(stat.med, baseCurrency),
        zScore: Math.round(zScore * 10) / 10,
        ratioToMedian: Math.round((val / Math.max(stat.med, 1)) * 10) / 10,
      });
    }
  }
  anomalies.sort((a, b) => b.zScore - a.zScore || b.amount - a.amount);

  const sigUp = drifts.filter((d) => d.significant && d.direction === 'up');
  const sigDown = drifts.filter((d) => d.significant && d.direction === 'down');
  let driftFinding: string;
  if (months.length < 4) {
    driftFinding = `Za krótki okres (${months.length} mies.) na test dryfu — wybierz co najmniej 6M lub 1R, by porównać dwie połowy.`;
  } else if (sigUp.length > 0) {
    const top = sigUp[0]!;
    driftFinding = `Wykryto istotny wzrost w „${top.category}”: +${top.deltaPct}% mies. (t = ${top.tStat > 0 ? '+' : ''}${top.tStat}, p < 0.05)${sigDown.length > 0 ? `, a spadek w „${sigDown[0]!.category}” (${sigDown[0]!.deltaPct}%)` : ''}.`;
  } else if (sigDown.length > 0) {
    const top = sigDown[0]!;
    driftFinding = `Istotny spadek kosztów w „${top.category}”: ${top.deltaPct}% mies. (t = ${top.tStat}, p < 0.05). Brak istotnego dryfu w górę.`;
  } else {
    driftFinding = `Brak istotnego dryfu między pierwszą (${baseMonths.length} mies.) a drugą (${recMonths.length} mies.) połową — wahania mieszczą się w szumie losowym (|t| < 1.96).`;
  }

  const anomalyFinding =
    anomalies.length === 0
      ? 'Brak statystycznych anomalii (wszystkie wydatki mieszczą się poniżej progu |z_MAD| = 3.5).'
      : `Wykryto ${anomalies.length} odstających transakcji (|z_MAD| ≥ 3.5) — największa to „${anomalies[0]!.payee}” (${anomalies[0]!.ratioToMedian}× mediana kategorii).`;

  return {
    baselineMonths: baseMonths.length,
    recentMonths: recMonths.length,
    drifts: drifts.slice(0, 8),
    anomalies: anomalies.slice(0, 8),
    driftFinding,
    anomalyFinding,
  };
}

/* ============================================================================
 * 3. EXPENSE DISTRIBUTION: ECDF, GINI COEFFICIENT & TICKET TIERS
 * ============================================================================ */

export interface EcdfPoint {
  amount: number;
  logAmount: number;
  cdf: number; // 0..1
}

export interface TicketTierItem {
  label: string;
  range: string;
  count: number;
  countShare: number;
  total: number;
  amountShare: number;
  color: string;
}

export interface ExpenseDistributionData {
  count: number;
  total: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  mean: number;
  gini: number; // 0..1
  ecdf: EcdfPoint[];
  tiers: TicketTierItem[];
  finding: string;
}

export function buildExpenseDistribution(
  transactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
): ExpenseDistributionData {
  const vals = transactions
    .filter((t) => isExpense(t))
    .map((t) => Math.abs(convert(t.amount, t.currency, baseCurrency)))
    .filter((v) => v > 0.01)
    .sort((a, b) => a - b);

  if (vals.length === 0) {
    return {
      count: 0,
      total: 0,
      p25: 0,
      p50: 0,
      p75: 0,
      p90: 0,
      p95: 0,
      mean: 0,
      gini: 0,
      ecdf: [],
      tiers: [],
      finding: 'Brak wydatków do analizy rozkładu.',
    };
  }

  const n = vals.length;
  const total = vals.reduce((s, v) => s + v, 0);
  const p25 = roundCurrency(quantile(vals, 0.25), baseCurrency);
  const p50 = roundCurrency(quantile(vals, 0.5), baseCurrency);
  const p75 = roundCurrency(quantile(vals, 0.75), baseCurrency);
  const p90 = roundCurrency(quantile(vals, 0.9), baseCurrency);
  const p95 = roundCurrency(quantile(vals, 0.95), baseCurrency);
  const mean = roundCurrency(total / n, baseCurrency);

  // Gini coefficient: G = (2 * sum(i * x_i) / (n * sum(x_i))) - (n + 1)/n
  let weighted = 0;
  for (let i = 0; i < n; i++) weighted += (i + 1) * vals[i]!;
  const gini = Math.max(0, Math.min(1, Math.round(((2 * weighted) / (n * total) - (n + 1) / n) * 1000) / 1000));

  // Sample up to 60 ECDF points evenly across quantiles for crisp SVG rendering
  const steps = Math.min(60, n);
  const ecdf: EcdfPoint[] = [];
  for (let i = 0; i < steps; i++) {
    const idx = steps === 1 ? 0 : Math.round((i / (steps - 1)) * (n - 1));
    const v = vals[idx]!;
    ecdf.push({
      amount: roundCurrency(v, baseCurrency),
      logAmount: Math.log10(Math.max(1, v)),
      cdf: Math.round(((idx + 1) / n) * 1000) / 1000,
    });
  }

  // Adaptive ticket tiers (PLN-oriented defaults, scaled roughly for EUR/USD)
  const scale = baseCurrency === 'PLN' ? 1 : baseCurrency === 'EUR' || baseCurrency === 'USD' ? 0.25 : 1;
  const t1 = Math.round(30 * scale);
  const t2 = Math.round(150 * scale);
  const t3 = Math.round(600 * scale);
  const tierDefs = [
    { label: 'Mikro', range: `< ${t1}`, max: t1, color: '#059669' },
    { label: 'Codzienne', range: `${t1}–${t2}`, max: t2, color: '#1d4ed8' },
    { label: 'Średnie', range: `${t2}–${t3}`, max: t3, color: '#d97706' },
    { label: 'Duże', range: `> ${t3}`, max: Infinity, color: '#dc2626' },
  ];
  const tierBuckets = tierDefs.map((d) => ({ ...d, count: 0, total: 0 }));
  for (const v of vals) {
    const b = tierBuckets.find((tb) => v < tb.max) || tierBuckets[tierBuckets.length - 1]!;
    b.count += 1;
    b.total += v;
  }
  const tiers: TicketTierItem[] = tierBuckets.map((b) => ({
    label: b.label,
    range: `${b.range} ${baseCurrency}`,
    count: b.count,
    countShare: Math.round((b.count / n) * 1000) / 10,
    total: roundCurrency(b.total, baseCurrency),
    amountShare: Math.round((b.total / total) * 1000) / 10,
    color: b.color,
  }));

  const smallShareCnt = Math.round(((tiers[0]!.count + tiers[1]!.count) / n) * 100);
  const smallShareAmt = Math.round(((tiers[0]!.total + tiers[1]!.total) / total) * 100);
  const finding =
    gini >= 0.65
      ? `Silna koncentracja wydatków (Gini = ${gini.toFixed(2)}): ${smallShareCnt}% transakcji to zakupy < ${t2} ${baseCurrency}, ale stanowią tylko ${smallShareAmt}% kwoty — o budżecie decydują duże wydatki (p90 = ${p90.toLocaleString('pl-PL')} ${baseCurrency}).`
      : `Zrównoważony rozkład (Gini = ${gini.toFixed(2)}): mediana paragonu to ${p50.toLocaleString('pl-PL')} ${baseCurrency}, a codzienne zakupy (< ${t2} ${baseCurrency}) odpowiadają za ${smallShareAmt}% budżetu.`;

  return {
    count: n,
    total: roundCurrency(total, baseCurrency),
    p25,
    p50,
    p75,
    p90,
    p95,
    mean,
    gini,
    ecdf,
    tiers,
    finding,
  };
}

/* ============================================================================
 * 4. MONTE CARLO / EMPIRICAL BOOTSTRAP NET WORTH FORECAST
 * ============================================================================ */

export interface ForecastPoint {
  step: number; // 0 = now, 1..horizon
  label: string;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface BootstrapForecastData {
  horizonMonths: number;
  sampleMonths: number;
  currentNetWorth: number;
  medianMonthlyNet: number;
  iqrMonthlyNet: [number, number];
  probGrowth: number; // 0..100 %
  projectedMedianDelta: number;
  points: ForecastPoint[];
  finding: string;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONTH_SHORT_PL = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];

export function buildBootstrapForecast(
  allScopedTransactions: EnrichedTransaction[],
  currentNetWorth: number,
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  horizonMonths = 12,
  simulations = 300,
): BootstrapForecastData {
  // Compute empirical monthly net cashflows over the last 24 complete/active months
  const monthlyNet = new Map<string, number>();
  let latestYm = '';
  for (const t of allScopedTransactions) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(t.date)) continue;
    const ym = t.date.slice(0, 7);
    if (ym > latestYm) latestYm = ym;
    if (isIncome(t)) {
      monthlyNet.set(ym, (monthlyNet.get(ym) || 0) + convert(t.amount, t.currency, baseCurrency));
    } else if (isExpense(t)) {
      monthlyNet.set(ym, (monthlyNet.get(ym) || 0) - Math.abs(convert(t.amount, t.currency, baseCurrency)));
    }
  }

  const samples = [...monthlyNet.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-24)
    .map(([, v]) => v);

  if (samples.length < 3) {
    return {
      horizonMonths,
      sampleMonths: samples.length,
      currentNetWorth: roundCurrency(currentNetWorth, baseCurrency),
      medianMonthlyNet: 0,
      iqrMonthlyNet: [0, 0],
      probGrowth: 50,
      projectedMedianDelta: 0,
      points: [],
      finding: 'Potrzeba co najmniej 3 miesięcy historii cashflow, by wyliczyć prognozę bootstrap.',
    };
  }

  const sortedSamples = samples.slice().sort((a, b) => a - b);
  const medianMonthlyNet = roundCurrency(quantile(sortedSamples, 0.5), baseCurrency);
  const iqrMonthlyNet: [number, number] = [
    roundCurrency(quantile(sortedSamples, 0.25), baseCurrency),
    roundCurrency(quantile(sortedSamples, 0.75), baseCurrency),
  ];

  // Deterministic seed based on data length & rounded net worth
  const seed = Math.abs(Math.round(currentNetWorth) * 31 + samples.length * 997 + horizonMonths * 13);
  const rng = mulberry32(seed || 42);

  // Run empirical bootstrap trajectories (sampling empirical monthly net cashflows with replacement)
  const trajectoriesByStep: number[][] = Array.from({ length: horizonMonths + 1 }, () => []);
  let growCount = 0;
  for (let s = 0; s < simulations; s++) {
    let val = currentNetWorth;
    trajectoriesByStep[0]!.push(val);
    for (let m = 1; m <= horizonMonths; m++) {
      const idx = Math.floor(rng() * samples.length);
      val += samples[idx]!;
      trajectoriesByStep[m]!.push(val);
    }
    if (val > currentNetWorth) growCount += 1;
  }

  const baseYear = latestYm ? Number(latestYm.slice(0, 4)) : new Date().getFullYear();
  const baseMonth = latestYm ? Number(latestYm.slice(5, 7)) : new Date().getMonth() + 1;

  const points: ForecastPoint[] = trajectoriesByStep.map((vals, step) => {
    const sorted = vals.slice().sort((a, b) => a - b);
    let label = 'Teraz';
    if (step > 0) {
      const totalM = baseYear * 12 + (baseMonth - 1) + step;
      const y = Math.floor(totalM / 12);
      const m = totalM % 12;
      label = `${MONTH_SHORT_PL[m]} '${String(y).slice(2)}`;
    }
    return {
      step,
      label,
      p10: roundCurrency(quantile(sorted, 0.1), baseCurrency),
      p25: roundCurrency(quantile(sorted, 0.25), baseCurrency),
      p50: roundCurrency(quantile(sorted, 0.5), baseCurrency),
      p75: roundCurrency(quantile(sorted, 0.75), baseCurrency),
      p90: roundCurrency(quantile(sorted, 0.9), baseCurrency),
    };
  });

  const endP50 = points[points.length - 1]!.p50;
  const projectedMedianDelta = roundCurrency(endP50 - currentNetWorth, baseCurrency);
  const probGrowth = Math.round((growCount / simulations) * 100);

  const finding = `Na bazie ${samples.length} ostatnich miesięcy (${simulations} ścieżek bootstrap) szansa wzrostu majątku za ${horizonMonths} mies. wynosi ${probGrowth}% (mediana zmiany: ${projectedMedianDelta >= 0 ? '+' : ''}${projectedMedianDelta.toLocaleString('pl-PL')} ${baseCurrency}).`;

  return {
    horizonMonths,
    sampleMonths: samples.length,
    currentNetWorth: roundCurrency(currentNetWorth, baseCurrency),
    medianMonthlyNet,
    iqrMonthlyNet,
    probGrowth,
    projectedMedianDelta,
    points,
    finding,
  };
}

/* ============================================================================
 * 5. LLM-ARCHIVE-STYLE SPENDING TOPIC CLUSTERING & CO-OCCURRENCE GRAPH
 * ============================================================================ */

export interface SpendingCluster {
  id: string;
  name: string;
  dominantGroup: string;
  color: string;
  keywords: string[];
  topPayees: Array<{ name: string; total: number; count: number }>;
  categories: string[];
  total: number;
  share: number;
  txCount: number;
  medianTicket: number;
  regularity: 'stały rytm' | 'okresowy' | 'impulsywny';
  /** Normalized 2D graph position in [0.1..0.9] x [0.12..0.88] */
  x: number;
  y: number;
}

export interface ClusterGraphEdge {
  source: string;
  target: string;
  weight: number; // 0..1 combined semantic + temporal co-occurrence
  sharedWeeks: number;
  kind: 'co-occurrence' | 'semantic';
}

export interface SpendingClustersData {
  clusters: SpendingCluster[];
  edges: ClusterGraphEdge[];
  totalSpend: number;
  finding: string;
}

const STOPWORDS = new Set([
  'platnosc', 'płatność', 'karta', 'kartą', 'blik', 'przelew', 'zakup', 'operacji', 'transakcji',
  'data', 'polska', 'warszawa', 'krakow', 'kraków', 'gdansk', 'gdańsk', 'wroclaw', 'wrocław',
  'poznan', 'poznań', 'lodz', 'łódź', 'sp', 'zoo', 'spolka', 'spółka', 'ul', 'al', 'pl', 'com',
  'www', 'https', 'http', 'online', 'pay', 'payu', 'przelewy24', 'tpay', 'autopay', 'google',
  'apple', 'visa', 'mastercard', 'atm', 'pos', 'nr', 'ref', 'fv', 'faktura', 'za', 'od', 'do',
  'na', 'w', 'z', 'i', 'dla', 'oraz', 'the', 'and', 'for', 'with', 'from', 'payment', 'purchase',
  'other', 'inne', 'bez', 'kategorii', 'pln', 'eur', 'usd',
]);

function normalizeTokenText(raw: string): string[] {
  const cleaned = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s:_-]+/g, ' ')
    .replace(/[:_-]+/g, ' ');
  const out: string[] = [];
  for (const tok of cleaned.split(/\s+/)) {
    if (tok.length < 3) continue;
    if (/^\d+$/.test(tok)) continue;
    if (STOPWORDS.has(tok)) continue;
    out.push(tok);
  }
  return out;
}

function isoWeekKey(dateStr: string): string {
  const d = new Date(`${dateStr.slice(0, 10)}T12:00:00Z`);
  const dayNum = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayNum + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function cosineSim(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    const bv = b.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of b.values()) nb += v * v;
  if (na <= 0 || nb <= 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function titleCase(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Auto-discovers spending "topic clusters" (inspired by llm-archive HDBSCAN topics) using:
 * 1) Merchant + memo + category TF-IDF vectors (plus log-amount behavioral tier)
 * 2) Cosine-density greedy medoid clustering to merge related payees/habits
 * 3) Temporal co-occurrence & semantic graph edges + deterministic spring layout for Knowledge Graph visualization
 */
export function buildSpendingClusters(
  transactions: EnrichedTransaction[],
  baseCurrency: Currency,
  convert: (amount: number, from: Currency, to: Currency) => number,
  maxClusters = 12,
): SpendingClustersData {
  const expenses = transactions.filter((t) => isExpense(t) && /^\d{4}-\d{2}-\d{2}/.test(t.date));
  if (expenses.length === 0) {
    return {
      clusters: [],
      edges: [],
      totalSpend: 0,
      finding: 'Brak wydatków do odkrycia klastrów nawyków.',
    };
  }

  // Step 1: Aggregate into merchant-category micro-documents (fast & semantically clean even on 10k txs)
  interface MicroDoc {
    key: string;
    payees: Map<string, { total: number; count: number }>;
    category: string;
    group: string;
    total: number;
    amounts: number[];
    dates: string[];
    weeks: Set<string>;
    rawTokens: Map<string, number>;
    tfidf: Map<string, number>;
  }

  const docsMap = new Map<string, MicroDoc>();
  let totalSpend = 0;

  for (const t of expenses) {
    const val = Math.abs(convert(t.amount, t.currency, baseCurrency));
    totalSpend += val;
    const payee = (t.payee || t.memo || 'Inny odbiorca').trim() || 'Inny odbiorca';
    const cat = t.categoryName || 'Inne';
    const grp = topGroup(cat);
    const normPayee = normalizeTokenText(payee).slice(0, 2).join(' ') || payee.toLowerCase().slice(0, 16);
    const docKey = `${normPayee}::${cat}`;

    let doc = docsMap.get(docKey);
    if (!doc) {
      doc = {
        key: docKey,
        payees: new Map(),
        category: cat,
        group: grp,
        total: 0,
        amounts: [],
        dates: [],
        weeks: new Set(),
        rawTokens: new Map(),
        tfidf: new Map(),
      };
      docsMap.set(docKey, doc);
    }
    // TF-IDF groups aliases by token prefix, but each recipient keeps its own amount.
    const recipient = doc.payees.get(payee) ?? { total: 0, count: 0 };
    recipient.total += val;
    recipient.count++;
    doc.payees.set(payee, recipient);
    doc.total += val;
    doc.amounts.push(val);
    doc.dates.push(t.date.slice(0, 10));
    doc.weeks.add(isoWeekKey(t.date));

    // Weight payee tokens highest, memo tokens medium, category tokens structural
    for (const tok of normalizeTokenText(payee)) {
      doc.rawTokens.set(tok, (doc.rawTokens.get(tok) || 0) + 2.2);
    }
    if (t.memo) {
      for (const tok of normalizeTokenText(t.memo)) {
        doc.rawTokens.set(tok, (doc.rawTokens.get(tok) || 0) + 1.0);
      }
    }
    for (const tok of normalizeTokenText(cat)) {
      doc.rawTokens.set(`cat:${tok}`, (doc.rawTokens.get(`cat:${tok}`) || 0) + 1.6);
    }
  }

  const docs = [...docsMap.values()].sort((a, b) => b.total - a.total);

  // Add log-amount behavioral feature so micro-purchases and major bills separate naturally
  for (const doc of docs) {
    const med = medianOf(doc.amounts);
    const tier = med < 40 ? 'tier:micro' : med < 200 ? 'tier:daily' : med < 700 ? 'tier:mid' : 'tier:large';
    doc.rawTokens.set(tier, 0.9);
  }

  // Step 2: Compute TF-IDF vectors
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const tok of doc.rawTokens.keys()) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
  }
  const N = docs.length;
  for (const doc of docs) {
    let sum = 0;
    for (const v of doc.rawTokens.values()) sum += v;
    for (const [tok, cnt] of doc.rawTokens) {
      const tf = cnt / Math.max(1, sum);
      const idf = Math.log((N + 1) / ((df.get(tok) || 1) + 1)) + 1;
      doc.tfidf.set(tok, tf * idf);
    }
  }

  // Step 3: Density-guided greedy cosine clustering (seed from highest-spend micro-docs)
  interface RawCluster {
    centroid: Map<string, number>;
    docs: MicroDoc[];
    total: number;
  }

  const rawClusters: RawCluster[] = [];
  const SIM_THRESHOLD = 0.24;

  for (const doc of docs) {
    let bestIdx = -1;
    let bestSim = SIM_THRESHOLD;
    for (let i = 0; i < rawClusters.length; i++) {
      const sim = cosineSim(doc.tfidf, rawClusters[i]!.centroid);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const cl = rawClusters[bestIdx]!;
      cl.docs.push(doc);
      cl.total += doc.total;
      // Spend-weighted centroid update
      const w = Math.log1p(doc.total);
      for (const [tok, v] of doc.tfidf) {
        cl.centroid.set(tok, (cl.centroid.get(tok) || 0) + v * w);
      }
    } else if (rawClusters.length < maxClusters) {
      const centroid = new Map<string, number>();
      const w = Math.log1p(doc.total);
      for (const [tok, v] of doc.tfidf) centroid.set(tok, v * w);
      rawClusters.push({ centroid, docs: [doc], total: doc.total });
    } else {
      // Attach tail documents to closest existing cluster by category or cosine
      let fallbackIdx = 0;
      let fallbackSim = -1;
      for (let i = 0; i < rawClusters.length; i++) {
        const sim = cosineSim(doc.tfidf, rawClusters[i]!.centroid);
        if (sim > fallbackSim) {
          fallbackSim = sim;
          fallbackIdx = i;
        }
      }
      const cl = rawClusters[fallbackIdx]!;
      cl.docs.push(doc);
      cl.total += doc.total;
    }
  }

  rawClusters.sort((a, b) => b.total - a.total);

  // Step 4: Synthesize human-readable topic titles, keywords, regularity & color
  const groupColorMap = new Map<string, string>();
  let nextColorIdx = 0;

  const clusterWeeks: Array<Set<string>> = [];
  const clusters: SpendingCluster[] = rawClusters.map((rc, idx) => {
    const groupTotals = new Map<string, number>();
    const catTotals = new Map<string, number>();
    const payeeAgg = new Map<string, { total: number; count: number }>();
    const allAmounts: number[] = [];
    const allDates: string[] = [];
    const weeks = new Set<string>();
    const kwScores = new Map<string, number>();

    for (const d of rc.docs) {
      groupTotals.set(d.group, (groupTotals.get(d.group) || 0) + d.total);
      catTotals.set(d.category, (catTotals.get(d.category) || 0) + d.total);
      for (const [name, part] of d.payees) {
        const pa = payeeAgg.get(name) ?? { total: 0, count: 0 };
        pa.total += part.total;
        pa.count += part.count;
        payeeAgg.set(name, pa);
      }
      for (const a of d.amounts) allAmounts.push(a);
      for (const dt of d.dates) allDates.push(dt);
      for (const w of d.weeks) weeks.add(w);

      for (const [tok, v] of d.tfidf) {
        if (tok.startsWith('tier:')) continue;
        const cleanTok = tok.startsWith('cat:') ? tok.slice(4) : tok;
        kwScores.set(cleanTok, (kwScores.get(cleanTok) || 0) + v * Math.log1p(d.total));
      }
    }
    clusterWeeks.push(weeks);

    const dominantGroup = [...groupTotals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Inne';
    if (!groupColorMap.has(dominantGroup)) {
      groupColorMap.set(dominantGroup, EDITORIAL_PALETTE[nextColorIdx % (EDITORIAL_PALETTE.length - 1)]!);
      nextColorIdx += 1;
    }

    const topCats = [...catTotals.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
    const topPayees = [...payeeAgg.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, 5)
      .map(([name, s]) => ({ name, total: roundCurrency(s.total, baseCurrency), count: s.count }));

    const keywords = [...kwScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k)
      .slice(0, 6);

    // Synthesize crisp topic name: Subcategory / Dominant Group + top merchant or keyword
    const leadCat = topCats[0] || dominantGroup;
    const catShort = leadCat.includes(':') ? leadCat.split(':')[1]! : leadCat;
    const leadPayee = topPayees[0]?.name.split(/\s+/).slice(0, 2).join(' ') || '';
    const name =
      topPayees.length === 1
        ? `${titleCase(catShort)} · ${leadPayee}`
        : leadPayee && !catShort.toLowerCase().includes(leadPayee.toLowerCase())
          ? `${titleCase(catShort)} (${leadPayee}${topPayees.length > 1 ? ` +${topPayees.length - 1}` : ''})`
          : `${titleCase(dominantGroup)} · ${titleCase(catShort)}`;

    // Regularity from inter-arrival day CV (coefficient of variation)
    const sortedDates = [...new Set(allDates)].sort();
    let regularity: SpendingCluster['regularity'] = 'impulsywny';
    if (sortedDates.length >= 4) {
      const gaps: number[] = [];
      for (let i = 1; i < sortedDates.length; i++) {
        const g = (Date.parse(`${sortedDates[i]!}T00:00:00Z`) - Date.parse(`${sortedDates[i - 1]!}T00:00:00Z`)) / 86_400_000;
        if (g > 0) gaps.push(g);
      }
      const meanGap = gaps.reduce((s, v) => s + v, 0) / Math.max(1, gaps.length);
      const sdGap = Math.sqrt(gaps.reduce((s, v) => s + (v - meanGap) ** 2, 0) / Math.max(1, gaps.length));
      const cv = meanGap > 0 ? sdGap / meanGap : 2;
      if (cv <= 0.65 || meanGap <= 7) regularity = 'stały rytm';
      else if (cv <= 1.25) regularity = 'okresowy';
    } else if (sortedDates.length >= 2) {
      regularity = 'okresowy';
    }

    return {
      id: `cl-${idx}`,
      name,
      dominantGroup,
      color: groupColorMap.get(dominantGroup)!,
      keywords,
      topPayees,
      categories: topCats.slice(0, 4),
      total: roundCurrency(rc.total, baseCurrency),
      share: totalSpend > 0 ? Math.round((rc.total / totalSpend) * 1000) / 10 : 0,
      txCount: allAmounts.length,
      medianTicket: roundCurrency(medianOf(allAmounts), baseCurrency),
      regularity,
      x: 0.5,
      y: 0.5,
    };
  });

  // Step 5: Compute graph edges (semantic TF-IDF similarity + Jaccard weekly co-occurrence)
  const edges: ClusterGraphEdge[] = [];
  for (let i = 0; i < clusters.length; i++) {
    for (let j = i + 1; j < clusters.length; j++) {
      const sem = cosineSim(rawClusters[i]!.centroid, rawClusters[j]!.centroid);
      const wi = clusterWeeks[i]!;
      const wj = clusterWeeks[j]!;
      let shared = 0;
      for (const w of wi) if (wj.has(w)) shared += 1;
      const union = wi.size + wj.size - shared;
      const jaccard = union > 0 ? shared / union : 0;
      const weight = Math.round(Math.max(sem, jaccard * 0.85) * 100) / 100;
      if (weight >= 0.16 && (shared >= 2 || sem >= 0.18)) {
        edges.push({
          source: clusters[i]!.id,
          target: clusters[j]!.id,
          weight,
          sharedWeeks: shared,
          kind: sem >= jaccard * 0.85 ? 'semantic' : 'co-occurrence',
        });
      }
    }
  }
  edges.sort((a, b) => b.weight - a.weight);
  const keptEdges = edges.slice(0, Math.min(28, clusters.length * 3));

  // Step 6: Deterministic Fruchterman-Reingold-inspired 2D spring layout
  const nC = clusters.length;
  for (let i = 0; i < nC; i++) {
    const angle = (i / Math.max(1, nC)) * Math.PI * 2 - Math.PI / 2;
    const rad = i === 0 ? 0.08 : 0.34;
    clusters[i]!.x = 0.5 + Math.cos(angle) * rad;
    clusters[i]!.y = 0.5 + Math.sin(angle) * rad * 0.85;
  }

  const idxById = new Map(clusters.map((c, i) => [c.id, i]));
  for (let iter = 0; iter < 55; iter++) {
    const dx = new Array(nC).fill(0);
    const dy = new Array(nC).fill(0);
    const step = 0.06 * (1 - iter / 60);

    // Repulsion between all pairs
    for (let i = 0; i < nC; i++) {
      for (let j = i + 1; j < nC; j++) {
        const vx = clusters[i]!.x - clusters[j]!.x;
        const vy = clusters[i]!.y - clusters[j]!.y;
        const dist = Math.max(0.04, Math.hypot(vx, vy));
        const force = 0.022 / (dist * dist);
        const fx = (vx / dist) * force;
        const fy = (vy / dist) * force;
        dx[i] += fx;
        dy[i] += fy;
        dx[j] -= fx;
        dy[j] -= fy;
      }
    }

    // Attraction along edges
    for (const e of keptEdges) {
      const i = idxById.get(e.source)!;
      const j = idxById.get(e.target)!;
      const vx = clusters[j]!.x - clusters[i]!.x;
      const vy = clusters[j]!.y - clusters[i]!.y;
      const dist = Math.max(0.04, Math.hypot(vx, vy));
      const force = dist * dist * (0.4 + e.weight);
      const fx = (vx / dist) * force;
      const fy = (vy / dist) * force;
      dx[i] += fx;
      dy[i] += fy;
      dx[j] -= fx;
      dy[j] -= fy;
    }

    // Gentle gravity toward center
    for (let i = 0; i < nC; i++) {
      dx[i] += (0.5 - clusters[i]!.x) * 0.25;
      dy[i] += (0.5 - clusters[i]!.y) * 0.25;
      const mag = Math.hypot(dx[i]!, dy[i]!);
      if (mag > 0) {
        const move = Math.min(mag, step);
        clusters[i]!.x = Math.max(0.11, Math.min(0.89, clusters[i]!.x + (dx[i]! / mag) * move));
        clusters[i]!.y = Math.max(0.14, Math.min(0.86, clusters[i]!.y + (dy[i]! / mag) * move));
      }
    }
  }

  const topCluster = clusters[0];
  const steadyCount = clusters.filter((c) => c.regularity === 'stały rytm').length;
  const finding = topCluster
    ? `Odkryto ${clusters.length} klastrów nawyków (${keptEdges.length} powiązań). Dominuje „${topCluster.name}” (${topCluster.share}% wydatków), a ${steadyCount} klastry mają stały rytm zakupowy.`
    : 'Brak klastrów do wyświetlenia.';

  return {
    clusters,
    edges: keptEdges,
    totalSpend: roundCurrency(totalSpend, baseCurrency),
    finding,
  };
}
