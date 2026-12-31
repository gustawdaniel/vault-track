<script lang="ts">
  import { formatMoney, type ComputedAccountWithMeta } from '../lib/engine';
  import type { MonthSpendingComparison } from '../lib/analytics';
  import type { SplitLedgerRow } from '../lib/split';
  import type { Currency, EnrichedTransaction, FailingAssert, TimelineItem } from '../lib/types';

  interface BankStatusInfo {
    status: string;
    daysLeft: number | null;
    lastSyncAt: number | null;
    aspspName: string | null;
  }

  type RecentRow = Extract<TimelineItem, { kind: 'transaction' }> | SplitLedgerRow;

  interface Props {
    scopedNetWorth: number;
    netWorthShown: boolean;
    baseCurrency: Currency;
    presetLabel: string;
    selectedCount: number;
    totalAccountsCount: number;
    activeAccounts: ComputedAccountWithMeta[];
    hiddenAccounts: ComputedAccountWithMeta[];
    showZeroAccounts: boolean;
    onToggleZeroAccounts: () => void;
    failingAsserts: FailingAssert[];
    expiringBanksLabel: string[];
    uncategorizedCount: number;
    monthComparison: MonthSpendingComparison;
    recentRows: RecentRow[];
    bankStatusByAccount: Map<string, BankStatusInfo>;
    convertCurrency: (amount: number, from: Currency, to: Currency) => number;
    onToggleNetWorthShown: () => void;
    onChangeBaseCurrency: (cur: Currency) => void;
    onOpenPresetPicker: () => void;
    onSelectAccount: (accId: string) => void;
    onEditAccount: (acc: ComputedAccountWithMeta) => void;
    onOpenAssert: (accId?: string) => void;
    onOpenTx: (tx: EnrichedTransaction) => void;
    onGoLedger: (filterType?: 'all' | 'uncategorized') => void;
    onGoAnalytics: () => void;
    onGoBanks: () => void;
    onNewAccount: () => void;
  }

  let {
    scopedNetWorth,
    netWorthShown,
    baseCurrency,
    presetLabel,
    selectedCount,
    totalAccountsCount,
    activeAccounts,
    hiddenAccounts,
    showZeroAccounts,
    onToggleZeroAccounts,
    failingAsserts,
    expiringBanksLabel,
    uncategorizedCount,
    monthComparison,
    recentRows,
    bankStatusByAccount,
    convertCurrency,
    onToggleNetWorthShown,
    onChangeBaseCurrency,
    onOpenPresetPicker,
    onSelectAccount,
    onEditAccount,
    onOpenAssert,
    onOpenTx,
    onGoLedger,
    onGoAnalytics,
    onGoBanks,
    onNewAccount,
  }: Props = $props();

  const MASK = '••• •••,••';
  const CRYPTO_CURRENCIES = new Set(['BTC', 'ETH', 'SOL', 'DOGE']);
  let showHidden = $state(false);

  function isZeroBalance(a: ComputedAccountWithMeta): boolean {
    if (a.failedAssertsCount > 0) return false;
    const eps = CRYPTO_CURRENCIES.has(a.currency) ? 1e-8 : 0.005;
    return Math.abs(a.balance) < eps;
  }

  let nonZeroAccounts = $derived(activeAccounts.filter((a) => !isZeroBalance(a)));
  let zeroBalanceAccounts = $derived(activeAccounts.filter((a) => isZeroBalance(a)));

  function avatarInitial(acc: ComputedAccountWithMeta): string {
    if (acc.type === 'Cash') return 'C';
    if (acc.currency === 'BTC') return '₿';
    if (acc.currency === 'ETH') return 'Ξ';
    return (acc.name.trim()[0] || '?').toUpperCase();
  }

  function relativeSync(ts: number | null): string {
    if (!ts) return 'ręczne';
    const mins = Math.max(0, Math.round((Date.now() - ts) / 60_000));
    if (mins < 60) return `${mins} min temu`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} godz. temu`;
    return `${Math.round(hours / 24)} dni temu`;
  }

  let maxSpendBar = $derived(
    Math.max(monthComparison.current, monthComparison.previous, monthComparison.avg6m, 1),
  );
</script>

<div class="dash-root">
  <!-- HERO NET WORTH CARD (Neobank gradient on both Mobile and Desktop) -->
  <section class="hero-card">
    <div class="hero-top">
      <div class="hero-left">
        <div class="hero-pill-row">
          <button type="button" class="hero-scope-pill" onclick={onOpenPresetPicker}>
            <span>{presetLabel}</span>
            <span class="mono scope-count">{selectedCount}/{totalAccountsCount}</span>
            <span>▾</span>
          </button>
          <button
            type="button"
            class="hero-eye-btn"
            title={netWorthShown ? 'Ukryj wartość netto' : 'Pokaż wartość netto'}
            aria-label={netWorthShown ? 'Ukryj wartość netto' : 'Pokaż wartość netto'}
            aria-pressed={netWorthShown}
            onclick={onToggleNetWorthShown}
          >
            {#if netWorthShown}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
            {:else}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>
            {/if}
          </button>
        </div>
        <div
          class="hero-value mono"
          class:masked={!netWorthShown}
          role="button"
          tabindex="0"
          title={netWorthShown ? 'Kliknij, aby ukryć saldo' : 'Kliknij, aby pokazać saldo'}
          onclick={onToggleNetWorthShown}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleNetWorthShown();
            }
          }}
        >
          {netWorthShown ? formatMoney(scopedNetWorth, baseCurrency) : `${MASK} ${baseCurrency}`}
        </div>
      </div>
      <div class="cur-toggle" role="group" aria-label="Waluta bazowa">
        {#each ['PLN', 'EUR', 'USD'] as cur}
          <button
            type="button"
            class:active={baseCurrency === cur}
            onclick={() => onChangeBaseCurrency(cur as Currency)}
          >
            {cur}
          </button>
        {/each}
      </div>
    </div>

    <div class="hero-footer">
      {#if monthComparison.deltaVsAvgPct !== null}
        <span class="hero-delta mono">
          {monthComparison.deltaVsAvgPct <= 0
            ? `↓ ${Math.abs(monthComparison.deltaVsAvgPct)}% vs śr. 6m`
            : `↑ +${monthComparison.deltaVsAvgPct}% vs śr. 6m`}
        </span>
      {/if}
      <span class="hero-meta-text">
        Wydatki ({monthComparison.currentMonth}):
        <strong class="mono">{formatMoney(monthComparison.current, baseCurrency)}</strong>
      </span>
    </div>
  </section>

  <!-- ALERTS STRIP -->
  {#if failingAsserts.length > 0 || expiringBanksLabel.length > 0 || uncategorizedCount > 0}
    <section class="alerts-strip">
      {#if failingAsserts.length > 0}
        <button type="button" class="alert-chip danger" onclick={() => onGoLedger('all')}>
          <span>⚠ Niezgodności sald (Asserts): <strong>{failingAsserts.length}</strong></span>
          <span>Napraw ›</span>
        </button>
      {/if}
      {#if expiringBanksLabel.length > 0}
        <button type="button" class="alert-chip danger" onclick={onGoBanks}>
          <span>🏦 Zgoda do odnowienia: <strong>{expiringBanksLabel.join(', ')}</strong></span>
          <span>Odnów ›</span>
        </button>
      {/if}
      {#if uncategorizedCount > 0}
        <button type="button" class="alert-chip warn" onclick={() => onGoLedger('uncategorized')}>
          <span>🏷 Bez kategorii: <strong>{uncategorizedCount}</strong></span>
          <span>Przypisz ›</span>
        </button>
      {/if}
    </section>
  {/if}

  <div class="dash-grid">
    <!-- ACTIVE ACCOUNTS -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>Konta ({nonZeroAccounts.length})</h2>
          <p class="card-sub">Tapnij konto, aby otworzyć jego księgę</p>
        </div>
        <div class="head-actions">
          <button type="button" class="neo-btn-xs" onclick={() => onOpenAssert()}>+ Assert</button>
          <button type="button" class="neo-btn-xs" onclick={onNewAccount}>+ Konto</button>
        </div>
      </div>

      <div class="acc-cards">
        {#each nonZeroAccounts as acc (acc.id)}
          {@const bank = bankStatusByAccount.get(acc.id)}
          <div
            class="acc-card"
            role="button"
            tabindex="0"
            onclick={() => onSelectAccount(acc.id)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectAccount(acc.id);
              }
            }}
          >
            <div class="acc-left">
              <div class="acc-avatar mono">
                {avatarInitial(acc)}
              </div>
              <div class="acc-info">
                <div class="acc-name">
                  <span>{acc.name}</span>
                  {#if acc.failedAssertsCount > 0}
                    <span class="mini-pill err">!{acc.failedAssertsCount}</span>
                  {/if}
                </div>
                <div class="acc-sub">
                  <span
                    class="status-dot {bank
                      ? bank.status === 'authorized' && (bank.daysLeft ?? 99) > 7
                        ? 'ok'
                        : 'warn'
                      : 'off'}"
                  ></span>
                  <span>{bank ? `${bank.aspspName || 'Bank'} · ${relativeSync(bank.lastSyncAt)}` : acc.type}</span>
                  {#if acc.lastAssertDate}
                    <span class="mono">· ✓ {acc.lastAssertDate.slice(5)}</span>
                  {/if}
                </div>
              </div>
            </div>

            <div class="acc-right">
              <div class="acc-bal mono">{formatMoney(acc.balance, acc.currency)}</div>
              {#if acc.currency !== baseCurrency}
                <div class="acc-conv mono">
                  ≈ {formatMoney(convertCurrency(acc.balance, acc.currency, baseCurrency), baseCurrency)}
                </div>
              {/if}
            </div>

            <button
              type="button"
              class="acc-edit-btn"
              title="Edytuj konto"
              onclick={(e) => {
                e.stopPropagation();
                onEditAccount(acc);
              }}
            >
              ⋯
            </button>
          </div>
        {/each}
      </div>

      {#if zeroBalanceAccounts.length > 0}
        <button
          type="button"
          class="hidden-toggle"
          onclick={onToggleZeroAccounts}
        >
          {showZeroAccounts ? '▾' : '▸'} Konta z saldem 0 ({zeroBalanceAccounts.length})
        </button>
        {#if showZeroAccounts}
          <div class="acc-cards hidden-list">
            {#each zeroBalanceAccounts as acc (acc.id)}
              {@const bank = bankStatusByAccount.get(acc.id)}
              <div
                class="acc-card muted-card"
                role="button"
                tabindex="0"
                onclick={() => onSelectAccount(acc.id)}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectAccount(acc.id);
                  }
                }}
              >
                <div class="acc-left">
                  <div class="acc-avatar muted-av mono">
                    {avatarInitial(acc)}
                  </div>
                  <div class="acc-info">
                    <div class="acc-name">{acc.name}</div>
                    <div class="acc-sub">
                      <span class="status-dot {bank && bank.status === 'authorized' ? 'ok' : 'off'}"></span>
                      <span>{bank ? `${bank.aspspName || 'Bank'} · ${relativeSync(bank.lastSyncAt)}` : acc.type}</span>
                      {#if acc.lastAssertDate}
                        <span class="mono">· ✓ {acc.lastAssertDate.slice(5)}</span>
                      {/if}
                    </div>
                  </div>
                </div>
                <div class="acc-right">
                  <div class="acc-bal mono">{formatMoney(acc.balance, acc.currency)}</div>
                </div>
                <button
                  type="button"
                  class="acc-edit-btn"
                  title="Edytuj konto"
                  onclick={(e) => {
                    e.stopPropagation();
                    onEditAccount(acc);
                  }}
                >
                  ⋯
                </button>
              </div>
            {/each}
          </div>
        {/if}
      {/if}

      {#if hiddenAccounts.length > 0}
        <button
          type="button"
          class="hidden-toggle"
          onclick={() => (showHidden = !showHidden)}
        >
          {showHidden ? '▾' : '▸'} Ukryte / Zamknięte ({hiddenAccounts.length}) · wliczane do historii
        </button>
        {#if showHidden}
          <div class="acc-cards hidden-list">
            {#each hiddenAccounts as acc (acc.id)}
              <div
                class="acc-card muted-card"
                role="button"
                tabindex="0"
                onclick={() => onSelectAccount(acc.id)}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectAccount(acc.id);
                  }
                }}
              >
                <div class="acc-left">
                  <div class="acc-avatar muted-av">{avatarInitial(acc)}</div>
                  <div class="acc-info">
                    <div class="acc-name">{acc.name}</div>
                    <div class="acc-sub">
                      <span>Ukryte / zamknięte</span>
                      {#if acc.lastAssertDate}
                        <span class="mono">· ✓ {acc.lastAssertDate}</span>
                      {/if}
                    </div>
                  </div>
                </div>
                <div class="acc-right">
                  <div class="acc-bal mono">{formatMoney(acc.balance, acc.currency)}</div>
                </div>
                <button
                  type="button"
                  class="acc-edit-btn"
                  title="Edytuj konto"
                  onclick={(e) => {
                    e.stopPropagation();
                    onEditAccount(acc);
                  }}
                >
                  ⋯
                </button>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </section>

    <div class="dash-right-col">
      <!-- MINI-CHART: CURRENT MONTH SPENDING VS PREV & AVG -->
      <section class="neo-card">
        <div class="card-head">
          <div>
            <h2>Wydatki miesiąca</h2>
            <p class="card-sub">Bieżący vs poprzedni i średnia 6 mies.</p>
          </div>
          <button type="button" class="neo-btn-xs accent" onclick={onGoAnalytics}>
            Analityka ›
          </button>
        </div>

        <div class="spend-bars">
          {#each [
            { label: `Bieżący (${monthComparison.currentMonth})`, value: monthComparison.current, color: 'var(--accent-primary)' },
            { label: `Poprzedni (${monthComparison.previousMonth})`, value: monthComparison.previous, color: 'var(--text-muted)' },
            { label: 'Średnia 6 mies.', value: monthComparison.avg6m, color: 'var(--warning)' },
          ] as row}
            <div class="spend-row">
              <div class="spend-row-top">
                <span>{row.label}</span>
                <strong class="mono">{formatMoney(row.value, baseCurrency)}</strong>
              </div>
              <div class="bar-track">
                <div
                  class="bar-fill"
                  style="width:{Math.min(100, Math.round((row.value / maxSpendBar) * 100))}%; background:{row.color};"
                ></div>
              </div>
            </div>
          {/each}
        </div>
      </section>

      <!-- RECENT TRANSACTIONS -->
      <section class="neo-card">
        <div class="card-head">
          <div>
            <h2>Ostatnie operacje</h2>
            <p class="card-sub">Tapnij, aby edytować lub zobaczyć szczegóły</p>
          </div>
          <button type="button" class="neo-btn-xs" onclick={() => onGoLedger('all')}>
            Księga ›
          </button>
        </div>

        {#if recentRows.length === 0}
          <p class="empty-msg">Brak transakcji w wybranym zakresie kont.</p>
        {:else}
          <div class="recent-list">
            {#each recentRows as row (row.kind === 'split' ? `split-${row.tx.accountId}-${row.splitId}` : row.tx.id)}
              {#if row.kind === 'split'}
                <button type="button" class="recent-row" onclick={() => onOpenTx(row.tx)}>
                  <div class="recent-left">
                    <div class="cat-circle split-circle">✂</div>
                    <div class="recent-main">
                      <div class="recent-payee">{row.payee || 'Podział'}</div>
                      <div class="recent-meta">
                        <span class="mono">{row.date.slice(5)}</span>
                        <span>· {row.tx.account}</span>
                        <span class="mini-pill split">✂ {row.totalCount} poz.</span>
                        {#if row.categories.length > 0}
                          <span class="mini-pill">{row.categories.slice(0, 2).join(', ')}</span>
                        {/if}
                      </div>
                    </div>
                  </div>
                  <div class="recent-right mono {row.amount >= 0 ? 'pos' : 'neg'}">
                    {formatMoney(row.amount, row.tx.currency, true)}
                  </div>
                </button>
              {:else}
                {@const tx = row.tx}
                <button type="button" class="recent-row" onclick={() => onOpenTx(tx)}>
                  <div class="recent-left">
                    <div
                      class="cat-circle"
                      style="background:{tx.categoryColor}20; color:{tx.categoryColor};"
                    >
                      {tx.isTransfer ? '⇄' : (tx.categoryName?.[0] || '?').toUpperCase()}
                    </div>
                    <div class="recent-main">
                      <div class="recent-payee">{tx.payee || tx.memo || tx.categoryName || 'Bez opisu'}</div>
                      <div class="recent-meta">
                        <span class="mono">{tx.date.slice(5)}</span>
                        <span>· {tx.account}</span>
                        {#if tx.isTransfer}
                          <span class="mini-pill transfer">{tx.category}</span>
                        {:else if tx.categoryName}
                          <span class="mini-pill">{tx.categoryName}</span>
                        {:else}
                          <span class="mini-pill warn">Bez kategorii</span>
                        {/if}
                      </div>
                    </div>
                  </div>
                  <div class="recent-right mono {tx.isTransfer ? '' : tx.amount >= 0 ? 'pos' : 'neg'}">
                    {formatMoney(tx.amount, tx.currency, true)}
                  </div>
                </button>
              {/if}
            {/each}
          </div>
        {/if}
      </section>
    </div>
  </div>
</div>

<style>
  .dash-root {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 16px;
    max-width: 1240px;
    margin: 0 auto;
    width: 100%;
  }

  .hero-card {
    background: var(--hero-bg);
    color: var(--hero-fg);
    border: 1px solid var(--hero-border);
    border-top: 3px solid var(--hero-accent);
    border-radius: 0;
    padding: 18px 20px;
    box-shadow: none;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .hero-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .hero-scope-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 10px;
    border-radius: 0;
    border: 1px solid var(--hero-chip-border);
    background: var(--hero-chip-bg);
    color: var(--hero-fg);
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .hero-scope-pill:hover {
    background: var(--hero-active-bg);
    color: var(--hero-active-fg);
  }
  .scope-count {
    opacity: 0.85;
    font-size: 11px;
  }

  .hero-pill-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .hero-eye-btn {
    width: 28px;
    height: 28px;
    border-radius: 0;
    border: 1px solid var(--hero-chip-border);
    background: var(--hero-chip-bg);
    color: var(--hero-fg);
    display: grid;
    place-items: center;
  }
  .hero-eye-btn:hover {
    background: var(--hero-active-bg);
    color: var(--hero-active-fg);
  }

  .hero-value {
    font-size: clamp(24px, 4.4vw, 36px);
    font-weight: 700;
    letter-spacing: -0.02em;
    margin-top: 8px;
    line-height: 1.08;
    cursor: pointer;
  }
  .hero-value.masked {
    letter-spacing: 0.06em;
    opacity: 0.92;
  }

  .cur-toggle {
    display: inline-flex;
    background: var(--hero-chip-bg);
    border: 1px solid var(--hero-chip-border);
    padding: 0;
    border-radius: 0;
    gap: 0;
  }
  .cur-toggle button {
    padding: 5px 10px;
    border-radius: 0;
    font-size: 11.5px;
    font-weight: 700;
    color: var(--hero-muted);
  }
  .cur-toggle button.active {
    background: var(--hero-active-bg);
    color: var(--hero-active-fg);
  }

  .hero-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    color: var(--hero-muted);
  }
  .hero-delta {
    padding: 2px 8px;
    border-radius: 0;
    border: 1px solid var(--hero-chip-border);
    background: var(--hero-chip-bg);
    color: var(--hero-fg);
    font-weight: 700;
    font-size: 11px;
  }

  .alerts-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .alert-chip {
    flex: 1;
    min-width: 210px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 12px;
    border-radius: 0;
    border: 1px solid currentColor;
    font-size: 12px;
    font-weight: 600;
    text-align: left;
  }
  .alert-chip.danger {
    background: var(--expense-bg);
    color: var(--expense);
  }
  .alert-chip.warn {
    background: var(--warning-bg);
    color: var(--warning);
  }

  .dash-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
    gap: 14px;
    align-items: start;
  }
  .dash-right-col {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }

  .neo-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 16px;
    box-shadow: none;
    min-width: 0;
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 12px;
    padding-bottom: 10px;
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
  .head-actions {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }

  .neo-btn-xs {
    padding: 5px 10px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    font-size: 11.5px;
    font-weight: 600;
    background: var(--bg-elevated);
    color: var(--text-primary);
    white-space: nowrap;
  }
  .neo-btn-xs:hover {
    background: var(--bg-hover);
    border-color: var(--accent-primary);
  }
  .neo-btn-xs.accent {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }

  .acc-cards {
    display: flex;
    flex-direction: column;
    gap: 0;
    border-top: 1px solid var(--border-subtle);
  }
  .acc-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 8px;
    border-radius: 0;
    border-bottom: 1px solid var(--border-subtle);
    background: transparent;
    cursor: pointer;
    transition: background 0.1s ease;
  }
  .acc-card:hover {
    background: var(--bg-hover);
  }
  .acc-card.muted-card {
    opacity: 0.7;
  }

  .acc-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
  }
  .acc-avatar {
    width: 30px;
    height: 30px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    color: var(--accent-primary);
    display: grid;
    place-items: center;
    font-weight: 700;
    font-size: 12px;
    flex-shrink: 0;
  }
  .muted-av {
    background: var(--bg-surface);
    color: var(--text-muted);
    border-color: var(--border-subtle);
  }
  .acc-info {
    min-width: 0;
    flex: 1;
  }
  .acc-name {
    font-weight: 700;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .acc-sub {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status-dot {
    width: 6px;
    height: 6px;
    border-radius: 0;
    flex-shrink: 0;
  }
  .status-dot.ok { background: var(--income); }
  .status-dot.warn { background: var(--warning); }
  .status-dot.off { background: var(--text-muted); opacity: 0.5; }

  .acc-right {
    text-align: right;
    flex-shrink: 0;
  }
  .acc-bal {
    font-weight: 700;
    font-size: 13px;
    white-space: nowrap;
  }
  .acc-conv {
    font-size: 10.5px;
    color: var(--text-muted);
    margin-top: 1px;
  }
  .acc-edit-btn {
    width: 26px;
    height: 26px;
    border-radius: 0;
    color: var(--text-muted);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .acc-edit-btn:hover {
    background: var(--bg-elevated);
    color: var(--text-primary);
  }

  .hidden-toggle {
    margin-top: 12px;
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    padding: 4px 2px;
  }
  .hidden-toggle:hover {
    color: var(--text-primary);
  }
  .hidden-list {
    margin-top: 6px;
  }

  .spend-bars {
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  .spend-row-top {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    margin-bottom: 5px;
    gap: 8px;
  }
  .bar-track {
    height: 6px;
    border-radius: 0;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    border-radius: 0;
    transition: width 0.2s ease;
  }

  .recent-list {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .recent-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 6px;
    border-radius: 0;
    border-bottom: 1px solid var(--border-subtle);
    text-align: left;
    width: 100%;
  }
  .recent-row:hover {
    background: var(--bg-elevated);
  }
  .recent-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
  }
  .cat-circle {
    width: 28px;
    height: 28px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    display: grid;
    place-items: center;
    font-weight: 700;
    font-size: 12px;
    flex-shrink: 0;
  }
  .recent-main {
    min-width: 0;
    flex: 1;
  }
  .recent-payee {
    font-weight: 600;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .recent-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 2px;
  }
  .recent-right {
    font-weight: 700;
    font-size: 13px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .pos { color: var(--income); }
  .neg { color: var(--expense); }

  .mini-pill {
    padding: 1px 6px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    font-size: 10px;
    font-weight: 600;
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .mini-pill.transfer {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }
  .mini-pill.warn {
    background: var(--warning-bg);
    color: var(--warning);
    border-color: var(--warning);
  }
  .mini-pill.err {
    background: var(--expense-bg);
    color: var(--expense);
    border-color: var(--expense);
  }
  .mini-pill.split {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }
  .split-circle {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }
  .empty-msg {
    color: var(--text-muted);
    font-size: 13px;
    padding: 12px 0;
  }

  @media (max-width: 960px) {
    .dash-grid {
      grid-template-columns: 1fr;
    }
  }
  @media (max-width: 768px) {
    .dash-root {
      padding: 12px 12px 96px;
      gap: 12px;
    }
    .hero-card {
      padding: 18px;
    }
    .neo-card {
      padding: 15px;
    }
  }
</style>
