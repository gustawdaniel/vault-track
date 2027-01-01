<script lang="ts">
  import ClusterPeriod from './ClusterPeriod.svelte';
  import { clusterPeriod, inAnalyticsRange } from '../lib/analytics-range';
  import type { Currency } from '../lib/types';
  import type { EnrichedTransaction } from '../lib/engine';
  import { formatMoney } from '../lib/engine';
  import { fmtCompactAxis } from '../lib/analytics';
  import {
    buildBootstrapForecast,
    buildBurnPaceCurve,
    buildExpenseDistribution,
    buildSpendingClusters,
    buildSpendingDriftAndAnomalies,
  } from '../lib/analytics-science';

  let {
    scopedTransactions,
    rangedTransactions,
    baseCurrency,
    currentNetWorth,
    dateFrom,
    dateTo,
    annual,
    onSetDateRange,
    convertCurrency,
    sectionMode = 'all',
    onDrillCategory,
    onDrillPayee,
  }: {
    scopedTransactions: EnrichedTransaction[];
    rangedTransactions: EnrichedTransaction[];
    baseCurrency: Currency;
    currentNetWorth: number;
    dateFrom: string;
    dateTo: string;
    annual: boolean;
    onSetDateRange: (from: string, to: string) => void;
    convertCurrency: (amount: number, from: Currency, to: Currency) => number;
    sectionMode?: 'all' | 'clusters' | 'lab';
    onDrillCategory: (cat: string) => void;
    onDrillPayee: (payee: string) => void;
  } = $props();

  // Interactive states
  let clusterView = $state<'grid' | 'graph'>('grid');
  let selectedClusterId = $state<string | null>(null);
  let forecastHorizon = $state<6 | 12 | 24>(12);
  let openMethod = $state<Record<string, boolean>>({});

  // Responsive container widths so SVGs ALWAYS stretch edge-to-edge on desktop!
  let burnWrapW = $state(760);
  let fcWrapW = $state(760);
  let graphWrapW = $state(760);
  let ecdfWrapW = $state(520);

  function toggleMethod(key: string) {
    openMethod = { ...openMethod, [key]: !openMethod[key] };
  }

  // Computed scientific datasets
  let burn = $derived(buildBurnPaceCurve(scopedTransactions, baseCurrency, convertCurrency, dateTo || undefined));
  let driftData = $derived(buildSpendingDriftAndAnomalies(rangedTransactions, baseCurrency, convertCurrency));
  let dist = $derived(buildExpenseDistribution(rangedTransactions, baseCurrency, convertCurrency));
  let forecast = $derived(
    buildBootstrapForecast(scopedTransactions, currentNetWorth, baseCurrency, convertCurrency, forecastHorizon, 300),
  );
  const years = $derived([...new Set(scopedTransactions.map(t => t.date.slice(0, 4)))].sort().reverse());
  const period = $derived(clusterPeriod(dateFrom, dateTo, annual, years[0]));
  const clusterRows = $derived(period.from === dateFrom && period.to === dateTo
    ? rangedTransactions
    : inAnalyticsRange(scopedTransactions, period.from, period.to));

  function drillCluster(action: (value: string) => void, value: string) {
    if (period.from !== dateFrom || period.to !== dateTo) onSetDateRange(period.from, period.to);
    action(value);
  }

  let clusterData = $derived(buildSpendingClusters(clusterRows, baseCurrency, convertCurrency, 12));

  let activeCluster = $derived(
    clusterData.clusters.find((c) => c.id === selectedClusterId) || clusterData.clusters[0] || null,
  );

  /* --- 1. Burn Curve SVG geometry (responsive full-width) --- */
  const BURN_H = 210;
  let burnW = $derived(Math.max(460, Math.round(burnWrapW)));
  let burnGeo = $derived.by(() => {
    const pts = burn.points;
    if (pts.length === 0) return null;
    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = burnW - padL - padR;
    const plotH = BURN_H - padT - padB;
    const maxVal = Math.max(
      ...pts.map((p) => Math.max(p.p75, p.median, p.current ?? 0)),
      1,
    ) * 1.08;

    const xOf = (day: number) => padL + ((day - 1) / 30) * plotW;
    const yOf = (val: number) => padT + plotH * (1 - val / maxVal);

    const p75Pts = pts.map((p) => `${xOf(p.day).toFixed(1)},${yOf(p.p75).toFixed(1)}`);
    const p25Pts = pts.slice().reverse().map((p) => `${xOf(p.day).toFixed(1)},${yOf(p.p25).toFixed(1)}`);
    const iqrPolygon = `${p75Pts.join(' ')} ${p25Pts.join(' ')}`;
    const medLine = pts.map((p) => `${xOf(p.day).toFixed(1)},${yOf(p.median).toFixed(1)}`).join(' ');
    const curPts = pts.filter((p) => p.current !== null);
    const curLine = curPts.map((p) => `${xOf(p.day).toFixed(1)},${yOf(p.current!).toFixed(1)}`).join(' ');
    const lastCur = curPts[curPts.length - 1];
    const projLine =
      lastCur && lastCur.day < 31
        ? `${xOf(lastCur.day).toFixed(1)},${yOf(lastCur.current!).toFixed(1)} ${xOf(31).toFixed(1)},${yOf(Math.min(maxVal, burn.projectedMonthEnd)).toFixed(1)}`
        : '';

    const yTicks = [0, 0.5, 1].map((f) => ({
      y: padT + plotH * (1 - f),
      label: fmtCompactAxis(maxVal * f),
    }));
    const xDays = [1, 5, 10, 15, 20, 25, 31];
    return {
      padL,
      padR,
      padT,
      padB,
      iqrPolygon,
      medLine,
      curLine,
      projLine,
      lastX: lastCur ? xOf(lastCur.day) : padL,
      lastY: lastCur ? yOf(lastCur.current!) : padT + plotH,
      yTicks,
      xTicks: xDays.map((d) => ({ day: d, x: xOf(d) })),
    };
  });

  /* --- 2. Bootstrap Forecast Fan Chart geometry (responsive full-width) --- */
  const FC_H = 225;
  let fcW = $derived(Math.max(460, Math.round(fcWrapW)));
  let fcGeo = $derived.by(() => {
    const pts = forecast.points;
    if (pts.length < 2) return null;
    const padL = 52;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const plotW = fcW - padL - padR;
    const plotH = FC_H - padT - padB;
    const minVal = Math.min(...pts.map((p) => p.p10), forecast.currentNetWorth);
    const maxVal = Math.max(...pts.map((p) => p.p90), forecast.currentNetWorth);
    const span = maxVal - minVal || Math.max(Math.abs(maxVal) * 0.1, 1);
    const lo = minVal - span * 0.08;
    const hi = maxVal + span * 0.08;

    const xOf = (i: number) => padL + (i / (pts.length - 1)) * plotW;
    const yOf = (v: number) => padT + plotH * (1 - (v - lo) / (hi - lo || 1));

    const band = (hiKey: 'p90' | 'p75', loKey: 'p10' | 'p25') => {
      const top = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p[hiKey]).toFixed(1)}`);
      const bot = pts.slice().reverse().map((p, ri) => `${xOf(pts.length - 1 - ri).toFixed(1)},${yOf(p[loKey]).toFixed(1)}`);
      return `${top.join(' ')} ${bot.join(' ')}`;
    };

    const p50Line = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.p50).toFixed(1)}`).join(' ');
    const yTicks = [0, 0.5, 1].map((f) => ({
      y: padT + plotH * (1 - f),
      label: fmtCompactAxis(lo + (hi - lo) * f),
    }));
    const stepX = Math.max(1, Math.ceil(pts.length / 7));
    const xTicks = pts
      .map((p, i) => ({ i, x: xOf(i), label: p.label }))
      .filter((t, idx) => idx === 0 || idx === pts.length - 1 || idx % stepX === 0);

    return {
      padL,
      padR,
      padT,
      padB,
      outerFan: band('p90', 'p10'),
      innerFan: band('p75', 'p25'),
      p50Line,
      zeroY: yOf(forecast.currentNetWorth),
      endX: xOf(pts.length - 1),
      endP10Y: yOf(pts[pts.length - 1]!.p10),
      endP50Y: yOf(pts[pts.length - 1]!.p50),
      endP90Y: yOf(pts[pts.length - 1]!.p90),
      yTicks,
      xTicks,
    };
  });

  /* --- 3. ECDF Log-Scale Curve geometry --- */
  const ECDF_H = 185;
  let ecdfW = $derived(Math.max(360, Math.round(ecdfWrapW)));
  let ecdfGeo = $derived.by(() => {
    const pts = dist.ecdf;
    if (pts.length < 2) return null;
    const padL = 38;
    const padR = 14;
    const padT = 12;
    const padB = 26;
    const plotW = ecdfW - padL - padR;
    const plotH = ECDF_H - padT - padB;
    const minLog = pts[0]!.logAmount;
    const maxLog = Math.max(minLog + 0.5, pts[pts.length - 1]!.logAmount);
    const xOf = (logV: number) => padL + ((logV - minLog) / (maxLog - minLog)) * plotW;
    const yOf = (cdf: number) => padT + plotH * (1 - cdf);

    const line = pts.map((p) => `${xOf(p.logAmount).toFixed(1)},${yOf(p.cdf).toFixed(1)}`).join(' ');
    const baseY = padT + plotH;
    const area = `${xOf(pts[0]!.logAmount).toFixed(1)},${baseY} ${line} ${xOf(pts[pts.length - 1]!.logAmount).toFixed(1)},${baseY}`;

    const p50X = xOf(Math.log10(Math.max(1, dist.p50)));
    const p90X = xOf(Math.log10(Math.max(1, dist.p90)));

    // Nice log ticks: 10, 50, 100, 500, 1000, 5000, 10000...
    const candidates = [10, 30, 100, 300, 1000, 3000, 10000, 30000];
    const xTicks = candidates
      .filter((v) => Math.log10(v) >= minLog - 0.05 && Math.log10(v) <= maxLog + 0.05)
      .map((v) => ({ x: xOf(Math.log10(v)), label: fmtCompactAxis(v) }));

    return { padL, padR, padT, padB, line, area, p50X, p90X, p50Y: yOf(0.5), p90Y: yOf(0.9), xTicks, baseY };
  });

  /* --- 4. Knowledge Graph (Cluster Network) geometry --- */
  const GRAPH_H = 340;
  let graphW = $derived(Math.max(460, Math.round(graphWrapW)));
  let graphNodes = $derived.by(() => {
    const maxTot = Math.max(...clusterData.clusters.map((c) => c.total), 1);
    return clusterData.clusters.map((c) => ({
      ...c,
      cx: c.x * graphW,
      cy: c.y * GRAPH_H,
      r: 13 + Math.sqrt(c.total / maxTot) * 24,
    }));
  });
  let graphNodeById = $derived(new Map(graphNodes.map((n) => [n.id, n])));
