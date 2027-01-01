<script lang="ts">
  import WisePanel from './WisePanel.svelte';
  import type {Transaction,Assert} from '../lib/types';
  import { formatMoney, type ComputedAccountWithMeta } from '../lib/engine';

  export interface SyncBankLink {
    id: string;
    aspspName: string | null;
    status: string;
    vaulttrackAccountId: string | null;
    providerAccountId: string | null;
    psuType: string | null;
    accounts: Array<{ uid: string; name: string | null; iban: string | null; currency: string | null }>;
    createdAt: number;
    expiresAt: number | null;
    lastSyncAt: number | null;
    error: string | null;
  }

  export interface SyncAgentKey {
    id: string;
    name: string;
    prefix: string;
    scope: 'full' | 'read';
    createdAt: number;
    lastUsedAt: number | null;
    expiresAt: number | null;
  }

  export interface SyncConnectorRun {
    source: string;
    status: string;
    imported: number;
    skipped: number;
    startedAt: number;
    finishedAt: number | null;
    error: string | null;
  }

  interface Props {
    wiseTransactions: Transaction[];
    wiseAsserts: Assert[];
    wiseDraft: (id:string,date:string,amount:number)=>void;
    activeSubTab: 'banks' | 'device' | 'mcp';
    derivedGroupId: string;
    deviceId: string;
    backendUrl: string;
    eventCount: number;
    lastSyncText: string;
    isSyncing: boolean;
    mnemonicInput: string;
    savedMnemonic: string;
    qrDataUrl: string;
    bankLinks: SyncBankLink[];
    bankLinksByAccount: SyncBankLink[];
    accountsById: Record<string, ComputedAccountWithMeta>;
    bankBusy: string | null;
    connectorStatus: SyncConnectorRun[];
    connectorStatusError: string | null;
    agentKeys: SyncAgentKey[];
    agentKeyName: string;
    agentKeyScope: 'full' | 'read';
    agentKeyDays: number | null;
    agentKeyBusy: boolean;
    newAgentCommand: string | null;
    syncLogs: string[];
    onChangeSubTab: (tab: 'banks' | 'device' | 'mcp') => void;
    onMnemonicInput: (val: string) => void;
    onGenerateMnemonic: () => void;
    onSavePairing: () => void;
    onDisconnect: () => void;
    onCopyText: (text: string, label: string) => void;
    onManualSync: () => void;
    onReloadFromServer: () => void;
    onRefreshConnectors: () => void;
    onSyncBankLinks: (linkId?: string) => void;
    onRenewBankLink: (link: SyncBankLink) => void;
    onUnmapBankLink: (linkId: string) => void;
    onCreateAgentKey: (e: Event) => void;
    onRevokeAgentKey: (key: SyncAgentKey) => void;
    onCopyAgentCommand: () => void;
    onAgentKeyNameChange: (v: string) => void;
    onAgentKeyScopeChange: (v: 'full' | 'read') => void;
    onAgentKeyDaysChange: (v: number | null) => void;
    onExportBackup: () => void;
    onImportBackupFile: (e: Event) => void;
    onClearIndexedDB: () => void;
  }

  let {
    wiseTransactions,wiseAsserts,wiseDraft,
    activeSubTab,
    derivedGroupId,
    deviceId,
    backendUrl,
    eventCount,
    lastSyncText,
    isSyncing,
    mnemonicInput,
    savedMnemonic,
    qrDataUrl,
    bankLinks,
    bankLinksByAccount,
    accountsById,
    bankBusy,
    connectorStatus,
    connectorStatusError,
    agentKeys,
    agentKeyName,
    agentKeyScope,
    agentKeyDays,
    agentKeyBusy,
    newAgentCommand,
    syncLogs,
    onChangeSubTab,
    onMnemonicInput,
    onGenerateMnemonic,
    onSavePairing,
    onDisconnect,
    onCopyText,
    onManualSync,
    onReloadFromServer,
    onRefreshConnectors,
    onSyncBankLinks,
    onRenewBankLink,
    onUnmapBankLink,
    onCreateAgentKey,
    onRevokeAgentKey,
    onCopyAgentCommand,
    onAgentKeyNameChange,
    onAgentKeyScopeChange,
    onAgentKeyDaysChange,
    onExportBackup,
    onImportBackupFile,
    onClearIndexedDB,
  }: Props = $props();

  const DAY = 24 * 60 * 60 * 1000;
  let revealSecret = $state(false);
  let showQr = $state(false);
  let showOldLinks = $state(false);
  let showLogs = $state(false);

  let activeLinkIds = $derived(new Set(bankLinksByAccount.map((l) => l.id)));
  let activeBankLinks = $derived(
    bankLinksByAccount.filter((l) => !accountsById[l.vaulttrackAccountId ?? '']?.hidden),
  );
  let historicalBankLinks = $derived(
    bankLinks.filter((l) => !activeLinkIds.has(l.id) || accountsById[l.vaulttrackAccountId ?? '']?.hidden),
  );

  function maskWords(phrase: string): string {
    const count = phrase.trim() ? phrase.trim().split(/\s+/).length : 12;
    return Array.from({ length: count }, () => '••••').join(' ');
  }
