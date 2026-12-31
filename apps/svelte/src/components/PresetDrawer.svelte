<script lang="ts">
  import { formatMoney, type ComputedAccountWithMeta } from '../lib/engine';
  import type { AccountPreset } from '../lib/types';

  interface Props {
    accounts: ComputedAccountWithMeta[];
    presets: AccountPreset[];
    activePresetId: string;
    selectedAccountIds: string[];
    onSelectBuiltin: (kind: 'all' | 'no-crypto') => void;
    onSelectPreset: (preset: AccountPreset) => void;
    onToggleAccount: (accId: string) => void;
    onSavePreset: (name: string, accountIds: string[]) => Promise<void>;
    onDeletePreset: (id: string) => Promise<void>;
    onClose: () => void;
  }

  let {
    accounts,
    presets,
    activePresetId,
    selectedAccountIds,
    onSelectBuiltin,
    onSelectPreset,
    onToggleAccount,
    onSavePreset,
    onDeletePreset,
    onClose,
  }: Props = $props();

  const CRYPTO_CURRENCIES = new Set(['BTC', 'ETH', 'SOL', 'DOGE']);
  let newPresetName = $state('');
  let showZero = $state(false);
  let showHidden = $state(false);
  let saving = $state(false);

  function isZeroBalance(a: ComputedAccountWithMeta): boolean {
    if (a.failedAssertsCount > 0) return false;
    const eps = CRYPTO_CURRENCIES.has(a.currency) ? 1e-8 : 0.005;
    return Math.abs(a.balance) < eps;
  }

  let selectedSet = $derived(new Set(selectedAccountIds));
  let activeAccounts = $derived(accounts.filter((a) => !a.hidden));
  let nonZeroAccounts = $derived(activeAccounts.filter((a) => !isZeroBalance(a)));
  let zeroBalanceAccounts = $derived(activeAccounts.filter((a) => isZeroBalance(a)));
  let hiddenAccounts = $derived(accounts.filter((a) => a.hidden));

  async function handleSavePreset(e: Event) {
    e.preventDefault();
    const name = newPresetName.trim();
    if (!name || selectedAccountIds.length === 0 || saving) return;
    saving = true;
    try {
      await onSavePreset(name, selectedAccountIds);
      newPresetName = '';
    } finally {
      saving = false;
    }
  }
</script>

