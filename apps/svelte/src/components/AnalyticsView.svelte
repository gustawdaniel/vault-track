<script lang="ts">
  import {
    buildCashflowSankey,
    buildCategoryBreakdown,
    buildCategoryEvolution,
    buildCurrencyAllocation,
    buildLargestExpenses,
    buildMonthlySeasonality,
    buildNetWorthSeries,
    buildSankeyGroupDrilldown,
    buildSpendingHeatmap,
    buildTopPayees,
    buildWeekdaySpending,
    detectRecurringExpenses,
    EDITORIAL_PALETTE,
    fmtCompactAxis,
    formatBenchmarkAmount,
    type SpendingHeatmapDay,
  } from '../lib/analytics';
  import { inAnalyticsRange, lastDays } from '../lib/analytics-range';
  import AnalyticsScienceSection from './AnalyticsScienceSection.svelte';
  import {
    buildCashflowAnalytics,
    formatMoney,
    type AnalyticsGrouping,
    type ComputedAccountWithMeta,
  } from '../lib/engine';
  import type {
    Account,
    AnalyticsBenchmarkUnit,
    Currency,
    CurrencyHistoryData,
    EnrichedTransaction,
    Transaction,
  } from '../lib/types';

  interface Props {
    accounts: Account[];
    accountsWithMeta: ComputedAccountWithMeta[];
    allTransactions: Transaction[];
    scopedTransactions: EnrichedTransaction[];
    selectedAccountIds: string[];
    presetLabel: string;
    baseCurrency: Currency;
    dateFrom: string;
    dateTo: string;
    grouping: AnalyticsGrouping;
    usdRates: Record<string, number>;
    history: CurrencyHistoryData | null;
    convertCurrency: (amount: number, from: Currency, to: Currency) => number;
    onSetDateRange: (from: string, to: string) => void;
    onSetGrouping: (g: AnalyticsGrouping) => void;
    onDrillCategory: (category: string) => void;
    onCluster: (name:string,ids:string[],from:string,to:string)=>void;
    onDrillPayee: (payee: string) => void;
  }

  let {
    accounts,
    accountsWithMeta,
    allTransactions,
    scopedTransactions,
    selectedAccountIds,
    presetLabel,
    baseCurrency,
    dateFrom,
    dateTo,
    grouping,
    usdRates,
    history,
    convertCurrency,
    onSetDateRange,
    onSetGrouping,
    onDrillCategory,
    onCluster,
    onDrillPayee,
  }: Props = $props();

  let benchmark = $state<AnalyticsBenchmarkUnit>('nominal');
  let selectedNwIdx = $state<number | null>(null);
  let selectedCashIdx = $state<number | null>(null);
  let selectedEvoIdx = $state<number | null>(null);
  let selectedDonutIdx = $state<number | null>(null);
  let selectedSavIdx = $state<number | null>(null);
  let selectedHeatDay = $state<SpendingHeatmapDay | null>(null);
  let hoveredSankey = $state<string | null>(null);
  let sankeyFocusGroup = $state<string | null>(null);
  let anSection = $state<'all' | 'core' | 'clusters' | 'lab'>('all');
  let evoScale = $state<'abs' | 'pct'>('abs');
  let evoMode = $state<'group' | 'detail'>('group');
  let evoChartType = $state<'bars' | 'area'>('bars');
  let donutMode = $state<'group' | 'detail'>('group');

  // Responsive container widths so SVGs fill 100% edge-to-edge on desktop without centering
  let evoWrapW = $state(920);
  let sankeyWrapW = $state(920);
  let nwWrapW = $state(520);

  const convertBaseToPln = (val: number) => convertCurrency(val, baseCurrency, 'PLN');

  const QUICK_RANGES: Array<{ id: string; label: string; days: number | null }> = [
    { id: '7d', label: '7D', days: 7 },
    { id: '30d', label: '30D', days: 30 },
    { id: '90d', label: '3M', days: 90 },
    { id: '180d', label: '6M', days: 180 },
    { id: '365d', label: '1R', days: 365 },
    { id: '730d', label: '2R', days: 730 },
    { id: 'all', label: 'Wszystko', days: null },
  ];

  let activeQuickId = $derived.by(() => {
    if (!dateFrom && !dateTo) return 'all';
    if (!dateFrom || !dateTo) return '';
    const diff =
      Math.round((Date.parse(`${dateTo}T00:00:00Z`) - Date.parse(`${dateFrom}T00:00:00Z`)) / 86_400_000) + 1;
    const match = QUICK_RANGES.find((r) => r.days !== null && Math.abs(r.days - diff) <= 2);
    return match ? match.id : '';
  });

  function setQuickDays(days: number | null) {
    selectedNwIdx = null;
    selectedCashIdx = null;
    selectedEvoIdx = null;
    selectedSavIdx = null;
    selectedHeatDay = null;
    if (days === null) {
      onSetDateRange('', '');
      return;
    }
    onSetDateRange(...lastDays(days));
  }

  const GROUPING_DESC: Record<string, string> = {
    day: 'słupki dzienne',
    week: 'słupki tygodniowe',
    month: 'słupki miesięczne',
    quarter: 'słupki kwartalne',
    year: 'słupki roczne',
  };

  let rangedTransactions = $derived(inAnalyticsRange(scopedTransactions, dateFrom, dateTo));

  let cashflow = $derived(
    buildCashflowAnalytics(
      rangedTransactions,
      baseCurrency,
      dateFrom,
      dateTo,
      grouping,
      convertCurrency,
      48,
    ),
  );

  let netWorthSeries = $derived(
    buildNetWorthSeries(
      accounts,
      allTransactions,
      selectedAccountIds,
      baseCurrency,
      history?.rates,
      usdRates,
      dateFrom,
      dateTo,
      48,
    ),
  );

  let categories = $derived(
    buildCategoryBreakdown(scopedTransactions, baseCurrency, convertCurrency, dateFrom, dateTo),
  );

  // Donut items (grouped top-level or detailed subcategories)
  let donutItems = $derived.by(() => {
    if (donutMode === 'detail') {
      const top = categories.slice(0, 7).map((c, i) => ({
        category: c.category,
        drill: c.category === 'Bez kategorii' ? '' : c.category,
        amount: c.amount,
        share: c.share,
        deltaPct: c.deltaPct,
        color: EDITORIAL_PALETTE[i % (EDITORIAL_PALETTE.length - 1)]!,
      }));
      const rest = categories.slice(7);
      if (rest.length > 0) {
        const restAmt = rest.reduce((s, r) => s + r.amount, 0);
        const restShare = Math.round(rest.reduce((s, r) => s + r.share, 0) * 10) / 10;
        top.push({
          category: 'Inne',
          drill: '',
          amount: restAmt,
          share: restShare,
          deltaPct: null,
          color: EDITORIAL_PALETTE[EDITORIAL_PALETTE.length - 1]!,
        });
      }
      return top;
    }

    const grouped = new Map<string, { amount: number; prev: number }>();
    let total = 0;
    for (const c of categories) {
      const topName = c.category.includes(':') ? c.category.split(':')[0]! : c.category;
      const g = grouped.get(topName) || { amount: 0, prev: 0 };
      g.amount += c.amount;
      g.prev += c.prevAmount;
      grouped.set(topName, g);
      total += c.amount;
    }
    const sorted = [...grouped.entries()].sort((a, b) => b[1].amount - a[1].amount);
    const head = sorted.slice(0, 7).map(([name, g], i) => ({
      category: name,
      drill: name === 'Bez kategorii' ? '' : name,
      amount: g.amount,
      share: total > 0 ? Math.round((g.amount / total) * 1000) / 10 : 0,
      deltaPct: g.prev > 0.01 ? Math.round(((g.amount - g.prev) / g.prev) * 100) : null,
      color: EDITORIAL_PALETTE[i % (EDITORIAL_PALETTE.length - 1)]!,
    }));
    const tail = sorted.slice(7);
    if (tail.length > 0) {
      const amt = tail.reduce((s, [, g]) => s + g.amount, 0);
      head.push({
        category: 'Inne',
        drill: '',
        amount: amt,
        share: total > 0 ? Math.round((amt / total) * 1000) / 10 : 0,
        deltaPct: null,
        color: EDITORIAL_PALETTE[EDITORIAL_PALETTE.length - 1]!,
      });
    }
    return head;
  });

  const DONUT_R = 64;
  const DONUT_C = 2 * Math.PI * DONUT_R;
  let donutTotal = $derived(donutItems.reduce((s, d) => s + d.amount, 0));
  let donutSlices = $derived.by(() => {
    let offset = 0;
    return donutItems.map((item, idx) => {
      const frac = donutTotal > 0 ? item.amount / donutTotal : 0;
      const len = frac * DONUT_C;
      const slice = {
        ...item,
        idx,
        dashArray: `${Math.max(0, len - 1.5).toFixed(2)} ${(DONUT_C - Math.max(0, len - 1.5)).toFixed(2)}`,
        dashOffset: (-offset).toFixed(2),
      };
      offset += len;
      return slice;
    });
  });

  let activeDonutSlice = $derived(
    selectedDonutIdx !== null && selectedDonutIdx < donutSlices.length
      ? donutSlices[selectedDonutIdx]!
      : null,
  );

  // Adaptive Category Evolution (continuous buckets: day/week/month/quarter/year!)
  let evolution = $derived(
    buildCategoryEvolution(
      rangedTransactions,
      baseCurrency,
      convertCurrency,
      grouping,
      evoMode,
      6,
      40,
      dateFrom,
      dateTo,
    ),
  );

  let EVO_W = $derived(Math.max(460, Math.round(evoWrapW)));
  const EVO_H = 230;
  const EVO_PAD_L = 46;
  const EVO_PAD_R = 12;
  const EVO_PAD_T = 12;
  const EVO_PAD_B = 26;
  let evoGeometry = $derived.by(() => {
    const periods = evolution.periods;
    const cats = evolution.categories;
    const plotW = EVO_W - EVO_PAD_L - EVO_PAD_R;
    const plotH = EVO_H - EVO_PAD_T - EVO_PAD_B;
    if (periods.length === 0 || cats.length === 0) {
      return {
        colW: 10,
        xs: [] as number[],
        bars: [] as Array<{ i: number; x: number; w: number; segments: Array<{ name: string; color: string; y: number; h: number }> }>,
        layers: [] as Array<{ name: string; color: string; path: string }>,
        yTicks: [] as Array<{ y: number; label: string }>,
      };
    }

    const stepW = plotW / periods.length;
    const barW = Math.max(4, Math.min(48, stepW * 0.74));
    const xs = periods.map((_, i) => EVO_PAD_L + stepW * i + stepW / 2);

    const maxY = evoScale === 'pct' ? 100 : (evolution.maxPeriodTotal || 1);
    const yTicks = [0, 0.5, 1].map((frac) => ({
      y: EVO_PAD_T + plotH * (1 - frac),
      label: evoScale === 'pct' ? `${Math.round(frac * 100)}%` : fmtCompactAxis(maxY * frac),
    }));

    // Stacked Bars geometry
    const bars = periods.map((p, i) => {
      const denom = evoScale === 'pct' ? (p.total || 1) : (evolution.maxPeriodTotal || 1);
      let accY = EVO_PAD_T + plotH;
      const segments: Array<{ name: string; color: string; y: number; h: number }> = [];
      for (const cat of cats) {
        const val = p.values[cat.name] || 0;
        if (val <= 0) continue;
        const h = Math.max(1, (val / denom) * plotH);
        const y = accY - h;
        segments.push({ name: cat.name, color: cat.color, y, h });
        accY = y;
      }
      return { i, x: xs[i]! - barW / 2, w: barW, segments };
    });

    // Stacked Area geometry (when user toggles to 'area')
    const cumBottom = periods.map(() => 0);
    const layers: Array<{ name: string; color: string; path: string }> = [];
    for (const cat of cats) {
      const topPts: Array<[number, number]> = [];
      const botPts: Array<[number, number]> = [];
      for (let i = 0; i < periods.length; i++) {
        const p = periods[i]!;
        const rawVal = p.values[cat.name] || 0;
        const denom = evoScale === 'pct' ? (p.total || 1) : (evolution.maxPeriodTotal || 1);
        const normBot = cumBottom[i]! / denom;
        const normTop = (cumBottom[i]! + rawVal) / denom;
        cumBottom[i] = cumBottom[i]! + rawVal;
        topPts.push([xs[i]!, EVO_PAD_T + plotH * (1 - normTop)]);
        botPts.push([xs[i]!, EVO_PAD_T + plotH * (1 - normBot)]);
      }
      if (periods.length === 1) {
        const x = xs[0]!;
        layers.push({
          name: cat.name,
          color: cat.color,
          path: `M ${x - 20} ${topPts[0]![1]} L ${x + 20} ${topPts[0]![1]} L ${x + 20} ${botPts[0]![1]} L ${x - 20} ${botPts[0]![1]} Z`,
        });
      } else {
        const dTop = topPts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
        const dBot = botPts.slice().reverse().map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
        layers.push({ name: cat.name, color: cat.color, path: `${dTop} ${dBot} Z` });
      }
    }

    return { colW: stepW, xs, bars, layers, yTicks };
  });

  let activeEvoPeriod = $derived(
    evolution.periods.length === 0
      ? null
      : evolution.periods[
          selectedEvoIdx !== null && selectedEvoIdx < evolution.periods.length
            ? selectedEvoIdx
            : evolution.periods.length - 1
        ]!,
  );

  // Sankey cashflow diagram (with interactive subcategory drill-down)
  let sankey = $derived(buildCashflowSankey(rangedTransactions, baseCurrency, convertCurrency));
  let sankeyDrill = $derived(
    sankeyFocusGroup
      ? buildSankeyGroupDrilldown(rangedTransactions, sankeyFocusGroup, baseCurrency, convertCurrency)
      : null,
  );
  let SK_W = $derived(Math.max(580, Math.round(sankeyWrapW)));
  const SK_H = 275;
  const SK_TOP = 20;
  const SK_BOT = 14;

  const bezierBand = (x0: number, y0t: number, y0b: number, x1: number, y1t: number, y1b: number) => {
    const mx = (x0 + x1) / 2;
    return `M ${x0} ${y0t.toFixed(1)} C ${mx} ${y0t.toFixed(1)}, ${mx} ${y1t.toFixed(1)}, ${x1} ${y1t.toFixed(1)} L ${x1} ${y1b.toFixed(1)} C ${mx} ${y1b.toFixed(1)}, ${mx} ${y0b.toFixed(1)}, ${x0} ${y0b.toFixed(1)} Z`;
  };

  let sankeyLayout = $derived.by(() => {
    if (sankey.totalFlow <= 0) {
      return { left: [], right: [], centerX: SK_W / 2 - 6, centerW: 12, centerY: SK_TOP, centerH: 100, linksLeft: [], linksRight: [] };
    }
    const usableH = SK_H - SK_TOP - SK_BOT;
    const gap = 8;
    const sidePad = Math.min(185, Math.max(138, Math.round(SK_W * 0.19)));

    const layoutColumn = (items: typeof sankey.sources, x: number) => {
      const totalGap = Math.max(0, items.length - 1) * gap;
      const avail = Math.max(40, usableH - totalGap);
      let y = SK_TOP;
      return items.map((item) => {
        const h = Math.max(12, (item.amount / sankey.totalFlow) * avail);
        const node = { ...item, x, y, h };
        y += h + gap;
        return node;
      });
    };

    const left = layoutColumn(sankey.sources, sidePad);
    const right = layoutColumn(sankey.targets, SK_W - sidePad - 12);

    const centerX = SK_W / 2 - 6;
    const centerW = 12;
    const centerH = Math.min(usableH, Math.max(84, usableH * 0.84));
    const centerY = SK_TOP + (usableH - centerH) / 2;

    let cyLeft = centerY;
    const linksLeft = left.map((n) => {
      const ch = (n.amount / sankey.totalFlow) * centerH;
      const path = bezierBand(n.x + 12, n.y, n.y + n.h, centerX, cyLeft, cyLeft + ch);
      cyLeft += ch;
      return { key: `L-${n.name}`, node: n, path };
    });

    let cyRight = centerY;
    const linksRight = right.map((n) => {
      const ch = (n.amount / sankey.totalFlow) * centerH;
      const path = bezierBand(centerX + centerW, cyRight, cyRight + ch, n.x, n.y, n.y + n.h);
      cyRight += ch;
      return { key: `R-${n.name}`, node: n, path };
    });

    return { left, right, centerX, centerW, centerY, centerH, linksLeft, linksRight };
  });

  // 3-column Sankey drill-down layout: Focused Group -> Subcategories -> Top Payees
  let sankeyDrillLayout = $derived.by(() => {
    if (!sankeyDrill || sankeyDrill.total <= 0) return null;
    const usableH = SK_H - SK_TOP - SK_BOT;
    const gap = 8;
    const leftX = Math.min(165, Math.max(118, Math.round(SK_W * 0.16)));
    const midX = Math.round(SK_W * 0.5) - 6;
    const rightX = SK_W - Math.min(195, Math.max(145, Math.round(SK_W * 0.21)));

    const groupH = Math.min(usableH, Math.max(90, usableH * 0.82));
    const groupY = SK_TOP + (usableH - groupH) / 2;

    const layoutList = <T extends { amount: number }>(items: T[], x: number) => {
      const totalGap = Math.max(0, items.length - 1) * gap;
      const avail = Math.max(40, usableH - totalGap);
      let y = SK_TOP;
      return items.map((it) => {
        const h = Math.max(12, (it.amount / sankeyDrill.total) * avail);
        const node = { ...it, x, y, h };
        y += h + gap;
        return node;
      });
    };

    const subs = layoutList(sankeyDrill.subcategories, midX);
    const payees = layoutList(sankeyDrill.payees, rightX);

    let gCursor = groupY;
    const linksGroupToSub = subs.map((sub, i) => {
      const gh = (sub.amount / sankeyDrill.total) * groupH;
      const path = bezierBand(leftX + 12, gCursor, gCursor + gh, sub.x, sub.y, sub.y + sub.h);
      gCursor += gh;
      return { key: `GS-${i}`, sub, path };
    });

    const subCursors = subs.map((s) => s.y);
    const payeeCursors = payees.map((p) => p.y);
    const linksSubToPayee = sankeyDrill.links.map((l, i) => {
      const sNode = subs[l.subIndex]!;
      const pNode = payees[l.payeeIndex]!;
      const sh = (l.amount / Math.max(0.01, sNode.amount)) * sNode.h;
      const ph = (l.amount / Math.max(0.01, pNode.amount)) * pNode.h;
      const sy = subCursors[l.subIndex]!;
      const py = payeeCursors[l.payeeIndex]!;
      subCursors[l.subIndex] = sy + sh;
      payeeCursors[l.payeeIndex] = py + ph;
      const path = bezierBand(sNode.x + 12, sy, sy + sh, pNode.x, py, py + ph);
      return { key: `SP-${i}`, sub: sNode, payee: pNode, amount: l.amount, color: l.color, path };
    });

    return { leftX, groupY, groupH, subs, payees, linksGroupToSub, linksSubToPayee };
  });

  // Savings Rate per period
  let savingsPeriods = $derived(
    cashflow.periods.map((p) => {
      const net = p.income - p.expense;
      const rate =
        p.income > 0
          ? Math.max(-100, Math.min(100, Math.round((net / p.income) * 100)))
          : p.expense > 0
            ? -100
            : 0;
      return { ...p, net, rate };
    }),
  );
  let activeSavPeriod = $derived(
    savingsPeriods.length === 0
      ? null
      : savingsPeriods[
          selectedSavIdx !== null && selectedSavIdx < savingsPeriods.length
            ? selectedSavIdx
            : savingsPeriods.length - 1
        ]!,
  );

  // Spending Heatmap & Monthly Seasonality
  let heatmap = $derived(
    buildSpendingHeatmap(rangedTransactions, baseCurrency, convertCurrency, dateFrom, dateTo, 18),
  );
  let seasonality = $derived(buildMonthlySeasonality(scopedTransactions, baseCurrency, convertCurrency));
  let maxSeasonAvg = $derived(Math.max(...seasonality.months.map((m) => m.avgSpend), 1));

  let allocation = $derived(
    buildCurrencyAllocation(accountsWithMeta, selectedAccountIds, baseCurrency, convertCurrency),
  );
  let totalPositiveAssets = $derived(allocation.reduce((s, a) => s + a.valueInBase, 0));

  let topPayees = $derived(buildTopPayees(rangedTransactions, baseCurrency, convertCurrency, 8));
  let recurring = $derived(detectRecurringExpenses(scopedTransactions, baseCurrency, convertCurrency));
  let recurringMonthlyTotal = $derived(recurring.reduce((s, r) => s + r.monthlyAmount, 0));

  let weekdays = $derived(buildWeekdaySpending(rangedTransactions, baseCurrency, convertCurrency));
  let maxWeekdayTotal = $derived(Math.max(...weekdays.map((w) => w.total), 1));
  let peakWeekday = $derived(weekdays.slice().sort((a, b) => b.total - a.total)[0] || null);

  let largestExpenses = $derived(buildLargestExpenses(rangedTransactions, baseCurrency, convertCurrency, 8));

  let savingsRate = $derived(
    cashflow.totalIncome > 0
      ? Math.round(((cashflow.totalIncome - cashflow.totalExpense) / cashflow.totalIncome) * 100)
      : 0,
  );
  let avgPeriodExp = $derived(
    cashflow.periods.length > 0 ? cashflow.totalExpense / cashflow.periods.length : 0,
  );
  let avgMonthlyBurn = $derived.by(() => {
    const months = new Set(rangedTransactions.filter((t) => !t.isTransfer && t.amount < 0).map((t) => t.date.slice(0, 7)));
    return months.size > 0 ? cashflow.totalExpense / months.size : 0;
  });
  let runwayMonths = $derived(
    avgMonthlyBurn > 1 && totalPositiveAssets > 0 ? totalPositiveAssets / avgMonthlyBurn : null,
  );

  const today = new Date().toISOString().slice(0, 10);
  const fmtBench = (amount: number, date = today) =>
    formatBenchmarkAmount(amount, date, benchmark, baseCurrency, history, convertBaseToPln).formatted;

  // SVG Net Worth geometry with Y-axis ticks & period delta (responsive full-width)
  let NW_W = $derived(Math.max(360, Math.round(nwWrapW)));
  const NW_H = 185;
  const NW_PAD_L = 46;
  const NW_PAD_R = 12;
  const NW_PAD_T = 12;
  const NW_PAD_B = 24;
  let currentNetWorthTotal = $derived(
    netWorthSeries.length > 0 ? netWorthSeries[netWorthSeries.length - 1]!.total : totalPositiveAssets,
  );
  let nwGeometry = $derived.by(() => {
    if (netWorthSeries.length === 0) {
      return { pts: [] as Array<{ x: number; y: number; i: number }>, line: '', area: '', yTicks: [] as Array<{ y: number; label: string }>, delta: null as null | { diff: number; pct: number | null } };
    }
    const values = netWorthSeries.map(
      (pt) => formatBenchmarkAmount(pt.total, pt.month.length === 7 ? `${pt.month}-28` : pt.month, benchmark, baseCurrency, history, convertBaseToPln).value,
    );
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || Math.max(Math.abs(max) * 0.1, 1);
    const padMin = min - span * 0.08;
    const padMax = max + span * 0.08;
    const plotW = NW_W - NW_PAD_L - NW_PAD_R;
    const plotH = NW_H - NW_PAD_T - NW_PAD_B;

    const pts = values.map((v, i) => {
      const x =
        netWorthSeries.length === 1
          ? NW_PAD_L + plotW / 2
          : NW_PAD_L + (i / (netWorthSeries.length - 1)) * plotW;
      const y = NW_PAD_T + plotH * (1 - (v - padMin) / (padMax - padMin || 1));
      return { x, y, i };
    });
    const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const baseY = NW_PAD_T + plotH;
    const area = `${pts[0]!.x.toFixed(1)},${baseY} ${line} ${pts[pts.length - 1]!.x.toFixed(1)},${baseY}`;
    const yTicks = [0, 0.5, 1].map((frac) => ({
      y: NW_PAD_T + plotH * (1 - frac),
      label: fmtCompactAxis(padMin + (padMax - padMin) * frac),
    }));

    const first = netWorthSeries[0]!.total;
    const last = netWorthSeries[netWorthSeries.length - 1]!.total;
    const diff = last - first;
    const pct = Math.abs(first) > 1 ? Math.round((diff / Math.abs(first)) * 1000) / 10 : null;

    return { pts, line, area, yTicks, delta: netWorthSeries.length >= 2 ? { diff, pct } : null };
  });

  let activeNwPoint = $derived(
    netWorthSeries.length === 0
      ? null
      : netWorthSeries[selectedNwIdx !== null && selectedNwIdx < netWorthSeries.length ? selectedNwIdx : netWorthSeries.length - 1]!,
  );

  let activeCashPeriod = $derived(
    cashflow.periods.length === 0
      ? null
      : cashflow.periods[selectedCashIdx !== null && selectedCashIdx < cashflow.periods.length ? selectedCashIdx : cashflow.periods.length - 1]!,
  );

  const BENCHMARKS: Array<{ id: AnalyticsBenchmarkUnit; label: string }> = [
    { id: 'nominal', label: 'Nominalne' },
    { id: 'cpi', label: 'CPI GUS' },
    { id: 'wage', label: '% pensji' },
    { id: 'gold', label: 'Złoto (g)' },
    { id: 'btc', label: 'BTC' },
    { id: 'bigmac', label: 'Big Mac' },
  ];