</script>

<div class="sync-root">
  <!-- SUBTABS -->
  <div class="subtabs" role="tablist">
    <button
      type="button"
      class="subtab"
      class:active={activeSubTab === 'banks'}
      onclick={() => onChangeSubTab('banks')}
    >
      🏦 Banki ({activeBankLinks.length})
    </button>
    <button
      type="button"
      class="subtab"
      class:active={activeSubTab === 'device'}
      onclick={() => onChangeSubTab('device')}
    >
      🔄 Sync & 12 słów
    </button>
    <button
      type="button"
      class="subtab"
      class:active={activeSubTab === 'mcp'}
      onclick={() => onChangeSubTab('mcp')}
    >
      🤖 MCP & Backup
    </button>
  </div>

  {#if activeSubTab === 'banks'}
    {#if derivedGroupId}
      {#key derivedGroupId}
        <WisePanel group={derivedGroupId} url={backendUrl} accounts={accountsById} transactions={wiseTransactions} asserts={wiseAsserts} draft={wiseDraft}/>
      {/key}
    {/if}
    <div class="section-bar">
      <span class="sub-text">Aktywne połączenia bankowe PSD2 (Enable Banking)</span>
      <div class="bar-btns">
        <button type="button" class="neo-btn" onclick={onRefreshConnectors}>Odśwież</button>
        <button
          type="button"
          class="neo-btn primary"
          disabled={bankBusy !== null}
          onclick={() => onSyncBankLinks()}
        >
          {bankBusy === 'sync' ? 'Synchronizuję…' : '↻ Sync wszystkie'}
        </button>
      </div>
    </div>

    {#if connectorStatusError}
      <div class="err-box">Błąd statusu banków: {connectorStatusError}</div>
    {/if}

    {#if activeBankLinks.length === 0}
      <div class="neo-card">
        <p class="sub-text">
          Brak aktywnych połączeń bankowych. Wejdź w edycję wybranego konta, aby podłączyć bank przez Enable Banking.
        </p>
      </div>
    {:else}
      <div class="banks-grid">
        {#each activeBankLinks as link (link.id)}
          {@const acc = accountsById[link.vaulttrackAccountId ?? '']}
          {@const days = link.expiresAt ? Math.ceil((link.expiresAt - Date.now()) / DAY) : null}
          {@const healthy = link.status === 'authorized' && (days ?? 99) > 7 && Boolean(link.providerAccountId)}
          {@const bankAccount = link.providerAccountId ? link.accounts.find((a) => a.uid === link.providerAccountId) : null}
          <article class="neo-card bank-card">
            <div class="bank-top">
              <div class="bank-title-col">
                <div class="bank-name">
                  <span class="dot {healthy ? 'ok' : 'warn'}"></span>
                  <strong>{acc?.name ?? link.vaulttrackAccountId}</strong>
                  <span class="bank-badge">{link.aspspName}</span>
                </div>
                <div class="bank-meta">
                  {#if link.status === 'authorized' && days !== null}
                    <span>{days > 0 ? `Zgoda ważna ${days} dni` : 'Zgoda wygasła'}</span>
                  {:else if link.status === 'pending'}
                    <span>Czeka na logowanie w banku</span>
                  {:else if link.status === 'error'}
                    <span>Błąd logowania ({link.error ?? 'błąd banku'})</span>
                  {:else}
                    <span>Zgoda wygasła</span>
                  {/if}
                  {#if bankAccount?.iban}
                    <span class="mono">· …{bankAccount.iban.slice(-4)}</span>
                  {/if}
                  {#if link.lastSyncAt}
                    <span>· sync {new Date(link.lastSyncAt).toLocaleString('pl-PL')}</span>
                  {/if}
                </div>
                {#if link.status === 'authorized' && !link.providerAccountId}
                  <p class="warn-note">
                    {link.accounts.length === 0
                      ? 'Zgoda aktywna, ale brak wybranych rachunków w Enable Banking — dodaj rachunek i zsynchronizuj.'
                      : 'Bank udostępnił inne rachunki niż to konto.'}
                  </p>
                {/if}
              </div>
              {#if acc}
                <div class="bank-bal mono">{formatMoney(acc.balance, acc.currency)}</div>
              {/if}
            </div>

            <div class="bank-actions">
              <button
                type="button"
                class="neo-btn soft"
                disabled={bankBusy !== null || !link.providerAccountId}
                onclick={() => onSyncBankLinks(link.id)}
              >
                ↻ Sync teraz
              </button>
              <button
                type="button"
                class="neo-btn {!healthy ? 'primary' : ''}"
                disabled={bankBusy !== null}
                onclick={() => onRenewBankLink(link)}
              >
                Odnów zgodę
              </button>
              <button
                type="button"
                class="neo-btn"
                disabled={bankBusy !== null}
                onclick={() => onUnmapBankLink(link.id)}
              >
                Odłącz
              </button>
            </div>
          </article>
        {/each}
      </div>
    {/if}

    {#if historicalBankLinks.length > 0}
      <button type="button" class="collapse-btn" onclick={() => (showOldLinks = !showOldLinks)}>
        {showOldLinks ? '▾' : '▸'} Historia połączeń ({historicalBankLinks.length} starych / zamkniętych)
      </button>
      {#if showOldLinks}
        <section class="neo-card old-links-card">
          {#each historicalBankLinks as old (old.id)}
            {@const acc = accountsById[old.vaulttrackAccountId ?? '']}
            <div class="old-link-row">
              <span>
                <strong>{old.aspspName || 'Bank'}</strong> · {acc?.name ?? old.vaulttrackAccountId ?? '—'} ·
                <span class="mono">{old.status}</span>
              </span>
              <span class="sub-text mono">{new Date(old.createdAt).toLocaleDateString('pl-PL')}</span>
            </div>
          {/each}
        </section>
      {/if}
    {/if}
  {:else if activeSubTab === 'device'}
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>
            <span class="dot {derivedGroupId ? 'ok' : 'off'}"></span>
            {derivedGroupId ? 'Synchronizacja aktywna (w tle)' : 'Tryb lokalny (niepołączony)'}
          </h2>
          <p class="sub-text">
            Zmiany synchronizują się automatycznie w tle. Przyciski poniżej służą do wymuszenia lub odzyskania stanu.
          </p>
        </div>
      </div>

      <div class="device-stats">
        <div class="stat-pill">
          <span class="stat-lbl">Urządzenie</span>
          <strong class="mono">{deviceId}</strong>
        </div>
        <div class="stat-pill">
          <span class="stat-lbl">Zdarzeń w IndexedDB</span>
          <strong class="mono">{eventCount.toLocaleString('pl-PL')}</strong>
        </div>
        <div class="stat-pill">
          <span class="stat-lbl">Ostatni sync</span>
          <strong class="mono">{lastSyncText || '—'}</strong>
        </div>
      </div>

      {#if derivedGroupId}
        <div class="action-row">
          <button type="button" class="neo-btn primary" disabled={isSyncing} onclick={onManualSync}>
            {isSyncing ? 'Synchronizuję…' : '↻ Synchronizuj teraz'}
          </button>
          <button type="button" class="neo-btn" disabled={isSyncing} onclick={onReloadFromServer}>
            ⬇ Odśwież z serwera (snapshot)
          </button>
        </div>
      {/if}
    </section>

    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>🔐 Klucz parowania (12 słów BIP39)</h2>
          <p class="sub-text">Domyślnie zamaskowany. Łączy przeglądarkę z <code>{backendUrl}</code>.</p>
        </div>
      </div>

      {#if savedMnemonic && !revealSecret}
        <div class="secret-box mono">
          <span>{maskWords(savedMnemonic)}</span>
        </div>
        <div class="action-row">
          <button type="button" class="neo-btn" onclick={() => (revealSecret = true)}>
            👁 Pokaż 12 słów
          </button>
          <button type="button" class="neo-btn" onclick={() => onCopyText(savedMnemonic, '12 słów')}>
            📋 Kopiuj 12 słów
          </button>
          {#if qrDataUrl}
            <button type="button" class="neo-btn" onclick={() => (showQr = !showQr)}>
              📱 {showQr ? 'Ukryj QR' : 'Pokaż QR'}
            </button>
          {/if}
          <button type="button" class="neo-btn danger" onclick={onDisconnect}>Rozłącz</button>
        </div>
      {:else}
        <div class="mnemonic-edit">
          <input
            type="text"
            class="neo-input mono"
            placeholder="Wpisz lub wygeneruj 12 słów…"
            value={mnemonicInput}
            oninput={(e) => onMnemonicInput((e.target as HTMLInputElement).value)}
          />
          <div class="action-row">
            <button type="button" class="neo-btn primary" onclick={onSavePairing}>Zapisz i połącz</button>
            <button type="button" class="neo-btn" onclick={onGenerateMnemonic}>Generuj nowe 12 słów</button>
            {#if savedMnemonic}
              <button type="button" class="neo-btn" onclick={() => (revealSecret = false)}>🙈 Ukryj</button>
            {/if}
          </div>
        </div>
      {/if}

      {#if derivedGroupId && showQr && qrDataUrl}
        <div class="qr-panel">
          <img src={qrDataUrl} alt="Kod QR klucza synchronizacji" />
          <div class="qr-meta">
            <div class="sub-text">X-Sync-Group-ID</div>
            <code class="mono gid-code">{derivedGroupId}</code>
            <button
              type="button"
              class="neo-btn"
              onclick={() => onCopyText(derivedGroupId, 'X-Sync-Group-ID')}
            >
              Kopiuj Group ID
            </button>
          </div>
        </div>
      {/if}
    </section>
  {:else}
    <!-- MCP & BACKUP -->
    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>🤖 Agenci AI (MCP)</h2>
          <p class="sub-text">Klucze dają agentowi dostęp tylko do Twojego konta — możesz je odwołać bez zmiany 12 słów.</p>
        </div>
      </div>

      {#if derivedGroupId}
        {#if agentKeys.length > 0}
          <div class="keys-list">
            {#each agentKeys as key (key.id)}
              <div class="key-row">
                <div class="key-info">
                  <div>
                    <span class="dot ok"></span>
                    <strong>{key.name}</strong>
                    <span class="key-scope">{key.scope === 'full' ? 'pełny dostęp' : 'tylko odczyt'}</span>
                  </div>
                  <div class="sub-text mono">
                    {key.prefix}… · {key.lastUsedAt ? `użyty ${new Date(key.lastUsedAt).toLocaleString('pl-PL')}` : 'nieużyty'} ·
                    {key.expiresAt === null
                      ? 'bezterminowy'
                      : key.expiresAt < Date.now()
                        ? 'wygasł'
                        : `do ${new Date(key.expiresAt).toLocaleDateString('pl-PL')}`}
                  </div>
                </div>
                <button type="button" class="neo-btn danger" onclick={() => onRevokeAgentKey(key)}>
                  Odwołaj
                </button>
              </div>
            {/each}
          </div>
        {/if}

        <form class="key-form" onsubmit={onCreateAgentKey}>
          <input
            class="neo-input"
            aria-label="Nazwa agenta"
            placeholder="Nazwa agenta (np. laptop)"
            maxlength="60"
            required
            value={agentKeyName}
            oninput={(e) => onAgentKeyNameChange((e.target as HTMLInputElement).value)}
          />
          <select
            class="neo-input"
            aria-label="Zakres dostępu"
            value={agentKeyScope}
            onchange={(e) => onAgentKeyScopeChange((e.target as HTMLSelectElement).value as 'full' | 'read')}
          >
            <option value="full">Pełny dostęp</option>
            <option value="read">Tylko odczyt</option>
          </select>
          <select
            class="neo-input"
            aria-label="Ważność klucza"
            value={agentKeyDays === null ? '' : String(agentKeyDays)}
            onchange={(e) => {
              const v = (e.target as HTMLSelectElement).value;
              onAgentKeyDaysChange(v ? Number(v) : null);
            }}
          >
            <option value="">Bezterminowo</option>
            <option value="30">30 dni</option>
            <option value="90">90 dni</option>
            <option value="365">Rok</option>
          </select>
          <button type="submit" class="neo-btn primary" disabled={agentKeyBusy}>Utwórz klucz</button>
        </form>

        {#if newAgentCommand}
          <div class="cmd-box">
            <p class="sub-text">Skopiuj teraz — klucz nie pokaże się drugi raz:</p>
            <code class="mono">{newAgentCommand}</code>
            <button type="button" class="neo-btn primary" onclick={onCopyAgentCommand}>Kopiuj komendę</button>
          </div>
        {/if}
      {:else}
        <p class="sub-text">Najpierw podłącz 12 słów w zakładce „Sync & 12 słów”.</p>
      {/if}
    </section>

    <section class="neo-card">
      <div class="card-head">
        <div>
          <h2>💾 Kopie zapasowe (Local-First)</h2>
          <p class="sub-text">Pełny eksport/import JSON oraz zarządzanie lokalną bazą przeglądarki.</p>
        </div>
      </div>

      <div class="action-row">
        <button type="button" class="neo-btn" onclick={onExportBackup}>⬇ Eksportuj JSON</button>
        <label class="neo-btn file-btn">
          ⬆ Importuj JSON
          <input type="file" accept=".json" hidden onchange={onImportBackupFile} />
        </label>
        <button type="button" class="neo-btn danger" onclick={onClearIndexedDB}>
          🗑 Wyczyść IndexedDB
        </button>
      </div>
    </section>

    {#if connectorStatus.length > 0 || syncLogs.length > 0}
      <button type="button" class="collapse-btn" onclick={() => (showLogs = !showLogs)}>
        {showLogs ? '▾' : '▸'} Diagnostyka i logi synchronizacji ({syncLogs.length})
      </button>
      {#if showLogs}
        <section class="neo-card">
          {#if connectorStatus.length > 0}
            <div class="diag-list">
              {#each connectorStatus as c}
                <div class="old-link-row">
                  <span><span class="dot {c.status === 'ok' ? 'ok' : 'warn'}"></span> <strong>{c.source}</strong></span>
                  <span class="mono sub-text">+{c.imported} / {c.skipped} skip · {new Date(c.startedAt).toLocaleString('pl-PL')}</span>
                </div>
              {/each}
            </div>
          {/if}
          {#if syncLogs.length > 0}
            <div class="logs-box mono">
              {#each syncLogs as line}
                <div>{line}</div>
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .sync-root {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px;
    max-width: 1100px;
    margin: 0 auto;
    width: 100%;
  }

  .subtabs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .subtab {
    padding: 7px 12px;
    border-radius: 0;
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    background: var(--bg-surface);
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle);
  }
  .subtab.active {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
    border-color: var(--accent-primary);
  }

  .section-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .bar-btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .neo-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-card);
    padding: 18px;
    box-shadow: var(--card-shadow);
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .card-head h2 {
    font-size: 15px;
    font-weight: 700;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .sub-text {
    font-size: 12px;
    color: var(--text-muted);
    margin-top: 2px;
    word-break: break-word;
  }

  .banks-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .bank-card {
    padding: 15px;
  }
  .bank-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
  }
  .bank-title-col {
    min-width: 0;
    flex: 1;
  }
  .bank-name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 14px;
  }
  .bank-badge {
    font-size: 10.5px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .bank-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    font-size: 11.5px;
    color: var(--text-muted);
    margin-top: 4px;
  }
  .bank-bal {
    font-weight: 800;
    font-size: 13.5px;
    white-space: nowrap;
  }
  .bank-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .warn-note {
    font-size: 11.5px;
    color: var(--warning);
    margin-top: 4px;
  }

  .neo-btn {
    padding: 6px 12px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    font-size: 12px;
    font-weight: 600;
    background: var(--bg-elevated);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }
  .neo-btn:hover {
    background: var(--bg-hover);
    border-color: var(--accent-primary);
  }
  .neo-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .neo-btn.primary {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
    border-color: var(--accent-primary);
  }
  .neo-btn.soft {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    border-color: var(--accent-primary);
  }
  .neo-btn.danger {
    background: var(--expense-bg);
    color: var(--expense);
    border-color: var(--expense);
  }
  .file-btn {
    cursor: pointer;
  }

  .neo-input {
    padding: 8px 10px;
    border-radius: 0;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    font-size: 12.5px;
    min-width: 0;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 0;
    display: inline-block;
    flex-shrink: 0;
  }
  .dot.ok { background: var(--income); }
  .dot.warn { background: var(--warning); }
  .dot.off { background: var(--text-muted); }

  .device-stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .stat-pill {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .stat-lbl {
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    font-weight: 700;
  }

  .action-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .secret-box {
    background: var(--bg-elevated);
    border: 1px dashed var(--border-strong);
    border-radius: 0;
    padding: 12px 14px;
    font-size: 12.5px;
    word-break: break-word;
  }
  .mnemonic-edit {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .qr-panel {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
    padding: 12px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
  }
  .qr-panel img {
    width: 140px;
    height: 140px;
    border-radius: 0;
    background: #fff;
    padding: 6px;
  }
  .qr-meta {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .gid-code {
    font-size: 11px;
    word-break: break-all;
  }

  .keys-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .key-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 11px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    background: var(--bg-elevated);
    flex-wrap: wrap;
  }
  .key-info {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .key-scope {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 0;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
    margin-left: 6px;
  }

  .key-form {
    display: grid;
    grid-template-columns: 1.4fr 1fr 1fr auto;
    gap: 8px;
  }

  .cmd-box {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cmd-box code {
    font-size: 11.5px;
    word-break: break-all;
  }

  .collapse-btn {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-muted);
    text-align: left;
    padding: 4px 2px;
  }
  .collapse-btn:hover {
    color: var(--text-primary);
  }
  .old-links-card {
    gap: 8px;
    padding: 14px;
  }
  .old-link-row {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    font-size: 12px;
    flex-wrap: wrap;
  }
  .diag-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .logs-box {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
    padding: 10px;
    font-size: 11px;
    max-height: 180px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .err-box {
    padding: 10px 12px;
    border-radius: 0;
    border: 1px solid var(--expense);
    background: var(--expense-bg);
    color: var(--expense);
    font-size: 12px;
    font-weight: 600;
  }

  @media (max-width: 900px) {
    .banks-grid {
      grid-template-columns: 1fr;
    }
    .key-form {
      grid-template-columns: 1fr 1fr;
    }
  }
  @media (max-width: 768px) {
    .sync-root {
      padding: 6px 6px 76px;
      gap: 8px;
    }
    .neo-card {
      padding: 10px 10px;
    }
    .device-stats {
      grid-template-columns: 1fr;
    }
    .key-form {
      grid-template-columns: 1fr;
    }
  }
</style>