<div class="preset-backdrop" role="presentation" onclick={onClose}>
  <div
    class="preset-sheet"
    role="dialog"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => {
      if (e.key === 'Escape') onClose();
    }}
  >
    <div class="sheet-head">
      <div>
        <h3>Presety i wybór kont</h3>
        <p class="sheet-sub">Działa globalnie dla Dashboardu, Księgi i Analityki</p>
      </div>
      <button type="button" class="close-btn" onclick={onClose}>✕</button>
    </div>

    <div class="preset-chips">
      <button
        type="button"
        class="pchip"
        class:active={activePresetId === 'all'}
        onclick={() => onSelectBuiltin('all')}
      >
        Wszystko ({accounts.length})
      </button>
      <button
        type="button"
        class="pchip"
        class:active={activePresetId === 'no-crypto'}
        onclick={() => onSelectBuiltin('no-crypto')}
      >
        Bez krypto
      </button>
      {#each presets as p (p.id)}
        <div class="pchip-wrap">
          <button
            type="button"
            class="pchip"
            class:active={activePresetId === p.id}
            onclick={() => onSelectPreset(p)}
          >
            {p.name} ({p.accountIds.length})
          </button>
          <button
            type="button"
            class="pchip-del"
            title="Usuń preset"
            onclick={() => onDeletePreset(p.id)}
          >
            ✕
          </button>
        </div>
      {/each}
    </div>

    <form class="save-preset-row" onsubmit={handleSavePreset}>
      <input
        type="text"
        placeholder="Zapisz obecny wybór jako preset (np. Prywatne, Spółka)…"
        maxlength="40"
        bind:value={newPresetName}
      />
      <button
        type="submit"
        class="save-btn"
        disabled={!newPresetName.trim() || selectedAccountIds.length === 0 || saving}
      >
        Zapisz
      </button>
    </form>

    <div class="acc-scroll">
      {#each nonZeroAccounts as acc (acc.id)}
        <label class="acc-check-row">
          <span class="acc-check-left">
            <input
              type="checkbox"
              checked={selectedSet.size === 0 || selectedSet.has(acc.id)}
              onchange={() => onToggleAccount(acc.id)}
            />
            <span class="acc-check-name">{acc.name}</span>
          </span>
          <span class="mono acc-check-bal">{formatMoney(acc.balance, acc.currency)}</span>
        </label>
      {/each}

      {#if zeroBalanceAccounts.length > 0}
        <button type="button" class="hid-toggle" onclick={() => (showZero = !showZero)}>
          {showZero ? '▾' : '▸'} Konta z saldem 0 ({zeroBalanceAccounts.length})
        </button>
        {#if showZero}
          {#each zeroBalanceAccounts as acc (acc.id)}
            <label class="acc-check-row muted">
              <span class="acc-check-left">
                <input
                  type="checkbox"
                  checked={selectedSet.size === 0 || selectedSet.has(acc.id)}
                  onchange={() => onToggleAccount(acc.id)}
                />
                <span class="acc-check-name">{acc.name}</span>
              </span>
              <span class="mono acc-check-bal">{formatMoney(acc.balance, acc.currency)}</span>
            </label>
          {/each}
        {/if}
      {/if}

      {#if hiddenAccounts.length > 0}
        <button type="button" class="hid-toggle" onclick={() => (showHidden = !showHidden)}>
          {showHidden ? '▾' : '▸'} Zarchiwizowane / Zamknięte ({hiddenAccounts.length})
        </button>
        {#if showHidden}
          {#each hiddenAccounts as acc (acc.id)}
            <label class="acc-check-row muted">
              <span class="acc-check-left">
                <input
                  type="checkbox"
                  checked={selectedSet.size === 0 || selectedSet.has(acc.id)}
                  onchange={() => onToggleAccount(acc.id)}
                />
                <span class="acc-check-name">{acc.name}</span>
              </span>
              <span class="mono acc-check-bal">{formatMoney(acc.balance, acc.currency)}</span>
            </label>
          {/each}
        {/if}
      {/if}
    </div>

    <button type="button" class="done-btn" onclick={onClose}>
      Gotowe ({selectedSet.size === 0 ? `Wszystkie (${accounts.length})` : `${selectedSet.size} kont`})
    </button>
  </div>
</div>

<style>
  .preset-backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop-bg);
    backdrop-filter: blur(3px);
    z-index: 220;
    display: flex;
    justify-content: flex-end;
    align-items: stretch;
  }

  .preset-sheet {
    width: 440px;
    max-width: 100%;
    background: var(--bg-surface);
    color: var(--text-primary);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-height: 100%;
    box-shadow: -8px 0 32px rgba(0, 0, 0, 0.2);
  }

  .sheet-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
  }
  .sheet-head h3 {
    font-size: 16px;
    font-weight: 800;
  }
  .sheet-sub {
    font-size: 12px;
    color: var(--text-muted);
    margin-top: 2px;
  }
  .close-btn {
    width: 32px;
    height: 32px;
    border-radius: 99px;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }

  .preset-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pchip-wrap {
    display: inline-flex;
    align-items: center;
    background: var(--bg-elevated);
    border-radius: 99px;
    padding-right: 4px;
  }
  .pchip {
    padding: 6px 12px;
    border-radius: 99px;
    font-size: 12px;
    font-weight: 600;
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .pchip.active {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
  }
  .pchip-del {
    font-size: 11px;
    padding: 3px 6px;
    color: var(--text-muted);
  }
  .pchip-del:hover {
    color: var(--expense);
  }

  .save-preset-row {
    display: flex;
    gap: 8px;
  }
  .save-preset-row input {
    flex: 1;
    min-width: 0;
    padding: 8px 11px;
    border-radius: 12px;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    font-size: 12.5px;
  }
  .save-btn {
    padding: 8px 14px;
    border-radius: 12px;
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    font-weight: 700;
    font-size: 12.5px;
  }
  .save-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .acc-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .acc-check-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 10px;
    border-radius: 12px;
    cursor: pointer;
  }
  .acc-check-row:hover {
    background: var(--bg-elevated);
  }
  .acc-check-row.muted {
    opacity: 0.68;
  }
  .acc-check-left {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .acc-check-left input {
    width: 16px;
    height: 16px;
    accent-color: var(--accent-primary);
    flex-shrink: 0;
  }
  .acc-check-name {
    font-weight: 600;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .acc-check-bal {
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }

  .hid-toggle {
    margin-top: 8px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-muted);
    text-align: left;
    padding: 4px 6px;
  }

  .done-btn {
    padding: 12px;
    border-radius: 14px;
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
    font-weight: 700;
    font-size: 14px;
  }

  @media (max-width: 768px) {
    .preset-backdrop {
      align-items: flex-end;
      justify-content: center;
    }
    .preset-sheet {
      width: 100%;
      max-height: 86vh;
      border-radius: 24px 24px 0 0;
    }
  }
</style>