</script>

<!-- ======================== CLUSTERS & KNOWLEDGE GRAPH (LLM-ARCHIVE STYLE) ======================== -->
{#if sectionMode === 'all' || sectionMode === 'clusters'}
  <section class="neo-card sci-card">
    <div class="card-head">
      <div>
        <h2>Jakie ukryte nawyki tworzą Twoje wydatki? (Klastry TF-IDF)</h2>
        <p class="finding">{clusterData.finding}</p>
      </div>
      <div class="head-controls">
        <div class="seg-group">
          <button type="button" class="seg-btn" class:active={clusterView === 'grid'} onclick={() => (clusterView = 'grid')}>
            Siatka klastrów
          </button>
          <button type="button" class="seg-btn" class:active={clusterView === 'graph'} onclick={() => (clusterView = 'graph')}>
            Graf powiązań
          </button>
        </div>
        <button type="button" class="method-btn" onclick={() => toggleMethod('clusters')}>
          {openMethod.clusters ? 'Ukryj metodę' : 'Metoda'}
        </button>
      </div>
    </div>

    <ClusterPeriod {...period} {years} total={clusterData.totalSpend} currency={baseCurrency} onRange={onSetDateRange} />

    {#if openMethod.clusters}
      <div class="method-box">
        <strong>Metoda (inspirowana <code>llm-archive/topics</code>):</strong> Transakcje są agregowane w mikro-dokumenty odbiorców, zamieniane na wektory TF-IDF (nazwa odbiorcy + opis + kategoria + przedział log-kwoty) i grupowane klastrowaniem gęstościowym (podobieństwo kosinusowe). Krawędzie grafu łączą klastry współwystępujące w tych samych tygodniach (indeks Jaccarda) lub semantycznie pokrewne. Etykieta rytmu wynika ze współczynnika zmienności odstępów między zakupami (CV).
      </div>
    {/if}

    {#if clusterData.clusters.length === 0}
      <p class="empty-msg">Brak wydatków do odkrycia klastrów w tym zakresie.</p>
    {:else if clusterView === 'grid'}
      <div class="clusters-grid">
        {#each clusterData.clusters as cl (cl.id)}
          {@const isSel = activeCluster?.id === cl.id}
          <article
            class="cluster-tile"
            class:selected={isSel}
            style="border-top-color:{cl.color};"
          >
            <div class="cl-head">
              <button type="button" class="cl-title" onclick={() => (selectedClusterId = cl.id)}>
                {cl.name}
              </button>
              <span class="reg-badge" class:steady={cl.regularity === 'stały rytm'} class:periodic={cl.regularity === 'okresowy'}>
                {cl.regularity}
              </span>
            </div>

            <div class="cl-metrics mono">
              <strong>Cały klaster · {formatMoney(cl.total, baseCurrency)}</strong>
              <span>{cl.share}%</span>
              <span>{cl.txCount} tx</span>
              <span>med. {formatMoney(cl.medianTicket, baseCurrency)}</span>
            </div>

            <div class="cl-payees">
              {#each cl.topPayees.slice(0, 3) as p (p.name)}
                <button type="button" class="payee-chip inline-flex max-w-full items-center gap-1 rounded" onclick={() => drillCluster(onDrillPayee, p.name)}>
                  <span class="truncate" title={p.name}>{p.name}</span>
                  <strong class="mono shrink-0">{formatMoney(p.total, baseCurrency)}</strong>
                  <span class="mono">({p.count}×)</span>
                </button>
              {/each}
            </div>

            {#if cl.keywords.length > 0}
              <div class="kw-row">
                {#each cl.keywords.slice(0, 5) as kw (kw)}
                  <span class="kw-tag">#{kw}</span>
                {/each}
              </div>
            {/if}

            {#if cl.categories[0]}
              <div class="cl-foot">
                <button type="button" class="drill-link" onclick={() => drillCluster(onDrillCategory, cl.categories[0]!)}>
                  Filtruj w księdze ({cl.categories[0]}) →
                </button>
              </div>
            {/if}
          </article>
        {/each}
      </div>
    {:else}
      <!-- INTERACTIVE KNOWLEDGE GRAPH -->
      <div class="graph-wrap" bind:clientWidth={graphWrapW}>
        <svg width={graphW} height={GRAPH_H} viewBox="0 0 {graphW} {GRAPH_H}" class="full-svg" role="img" aria-label="Graf powiązań klastrów wydatkowych">
          {#each clusterData.edges as edge (edge.source + '-' + edge.target)}
            {@const a = graphNodeById.get(edge.source)}
            {@const b = graphNodeById.get(edge.target)}
            {#if a && b}
              {@const connected = activeCluster && (activeCluster.id === a.id || activeCluster.id === b.id)}
              <line
                x1={a.cx}
                y1={a.cy}
                x2={b.cx}
                y2={b.cy}
                stroke={connected ? 'var(--accent-primary)' : 'var(--border-strong)'}
                stroke-width={connected ? 1.5 + edge.weight * 2.5 : 0.9 + edge.weight * 1.4}
                stroke-opacity={activeCluster ? (connected ? 0.9 : 0.2) : 0.55}
                stroke-dasharray={edge.kind === 'semantic' ? '4 3' : undefined}
              />
            {/if}
          {/each}

          {#each graphNodes as node (node.id)}
            {@const isSel = activeCluster?.id === node.id}
            <g
              class="graph-node"
              role="button"
              tabindex="0"
              onclick={() => (selectedClusterId = node.id)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') selectedClusterId = node.id;
              }}
            >
              <circle
                cx={node.cx}
                cy={node.cy}
                r={node.r}
                fill={node.color}
                fill-opacity={isSel ? 0.95 : 0.78}
                stroke={isSel ? 'var(--text-primary)' : 'var(--bg-surface)'}
                stroke-width={isSel ? 2.5 : 1.5}
              />
              <text
                x={node.cx}
                y={node.cy + node.r + 12}
                text-anchor="middle"
                font-size="10"
                font-weight={isSel ? '700' : '600'}
                fill="var(--text-primary)"
              >
                {node.name.slice(0, 22)}
              </text>
              <text
                x={node.cx}
                y={node.cy + 3.5}
                text-anchor="middle"
                font-size="9.5"
                font-weight="700"
                fill="#ffffff"
                class="mono"
              >
                {node.share}%
              </text>
            </g>
          {/each}
        </svg>
      </div>

      {#if activeCluster}
        <div class="graph-inspector">
          <div class="gi-head">
            <div>
              <span class="dot" style="background:{activeCluster.color};"></span>
              <strong>{activeCluster.name}</strong>
              <span class="reg-badge" class:steady={activeCluster.regularity === 'stały rytm'}>{activeCluster.regularity}</span>
            </div>
            <strong class="mono">{formatMoney(activeCluster.total, baseCurrency)} ({activeCluster.share}% · {activeCluster.txCount} tx)</strong>
          </div>
          <div class="gi-body">
            <div class="cl-payees">
              {#each activeCluster.topPayees as p (p.name)}
                <button type="button" class="payee-chip inline-flex max-w-full items-center gap-1 rounded" onclick={() => drillCluster(onDrillPayee, p.name)}>
                  {p.name}: <strong class="mono">{formatMoney(p.total, baseCurrency)}</strong> ({p.count}×)
                </button>
              {/each}
            </div>
            {#if activeCluster.categories[0]}
              <button type="button" class="drill-link" onclick={() => drillCluster(onDrillCategory, activeCluster.categories[0]!)}>
                Pokaż transakcje w księdze →
              </button>
            {/if}
          </div>
        </div>
      {/if}
    {/if}
  </section>
{/if}

<!-- ======================== SCIENTIFIC LAB (LEXIDRIFT + CASHDROID) ======================== -->
{#if sectionMode === 'all' || sectionMode === 'lab'}
  <!-- FULL-WIDTH: CASHDROID BURN PACE CURVE -->
  <section class="neo-card sci-card">
    <div class="card-head">
      <div>
        <h2>Czy wydajesz w tym miesiącu szybciej niż zwykle? (Tempo spalania)</h2>
        <p class="finding">{burn.finding}</p>
      </div>
      <div class="head-controls">
        {#if burn.targetMonth}
          <span class="mono stat-pill">
            Prognoza końca {burn.targetMonth}: <strong>{formatMoney(burn.projectedMonthEnd, baseCurrency)}</strong>
            {#if burn.medianMonthEnd > 0}
              (med. {formatMoney(burn.medianMonthEnd, baseCurrency)})
            {/if}
          </span>
        {/if}
        <button type="button" class="method-btn" onclick={() => toggleMethod('burn')}>
          {openMethod.burn ? 'Ukryj metodę' : 'Metoda'}
        </button>
      </div>
    </div>

    {#if openMethod.burn}
      <div class="method-box">
        <strong>Jak czytać (metoda CashDroid Burn Curve):</strong> Gruba linia to skumulowane wydatki w miesiącu <code>{burn.targetMonth}</code> od 1. do {burn.currentDay}. dnia. Szary korytarz to przedział międzykwartylowy <code>p25–p75</code> z ostatnich {burn.baselineMonths} miesięcy, a linia przerywana to historyczna mediana (<code>p50</code>). Wyjście ponad górną krawędź korytarza oznacza realne przyspieszenie wydatków, a nie pojedynczy przesunięty dzień rozliczenia.
      </div>
    {/if}

    {#if !burnGeo}
      <p class="empty-msg">Za mało danych do krzywej tempa spalania.</p>
    {:else}
      <div class="svg-host" bind:clientWidth={burnWrapW}>
        <svg width={burnW} height={BURN_H} viewBox="0 0 {burnW} {BURN_H}" class="full-svg" role="img" aria-label="Krzywa tempa spalania wydatków w miesiącu">
          {#each burnGeo.yTicks as tick (tick.label + tick.y)}
            <line x1={burnGeo.padL} y1={tick.y} x2={burnW - burnGeo.padR} y2={tick.y} stroke="var(--border-subtle)" stroke-dasharray="2 3" />
            <text x={burnGeo.padL - 6} y={tick.y + 3.5} text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="mono">
              {tick.label}
            </text>
          {/each}

          {#if burn.baselineMonths >= 2}
            <polygon points={burnGeo.iqrPolygon} fill="var(--accent-primary)" fill-opacity="0.14" />
            <polyline points={burnGeo.medLine} fill="none" stroke="var(--text-muted)" stroke-width="1.5" stroke-dasharray="5 4" />
          {/if}

          {#if burnGeo.projLine}
            <polyline points={burnGeo.projLine} fill="none" stroke="var(--expense)" stroke-width="1.6" stroke-dasharray="3 3" opacity="0.7" />
          {/if}

          <polyline points={burnGeo.curLine} fill="none" stroke="var(--expense)" stroke-width="2.6" />
          <circle cx={burnGeo.lastX} cy={burnGeo.lastY} r="4.5" fill="var(--expense)" stroke="var(--bg-surface)" stroke-width="1.5" />

          {#each burnGeo.xTicks as xt (xt.day)}
            <text x={xt.x} y={BURN_H - 6} text-anchor="middle" font-size="9.5" fill="var(--text-muted)" class="mono">
              {xt.day}.
            </text>
          {/each}
        </svg>
      </div>
      <div class="chart-legend">
        <span><i class="sw" style="background:var(--expense);"></i> {burn.targetMonth} (bieżący)</span>
        <span><i class="sw sw-dash"></i> Mediana (p50 z {burn.baselineMonths} mies.)</span>
        <span><i class="sw" style="background:var(--accent-primary);opacity:0.35;"></i> Korytarz typowy p25–p75</span>
      </div>
    {/if}
  </section>

  <!-- FULL-WIDTH: MONTE CARLO / BOOTSTRAP NET WORTH FORECAST -->
  <section class="neo-card sci-card">
    <div class="card-head">
      <div>
        <h2>Gdzie będzie Twój majątek za {forecastHorizon} miesięcy? (Bootstrap Monte Carlo)</h2>
        <p class="finding">{forecast.finding}</p>
      </div>
      <div class="head-controls">
        <div class="seg-group">
          {#each [6, 12, 24] as h (h)}
            <button type="button" class="seg-btn" class:active={forecastHorizon === h} onclick={() => (forecastHorizon = h as 6 | 12 | 24)}>
              {h}M
            </button>
          {/each}
        </div>
        <button type="button" class="method-btn" onclick={() => toggleMethod('forecast')}>
          {openMethod.forecast ? 'Ukryj metodę' : 'Metoda'}
        </button>
      </div>
    </div>

    {#if openMethod.forecast}
      <div class="method-box">
        <strong>Metoda (empiryczny bootstrap, 300 trajektorii):</strong> Zamiast naiwnej prostej średniej, symulacja losuje ze zwracaniem Twoje rzeczywiste miesięczne bilanse netto z ostatnich {forecast.sampleMonths} miesięcy (mediana {formatMoney(forecast.medianMonthlyNet, baseCurrency)}/m, IQR {formatMoney(forecast.iqrMonthlyNet[0], baseCurrency)} do {formatMoney(forecast.iqrMonthlyNet[1], baseCurrency)}). Zewnętrzny wachlarz to przedział <code>p10–p90</code> (80% prawdopodobieństwa), wewnętrzny <code>p25–p75</code>, a gruba linia to mediana <code>p50</code>.
      </div>
    {/if}

    {#if !fcGeo}
      <p class="empty-msg">Potrzeba co najmniej 3 miesięcy historii przepływów, by wygenerować symulację.</p>
    {:else}
      <div class="svg-host" bind:clientWidth={fcWrapW}>
        <svg width={fcW} height={FC_H} viewBox="0 0 {fcW} {FC_H}" class="full-svg" role="img" aria-label="Prognoza majątku netto bootstrap">
          {#each fcGeo.yTicks as tick (tick.label + tick.y)}
            <line x1={fcGeo.padL} y1={tick.y} x2={fcW - fcGeo.padR} y2={tick.y} stroke="var(--border-subtle)" stroke-dasharray="2 3" />
            <text x={fcGeo.padL - 6} y={tick.y + 3.5} text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="mono">
              {tick.label}
            </text>
          {/each}

          <!-- Current Net Worth baseline -->
          <line x1={fcGeo.padL} y1={fcGeo.zeroY} x2={fcW - fcGeo.padR} y2={fcGeo.zeroY} stroke="var(--text-muted)" stroke-width="1" stroke-dasharray="3 3" opacity="0.65" />

          <!-- p10-p90 & p25-p75 fans -->
          <polygon points={fcGeo.outerFan} fill="var(--accent-primary)" fill-opacity="0.12" />
          <polygon points={fcGeo.innerFan} fill="var(--accent-primary)" fill-opacity="0.24" />
          <polyline points={fcGeo.p50Line} fill="none" stroke="var(--accent-primary)" stroke-width="2.5" />

          {#each fcGeo.xTicks as xt (xt.i)}
            <text x={xt.x} y={FC_H - 6} text-anchor="middle" font-size="9.5" fill="var(--text-muted)" class="mono">
              {xt.label}
            </text>
          {/each}
        </svg>
      </div>
      <div class="fc-stats mono">
        <div><span>P(wzrost):</span> <strong class:pos={forecast.probGrowth >= 50} class:neg={forecast.probGrowth < 50}>{forecast.probGrowth}%</strong></div>
        <div><span>Pesymist. (p10):</span> <strong>{formatMoney(forecast.points[forecast.points.length - 1]!.p10, baseCurrency)}</strong></div>
        <div><span>Mediana (p50):</span> <strong class="accent">{formatMoney(forecast.points[forecast.points.length - 1]!.p50, baseCurrency)}</strong></div>
        <div><span>Optymist. (p90):</span> <strong class="pos">{formatMoney(forecast.points[forecast.points.length - 1]!.p90, baseCurrency)}</strong></div>
      </div>
    {/if}
  </section>

  <!-- TWO-COLUMN SCIENTIFIC GRID: DRIFT & ANOMALIES + ECDF & GINI -->
  <div class="sci-grid">
    <!-- LIFESTYLE DRIFT & MAD ANOMALIES -->
    <section class="neo-card sci-card">
      <div class="card-head">
        <div>
          <h2>Czy Twoje koszty dryfują i gdzie są anomalie?</h2>
          <p class="finding">{driftData.driftFinding}</p>
        </div>
        <button type="button" class="method-btn" onclick={() => toggleMethod('drift')}>
          {openMethod.drift ? 'Ukryj' : 'Metoda'}
        </button>
      </div>

      {#if openMethod.drift}
        <div class="method-box">
          <strong>Metoda (LexiDrift rigor):</strong> Dryf porównuje miesięczną średnią drugiej połowy zakresu z pierwszą połową testem t-Welcha — flaguje <code>ISTOTNY</code> wyłącznie przy <code>|t| ≥ 1.96</code> (p &lt; 0.05) i zmianie ≥15%, odfiltrowując przypadkowy szum. Anomalie wykrywa odporny zmodyfikowany Z-score oparty na medianie i MAD (<code>0.6745·(x−med)/MAD ≥ 3.5</code>) w obrębie kategorii.
        </div>
      {/if}

      {#if driftData.drifts.length > 0}
        <div class="sub-label">Dryf kategorii ({driftData.baselineMonths}m baza → {driftData.recentMonths}m ostatnio)</div>
        <div class="drift-list">
          {#each driftData.drifts as d (d.category)}
            <button type="button" class="drift-row" onclick={() => onDrillCategory(d.category)}>
              <div class="drift-left">
                <span class="drift-cat">{d.category}</span>
                <span class="sig-tag" class:sig={d.significant} class:sig-up={d.significant && d.direction === 'up'} class:sig-down={d.significant && d.direction === 'down'}>
                  {d.significant ? `ISTOTNY (t=${d.tStat})` : `szum (t=${d.tStat})`}
                </span>
              </div>
              <div class="drift-right mono">
                <span class="muted">{formatMoney(d.baselineAvg, baseCurrency)} → {formatMoney(d.recentAvg, baseCurrency)}/m</span>
                <strong class:neg={d.deltaPct > 0} class:pos={d.deltaPct < 0}>
                  {d.deltaPct > 0 ? '+' : ''}{d.deltaPct}%
                </strong>
              </div>
            </button>
          {/each}
        </div>
      {/if}

      <div class="sub-label" style="margin-top:12px;">Statystyczne anomalie (|z_MAD| ≥ 3.5) — {driftData.anomalyFinding}</div>
      {#if driftData.anomalies.length === 0}
        <p class="empty-msg">Brak transakcji powyżej progu anomalii.</p>
      {:else}
        <div class="anom-list">
          {#each driftData.anomalies.slice(0, 6) as a (a.id)}
            <button type="button" class="anom-row" onclick={() => onDrillPayee(a.payee)}>
              <div class="anom-left">
                <span class="z-badge mono">z={a.zScore}</span>
                <div>
                  <div class="anom-payee">{a.payee}</div>
                  <div class="anom-sub">{a.date} · {a.category} · {a.ratioToMedian}× mediana ({formatMoney(a.categoryMedian, baseCurrency)})</div>
                </div>
              </div>
              <strong class="mono neg">{formatMoney(a.amount, baseCurrency)}</strong>
            </button>
          {/each}
        </div>
      {/if}
    </section>

    <!-- EXPENSE ECDF, GINI & TICKET SIZE TIERS -->
    <section class="neo-card sci-card">
      <div class="card-head">
        <div>
          <h2>Małe codzienne zakupy czy duże strzały? (ECDF i Gini)</h2>
          <p class="finding">{dist.finding}</p>
        </div>
        <button type="button" class="method-btn" onclick={() => toggleMethod('ecdf')}>
          {openMethod.ecdf ? 'Ukryj' : 'Metoda'}
        </button>
      </div>

      {#if openMethod.ecdf}
        <div class="method-box">
          <strong>Jak czytać ECDF (dystrybuanta empiryczna):</strong> Oś pozioma to kwota transakcji w skali logarytmicznej; oś pionowa pokazuje jaki procent wszystkich zakupów był mniejszy lub równy tej kwocie. Indeks Giniego (<code>0–1</code>) mierzy nierówność paragonów: im bliżej 1, tym bardziej budżet determinują nieliczne duże płatności.
        </div>
      {/if}

      {#if !ecdfGeo}
        <p class="empty-msg">Brak danych do rozkładu ECDF.</p>
      {:else}
        <div class="svg-host" bind:clientWidth={ecdfWrapW}>
          <svg width={ecdfW} height={ECDF_H} viewBox="0 0 {ecdfW} {ECDF_H}" class="full-svg" role="img" aria-label="Dystrybuanta empiryczna wielkości wydatków ECDF">
            {#each [0, 0.5, 0.9, 1] as f (f)}
              {@const y = ecdfGeo.padT + (ECDF_H - ecdfGeo.padT - ecdfGeo.padB) * (1 - f)}
              <line x1={ecdfGeo.padL} y1={y} x2={ecdfW - ecdfGeo.padR} y2={y} stroke="var(--border-subtle)" stroke-dasharray="2 3" />
              <text x={ecdfGeo.padL - 5} y={y + 3.5} text-anchor="end" font-size="9" fill="var(--text-muted)" class="mono">
                {Math.round(f * 100)}%
              </text>
            {/each}

            <polygon points={ecdfGeo.area} fill="var(--accent-primary)" fill-opacity="0.14" />
            <polyline points={ecdfGeo.line} fill="none" stroke="var(--accent-primary)" stroke-width="2.2" />

            <!-- p50 & p90 callouts -->
            <line x1={ecdfGeo.p50X} y1={ecdfGeo.p50Y} x2={ecdfGeo.p50X} y2={ecdfGeo.baseY} stroke="var(--income)" stroke-dasharray="3 2" />
            <circle cx={ecdfGeo.p50X} cy={ecdfGeo.p50Y} r="3.5" fill="var(--income)" />
            <text x={ecdfGeo.p50X + 4} y={ecdfGeo.p50Y - 4} font-size="9" font-weight="700" fill="var(--income)" class="mono">p50</text>

            <line x1={ecdfGeo.p90X} y1={ecdfGeo.p90Y} x2={ecdfGeo.p90X} y2={ecdfGeo.baseY} stroke="var(--expense)" stroke-dasharray="3 2" />
            <circle cx={ecdfGeo.p90X} cy={ecdfGeo.p90Y} r="3.5" fill="var(--expense)" />
            <text x={ecdfGeo.p90X - 4} y={ecdfGeo.p90Y - 5} text-anchor="end" font-size="9" font-weight="700" fill="var(--expense)" class="mono">p90</text>

            {#each ecdfGeo.xTicks as xt (xt.label)}
              <text x={xt.x} y={ECDF_H - 6} text-anchor="middle" font-size="9" fill="var(--text-muted)" class="mono">
                {xt.label}
              </text>
            {/each}
          </svg>
        </div>

        <div class="pct-strip mono">
          <span>Gini: <strong>{dist.gini.toFixed(2)}</strong></span>
          <span>p25: <strong>{formatMoney(dist.p25, baseCurrency)}</strong></span>
          <span>Mediana: <strong class="pos">{formatMoney(dist.p50, baseCurrency)}</strong></span>
          <span>Średnia: <strong>{formatMoney(dist.mean, baseCurrency)}</strong></span>
          <span>p90: <strong class="neg">{formatMoney(dist.p90, baseCurrency)}</strong></span>
        </div>

        <div class="tier-list">
          {#each dist.tiers as tier (tier.label)}
            <div class="tier-row">
              <div class="tier-meta">
                <span><span class="dot" style="background:{tier.color};"></span><strong>{tier.label}</strong> <small>({tier.range})</small></span>
                <span class="mono">{tier.count} tx ({tier.countShare}%) · <strong>{tier.amountShare}% kwoty</strong></span>
              </div>
              <div class="tier-bars">
                <div class="tier-bar" style="width:{Math.max(2, tier.amountShare)}%;background:{tier.color};"></div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </section>
  </div>
{/if}

<style>
  .neo-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 14px 16px;
    min-width: 0;
  }
  .sci-card {
    border-left: 3px solid var(--accent-primary);
  }
  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border-subtle);
    flex-wrap: wrap;
  }
  .card-head h2 {
    font-size: 12.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .finding {
    font-size: 12px;
    color: var(--text-primary);
    margin-top: 4px;
    line-height: 1.4;
  }
  .head-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .seg-group {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
  }
  .seg-btn {
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 700;
    color: var(--text-secondary);
  }
  .seg-btn.active {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
  }
  .method-btn {
    padding: 3px 8px;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    color: var(--text-muted);
  }
  .method-btn:hover {
    color: var(--text-primary);
    border-color: var(--accent-primary);
  }
  .method-box {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-left: 2px solid var(--text-muted);
    padding: 8px 10px;
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--text-secondary);
    margin-bottom: 10px;
  }
  .stat-pill {
    font-size: 11px;
    padding: 3px 8px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
  }

  .svg-host,
  .graph-wrap {
    width: 100%;
    overflow: hidden;
  }
  .full-svg {
    width: 100%;
    display: block;
    overflow: visible;
  }

  /* Clusters Grid & Knowledge Graph */
  .clusters-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
    gap: 10px;
  }
  .cluster-tile {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-top: 3px solid var(--accent-primary);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .cluster-tile.selected {
    border-color: var(--accent-primary);
  }
  .cl-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 6px;
  }
  .cl-title {
    text-align: left;
    font-size: 12.5px;
    font-weight: 700;
    color: var(--text-primary);
  }
  .cl-title:hover {
    color: var(--accent-primary);
  }
  .reg-badge {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 2px 5px;
    border: 1px solid var(--border-subtle);
    color: var(--text-muted);
    white-space: nowrap;
  }
  .reg-badge.steady {
    color: var(--income);
    border-color: var(--income);
  }
  .reg-badge.periodic {
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }
  .cl-metrics {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    font-size: 11px;
    color: var(--text-secondary);
  }
  .cl-metrics strong {
    color: var(--text-primary);
  }
  .cl-payees {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .payee-chip {
    font-size: 10.5px;
    padding: 2px 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
  }
  .payee-chip:hover {
    border-color: var(--accent-primary);
    color: var(--text-primary);
  }
  .kw-row {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .kw-tag {
    font-size: 10px;
    color: var(--text-muted);
    font-family: var(--font-mono);
  }
  .cl-foot {
    margin-top: auto;
    padding-top: 4px;
    border-top: 1px solid var(--border-subtle);
  }
  .drill-link {
    font-size: 11px;
    font-weight: 700;
    color: var(--accent-primary);
  }
  .drill-link:hover {
    text-decoration: underline;
  }

  .graph-node {
    cursor: pointer;
  }
  .graph-inspector {
    margin-top: 8px;
    padding: 10px 12px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .gi-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
  }
  .gi-body {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  /* Burn & Forecast */
  .chart-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 6px;
  }
  .sw {
    display: inline-block;
    width: 12px;
    height: 3px;
    vertical-align: middle;
    margin-right: 4px;
  }
  .sw-dash {
    border-top: 2px dashed var(--text-muted);
    height: 0;
  }
  .fc-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    margin-top: 8px;
    padding: 8px 10px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    font-size: 11.5px;
  }
  .fc-stats span {
    color: var(--text-muted);
    display: block;
    font-size: 10px;
    text-transform: uppercase;
  }

  /* 2-col scientific grid */
  .sci-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .sub-label {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    margin-bottom: 6px;
  }
  .drift-list,
  .anom-list,
  .tier-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .drift-row,
  .anom-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    text-align: left;
    font-size: 11.5px;
  }
  .drift-row:hover,
  .anom-row:hover {
    border-color: var(--accent-primary);
  }
  .drift-left,
  .anom-left {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .drift-cat,
  .anom-payee {
    font-weight: 700;
    color: var(--text-primary);
  }
  .drift-right {
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
  }
  .muted {
    color: var(--text-muted);
    font-size: 10.5px;
  }
  .sig-tag {
    font-size: 9.5px;
    padding: 1px 5px;
    border: 1px solid var(--border-subtle);
    color: var(--text-muted);
    font-family: var(--font-mono);
  }
  .sig-tag.sig-up {
    border-color: var(--expense);
    color: var(--expense);
    font-weight: 700;
  }
  .sig-tag.sig-down {
    border-color: var(--income);
    color: var(--income);
    font-weight: 700;
  }
  .z-badge {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 5px;
    background: var(--expense);
    color: #fff;
    white-space: nowrap;
  }
  .anom-sub {
    font-size: 10.5px;
    color: var(--text-muted);
  }

  .pct-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    font-size: 11px;
    padding: 7px 9px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    margin: 8px 0;
  }
  .tier-row {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .tier-meta {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    gap: 6px;
  }
  .tier-bars {
    height: 6px;
    background: var(--bg-elevated);
    overflow: hidden;
  }
  .tier-bar {
    height: 100%;
  }
  .dot {
    width: 8px;
    height: 8px;
    display: inline-block;
    margin-right: 4px;
    vertical-align: middle;
  }
  .pos { color: var(--income); }
  .neg { color: var(--expense); }
  .accent { color: var(--accent-primary); }
  .empty-msg {
    font-size: 12px;
    color: var(--text-muted);
    padding: 10px 0;
  }

  @media (max-width: 960px) {
    .sci-grid {
      grid-template-columns: 1fr;
    }
    .fc-stats {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (max-width: 768px) {
    .neo-card {
      padding: 10px 9px;
    }
    .drift-row {
      flex-direction: column;
      align-items: flex-start;
    }
  }
</style>
