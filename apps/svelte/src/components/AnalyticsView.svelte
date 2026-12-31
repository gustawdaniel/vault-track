<script lang="ts">
  import {
    buildCategoryBreakdown,
    buildCurrencyAllocation,
    buildNetWorthSeries,
    buildTopPayees,
    detectRecurringExpenses,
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

  let allocation = $derived(
    buildCurrencyAllocation(accountsWithMeta, selectedAccountIds, baseCurrency, convertCurrency),
  );

  let topPayees = $derived(buildTopPayees(rangedTransactions, baseCurrency, convertCurrency, 8));
  let recurring = $derived(detectRecurringExpenses(scopedTransactions, baseCurrency, convertCurrency));
  let recurringMonthlyTotal = $derived(
    recurring.reduce((s, r) => s + r.monthlyAmount, 0),
  );

  let savingsRate = $derived(
    cashflow.totalIncome > 0
      ? Math.round(((cashflow.totalIncome - cashflow.totalExpense) / cashflow.totalIncome) * 100)
      : 0,
  );
  let avgMonthlyExp = $derived(
    cashflow.periods.length > 0 ? cashflow.totalExpense / cashflow.periods.length : 0,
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
  const H = 150;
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
    { id: 'wage', label: '% średniej pensji' },
    { id: 'gold', label: 'Złoto (g)' },
    { id: 'btc', label: 'BTC (mBTC)' },
    { id: 'bigmac', label: 'Big Mac' },
  ];
</script>

<div class="an-root">
  <!-- RANGE & PURCHASING POWER CONTROLS -->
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
      <div class="kpi">
        <span class="kpi-lbl">Przychody</span>
        <strong class="kpi-val mono pos">{fmtBench(cashflow.totalIncome)}</strong>
      </div>
      <div class="kpi">
        <span class="kpi-lbl">Wydatki</span>
        <strong class="kpi-val mono neg">{fmtBench(cashflow.totalExpense)}</strong>
      </div>
      <div class="kpi">
        <span class="kpi-lbl">Stopa oszczędności</span>
        <strong class="kpi-val mono" class:pos={savingsRate >= 0} class:neg={savingsRate < 0}>{savingsRate}%</strong>
      </div>
      <div class="kpi">
        <span class="kpi-lbl">Śr. wydatek / okres</span>
        <strong class="kpi-val mono">{fmtBench(avgMonthlyExp)}</strong>
      </div>
    </div>
  </section>

  <div class="an-grid">
    <!-- 1. NET WORTH OVER TIME -->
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
              <stop offset="0%" stop-color="var(--accent-primary)" stop-opacity="0.34" />
              <stop offset="100%" stop-color="var(--accent-primary)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <polygon points={nwGeometry.area} fill="url(#vtNwFill)" />
          <polyline
            points={nwGeometry.line}
            fill="none"
            stroke="var(--accent-primary)"
            stroke-width="2.5"
            stroke-linejoin="round"
            stroke-linecap="round"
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
              <circle
                cx={p.x}
                cy={p.y}
                r={isSelected ? 5.5 : 3}
                fill={isSelected ? 'var(--accent-primary)' : 'var(--bg-surface)'}
                stroke="var(--accent-primary)"
                stroke-width="2"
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

    <!-- 2. CASHFLOW -->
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

    <!-- 3. CATEGORY BREAKDOWN -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Wydatki wg kategorii</h2>
          <p class="card-sub">Tapnij kategorię, aby zobaczyć transakcje w księdze</p>
        </div>
      </div>

      {#if categories.length === 0}
        <p class="empty-msg">Brak wydatków w wybranym zakresie.</p>
      {:else}
        <div class="cat-list">
          {#each categories.slice(0, 12) as item (item.category)}
            <button
              type="button"
              class="cat-item"
              onclick={() => onDrillCategory(item.category === 'Bez kategorii' ? '' : item.category)}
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
      {/if}
    </section>

    <!-- 4. CURRENCY & ASSET ALLOCATION -->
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

    <!-- 5. TOP PAYEES -->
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

    <!-- 6. RECURRING EXPENSES -->
    <section class="neo-card">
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
        <div class="simple-list">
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
</div>

<style>
  .an-root {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 16px;
    max-width: 1240px;
    margin: 0 auto;
    width: 100%;
  }

  .neo-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-card);
    padding: 18px;
    box-shadow: var(--card-shadow);
    min-width: 0;
  }

  .controls-card {
    display: flex;
    flex-direction: column;
    gap: 14px;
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
    gap: 6px;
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
    border-color: var(--border-strong);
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
    gap: 7px;
  }
  .bench-label {
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }

  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
  }
  .kpi {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .kpi-lbl {
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    font-weight: 700;
  }
  .kpi-val {
    font-size: 15px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .an-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border-subtle);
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

  .cat-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .cat-item {
    width: 100%;
    text-align: left;
    padding: 6px 6px;
    border-radius: 0;
  }
  .cat-item:hover {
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
    height: 6px;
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
    gap: 4px;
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
    font-weight: 800;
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

  @media (max-width: 960px) {
    .an-grid {
      grid-template-columns: 1fr;
    }
    .kpi-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (max-width: 768px) {
    .an-root {
      padding: 12px 12px 96px;
      gap: 12px;
    }
    .neo-card {
      padding: 15px;
    }
    .alloc-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