</script>

<div class="an-root">
  <!-- RANGE, BENCHMARK & EXECUTIVE KPI STRIP -->
  <section class="neo-card controls-card">
    <div class="controls-top">
      <div class="quick-pills">
        {#each QUICK_RANGES as r (r.id)}
          <button
            type="button"
            class="pill"
            class:active={activeQuickId === r.id}
            onclick={() => setQuickDays(r.days)}
          >
            {r.label}
          </button>
        {/each}
      </div>
      <div class="date-inputs">
        <input
          type="date"
          aria-label="Od"
          value={dateFrom}
          onchange={(e) => onSetDateRange((e.target as HTMLInputElement).value, dateTo)}
        />
        <span>→</span>
        <input
          type="date"
          aria-label="Do"
          value={dateTo}
          onchange={(e) => onSetDateRange(dateFrom, (e.target as HTMLInputElement).value)}
        />
        <select
          aria-label="Grupowanie"
          value={grouping}
          onchange={(e) => onSetGrouping((e.target as HTMLSelectElement).value as AnalyticsGrouping)}
        >
          <option value="auto">Auto</option>
          <option value="day">Dzień</option>
          <option value="week">Tydzień</option>
          <option value="month">Miesiąc</option>
          <option value="quarter">Kwartał</option>
          <option value="year">Rok (grupowanie)</option>
        </select>
      </div>
    </div>

    <div class="bench-section">
      <div class="bench-label">Jednostka ({presetLabel}):</div>
      <div class="bench-pills">
        {#each BENCHMARKS as b (b.id)}
          <button
            type="button"
            class="pill"
            class:active={benchmark === b.id}
            onclick={() => (benchmark = b.id)}
          >
            {b.label}
          </button>
        {/each}
      </div>
      <div class="section-pills">
        <button type="button" class="pill" class:active={anSection === 'all'} onclick={() => (anSection = 'all')}>Wszystko</button>
        <button type="button" class="pill" class:active={anSection === 'core'} onclick={() => (anSection = 'core')}>Przepływy & Trendy</button>
        <button type="button" class="pill" class:active={anSection === 'clusters'} onclick={() => (anSection = 'clusters')}>Grupy wydatków</button>
        <button type="button" class="pill" class:active={anSection === 'lab'} onclick={() => (anSection = 'lab')}>Laboratorium</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi kpi-inc">
        <span class="kpi-lbl">Przychody</span>
        <strong class="kpi-val mono pos">{fmtBench(cashflow.totalIncome)}</strong>
      </div>
      <div class="kpi kpi-exp">
        <span class="kpi-lbl">Wydatki</span>
        <strong class="kpi-val mono neg">{fmtBench(cashflow.totalExpense)}</strong>
      </div>
      <div class="kpi kpi-sav">
        <span class="kpi-lbl">Oszczędności</span>
        <strong class="kpi-val mono" class:pos={savingsRate >= 0} class:neg={savingsRate < 0}>{savingsRate}%</strong>
      </div>
      <div class="kpi kpi-burn">
        <span class="kpi-lbl">Śr. / okres</span>
        <strong class="kpi-val mono">{fmtBench(avgPeriodExp)}</strong>
      </div>
      <div class="kpi kpi-runway">
        <span class="kpi-lbl">Runway</span>
        <strong class="kpi-val mono accent">
          {runwayMonths !== null
            ? `${runwayMonths.toLocaleString('pl-PL', { maximumFractionDigits: 1 })} mies.`
            : '—'}
        </strong>
      </div>
    </div>
  </section>

  {#if anSection === 'all' || anSection === 'core'}
  <!-- FULL-WIDTH: ADAPTIVE CATEGORY EVOLUTION (STACKED BARS / AREA) -->
  <section class="neo-card">
    <div class="card-head">
      <div>
        <h2>Ewolucja kategorii w czasie</h2>
        <p class="card-sub">
          {evolution.periods.length} pkt · {GROUPING_DESC[evolution.resolvedGrouping] || evolution.resolvedGrouping} · kliknij słupek, aby podejrzeć rozkład
        </p>
      </div>
      <div class="head-toggles">
        <div class="seg-group">
          <button type="button" class="seg-btn" class:active={evoChartType === 'bars'} onclick={() => (evoChartType = 'bars')}>
            Słupki
          </button>
          <button type="button" class="seg-btn" class:active={evoChartType === 'area'} onclick={() => (evoChartType = 'area')}>
            Obszar
          </button>
        </div>
        <div class="seg-group">
          <button type="button" class="seg-btn" class:active={evoMode === 'group'} onclick={() => (evoMode = 'group')}>
            Grupy
          </button>
          <button type="button" class="seg-btn" class:active={evoMode === 'detail'} onclick={() => (evoMode = 'detail')}>
            Szczegóły
          </button>
        </div>
        <div class="seg-group">
          <button type="button" class="seg-btn" class:active={evoScale === 'abs'} onclick={() => (evoScale = 'abs')}>
            Kwoty
          </button>
          <button type="button" class="seg-btn" class:active={evoScale === 'pct'} onclick={() => (evoScale = 'pct')}>
            %
          </button>
        </div>
      </div>
    </div>

    {#if evolution.periods.length === 0}
      <p class="empty-msg">Brak wydatków w wybranym zakresie.</p>
    {:else}
      <div class="legend-strip">
        {#each evolution.categories as cat (cat.name)}
          <button
            type="button"
            class="legend-item"
            onclick={() => cat.name !== 'Inne' && onDrillCategory(cat.name)}
          >
            <span class="dot" style="background:{cat.color};"></span>
            <span>{cat.name}</span>
            <strong class="mono">{formatMoney(cat.total, baseCurrency)}</strong>
          </button>
        {/each}
      </div>

      <div class="svg-wrap" bind:clientWidth={evoWrapW}>
      <svg class="wide-svg" width={EVO_W} height={EVO_H} viewBox="0 0 {EVO_W} {EVO_H}" role="img" aria-label="Ewolucja kategorii w czasie">
        <!-- Y-axis gridlines & labels -->
        {#each evoGeometry.yTicks as tick (tick.label + tick.y)}
          <line x1={EVO_PAD_L} y1={tick.y} x2={EVO_W - EVO_PAD_R} y2={tick.y} stroke="var(--border-subtle)" stroke-dasharray="2 3" />
          <text x={EVO_PAD_L - 6} y={tick.y + 3.5} text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="mono">
            {tick.label}
          </text>
        {/each}

        {#if evoChartType === 'bars'}
          {#each evoGeometry.bars as bar (bar.i)}
            {@const isSel = activeEvoPeriod?.key === evolution.periods[bar.i]?.key}
            {#if isSel}
              <rect
                x={evoGeometry.xs[bar.i]! - evoGeometry.colW / 2}
                y={EVO_PAD_T}
                width={evoGeometry.colW}
                height={EVO_H - EVO_PAD_T - EVO_PAD_B}
                fill="var(--accent-primary-bg)"
              />
            {/if}
            {#each bar.segments as seg (seg.name)}
              <rect
                x={bar.x}
                y={seg.y}
                width={bar.w}
                height={Math.max(1, seg.h - 0.6)}
                fill={seg.color}
                opacity={isSel ? 1 : 0.88}
              />
            {/each}
          {/each}
        {:else}
          {#each evoGeometry.layers as layer (layer.name)}
            <path d={layer.path} fill={layer.color} fill-opacity="0.82" stroke="var(--bg-surface)" stroke-width="0.9" />
          {/each}
        {/if}

        <!-- Interactive vertical hit targets & X-axis labels -->
        {#each evolution.periods as p, i (p.key)}
          {@const x = evoGeometry.xs[i]!}
          {@const isSel = activeEvoPeriod?.key === p.key}
          {@const maxLabels = Math.max(5, Math.floor(EVO_W / 68))}
          {@const stepLabel = Math.max(1, Math.ceil(evolution.periods.length / maxLabels))}
          {@const showLbl = i === 0 || i === evolution.periods.length - 1 || i % stepLabel === 0}
          <g
            class="nw-pt"
            role="button"
            tabindex="0"
            onclick={() => (selectedEvoIdx = i)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') selectedEvoIdx = i;
            }}
          >
            <rect
              x={x - evoGeometry.colW / 2}
              y={EVO_PAD_T}
              width={evoGeometry.colW}
              height={EVO_H - EVO_PAD_T - EVO_PAD_B}
              fill="transparent"
            />
            {#if evoChartType === 'area' && isSel}
              <line
                x1={x}
                y1={EVO_PAD_T}
                x2={x}
                y2={EVO_H - EVO_PAD_B}
                stroke="var(--text-primary)"
                stroke-width="1.5"
                stroke-dasharray="2 2"
              />
            {/if}
            {#if showLbl}
              <text x={x} y={EVO_H - 6} text-anchor="middle" font-size="9.5" fill={isSel ? 'var(--text-primary)' : 'var(--text-muted)'} font-weight={isSel ? '700' : '400'}>
                {p.label}
              </text>
            {/if}
          </g>
        {/each}
      </svg>
      </div>

      {#if activeEvoPeriod}
        <div class="touch-popover evo-pop mono">
          <div class="evo-pop-head">
            <strong>{activeEvoPeriod.label}</strong>
            <span>Razem: <strong>{fmtBench(activeEvoPeriod.total, activeEvoPeriod.key.slice(0, 7))}</strong></span>
          </div>
          {#if activeEvoPeriod.total <= 0}
            <div class="sub-split">Brak wydatków w tym okresie.</div>
          {:else}
            <div class="evo-pop-items">
              {#each evolution.categories as cat (cat.name)}
                {@const val = activeEvoPeriod.values[cat.name] || 0}
                {@const pct = activeEvoPeriod.total > 0 ? Math.round((val / activeEvoPeriod.total) * 100) : 0}
                {#if val > 0}
                  <span class="evo-chip">
                    <span class="dot" style="background:{cat.color};"></span>
                    {cat.name}: <strong>{formatMoney(val, baseCurrency)}</strong> ({pct}%)
                  </span>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/if}
  </section>

  <!-- FULL-WIDTH: CASHFLOW SANKEY DIAGRAM (WITH INTERACTIVE SUBCATEGORY DRILL-DOWN) -->
  <section class="neo-card">
    <div class="card-head">
      <div>
        <h2>
          {#if sankeyFocusGroup}
            Przepływ pieniędzy: {sankeyFocusGroup} → Podkategorie → Odbiorcy
          {:else}
            Przepływ pieniędzy (Sankey)
          {/if}
        </h2>
        <p class="card-sub">
          {#if sankeyFocusGroup && sankeyDrill}
            {sankeyDrill.shareOfExpense}% wszystkich wydatków ({formatMoney(sankeyDrill.total, baseCurrency)}) · kliknij podkategorię lub odbiorcę, aby otworzyć księgę
          {:else}
            Źródła wpływów → budżet → grupy wydatków · kliknij grupę po prawej, aby rozwinąć podkategorie
          {/if}
        </p>
      </div>
      <div class="head-toggles">
        {#if sankeyFocusGroup}
          <button type="button" class="pill" onclick={() => (sankeyFocusGroup = null)}>
            ← Wszystkie grupy
          </button>
          <button type="button" class="pill active" onclick={() => sankeyFocusGroup && onDrillCategory(sankeyFocusGroup)}>
            Księga: {sankeyFocusGroup} →
          </button>
        {:else if sankey.totalFlow > 0}
          <span class="mono sankey-summary" class:pos={sankey.netSavings >= 0} class:neg={sankey.netSavings < 0}>
            {sankey.netSavings >= 0 ? 'Nadwyżka +' : 'Deficyt '}{formatMoney(sankey.netSavings, baseCurrency)}
          </span>
        {/if}
      </div>
    </div>

    {#if sankey.totalFlow <= 0}
      <p class="empty-msg">Brak przepływów w wybranym zakresie.</p>
    {:else if sankeyFocusGroup && sankeyDrill && sankeyDrillLayout}
      <div class="sankey-wrap" bind:clientWidth={sankeyWrapW}>
        <svg class="sankey-svg" width={SK_W} height={SK_H} viewBox="0 0 {SK_W} {SK_H}" role="img" aria-label="Sankey podkategorie dla {sankeyFocusGroup}">
          {#each sankeyDrillLayout.linksGroupToSub as l (l.key)}
            <path
              d={l.path}
              fill={l.sub.color}
              fill-opacity={hoveredSankey && hoveredSankey !== l.key ? 0.15 : 0.48}
              role="button"
              tabindex="0"
              class="nw-pt"
              onmouseenter={() => (hoveredSankey = l.key)}
              onmouseleave={() => (hoveredSankey = null)}
              onclick={() => l.sub.fullCategory && onDrillCategory(l.sub.fullCategory)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && l.sub.fullCategory) onDrillCategory(l.sub.fullCategory);
              }}
            />
          {/each}

          {#each sankeyDrillLayout.linksSubToPayee as l (l.key)}
            <path
              d={l.path}
              fill={l.color}
              fill-opacity={hoveredSankey && hoveredSankey !== l.key ? 0.12 : 0.38}
              role="button"
              tabindex="0"
              class="nw-pt"
              onmouseenter={() => (hoveredSankey = l.key)}
              onmouseleave={() => (hoveredSankey = null)}
              onclick={() => l.payee.name !== 'Pozostali odbiorcy' && onDrillPayee(l.payee.name)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && l.payee.name !== 'Pozostali odbiorcy') onDrillPayee(l.payee.name);
              }}
            />
          {/each}

          <!-- Left column: focused group -->
          <g
            class="nw-pt"
            role="button"
            tabindex="0"
            onclick={() => (sankeyFocusGroup = null)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') sankeyFocusGroup = null;
            }}
          >
            <rect
              x={sankeyDrillLayout.leftX}
              y={sankeyDrillLayout.groupY}
              width="12"
              height={sankeyDrillLayout.groupH}
              fill="var(--accent-primary)"
            />
            <text
              x={sankeyDrillLayout.leftX - 8}
              y={sankeyDrillLayout.groupY + sankeyDrillLayout.groupH / 2 - 3}
              text-anchor="end"
              font-size="11.5"
              font-weight="700"
              fill="var(--accent-primary)"
            >
              ← {sankeyDrill.groupName}
            </text>
            <text
              x={sankeyDrillLayout.leftX - 8}
              y={sankeyDrillLayout.groupY + sankeyDrillLayout.groupH / 2 + 11}
              text-anchor="end"
              font-size="10"
              fill="var(--text-muted)"
              class="mono"
            >
              {formatMoney(sankeyDrill.total, baseCurrency)}
            </text>
          </g>

          <!-- Center column: subcategories -->
          {#each sankeyDrillLayout.subs as s (s.name)}
            <g
              class="nw-pt"
              role="button"
              tabindex="0"
              onclick={() => s.fullCategory && onDrillCategory(s.fullCategory)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && s.fullCategory) onDrillCategory(s.fullCategory);
              }}
            >
              <rect x={s.x} y={s.y} width="12" height={s.h} fill={s.color} />
              <text x={s.x - 6} y={s.y + s.h / 2 - 1} text-anchor="end" font-size="10.5" font-weight="700" fill="var(--text-primary)">
                {s.name.slice(0, 18)}
              </text>
              <text x={s.x - 6} y={s.y + s.h / 2 + 10} text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="mono">
                {s.share}% · {formatMoney(s.amount, baseCurrency)}
              </text>
            </g>
          {/each}

          <!-- Right column: top payees -->
          {#each sankeyDrillLayout.payees as p (p.name)}
            <g
              class="nw-pt"
              role="button"
              tabindex="0"
              onclick={() => p.name !== 'Pozostali odbiorcy' && onDrillPayee(p.name)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && p.name !== 'Pozostali odbiorcy') onDrillPayee(p.name);
              }}
            >
              <rect x={p.x} y={p.y} width="12" height={p.h} fill={p.color} />
              <text x={p.x + 18} y={p.y + p.h / 2 - 1} text-anchor="start" font-size="10.5" font-weight="700" fill="var(--text-primary)">
                {p.name.slice(0, 22)}
              </text>
              <text x={p.x + 18} y={p.y + p.h / 2 + 10} text-anchor="start" font-size="9.5" fill="var(--text-muted)" class="mono">
                {p.share}% · {formatMoney(p.amount, baseCurrency)}
              </text>
            </g>
          {/each}
        </svg>
      </div>
    {:else}
      <div class="sankey-wrap" bind:clientWidth={sankeyWrapW}>
        <svg class="sankey-svg" width={SK_W} height={SK_H} viewBox="0 0 {SK_W} {SK_H}" role="img" aria-label="Diagram przepływu pieniędzy Sankey">
          {#each sankeyLayout.linksLeft as l (l.key)}
            <path
              d={l.path}
              fill={l.node.color}
              fill-opacity={hoveredSankey && hoveredSankey !== l.key ? 0.16 : 0.44}
              role="button"
              tabindex="0"
              class="nw-pt"
              onmouseenter={() => (hoveredSankey = l.key)}
              onmouseleave={() => (hoveredSankey = null)}
              onclick={() => l.node.drillCategory && onDrillCategory(l.node.drillCategory)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && l.node.drillCategory) onDrillCategory(l.node.drillCategory);
              }}
            />
          {/each}
          {#each sankeyLayout.linksRight as r (r.key)}
            <path
              d={r.path}
              fill={r.node.color}
              fill-opacity={hoveredSankey && hoveredSankey !== r.key ? 0.16 : 0.44}
              role="button"
              tabindex="0"
              class="nw-pt"
              onmouseenter={() => (hoveredSankey = r.key)}
              onmouseleave={() => (hoveredSankey = null)}
              onclick={() => {
                if (r.node.kind === 'expense' && r.node.drillCategory) {
                  sankeyFocusGroup = r.node.drillCategory;
                } else if (r.node.drillCategory) {
                  onDrillCategory(r.node.drillCategory);
                }
              }}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  if (r.node.kind === 'expense' && r.node.drillCategory) sankeyFocusGroup = r.node.drillCategory;
                  else if (r.node.drillCategory) onDrillCategory(r.node.drillCategory);
                }
              }}
            />
          {/each}

          <rect
            x={sankeyLayout.centerX}
            y={sankeyLayout.centerY}
            width={sankeyLayout.centerW}
            height={sankeyLayout.centerH}
            fill="var(--text-primary)"
          />
          <text
            x={sankeyLayout.centerX + sankeyLayout.centerW / 2}
            y={sankeyLayout.centerY - 6}
            text-anchor="middle"
            font-size="10"
            font-weight="700"
            fill="var(--text-secondary)"
          >
            BUDŻET · {formatMoney(sankey.totalFlow, baseCurrency)}
          </text>

          {#each sankeyLayout.left as n (n.name)}
            <g
              class="nw-pt"
              role="button"
              tabindex="0"
              onclick={() => n.drillCategory && onDrillCategory(n.drillCategory)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && n.drillCategory) onDrillCategory(n.drillCategory);
              }}
            >
              <rect x={n.x} y={n.y} width="12" height={n.h} fill={n.color} />
              <text x={n.x - 6} y={n.y + n.h / 2 - 2} text-anchor="end" font-size="10.5" font-weight="700" fill="var(--text-primary)">
                {n.name.slice(0, 20)}
              </text>
              <text x={n.x - 6} y={n.y + n.h / 2 + 10} text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="mono">
                {n.share}% · {formatMoney(n.amount, baseCurrency)}
              </text>
            </g>
          {/each}

          {#each sankeyLayout.right as n (n.name)}
            {@const expandable = n.kind === 'expense' && Boolean(n.drillCategory)}
            <g
              class="nw-pt"
              role="button"
              tabindex="0"
              onclick={() => {
                if (expandable) sankeyFocusGroup = n.drillCategory;
                else if (n.drillCategory) onDrillCategory(n.drillCategory);
              }}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  if (expandable) sankeyFocusGroup = n.drillCategory;
                  else if (n.drillCategory) onDrillCategory(n.drillCategory);
                }
              }}
            >
              <rect x={n.x} y={n.y} width="12" height={n.h} fill={n.color} />
              <text
                x={n.x + 18}
                y={n.y + n.h / 2 - 2}
                text-anchor="start"
                font-size="10.5"
                font-weight="700"
                fill={n.kind === 'savings' ? 'var(--income)' : 'var(--text-primary)'}
              >
                {n.name.slice(0, 18)}{expandable && (n.subCount ?? 0) > 1 ? ` ▸ (${n.subCount})` : expandable ? ' ▸' : ''}
              </text>
              <text x={n.x + 18} y={n.y + n.h / 2 + 10} text-anchor="start" font-size="9.5" fill="var(--text-muted)" class="mono">
                {n.share}% · {formatMoney(n.amount, baseCurrency)}
              </text>
            </g>
          {/each}
        </svg>
      </div>
    {/if}
  </section>

  <div class="an-grid">
    <!-- 1. DONUT CHART + CATEGORY BREAKDOWN -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Wykres kołowy kategorii</h2>
          <p class="card-sub">Najedź / tapnij wycinek lub kliknij kategorię</p>
        </div>
        <div class="seg-group">
          <button type="button" class="seg-btn" class:active={donutMode === 'group'} onclick={() => { donutMode = 'group'; selectedDonutIdx = null; }}>
            Grupy
          </button>
          <button type="button" class="seg-btn" class:active={donutMode === 'detail'} onclick={() => { donutMode = 'detail'; selectedDonutIdx = null; }}>
            Szczegóły
          </button>
        </div>
      </div>

      {#if donutSlices.length === 0}
        <p class="empty-msg">Brak wydatków w wybranym zakresie.</p>
      {:else}
        <div class="donut-layout">
          <div class="donut-box">
            <svg viewBox="0 0 180 180" class="donut-svg" role="img" aria-label="Wykres kołowy kategorii wydatków">
              <circle cx="90" cy="90" r={DONUT_R} fill="none" stroke="var(--bg-elevated)" stroke-width="24" />
              {#each donutSlices as s (s.category)}
                {@const isActive = activeDonutSlice?.category === s.category}
                <circle
                  cx="90"
                  cy="90"
                  r={DONUT_R}
                  fill="none"
                  stroke={s.color}
                  stroke-width={isActive ? 29 : 24}
                  stroke-dasharray={s.dashArray}
                  stroke-dashoffset={s.dashOffset}
                  transform="rotate(-90 90 90)"
                  class="donut-seg"
                  role="button"
                  tabindex="0"
                  onmouseenter={() => (selectedDonutIdx = s.idx)}
                  onclick={() => {
                    if (selectedDonutIdx === s.idx && s.drill) onDrillCategory(s.drill);
                    else selectedDonutIdx = s.idx;
                  }}
                  onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      if (s.drill) onDrillCategory(s.drill);
                    }
                  }}
                />
              {/each}
            </svg>
            <div class="donut-center">
              <span class="donut-lbl">{activeDonutSlice ? activeDonutSlice.category : 'Razem wydatki'}</span>
              <strong class="donut-val mono">
                {fmtBench(activeDonutSlice ? activeDonutSlice.amount : donutTotal)}
              </strong>
              {#if activeDonutSlice}
                <span class="donut-pct mono">{activeDonutSlice.share}%</span>
              {/if}
            </div>
          </div>

          <div class="cat-list">
            {#each donutSlices as item (item.category)}
              <button
                type="button"
                class="cat-item"
                class:active={activeDonutSlice?.category === item.category}
                onmouseenter={() => (selectedDonutIdx = item.idx)}
                onclick={() => item.drill && onDrillCategory(item.drill)}
              >
                <div class="cat-item-top">
                  <span class="cat-name">
                    <span class="dot" style="background:{item.color};"></span>
                    <strong>{item.category}</strong>
                    <span class="pct mono">{item.share}%</span>
                  </span>
                  <span class="mono cat-right">
                    <strong>{fmtBench(item.amount)}</strong>
                    {#if item.deltaPct !== null}
                      <span class="delta" class:neg={item.deltaPct > 0} class:pos={item.deltaPct <= 0}>
                        {item.deltaPct > 0 ? `+${item.deltaPct}%` : `${item.deltaPct}%`}
                      </span>
                    {/if}
                  </span>
                </div>
                <div class="bar-track">
                  <div class="bar-fill" style="width:{Math.min(100, item.share)}%; background:{item.color};"></div>
                </div>
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </section>

    <!-- 2. NET WORTH OVER TIME -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Majątek netto w czasie</h2>
          <p class="card-sub">{netWorthSeries.length} pkt · historyczne kursy FX + konta zamknięte</p>
        </div>
        {#if nwGeometry.delta}
          <span class="mono delta-badge" class:pos={nwGeometry.delta.diff >= 0} class:neg={nwGeometry.delta.diff < 0}>
            {nwGeometry.delta.diff >= 0 ? '+' : ''}{formatMoney(nwGeometry.delta.diff, baseCurrency)}
            {#if nwGeometry.delta.pct !== null}
              ({nwGeometry.delta.pct >= 0 ? '+' : ''}{nwGeometry.delta.pct}%)
            {/if}
          </span>
        {/if}
      </div>

      {#if netWorthSeries.length === 0}
        <p class="empty-msg">Brak danych w wybranym zakresie.</p>
      {:else}
        <div class="svg-wrap" bind:clientWidth={nwWrapW}>
        <svg class="nw-svg" width={NW_W} height={NW_H} viewBox="0 0 {NW_W} {NW_H}" role="img" aria-label="Wykres majątku netto">
          <defs>
            <linearGradient id="vtNwFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent-primary)" stop-opacity="0.26" />
              <stop offset="100%" stop-color="var(--accent-primary)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          {#each nwGeometry.yTicks as tick (tick.label + tick.y)}
            <line x1={NW_PAD_L} y1={tick.y} x2={NW_W - NW_PAD_R} y2={tick.y} stroke="var(--border-subtle)" stroke-dasharray="2 3" />
            <text x={NW_PAD_L - 6} y={tick.y + 3.5} text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="mono">
              {tick.label}
            </text>
          {/each}
          <polygon points={nwGeometry.area} fill="url(#vtNwFill)" />
          <polyline
            points={nwGeometry.line}
            fill="none"
            stroke="var(--accent-primary)"
            stroke-width="2.2"
            stroke-linejoin="miter"
          />
          {#each nwGeometry.pts as p (p.i)}
            {@const isSelected = activeNwPoint?.month === netWorthSeries[p.i]?.month}
            {@const showLabel = p.i === 0 || p.i === nwGeometry.pts.length - 1 || p.i === Math.floor(nwGeometry.pts.length / 2)}
            <g
              class="nw-pt"
              role="button"
              tabindex="0"
              onclick={() => (selectedNwIdx = p.i)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') selectedNwIdx = p.i;
              }}
            >
              <circle cx={p.x} cy={p.y} r="10" fill="transparent" />
              {#if isSelected}
                <line x1={p.x} y1={NW_PAD_T} x2={p.x} y2={NW_H - NW_PAD_B} stroke="var(--border-strong)" stroke-dasharray="2 2" />
              {/if}
              <rect
                x={p.x - (isSelected ? 3.5 : 2)}
                y={p.y - (isSelected ? 3.5 : 2)}
                width={isSelected ? 7 : 4}
                height={isSelected ? 7 : 4}
                fill={isSelected ? 'var(--accent-primary)' : 'var(--bg-surface)'}
                stroke="var(--accent-primary)"
                stroke-width="1.6"
              />
              {#if showLabel}
                <text x={p.x} y={NW_H - 5} text-anchor="middle" font-size="9.5" fill="var(--text-muted)">
                  {netWorthSeries[p.i]!.label}
                </text>
              {/if}
            </g>
          {/each}
        </svg>
        </div>

        {#if activeNwPoint}
          <div class="touch-popover mono">
            <span><strong>{activeNwPoint.label}</strong></span>
            <span>Razem: <strong>{fmtBench(activeNwPoint.total, activeNwPoint.month.length === 7 ? `${activeNwPoint.month}-28` : activeNwPoint.month)}</strong></span>
            <span class="sub-split">
              Fiat: {fmtBench(activeNwPoint.fiat, activeNwPoint.month.length === 7 ? `${activeNwPoint.month}-28` : activeNwPoint.month)}
              {#if Math.abs(activeNwPoint.crypto) > 0.01}
                · Krypto: {fmtBench(activeNwPoint.crypto, activeNwPoint.month.length === 7 ? `${activeNwPoint.month}-28` : activeNwPoint.month)}
              {/if}
            </span>
          </div>
        {/if}
      {/if}
    </section>

    <!-- 3. CASHFLOW -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Cashflow (Przychody vs Wydatki)</h2>
          <p class="card-sub">{cashflow.periods.length} pkt · {GROUPING_DESC[cashflow.grouping] || cashflow.grouping}</p>
        </div>
        <div class="inline-legend">
          <span><span class="dot" style="background:var(--income);"></span> Przychody</span>
          <span><span class="dot" style="background:var(--expense);"></span> Wydatki</span>
        </div>
      </div>

      {#if cashflow.periods.length === 0}
        <p class="empty-msg">Brak operacji w wybranym zakresie.</p>
      {:else}
        <div class="bars-scroll">
          <div class="bars-row">
            {#each cashflow.periods as period, i (period.key)}
              {@const isSel = activeCashPeriod?.key === period.key}
              {@const incPct = cashflow.maxValue > 0 ? Math.max(period.income > 0 ? 3 : 0, Math.round((period.income / cashflow.maxValue) * 100)) : 0}
              {@const expPct = cashflow.maxValue > 0 ? Math.max(period.expense > 0 ? 3 : 0, Math.round((period.expense / cashflow.maxValue) * 100)) : 0}
              {@const stepLbl = Math.max(1, Math.ceil(cashflow.periods.length / 8))}
              <button
                type="button"
                class="bar-col"
                class:active={isSel}
                onclick={() => (selectedCashIdx = i)}
              >
                <div class="bar-pair">
                  <span class="bar-item inc" style="height:{incPct}%"></span>
                  <span class="bar-item exp" style="height:{expPct}%"></span>
                </div>
                <span class="bar-lbl">{i === 0 || i === cashflow.periods.length - 1 || i % stepLbl === 0 ? period.label.split(' ')[0] : ''}</span>
              </button>
            {/each}
          </div>
        </div>

        {#if activeCashPeriod}
          <div class="touch-popover mono">
            <span><strong>{activeCashPeriod.label}</strong></span>
            <span class="pos">+{fmtBench(activeCashPeriod.income, activeCashPeriod.key.slice(0, 7))}</span>
            <span class="neg">−{fmtBench(activeCashPeriod.expense, activeCashPeriod.key.slice(0, 7))}</span>
          </div>
        {/if}
      {/if}
    </section>

    <!-- 4. SAVINGS RATE TREND -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Stopa oszczędności w czasie</h2>
          <p class="card-sub">Nadwyżka nad linią 0% / deficyt poniżej 0%</p>
        </div>
      </div>

      {#if savingsPeriods.length === 0}
        <p class="empty-msg">Brak danych do wyliczenia stopy oszczędności.</p>
      {:else}
        <div class="bars-scroll">
          <div class="sav-row">
            <div class="sav-zero-line"></div>
            {#each savingsPeriods as sp, i (sp.key)}
              {@const isSel = activeSavPeriod?.key === sp.key}
              {@const h = sp.income === 0 && sp.expense === 0 ? 0 : Math.max(4, Math.round(Math.abs(sp.rate)))}
              {@const stepLbl = Math.max(1, Math.ceil(savingsPeriods.length / 8))}
              <button
                type="button"
                class="sav-col"
                class:active={isSel}
                onclick={() => (selectedSavIdx = i)}
              >
                <div class="sav-half top">
                  {#if sp.rate > 0}
                    <span class="sav-bar inc" style="height:{h}%"></span>
                  {/if}
                </div>
                <div class="sav-half bot">
                  {#if sp.rate < 0}
                    <span class="sav-bar exp" style="height:{h}%"></span>
                  {/if}
                </div>
                <span class="bar-lbl">{i === 0 || i === savingsPeriods.length - 1 || i % stepLbl === 0 ? sp.label.split(' ')[0] : ''}</span>
              </button>
            {/each}
          </div>
        </div>

        {#if activeSavPeriod}
          <div class="touch-popover mono">
            <span><strong>{activeSavPeriod.label}</strong></span>
            <span class:pos={activeSavPeriod.rate >= 0} class:neg={activeSavPeriod.rate < 0}>
              Stopa: <strong>{activeSavPeriod.rate}%</strong>
            </span>
            <span class:pos={activeSavPeriod.net >= 0} class:neg={activeSavPeriod.net < 0}>
              Netto: {activeSavPeriod.net >= 0 ? '+' : ''}{formatMoney(activeSavPeriod.net, baseCurrency)}
            </span>
          </div>
        {/if}
      {/if}
    </section>

    <!-- 5. SPENDING INTENSITY HEATMAP (ZERO-SPEND DAYS & STREAK) -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Kalendarz intensywności wydatków</h2>
          <p class="card-sub">
            Dni bez wydatków: <strong class="pos">{heatmap.zeroSpendPct}%</strong> ({heatmap.zeroSpendDays}/{heatmap.totalDays}) · seria: <strong>{heatmap.longestZeroStreak} dni</strong> · śr. {formatMoney(heatmap.avgDailySpend, baseCurrency)}/dz.
          </p>
        </div>
      </div>

      <div class="hm-wrap">
        <div class="hm-days">
          <span>Pn</span><span>Wt</span><span>Śr</span><span>Cz</span><span>Pt</span><span>Sb</span><span>Nd</span>
        </div>
        <div class="hm-grid">
          {#each heatmap.weeks as wk, wi (wi)}
            <div class="hm-col">
              {#each wk as cell, di (di)}
                {#if cell}
                  <button
                    type="button"
                    class="hm-cell lv-{cell.level}"
                    class:sel={selectedHeatDay?.date === cell.date}
                    title="{cell.date}: {formatMoney(cell.amount, baseCurrency)} ({cell.count} tx)"
                    onclick={() => (selectedHeatDay = cell)}
                  ></button>
                {:else}
                  <span class="hm-cell empty"></span>
                {/if}
              {/each}
            </div>
          {/each}
        </div>
      </div>

      <div class="hm-footer mono">
        {#if selectedHeatDay}
          <span>
            <strong>{selectedHeatDay.date}</strong> ·
            {#if selectedHeatDay.amount > 0}
              <strong class="neg">−{formatMoney(selectedHeatDay.amount, baseCurrency)}</strong> ({selectedHeatDay.count} tx)
            {:else}
              <strong class="pos">0,00 {baseCurrency} (dzień bez wydatków)</strong>
            {/if}
          </span>
        {:else}
          <span class="sub-split">Tapnij kwadracik, aby sprawdzić wydatki danego dnia</span>
        {/if}
        <span class="hm-scale">
          <span>0</span>
          <i class="hm-cell lv-0"></i>
          <i class="hm-cell lv-1"></i>
          <i class="hm-cell lv-2"></i>
          <i class="hm-cell lv-3"></i>
          <i class="hm-cell lv-4"></i>
          <span>max</span>
        </span>
      </div>
    </section>

    <!-- 6. SEASONALITY (JAN–DEC) & PARETO CONCENTRATION -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Sezonowość roczna i efekt Pareto</h2>
          <p class="card-sub">
            {#if seasonality.peakMonth && seasonality.lowMonth}
              Najdrożej: <strong>{seasonality.peakMonth}</strong> · najtaniej: <strong>{seasonality.lowMonth}</strong> · Top 10% transakcji = <strong class="accent">{seasonality.paretoTop10Share}%</strong> wydatków
            {:else}
              Średnie wydatki w poszczególnych miesiącach roku
            {/if}
          </p>
        </div>
      </div>

      <div class="season-grid">
        {#each seasonality.months as m (m.monthIndex)}
          {@const hPct = m.avgSpend > 0 ? Math.max(6, Math.round((m.avgSpend / maxSeasonAvg) * 100)) : 0}
          {@const isPeak = seasonality.peakMonth === m.label && m.avgSpend > 0}
          {@const isLow = seasonality.lowMonth === m.label && m.avgSpend > 0}
          <div class="wk-col" title="{m.label}: śr. {formatMoney(m.avgSpend, baseCurrency)} ({m.yearsCount} lat)">
            <span class="wk-pct mono">{m.avgSpend > 0 ? fmtCompactAxis(m.avgSpend) : ''}</span>
            <div class="wk-track">
              <div class="wk-bar" class:peak={isPeak} class:low={isLow} style="height:{hPct}%"></div>
            </div>
            <strong class="wk-lbl">{m.label}</strong>
          </div>
        {/each}
      </div>
    </section>

    <!-- 7. WEEKDAY SPENDING RHYTHM -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Rytm wydatków — dni tygodnia</h2>
          <p class="card-sub">
            {#if peakWeekday && peakWeekday.total > 0}
              Szczyt: <strong>{peakWeekday.label}</strong> ({peakWeekday.share}% · śr. {formatMoney(peakWeekday.avg, baseCurrency)}/tx)
            {:else}
              Rozkład wydatków od poniedziałku do niedzieli
            {/if}
          </p>
        </div>
      </div>

      <div class="wk-grid">
        {#each weekdays as w (w.dayIndex)}
          {@const hPct = Math.max(w.total > 0 ? 6 : 0, Math.round((w.total / maxWeekdayTotal) * 100))}
          {@const isPeak = peakWeekday?.dayIndex === w.dayIndex && w.total > 0}
          <div class="wk-col" title="{w.label}: {formatMoney(w.total, baseCurrency)} ({w.count}×, śr. {formatMoney(w.avg, baseCurrency)})">
            <span class="wk-pct mono">{w.share}%</span>
            <div class="wk-track">
              <div class="wk-bar" class:peak={isPeak} style="height:{hPct}%"></div>
            </div>
            <strong class="wk-lbl">{w.label}</strong>
            <span class="wk-avg mono">{w.count}×</span>
          </div>
        {/each}
      </div>
    </section>

    <!-- 8. CURRENCY & ASSET ALLOCATION -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Struktura aktywów i walut</h2>
          <p class="card-sub">Dodatnie salda w aktywnym presecie</p>
        </div>
      </div>

      {#if allocation.length === 0}
        <p class="empty-msg">Brak dodatnich sald w wybranym presecie.</p>
      {:else}
        <div class="alloc-bar">
          {#each allocation as a (a.group)}
            <div style="width:{a.share}%; background:{a.color};" title="{a.group}: {a.share}%"></div>
          {/each}
        </div>
        <div class="alloc-grid">
          {#each allocation as a (a.group)}
            <div class="alloc-pill">
              <span class="alloc-left">
                <span class="dot" style="background:{a.color};"></span>
                <strong>{a.group}</strong>
              </span>
              <span class="mono">
                <strong>{a.share}%</strong> · {formatMoney(a.valueInBase, baseCurrency)}
              </span>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <!-- 9. TOP PAYEES -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Top odbiorcy</h2>
          <p class="card-sub">Tapnij, aby wyszukać w księdze</p>
        </div>
      </div>

      {#if topPayees.length === 0}
        <p class="empty-msg">Brak wydatków z nazwanymi odbiorcami.</p>
      {:else}
        <div class="simple-list">
          {#each topPayees as p, idx (p.payee)}
            <button type="button" class="simple-row" onclick={() => onDrillPayee(p.payee)}>
              <div class="simple-left">
                <span class="rank mono">{idx + 1}.</span>
                <div class="simple-info">
                  <div class="simple-name">{p.payee}</div>
                  <div class="simple-sub">{p.count}× · śr. {formatMoney(p.avg, baseCurrency)} · {p.topCategory}</div>
                </div>
              </div>
              <strong class="mono">{fmtBench(p.total)}</strong>
            </button>
          {/each}
        </div>
      {/if}
    </section>

    <!-- 10. LARGEST SINGLE EXPENSES -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Największe pojedyncze wydatki</h2>
          <p class="card-sub">Top 8 operacji w wybranym okresie</p>
        </div>
      </div>

      {#if largestExpenses.length === 0}
        <p class="empty-msg">Brak wydatków w wybranym okresie.</p>
      {:else}
        <div class="simple-list">
          {#each largestExpenses as item, idx (item.id)}
            <button type="button" class="simple-row" onclick={() => onDrillPayee(item.payee)}>
              <div class="simple-left">
                <span class="rank mono">{idx + 1}.</span>
                <div class="simple-info">
                  <div class="simple-name">{item.payee}</div>
                  <div class="simple-sub mono">{item.date} · {item.category} · {item.account}</div>
                </div>
              </div>
              <strong class="mono neg">−{fmtBench(item.amountInBase, item.date)}</strong>
            </button>
          {/each}
        </div>
      {/if}
    </section>

    <!-- 11. RECURRING EXPENSES -->
    <section class="neo-card span-2">
      <div class="card-head">
        <div>
          <h2>Wykryte stałe opłaty</h2>
          <p class="card-sub">Powtarzające się miesięczne koszty (ostatnie 12 mies.)</p>
        </div>
        {#if recurringMonthlyTotal > 0}
          <span class="rec-total mono">{formatMoney(recurringMonthlyTotal, baseCurrency)}/m</span>
        {/if}
      </div>

      {#if recurring.length === 0}
        <p class="empty-msg">Nie wykryto stałych miesięcznych opłat w tym zakresie.</p>
      {:else}
        <div class="recurring-grid">
          {#each recurring as r (r.payee)}
            <button type="button" class="simple-row" onclick={() => onDrillPayee(r.payee)}>
              <div class="simple-left">
                <div class="simple-info">
                  <div class="simple-name">{r.payee}</div>
                  <div class="simple-sub">~{r.typicalDay}. dnia miesiąca · {r.occurrences}× · {r.category}</div>
                </div>
              </div>
              <strong class="mono">{formatMoney(r.monthlyAmount, baseCurrency)}</strong>
            </button>
          {/each}
        </div>
      {/if}
    </section>
  </div>
  {/if}

  {#if anSection === 'all' || anSection === 'clusters' || anSection === 'lab'}
    <AnalyticsScienceSection
      {scopedTransactions}
      {rangedTransactions}
      {baseCurrency}
      currentNetWorth={currentNetWorthTotal}
      {dateFrom}
      {dateTo}
      annual={grouping === 'year'}
      {onSetDateRange}
      {convertCurrency}
      sectionMode={anSection === 'clusters' ? 'clusters' : anSection === 'lab' ? 'lab' : 'all'}
      {onDrillCategory}
      {onCluster}
      {onDrillPayee}
    />
  {/if}
</div>

<style>
  .an-root {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    width: 100%;
  }

  .neo-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 14px 16px;
    box-shadow: none;
    min-width: 0;
  }

  .controls-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    border-top: 3px solid var(--accent-primary);
  }

  .controls-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .quick-pills,
  .bench-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .pill {
    padding: 4px 9px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    font-size: 11.5px;
    font-weight: 600;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .pill:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
    border-color: var(--accent-primary);
  }
  .pill.active {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
    border-color: var(--accent-primary);
  }

  .date-inputs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }
  .date-inputs input,
  .date-inputs select {
    padding: 4px 7px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    font-size: 11.5px;
  }

  .bench-section {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
  }
  .bench-label {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }

  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
  }
  .kpi {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-top: 2px solid var(--border-strong);
    border-radius: 0;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .kpi-inc { border-top-color: var(--income); }
  .kpi-exp { border-top-color: var(--expense); }
  .kpi-sav { border-top-color: var(--accent-primary); }
  .kpi-burn { border-top-color: var(--warning); }
  .kpi-runway { border-top-color: #0d9488; }
  .kpi-lbl {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    font-weight: 700;
  }
  .kpi-val {
    font-size: 14px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .accent { color: var(--accent-primary); }

  .an-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .span-2 {
    grid-column: span 2;
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
    padding-bottom: 7px;
    border-bottom: 1px solid var(--border-subtle);
    flex-wrap: wrap;
  }
  .card-head h2 {
    font-size: 12.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .card-sub {
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 2px;
  }
  .delta-badge {
    font-size: 11.5px;
    font-weight: 700;
    padding: 2px 7px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    white-space: nowrap;
  }
  .inline-legend {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 11px;
    color: var(--text-muted);
  }

  .head-toggles {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .seg-group {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
  }
  .seg-btn {
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 700;
    color: var(--text-secondary);
  }
  .seg-btn.active {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
  }

  .legend-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-bottom: 8px;
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 7px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    font-size: 11px;
  }
  .legend-item:hover {
    border-color: var(--accent-primary);
    background: var(--bg-hover);
  }

  .svg-wrap {
    width: 100%;
    overflow: hidden;
  }
  .section-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-left: auto;
  }
  .wide-svg {
    width: 100%;
    display: block;
    overflow: visible;
  }
  .evo-pop {
    flex-direction: column;
    align-items: stretch;
  }
  .evo-pop-head {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .evo-pop-items {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    font-size: 11px;
  }
  .evo-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  /* Sankey */
  .sankey-summary {
    font-size: 12px;
    font-weight: 700;
  }
  .sankey-wrap {
    width: 100%;
    overflow-x: auto;
  }
  .sankey-svg {
    width: 100%;
    min-width: 560px;
    display: block;
  }

  /* Donut */
  .donut-layout {
    display: grid;
    grid-template-columns: 184px minmax(0, 1fr);
    gap: 14px;
    align-items: center;
  }
  .donut-box {
    position: relative;
    width: 176px;
    height: 176px;
    margin: 0 auto;
  }
  .donut-svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .donut-seg {
    cursor: pointer;
    transition: stroke-width 0.14s ease;
  }
  .donut-center {
    position: absolute;
    inset: 28px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    pointer-events: none;
    gap: 2px;
  }
  .donut-lbl {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    max-width: 108px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .donut-val {
    font-size: 13px;
    font-weight: 700;
  }
  .donut-pct {
    font-size: 11px;
    color: var(--accent-primary);
    font-weight: 700;
  }

  .nw-svg {
    width: 100%;
    display: block;
    overflow: visible;
  }
  .nw-pt {
    cursor: pointer;
  }

  .touch-popover {
    margin-top: 8px;
    padding: 7px 9px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    font-size: 11.5px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .sub-split {
    color: var(--text-muted);
    font-size: 10.5px;
  }

  .bars-scroll {
    overflow-x: auto;
    padding-bottom: 2px;
  }
  .bars-row {
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 155px;
    min-width: 100%;
  }
  .bar-col {
    flex: 1 0 18px;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 3px 1px;
    border-radius: 0;
  }
  .bar-col:hover,
  .bar-col.active {
    background: var(--bg-elevated);
  }
  .bar-pair {
    flex: 1;
    width: 100%;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 1px;
  }
  .bar-item {
    width: 44%;
    max-width: 14px;
    border-radius: 0;
    transition: height 0.2s ease;
  }
  .bar-item.inc { background: var(--income); }
  .bar-item.exp { background: var(--expense); }
  .bar-lbl {
    font-size: 9.5px;
    color: var(--text-muted);
    margin-top: 4px;
    height: 12px;
  }

  /* Savings Rate chart */
  .sav-row {
    position: relative;
    display: flex;
    align-items: stretch;
    gap: 3px;
    height: 155px;
    min-width: 100%;
  }
  .sav-zero-line {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(50% - 8px);
    border-top: 1px dashed var(--border-strong);
    pointer-events: none;
  }
  .sav-col {
    flex: 1 0 18px;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 2px 1px;
  }
  .sav-col:hover,
  .sav-col.active {
    background: var(--bg-elevated);
  }
  .sav-half {
    flex: 1;
    width: 100%;
    display: flex;
    justify-content: center;
  }
  .sav-half.top { align-items: flex-end; }
  .sav-half.bot { align-items: flex-start; }
  .sav-bar {
    width: 62%;
    max-width: 16px;
  }
  .sav-bar.inc { background: var(--income); }
  .sav-bar.exp { background: var(--expense); }

  /* Spending Heatmap */
  .hm-wrap {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .hm-days {
    display: grid;
    grid-template-rows: repeat(7, 14px);
    gap: 3px;
    font-size: 9.5px;
    color: var(--text-muted);
    align-items: center;
    flex-shrink: 0;
  }
  .hm-grid {
    display: flex;
    gap: 3px;
    flex: 1;
  }
  .hm-col {
    display: grid;
    grid-template-rows: repeat(7, 14px);
    gap: 3px;
  }
  .hm-cell {
    width: 14px;
    height: 14px;
    display: inline-block;
    border: 1px solid var(--border-subtle);
  }
  .hm-cell.empty {
    background: transparent;
    border-color: transparent;
  }
  .hm-cell.lv-0 { background: var(--bg-elevated); }
  .hm-cell.lv-1 { background: rgba(29, 78, 216, 0.25); border-color: rgba(29, 78, 216, 0.35); }
  .hm-cell.lv-2 { background: rgba(13, 148, 136, 0.55); border-color: rgba(13, 148, 136, 0.65); }
  .hm-cell.lv-3 { background: rgba(217, 119, 6, 0.72); border-color: rgba(217, 119, 6, 0.85); }
  .hm-cell.lv-4 { background: var(--expense); border-color: var(--expense); }
  .hm-cell.sel { outline: 2px solid var(--text-primary); outline-offset: -1px; }
  .hm-footer {
    margin-top: 8px;
    padding-top: 7px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-size: 11px;
  }
  .hm-scale {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10px;
    color: var(--text-muted);
  }
  .hm-scale .hm-cell {
    width: 10px;
    height: 10px;
  }

  /* Seasonality & Weekday charts */
  .season-grid {
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    gap: 4px;
    height: 165px;
    align-items: end;
  }
  .wk-grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 6px;
    height: 165px;
    align-items: end;
  }
  .wk-col {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
  }
  .wk-pct {
    font-size: 9.5px;
    color: var(--text-muted);
    height: 13px;
  }
  .wk-track {
    flex: 1;
    width: 100%;
    max-width: 30px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    display: flex;
    align-items: flex-end;
  }
  .wk-bar {
    width: 100%;
    background: var(--accent-primary);
    opacity: 0.78;
    transition: height 0.2s ease;
  }
  .wk-bar.peak {
    background: var(--expense);
    opacity: 1;
  }
  .wk-bar.low {
    background: var(--income);
    opacity: 1;
  }
  .wk-lbl {
    font-size: 10.5px;
  }
  .wk-avg {
    font-size: 9.5px;
    color: var(--text-muted);
  }

  .cat-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .cat-item {
    width: 100%;
    text-align: left;
    padding: 5px 5px;
    border-radius: 0;
  }
  .cat-item:hover,
  .cat-item.active {
    background: var(--bg-elevated);
  }
  .cat-item-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    margin-bottom: 3px;
  }
  .cat-name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pct {
    font-size: 10.5px;
    color: var(--text-muted);
  }
  .cat-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .delta {
    font-size: 10.5px;
    font-weight: 700;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 0;
    flex-shrink: 0;
    display: inline-block;
  }

  .bar-track {
    height: 5px;
    border-radius: 0;
    background: var(--bg-elevated);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    border-radius: 0;
  }

  .alloc-bar {
    height: 14px;
    border-radius: 0;
    overflow: hidden;
    display: flex;
    gap: 2px;
    margin-bottom: 10px;
  }
  .alloc-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  .alloc-pill {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    font-size: 11.5px;
  }
  .alloc-left {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .simple-list {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .recurring-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 14px;
  }
  .simple-row {
    width: 100%;
    text-align: left;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 4px;
    border-radius: 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .simple-row:hover {
    background: var(--bg-elevated);
  }
  .simple-left {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
  }
  .rank {
    color: var(--text-muted);
    font-weight: 700;
    width: 18px;
    flex-shrink: 0;
  }
  .simple-info {
    min-width: 0;
    flex: 1;
  }
  .simple-name {
    font-weight: 600;
    font-size: 12.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .simple-sub {
    font-size: 10.5px;
    color: var(--text-muted);
    margin-top: 1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rec-total {
    font-size: 12.5px;
    font-weight: 700;
    color: var(--accent-primary);
    white-space: nowrap;
  }
  .pos { color: var(--income); }
  .neg { color: var(--expense); }
  .empty-msg {
    color: var(--text-muted);
    font-size: 12.5px;
    padding: 8px 0;
  }

  @media (max-width: 980px) {
    .an-grid {
      grid-template-columns: 1fr;
    }
    .span-2 {
      grid-column: span 1;
    }
    .kpi-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .donut-layout {
      grid-template-columns: 1fr;
    }
    .recurring-grid {
      grid-template-columns: 1fr;
    }
  }
  @media (max-width: 768px) {
    .an-root {
      padding: 6px 6px 76px;
      gap: 8px;
    }
    .neo-card {
      padding: 10px 9px;
    }
    .card-head {
      margin-bottom: 8px;
      padding-bottom: 6px;
    }
    .kpi-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .kpi {
      padding: 7px 8px;
    }
    .alloc-grid {
      grid-template-columns: 1fr;
    }
    .wide-svg {
      height: 185px;
    }
    .season-grid {
      gap: 2px;
      height: 145px;
    }
    .season-grid .wk-pct {
      font-size: 8px;
    }
  }
</style>
