<script lang="ts">
  import {
    buildCashflowSankey,
    buildCategoryBreakdown,
    buildCategoryEvolution,
    buildCurrencyAllocation,
    buildLargestExpenses,
    buildNetWorthSeries,
    buildTopPayees,
    buildWeekdaySpending,
    detectRecurringExpenses,
    EDITORIAL_PALETTE,
    formatBenchmarkAmount,
  } from '../lib/analytics';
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
    onDrillPayee,
  }: Props = $props();

  let benchmark = $state<AnalyticsBenchmarkUnit>('nominal');
  let selectedNwIdx = $state<number | null>(null);
  let selectedCashIdx = $state<number | null>(null);
  let selectedEvoIdx = $state<number | null>(null);
  let selectedDonutIdx = $state<number | null>(null);
  let selectedSavIdx = $state<number | null>(null);
  let hoveredSankey = $state<string | null>(null);
  let evoScale = $state<'abs' | 'pct'>('abs');
  let evoMode = $state<'group' | 'detail'>('group');
  let donutMode = $state<'group' | 'detail'>('group');

  const convertBaseToPln = (val: number) => convertCurrency(val, baseCurrency, 'PLN');

  let rangedTransactions = $derived(
    scopedTransactions.filter(
      (t) => (!dateFrom || t.date >= dateFrom) && (!dateTo || t.date <= dateTo),
    ),
  );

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

  // Top-level grouped categories for the Donut chart when donutMode === 'group'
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

  // Donut SVG arc segments (circumference-based stroke-dasharray)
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

  let evolution = $derived(
    buildCategoryEvolution(rangedTransactions, baseCurrency, convertCurrency, grouping, evoMode, 6, 30),
  );

  // Stacked area SVG geometry for Category Evolution
  const EVO_W = 680;
  const EVO_H = 210;
  const EVO_PAD_L = 12;
  const EVO_PAD_R = 12;
  const EVO_PAD_T = 12;
  const EVO_PAD_B = 26;
  let evoGeometry = $derived.by(() => {
    const periods = evolution.periods;
    const cats = evolution.categories;
    if (periods.length === 0 || cats.length === 0) {
      return {
        xs: [] as number[],
        layers: [] as Array<{ name: string; color: string; path: string }>,
      };
    }
    const plotW = EVO_W - EVO_PAD_L - EVO_PAD_R;
    const plotH = EVO_H - EVO_PAD_T - EVO_PAD_B;
    const xs = periods.map((_, i) =>
      periods.length === 1 ? EVO_W / 2 : EVO_PAD_L + (i / (periods.length - 1)) * plotW,
    );

    // Build cumulative top/bottom arrays per category (stacked bottom-up)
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

        const yBot = EVO_PAD_T + plotH * (1 - normBot);
        const yTop = EVO_PAD_T + plotH * (1 - normTop);
        topPts.push([xs[i]!, yTop]);
        botPts.push([xs[i]!, yBot]);
      }

      if (periods.length === 1) {
        const x = xs[0]!;
        const [_, yTop] = topPts[0]!;
        const [__, yBot] = botPts[0]!;
        layers.push({
          name: cat.name,
          color: cat.color,
          path: `M ${x - 24} ${yTop} L ${x + 24} ${yTop} L ${x + 24} ${yBot} L ${x - 24} ${yBot} Z`,
        });
      } else {
        const dTop = topPts
          .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
          .join(' ');
        const dBot = botPts
          .slice()
          .reverse()
          .map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`)
          .join(' ');
        layers.push({ name: cat.name, color: cat.color, path: `${dTop} ${dBot} Z` });
      }
    }

    return { xs, layers };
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

  // Sankey cashflow diagram
  let sankey = $derived(buildCashflowSankey(rangedTransactions, baseCurrency, convertCurrency));
  const SK_W = 680;
  const SK_H = 260;
  const SK_TOP = 16;
  const SK_BOT = 16;
  let sankeyLayout = $derived.by(() => {
    if (sankey.totalFlow <= 0) {
      return { left: [], right: [], centerY: SK_TOP, centerH: SK_H - SK_TOP - SK_BOT, linksLeft: [], linksRight: [] };
    }
    const usableH = SK_H - SK_TOP - SK_BOT;
    const gap = 8;

    const layoutColumn = (items: typeof sankey.sources, x: number) => {
      const totalGap = Math.max(0, items.length - 1) * gap;
      const avail = Math.max(40, usableH - totalGap);
      let y = SK_TOP;
      return items.map((item) => {
        const h = Math.max(10, (item.amount / sankey.totalFlow) * avail);
        const node = { ...item, x, y, h };
        y += h + gap;
        return node;
      });
    };

    const left = layoutColumn(sankey.sources, 130);
    const right = layoutColumn(sankey.targets, SK_W - 142);

    const centerX = SK_W / 2 - 6;
    const centerW = 12;
    const centerH = Math.min(usableH, Math.max(80, usableH * 0.82));
    const centerY = SK_TOP + (usableH - centerH) / 2;

    const bezierBand = (x0: number, y0t: number, y0b: number, x1: number, y1t: number, y1b: number) => {
      const mx = (x0 + x1) / 2;
      return `M ${x0} ${y0t.toFixed(1)} C ${mx} ${y0t.toFixed(1)}, ${mx} ${y1t.toFixed(1)}, ${x1} ${y1t.toFixed(1)} L ${x1} ${y1b.toFixed(1)} C ${mx} ${y1b.toFixed(1)}, ${mx} ${y0b.toFixed(1)}, ${x0} ${y0b.toFixed(1)} Z`;
    };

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
  // Monthly burn estimate (based on distinct months in ranged expenses) for Runway KPI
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

  function setQuickDays(days: number | null) {
    if (days === null) {
      onSetDateRange('', '');
      return;
    }
    const end = new Date();
    const start = new Date(end.getTime() - (days - 1) * 86_400_000);
    onSetDateRange(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10));
  }

  // SVG Net Worth geometry
  const W = 360;
  const H = 155;
  let nwGeometry = $derived.by(() => {
    if (netWorthSeries.length === 0) return { pts: [] as Array<{ x: number; y: number; i: number }>, line: '', area: '' };
    const values = netWorthSeries.map(
      (pt) => formatBenchmarkAmount(pt.total, `${pt.month}-28`, benchmark, baseCurrency, history, convertBaseToPln).value,
    );
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const padMin = min - span * 0.08;
    const padMax = max + span * 0.08;
    const pts = values.map((v, i) => {
      const x =
        netWorthSeries.length === 1
          ? W / 2
          : 16 + (i / (netWorthSeries.length - 1)) * (W - 32);
      const y = H - 22 - ((v - padMin) / (padMax - padMin || 1)) * (H - 36);
      return { x, y, i };
    });
    const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const area = `${pts[0]!.x.toFixed(1)},${H - 22} ${line} ${pts[pts.length - 1]!.x.toFixed(1)},${H - 22}`;
    return { pts, line, area };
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
    { id: 'cpi', label: 'CPI GUS (dzis. PLN)' },
    { id: 'wage', label: '% śr. pensji' },
    { id: 'gold', label: 'Złoto (g)' },
    { id: 'btc', label: 'BTC (mBTC)' },
    { id: 'bigmac', label: 'Big Mac' },
  ];
</script>

<div class="an-root">
  <!-- RANGE, BENCHMARK & EXECUTIVE KPI STRIP -->
  <section class="neo-card controls-card">
    <div class="controls-top">
      <div class="quick-pills">
        <button type="button" class="pill" onclick={() => setQuickDays(30)}>30D</button>
        <button type="button" class="pill" onclick={() => setQuickDays(90)}>3M</button>
        <button type="button" class="pill" onclick={() => setQuickDays(180)}>6M</button>
        <button type="button" class="pill" onclick={() => setQuickDays(365)}>1R</button>
        <button type="button" class="pill" onclick={() => setQuickDays(null)}>Wszystko</button>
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
          <option value="month">Miesiąc</option>
          <option value="quarter">Kwartał</option>
          <option value="year">Rok</option>
        </select>
      </div>
    </div>

    <div class="bench-section">
      <div class="bench-label">Siła nabywcza / jednostka ({presetLabel}):</div>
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
        <span class="kpi-lbl">Stopa oszczędności</span>
        <strong class="kpi-val mono" class:pos={savingsRate >= 0} class:neg={savingsRate < 0}>{savingsRate}%</strong>
      </div>
      <div class="kpi kpi-burn">
        <span class="kpi-lbl">Śr. wydatek / okres</span>
        <strong class="kpi-val mono">{fmtBench(avgPeriodExp)}</strong>
      </div>
      <div class="kpi kpi-runway">
        <span class="kpi-lbl">Runway (rezerwa)</span>
        <strong class="kpi-val mono accent">
          {runwayMonths !== null
            ? `${runwayMonths.toLocaleString('pl-PL', { maximumFractionDigits: 1 })} mies.`
            : '—'}
        </strong>
      </div>
    </div>
  </section>

  <!-- FULL-WIDTH: CATEGORY EVOLUTION OVER TIME (STACKED STREAM) -->
  <section class="neo-card">
    <div class="card-head">
      <div>
        <h2>Ewolucja kategorii w czasie</h2>
        <p class="card-sub">Jak zmienia się struktura wydatków w kolejnych okresach · kliknij kolumnę</p>
      </div>
      <div class="head-toggles">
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
            Udział %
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

      <svg class="wide-svg" viewBox="0 0 {EVO_W} {EVO_H}" role="img" aria-label="Ewolucja kategorii w czasie">
        <!-- horizontal gridlines -->
        {#each [0.25, 0.5, 0.75, 1] as frac}
          {@const gy = EVO_PAD_T + (EVO_H - EVO_PAD_T - EVO_PAD_B) * (1 - frac)}
          <line x1={EVO_PAD_L} y1={gy} x2={EVO_W - EVO_PAD_R} y2={gy} stroke="var(--border-subtle)" stroke-dasharray="3 3" />
        {/each}

        {#each evoGeometry.layers as layer (layer.name)}
          <path d={layer.path} fill={layer.color} fill-opacity="0.82" stroke="var(--bg-surface)" stroke-width="1" />
        {/each}

        <!-- Interactive vertical slices -->
        {#each evolution.periods as p, i (p.key)}
          {@const x = evoGeometry.xs[i]!}
          {@const isSel = activeEvoPeriod?.key === p.key}
          {@const stepLabel = Math.max(1, Math.ceil(evolution.periods.length / 8))}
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
              x={x - Math.max(8, (EVO_W / evolution.periods.length) / 2)}
              y={EVO_PAD_T}
              width={Math.max(16, EVO_W / evolution.periods.length)}
              height={EVO_H - EVO_PAD_T - EVO_PAD_B}
              fill="transparent"
            />
            {#if isSel}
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
              <text x={x} y={EVO_H - 6} text-anchor="middle" font-size="10" fill="var(--text-muted)">
                {p.label}
              </text>
            {/if}
          </g>
        {/each}
      </svg>

      {#if activeEvoPeriod}
        <div class="touch-popover evo-pop mono">
          <div class="evo-pop-head">
            <strong>{activeEvoPeriod.label}</strong>
            <span>Razem: <strong>{fmtBench(activeEvoPeriod.total, activeEvoPeriod.key.slice(0, 7))}</strong></span>
          </div>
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
        </div>
      {/if}
    {/if}
  </section>

  <!-- FULL-WIDTH: CASHFLOW SANKEY DIAGRAM -->
  <section class="neo-card">
    <div class="card-head">
      <div>
        <h2>Przepływ pieniędzy (Sankey)</h2>
        <p class="card-sub">Skąd napływają środki i dokąd trafiają · kliknij kategorię, aby otworzyć księgę</p>
      </div>
      {#if sankey.totalFlow > 0}
        <span class="mono sankey-summary" class:pos={sankey.netSavings >= 0} class:neg={sankey.netSavings < 0}>
          {sankey.netSavings >= 0 ? 'Nadwyżka +' : 'Deficyt '}{formatMoney(sankey.netSavings, baseCurrency)}
        </span>
      {/if}
    </div>

    {#if sankey.totalFlow <= 0}
      <p class="empty-msg">Brak przepływów w wybranym zakresie.</p>
    {:else}
      <div class="sankey-wrap">
        <svg class="sankey-svg" viewBox="0 0 {SK_W} {SK_H}" role="img" aria-label="Diagram przepływu pieniędzy Sankey">
          <!-- Ribbons -->
          {#each sankeyLayout.linksLeft as l (l.key)}
            <path
              d={l.path}
              fill={l.node.color}
              fill-opacity={hoveredSankey && hoveredSankey !== l.key ? 0.16 : 0.42}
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
              fill-opacity={hoveredSankey && hoveredSankey !== r.key ? 0.16 : 0.42}
              role="button"
              tabindex="0"
              class="nw-pt"
              onmouseenter={() => (hoveredSankey = r.key)}
              onmouseleave={() => (hoveredSankey = null)}
              onclick={() => r.node.drillCategory && onDrillCategory(r.node.drillCategory)}
              onkeydown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && r.node.drillCategory) onDrillCategory(r.node.drillCategory);
              }}
            />
          {/each}

          <!-- Center Budget Bar -->
          <rect
            x={sankeyLayout.centerX}
            y={sankeyLayout.centerY}
            width={sankeyLayout.centerW}
            height={sankeyLayout.centerH}
            fill="var(--text-primary)"
          />
          <text
            x={sankeyLayout.centerX + sankeyLayout.centerW / 2}
            y={sankeyLayout.centerY - 4}
            text-anchor="middle"
            font-size="10"
            font-weight="700"
            fill="var(--text-secondary)"
          >
            BUDŻET · {formatMoney(sankey.totalFlow, baseCurrency)}
          </text>

          <!-- Left Nodes (Income Sources) -->
          {#each sankeyLayout.left as n (n.name)}
            <rect x={n.x} y={n.y} width="12" height={n.h} fill={n.color} />
            <text
              x={n.x - 6}
              y={n.y + n.h / 2 - 2}
              text-anchor="end"
              font-size="10.5"
              font-weight="700"
              fill="var(--text-primary)"
            >
              {n.name.slice(0, 18)}
            </text>
            <text
              x={n.x - 6}
              y={n.y + n.h / 2 + 10}
              text-anchor="end"
              font-size="9.5"
              fill="var(--text-muted)"
            >
              {n.share}% · {formatMoney(n.amount, baseCurrency)}
            </text>
          {/each}

          <!-- Right Nodes (Expenses + Net Savings) -->
          {#each sankeyLayout.right as n (n.name)}
            <rect x={n.x} y={n.y} width="12" height={n.h} fill={n.color} />
            <text
              x={n.x + 18}
              y={n.y + n.h / 2 - 2}
              text-anchor="start"
              font-size="10.5"
              font-weight="700"
              fill={n.kind === 'savings' ? 'var(--income)' : 'var(--text-primary)'}
            >
              {n.name.slice(0, 18)}
            </text>
            <text
              x={n.x + 18}
              y={n.y + n.h / 2 + 10}
              text-anchor="start"
              font-size="9.5"
              fill="var(--text-muted)"
            >
              {n.share}% · {formatMoney(n.amount, baseCurrency)}
            </text>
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
          <p class="card-sub">Najedź / tapnij wycinek lub kliknij kategorię w tabeli</p>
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
          <p class="card-sub">Historyczne kursy walut · z uwzględnieniem kont zamkniętych</p>
        </div>
      </div>

      {#if netWorthSeries.length === 0}
        <p class="empty-msg">Brak danych w wybranym zakresie.</p>
      {:else}
        <svg class="nw-svg" viewBox="0 0 {W} {H}" role="img" aria-label="Wykres majątku netto">
          <defs>
            <linearGradient id="vtNwFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent-primary)" stop-opacity="0.28" />
              <stop offset="100%" stop-color="var(--accent-primary)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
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
              <rect
                x={p.x - (isSelected ? 4 : 2.5)}
                y={p.y - (isSelected ? 4 : 2.5)}
                width={isSelected ? 8 : 5}
                height={isSelected ? 8 : 5}
                fill={isSelected ? 'var(--accent-primary)' : 'var(--bg-surface)'}
                stroke="var(--accent-primary)"
                stroke-width="1.8"
              />
              {#if showLabel}
                <text x={p.x} y={H - 5} text-anchor="middle" font-size="10" fill="var(--text-muted)">
                  {netWorthSeries[p.i]!.label}
                </text>
              {/if}
            </g>
          {/each}
        </svg>

        {#if activeNwPoint}
          <div class="touch-popover mono">
            <span><strong>{activeNwPoint.label}</strong></span>
            <span>Razem: <strong>{fmtBench(activeNwPoint.total, `${activeNwPoint.month}-28`)}</strong></span>
            <span class="sub-split">
              Fiat: {fmtBench(activeNwPoint.fiat, `${activeNwPoint.month}-28`)}
              {#if Math.abs(activeNwPoint.crypto) > 0.01}
                · Krypto: {fmtBench(activeNwPoint.crypto, `${activeNwPoint.month}-28`)}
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
          <p class="card-sub">Tapnij dowolny okres, aby zobaczyć liczby</p>
        </div>
      </div>

      {#if cashflow.periods.length === 0}
        <p class="empty-msg">Brak operacji w wybranym zakresie.</p>
      {:else}
        <div class="bars-scroll">
          <div class="bars-row">
            {#each cashflow.periods as period, i (period.key)}
              {@const isSel = activeCashPeriod?.key === period.key}
              {@const incPct = cashflow.maxValue > 0 ? Math.max(period.income > 0 ? 4 : 0, Math.round((period.income / cashflow.maxValue) * 100)) : 0}
              {@const expPct = cashflow.maxValue > 0 ? Math.max(period.expense > 0 ? 4 : 0, Math.round((period.expense / cashflow.maxValue) * 100)) : 0}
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
                <span class="bar-lbl">{period.label.split(' ')[0]}</span>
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
          <p class="card-sub">Procent przychodów zostający na plusie (lub deficyt poniżej 0%)</p>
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
              {@const h = Math.max(4, Math.round(Math.abs(sp.rate) / 2))}
              <button
                type="button"
                class="sav-col"
                class:active={isSel}
                onclick={() => (selectedSavIdx = i)}
              >
                <div class="sav-half top">
                  {#if sp.rate >= 0}
                    <span class="sav-bar inc" style="height:{h}%"></span>
                  {/if}
                </div>
                <div class="sav-half bot">
                  {#if sp.rate < 0}
                    <span class="sav-bar exp" style="height:{h}%"></span>
                  {/if}
                </div>
                <span class="bar-lbl">{sp.label.split(' ')[0]}</span>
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

    <!-- 5. WEEKDAY SPENDING RHYTHM -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Rytm wydatków — dni tygodnia</h2>
          <p class="card-sub">
            {#if peakWeekday && peakWeekday.total > 0}
              Najdroższy dzień: <strong>{peakWeekday.label}</strong> ({peakWeekday.share}% · śr. {formatMoney(peakWeekday.avg, baseCurrency)}/tx)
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

    <!-- 6. CURRENCY & ASSET ALLOCATION -->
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

    <!-- 7. TOP PAYEES -->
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

    <!-- 8. LARGEST SINGLE EXPENSES -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Największe pojedyncze wydatki</h2>
          <p class="card-sub">Top 8 operacji w wybranym okresie · kliknij, aby wyszukać</p>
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

    <!-- 9. RECURRING EXPENSES -->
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
            <button type="button" class="simple-row rec-card" onclick={() => onDrillPayee(r.payee)}>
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
</div>

<style>
  .an-root {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px;
    max-width: 1280px;
    margin: 0 auto;
    width: 100%;
  }

  .neo-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 16px 18px;
    box-shadow: none;
    min-width: 0;
  }

  .controls-card {
    display: flex;
    flex-direction: column;
    gap: 14px;
    border-top: 3px solid var(--accent-primary);
  }

  .controls-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .quick-pills,
  .bench-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .pill {
    padding: 5px 10px;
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
    gap: 6px;
  }
  .date-inputs input,
  .date-inputs select {
    padding: 5px 8px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    font-size: 12px;
  }

  .bench-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .bench-label {
    font-size: 11px;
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
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 3px;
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
    font-size: 14.5px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .accent { color: var(--accent-primary); }

  .an-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }
  .span-2 {
    grid-column: span 2;
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border-subtle);
    flex-wrap: wrap;
  }
  .card-head h2 {
    font-size: 13px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .card-sub {
    font-size: 11.5px;
    color: var(--text-muted);
    margin-top: 2px;
  }

  .head-toggles {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .seg-group {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
  }
  .seg-btn {
    padding: 4px 9px;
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
    gap: 6px;
    margin-bottom: 10px;
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    font-size: 11.5px;
  }
  .legend-item:hover {
    border-color: var(--accent-primary);
    background: var(--bg-hover);
  }

  .wide-svg {
    width: 100%;
    height: 210px;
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
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .evo-pop-items {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 14px;
    font-size: 11.5px;
  }
  .evo-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  /* Sankey */
  .sankey-summary {
    font-size: 12.5px;
    font-weight: 700;
  }
  .sankey-wrap {
    overflow-x: auto;
  }
  .sankey-svg {
    width: 100%;
    min-width: 560px;
    height: 260px;
    display: block;
  }

  /* Donut */
  .donut-layout {
    display: grid;
    grid-template-columns: 190px minmax(0, 1fr);
    gap: 16px;
    align-items: center;
  }
  .donut-box {
    position: relative;
    width: 180px;
    height: 180px;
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
    max-width: 110px;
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
    height: 160px;
    display: block;
    overflow: visible;
  }
  .nw-pt {
    cursor: pointer;
  }

  .touch-popover {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    font-size: 12px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sub-split {
    color: var(--text-muted);
    font-size: 11px;
  }

  .bars-scroll {
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .bars-row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    height: 155px;
    min-width: 100%;
  }
  .bar-col {
    flex: 1 0 34px;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 4px 2px;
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
    gap: 2px;
  }
  .bar-item {
    width: 42%;
    max-width: 16px;
    border-radius: 0;
    transition: height 0.2s ease;
  }
  .bar-item.inc { background: var(--income); }
  .bar-item.exp { background: var(--expense); }
  .bar-lbl {
    font-size: 10px;
    color: var(--text-muted);
    margin-top: 5px;
  }

  /* Savings Rate chart */
  .sav-row {
    position: relative;
    display: flex;
    align-items: stretch;
    gap: 5px;
    height: 155px;
    min-width: 100%;
  }
  .sav-zero-line {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(50% - 9px);
    border-top: 1px dashed var(--border-strong);
    pointer-events: none;
  }
  .sav-col {
    flex: 1 0 30px;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 2px;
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
    width: 58%;
    max-width: 18px;
  }
  .sav-bar.inc { background: var(--income); }
  .sav-bar.exp { background: var(--expense); }

  /* Weekday chart */
  .wk-grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 8px;
    height: 170px;
    align-items: end;
  }
  .wk-col {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .wk-pct {
    font-size: 10px;
    color: var(--text-muted);
  }
  .wk-track {
    flex: 1;
    width: 100%;
    max-width: 32px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    display: flex;
    align-items: flex-end;
  }
  .wk-bar {
    width: 100%;
    background: var(--accent-primary);
    opacity: 0.72;
    transition: height 0.2s ease;
  }
  .wk-bar.peak {
    background: var(--expense);
    opacity: 1;
  }
  .wk-lbl {
    font-size: 11px;
  }
  .wk-avg {
    font-size: 10px;
    color: var(--text-muted);
  }

  .cat-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .cat-item {
    width: 100%;
    text-align: left;
    padding: 5px 6px;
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
    margin-bottom: 4px;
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
    font-size: 11px;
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
    font-size: 11px;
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
    margin-bottom: 12px;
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
    padding: 7px 9px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    font-size: 12px;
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
    gap: 0 16px;
  }
  .simple-row {
    width: 100%;
    text-align: left;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 6px;
    border-radius: 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .simple-row:hover {
    background: var(--bg-elevated);
  }
  .simple-left {
    display: flex;
    align-items: center;
    gap: 8px;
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
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .simple-sub {
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rec-total {
    font-size: 13px;
    font-weight: 700;
    color: var(--accent-primary);
    white-space: nowrap;
  }
  .pos { color: var(--income); }
  .neg { color: var(--expense); }
  .empty-msg {
    color: var(--text-muted);
    font-size: 13px;
    padding: 10px 0;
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
      padding: 12px 12px 84px;
      gap: 12px;
    }
    .neo-card {
      padding: 14px;
    }
    .kpi-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .alloc-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
