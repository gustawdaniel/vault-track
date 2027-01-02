<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { manualSource, SOURCE_LABEL, sourcesOf } from './lib/sources';
  import TxDetails from './lib/TxDetails.svelte';
  import AnalyticsView from './components/AnalyticsView.svelte';
  import { accountDetails, accountFields } from './lib/account-details';
  import SelectionBar from './components/SelectionBar.svelte';
  import { categoryUpdates, selectableExpense, selectRange } from './lib/ledger-selection';
  import AccountsView from './components/AccountsView.svelte';
  import { corrected } from './lib/category-review';
  import { ledgerColumns } from './lib/ledger-columns';
  import { groupedRows } from './lib/ledger-groups';
  import Commands from './components/Commands.svelte';
  import CategoryEditor from './components/CategoryEditor.svelte';
  import {planCategoryEdit,type CategoryEdit} from './lib/category-edit';
  import CategoryTree from './components/CategoryTree.svelte';
  import CategoriesView from './components/CategoriesView.svelte';
  import ShortcutHelp from './components/ShortcutHelp.svelte';
  import { shortcutKey } from './lib/shortcuts';
  import SyncView from './components/SyncView.svelte';
  import PresetDrawer from './components/PresetDrawer.svelte';
  import { zonedIso } from './lib/dates';
  import { uid } from 'uid';
  import QRCode from 'qrcode';
  import {
    ALL_CURRENCIES,
    type Account,
    type AccountPreset,
    type AccountType,
    type AppState,
    type Assert,
    type Currency,
    type CurrencyHistoryData,
    type FailingAssert,
    type LedgerFilter,
    type PersistedCategory,
    type PersistedProject,
    type Transaction,
  } from './lib/types';
  import {
    buildCashflowAnalytics,
    buildLedgerTimeline,
    computeAccountsAndReconciliation,
    formatMoney,
    getCurrencyDigits,
    isTransferCategory,
    isUncategorizedCategory,
    normalizeSearchText,
    parseCategoryAndProject,
    roundCurrency,
    type AnalyticsGrouping,
  } from './lib/engine';
  import {
    clearAllLocalData,
    createEmptyState,
    deriveGroupId,
    getDeviceId,
    importBackupIntoLocalDB,
    loadInitialState,
    recordEvents,
    requestRebuild,
    syncWithBackend,
    waitForRemoteEvents,
    InBackgroundError,
    onOtherTabChange,
    setInBackground,
  } from './lib/sync';
  import {
    buildSplitEvents,
    decodeSplitId,
    groupSplitRows,
    isSplitValid,
    splitRemaining,
    type SplitLine,
  } from './lib/split';
  import { analyzeReceipt } from './lib/receipt';
  import { addsCounterpart, transferSide } from './lib/transfer';
  import WorthTrend from './components/WorthTrend.svelte';
  import MerchantHistory from './components/MerchantHistory.svelte';
  import {mergeQuotes,parseQuotes,rateStatus,readQuotes,saveQuotes,refreshMs,type Quotes} from './lib/rate-cache';
  import type {ModelHint} from './lib/category-model';
  import {worthSeries,valuation,worthRate} from './lib/worth';
  import { merchantKey, createCategorizer, isMeaningfulCategory, type CategorySuggestion } from './lib/categorize';

  // --- Core Reactive State (Svelte 5 Runes) ---
  // raw: 12 thousand transactions are only ever replaced, never edited in place; a proxy around each is slow on a phone
  let appState = $state.raw<AppState>(createEmptyState());
  let eventCount = $state(0);
  let loading = $state(true);
  let databaseBusy = $state(false); // another tab holds the local database and this one waits
  let staleInBackground = false; // another tab wrote while this one was hidden
  let statusNotice = $state<string | null>(null);
  // Errors stay until dismissed so they can be read and copied.
  let errorNotices = $state<Array<{ id: number; message: string; time: string; count: number }>>([]);
  let errorSeq = 0;

  // Navigation: 'ledger' | 'analytics' | 'categories' | 'sync' | 'accounts'
  type Tab = 'ledger' | 'analytics' | 'categories' | 'sync' | 'accounts';
  let activeTab = $state<Tab>('ledger');
  let syncSubTab = $state<'banks' | 'device' | 'mcp'>('banks');
  let presetDrawerOpen = $state(false);
  let activePresetId = $state<string>('all');
  let currencyHistory = $state<CurrencyHistoryData | null>(null);
  let mobileSidebarOpen = $state(false);
  let mobileFiltersOpen = $state(false);
  let theme = $state<'light'|'dark'|'hacker'>('light');
  let compact=$state(false);
  let collapsed=$state(false);
  let accountGroup=$state('type');
  let merchantHistory:ReturnType<typeof MerchantHistory>;
  function bankColor(id:string){
    const a=appState.accounts[id];
    const label=a?.bankName || accountFamily(a?.name||id);
    let code=0;
    for(const letter of label)code=(code*31+letter.charCodeAt(0))>>>0;
    return 'hsl('+(code%360)+' 59% '+(theme==='light'?43:67)+'%)';
  }
  let urlReady = $state(false);
  let pendingTxId = $state<string | null>(null);

  function toggleTheme() {
    theme = theme === 'light' ? 'dark' : theme==='dark'?'hacker':'light';
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    localStorage.setItem('ocm-theme', theme);
  }

  type GroupFilter={name:string;ids:string[]};
  let groupFilter=$state.raw<GroupFilter|null>(null);
  const groupIds=$derived(groupFilter?new Set(groupFilter.ids):null);
  function clearGroup(){
    groupFilter=null;
    history.replaceState({},'');
  }
  function showGroup(name:string,ids:string[],from:string,to:string){
    goLedger('',from,to);
    groupFilter={name,ids};
    filter.type='expense';
    history.replaceState({groupFilter},'');
    window.scrollTo(0,0);
  }

  // --- Deep links: /?tab=ledger&account=...&currency=PLN ---
  function readUrlState() {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);

    const tab = params.get('tab');
    activeTab =
      tab === 'ledger' || tab === 'analytics' || tab === 'categories' || tab === 'sync' || tab === 'accounts'
        ? tab
        : 'ledger';

    groupFilter=activeTab==='ledger'?history.state?.groupFilter??null:null;
    const currency = params.get('currency');
    baseCurrency = currency && (ALL_CURRENCIES as readonly string[]).includes(currency)
      ? (currency as Currency)
      : 'PLN';

    const accParam = params.get('account') || '';
    filter.accountId = accParam;
    if (accParam) {
      filter.accountIds = [accParam];
      activePresetId = 'custom';
    }
    filter.search = params.get('q') || '';
    filter.category = params.get('category') || '';
    filter.project = params.get('project') || '';
    filter.dateFrom = params.get('from') || '';
    filter.dateTo = params.get('to') || '';

    const type = params.get('type');
    filter.type =
      type === 'expense' ||
      type === 'income' ||
      type === 'transfer' ||
      type === 'uncategorized'
        ? type
        : 'all';

    const txId = params.get('tx');
    pendingTxId = txId;
    if (txId && appState.transactions[txId]) {
      openEditTransactionDrawer(appState.transactions[txId]);
      pendingTxId = null;
    } else if (!txId && activeDrawer === 'tx') {
      activeDrawer = null;
      editingTxId = null;
    }
  }

  function writeUrlState() {
    if (typeof window === 'undefined' || !urlReady) return;
    const params = new URLSearchParams(window.location.search);
    params.set('tab', activeTab);
    if (filter.accountId) params.set('account', filter.accountId); else params.delete('account');
    if (baseCurrency !== 'PLN') params.set('currency', baseCurrency); else params.delete('currency');
    if (filter.search) params.set('q', filter.search); else params.delete('q');
    if (filter.category) params.set('category', filter.category); else params.delete('category');
    if (filter.project) params.set('project', filter.project); else params.delete('project');
    if (filter.type !== 'all') params.set('type', filter.type); else params.delete('type');
    if (filter.dateFrom) params.set('from', filter.dateFrom); else params.delete('from');
    if (filter.dateTo) params.set('to', filter.dateTo); else params.delete('to');
    if (activeDrawer === 'tx' && editingTxId) params.set('tx', editingTxId); else params.delete('tx');

    const next = `${window.location.pathname}?${params.toString()}`;
    const current = `${window.location.pathname}${window.location.search}`;
    if (next !== current) {
      history.replaceState({groupFilter}, '', next);
    }
  }

  function setActiveTab(tab: Tab) {
    groupFilter=null;
    activeTab = tab;
    if (typeof window === 'undefined' || !urlReady) return;
    const params = new URLSearchParams(window.location.search);
    params.set('tab', tab);
    history.pushState({}, '', `${window.location.pathname}?${params.toString()}`);
  }

  // Base currency & exchange rates (1 USD = X Currency)
  let baseCurrency = $state<Currency>('PLN');
  let quotes=$state.raw<Quotes>({});
  let rateClock=$state(Date.now());
  let cacheFailed=$state(false);
  let latestBatch=$state.raw<Quotes>({});
  const usdRates=$derived<Record<string,number>>({USD:1,...Object.fromEntries(Object.entries(quotes).map(([c,q])=>[c,q.rate]))});
  const rateTime=(time:number)=>new Date(time).toLocaleString('pl-PL',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});


  // Ledger Filters
  let filter = $state<LedgerFilter>({
    accountId: '',
    accountIds: [],
    search: '',
    category: '',
    project: '',
    type: 'all',
    dateFrom: '',
    dateTo: '',
  });
  let visibleRowLimit = $state(250);
  let showZeroBalanceAccounts = $state(false);
  let showHiddenAccounts = $state(false);
  let showAllReconciliationAlerts = $state(false);

  $effect(() => {
    // Track every value that belongs in the URL.
    void activeTab;
    void filter.accountId;
    void filter.search;
    void filter.category;
    void filter.project;
    void filter.type;
    void filter.dateFrom;
    void filter.dateTo;
    void baseCurrency;
    void activeDrawer;
    void editingTxId;
    writeUrlState();
  });

  // Slide-over Drawer State: null | 'tx' | 'account' | 'assert'
  let activeDrawer = $state<null | 'tx' | 'account' | 'assert'>(null);

  // Transaction Form State
  let editingTxId = $state<string | null>(null);
  // the time of sale a scanned receipt or ticket prints ("2026-10-31T11:47", local), used while its day is kept
  let scannedExecutedAt = $state<string | null>(null);

  function receiptExecution(): Pick<Transaction, 'executedAt' | 'executedAtPrecision' | 'executedAtSource'> | undefined {
    if (!scannedExecutedAt || scannedExecutedAt.slice(0, 10) !== txFormDate) return undefined;
    const seconds = scannedExecutedAt.length >= 19 && !scannedExecutedAt.endsWith(':00');
    return { executedAt: zonedIso(scannedExecutedAt), executedAtPrecision: seconds ? 'second' : 'minute', executedAtSource: 'receipt' };
  }
  let txFormMode = $state<'expense' | 'income' | 'transfer' | 'split'>('expense');
  let txFormSplits = $state<SplitLine[]>([]);
  // Split group being edited: its id and the member ids at the time it was opened
  let editingSplitId = $state<string | null>(null);
  let editingSplitMemberIds = $state<string[]>([]);
  let isScanningReceipt = $state(false);
  let receiptInput = $state<HTMLInputElement | null>(null);
  let txFormAccountId = $state('');
  let txFormTargetAccountId = $state('');
  let txFormAmount = $state<number>(0);
  let txFormTargetAmount = $state<number>(0);
  let txFormDate = $state(new Date().toISOString().split('T')[0]!);
  let txFormPayee = $state('');
  let txFormCategory = $state('');
  // the category was filled in by the categorizer (not typed): a new payee may replace it
  let txFormCategoryAuto = $state<CategorySuggestion | null>(null);
  let txFormProject = $state('');
  let txFormMemo = $state('');
  let txFormCreateCounterpart = $state(true);

  // Account Form State
  let editingAccountId = $state<string | null>(null);
  let accFormName = $state('');
  let accFormType = $state<AccountType>('Bank');
  let accFormCurrency = $state<Currency>('PLN');
  let accDetails = $state(accountDetails());
  let accFormHidden = $state(false);

  // Assert Form State
  let editingAssertId = $state<string | null>(null);
  let assertFormAccountId = $state('');
  let assertFormDate = $state(new Date().toISOString().split('T')[0]!);
  let assertFormValue = $state<number>(0);

  // Bulk Categorization State (in Analytics tab)
  let bulkSearch = $state('');
  let bulkTargetCategory = $state('');
  let bulkTargetProject = $state('');
  let bulkOnlyUncategorized = $state(false);
  let analyticsGrouping = $state<AnalyticsGrouping>('auto');

  // Sync & Pairing State
  const productionApi = 'https://api.vaulttrack.org/api';
  const useDevProxy = import.meta.env.DEV && ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const backendUrl = useDevProxy ? window.location.origin + '/api' : (
    typeof window !== 'undefined' && window.location.hostname === 'localhost'
      ? 'http://localhost:4500/api'
      : productionApi
  );
  let mnemonicInput = $state('');
  let savedMnemonic = $state('');
  let derivedGroupId = $state('');
  let deviceId = $state('');
  let qrDataUrl = $state('');
  let isSyncing = $state(false);
  let lastSyncText = $state<string | null>(null);
  let syncLogs = $state<string[]>([]);
  let connectorStatus = $state<Array<{
    source: string;
    status: string;
    imported: number;
    skipped: number;
    startedAt: number;
    finishedAt: number | null;
    error: string | null;
  }>>([]);
  let connectorStatusError = $state<string | null>(null);
  // Bank consents (Enable Banking): the newest link per account; a consent lives up to 180 days
  type BankLink = {
    id: string;
    aspspName: string | null;
    status: string;
    vaulttrackAccountId: string | null;
    providerAccountId: string | null;
    expiresAt: number | null;
    lastSyncAt: number | null;
    error: string | null;
    psuType: string | null;
    accounts: Array<{ uid: string; name: string | null; iban: string | null; currency: string | null }>;
  };
  let bankLinks = $state<BankLink[]>([]);
  let bankBusy = $state<string | null>(null);
  const DAY = 24 * 60 * 60 * 1000;
  let bankLinksByAccount = $derived.by(() => {
    const newest = new Map<string, BankLink>();
    // the consent that feeds the account first, then one that is authorized; otherwise the newest attempt (links
    // come newest first), so an old abandoned login does not hide a consent that expired after it
    const rank = (l: BankLink) =>
      l.status === 'authorized' ? (l.providerAccountId ? 3 : 2) : l.status === 'disabled' ? 0 : 1;
    for (const link of bankLinks) {
      if (!link.vaulttrackAccountId || link.status === 'disabled') continue;
      const current = newest.get(link.vaulttrackAccountId);
      if (!current || rank(link) > rank(current)) newest.set(link.vaulttrackAccountId, link);
    }
    return [...newest.values()];
  });
  let expiringBankLinks = $derived(
    bankLinksByAccount.filter(
      (l) => l.status === 'expired' || (l.status === 'authorized' && l.expiresAt !== null && l.expiresAt - Date.now() < 7 * DAY),
    ),
  );

  // --- Derived Computations ---
  let accountsList = $derived(Object.values(appState.accounts));
  let transactionsList = $derived(Object.values(appState.transactions));
  let suggestCategory = $derived(
    createCategorizer(
      Object.values(appState.categories).map((c) => ({ category: c.category, keywords: c.keywords })),
      transactionsList,
    ),
  );
  let categoriesList = $derived(
    Object.values(appState.categories).sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.category.localeCompare(b.category)
    )
  );
  let projectsList = $derived(
    Object.values(appState.projects).sort((a, b) => a.project.localeCompare(b.project))
  );
  let assertsList = $derived(Object.values(appState.asserts));
  let presetsList = $derived(
    Object.values(appState.presets || {}).sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'pl'),
    ),
  );

  let reconciliation = $derived(
    computeAccountsAndReconciliation(accountsList, transactionsList, assertsList)
  );

  let accountsMetaById = $derived(
    Object.fromEntries(reconciliation.accountsWithMeta.map((a) => [a.id, a]))
  );

  const CRYPTO_CURRENCIES = new Set(['BTC', 'ETH', 'SOL', 'DOGE']);

  function isZeroBalanceAccount(acc: { balance: number; currency: string; failedAssertsCount: number }): boolean {
    if (acc.failedAssertsCount > 0) return false;
    const eps = CRYPTO_CURRENCIES.has(acc.currency) ? 1e-8 : 0.005;
    return Math.abs(acc.balance) < eps;
  }

  let hiddenZeroAccountsCount = $derived(
    reconciliation.accountsWithMeta.filter((a) => !a.hidden && isZeroBalanceAccount(a)).length
  );

  let hiddenArchivedAccountsCount = $derived(
    reconciliation.accountsWithMeta.filter((a) => a.hidden).length
  );

  let visibleAccounts = $derived(
    reconciliation.accountsWithMeta.filter((a) => {
      if (a.hidden && !showHiddenAccounts) return false;
      if (!a.hidden && isZeroBalanceAccount(a) && !showZeroBalanceAccounts) return false;
      return true;
    })
  );

  // Full list for form <select> controls so editing a transaction or assert on a zero-balance
  // or archived account always preserves and displays the selected account.
  let allSelectableAccounts = $derived(
    [...reconciliation.accountsWithMeta].sort((a, b) => {
      if (!!a.hidden !== !!b.hidden) return a.hidden ? 1 : -1;
      return (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'pl');
    })
  );

  let selectedAccountIds = $derived(
    filter.accountIds && filter.accountIds.length > 0
      ? filter.accountIds
      : filter.accountId
        ? [filter.accountId]
        : [],
  );

  let activePresetLabel = $derived.by(() => {
    if (activePresetId === 'all' || selectedAccountIds.length === 0) return 'Wszystko';
    if (activePresetId === 'no-crypto') return 'Bez krypto';
    const custom = presetsList.find((p) => p.id === activePresetId);
    if (custom) return custom.name;
    if (selectedAccountIds.length === 1) {
      return appState.accounts[selectedAccountIds[0]!]?.name || '1 konto';
    }
    return `Własny (${selectedAccountIds.length})`;
  });


  let fetchingRates=$state(false);
  let ratesFailed=$state(false);
  let worthDialog:HTMLDialogElement;
  // Archived accounts remain searchable in historical reports.
  const fiatAccounts=$derived(reconciliation.accountsWithMeta.filter(a=>!CRYPTO_CURRENCIES.has(a.currency)));
  const worthAccounts=$derived(activePresetId==='no-crypto'?fiatAccounts:reconciliation.accountsWithMeta);
  const worthScope=$derived(activePresetId==='no-crypto'?[]:selectedAccountIds);
  const worth=$derived(valuation(worthAccounts,worthScope,usdRates,baseCurrency));
  const rateCurrencies=$derived(worth.entries.flatMap(({account})=>account.currency===baseCurrency?[]:[account.currency,baseCurrency]));
  const statusRates=$derived(rateStatus(quotes,rateCurrencies,rateClock));
  const rateDate=$derived(statusRates.oldest);
  const cachedCodes=$derived([...new Set(rateCurrencies)].filter(c=>c!=='USD'&&quotes[c]&&(ratesFailed||latestBatch[c]?.fetched!==quotes[c].fetched)));
  const reportCodes=$derived([...new Set(scopedEnrichedTransactions.flatMap(t=>
    t.currency===baseCurrency?[]:[t.currency,baseCurrency]))].filter(c=>c!=='USD'));
  const reportStatus=$derived(rateStatus(quotes,reportCodes,rateClock));
  const reportMissing=$derived(reportStatus.missing);
  const reportCached=$derived(reportCodes.filter(c=>quotes[c]&&(ratesFailed||latestBatch[c]?.fetched!==quotes[c].fetched)));
  const allWorth=$derived(valuation(reconciliation.accountsWithMeta,[],usdRates,baseCurrency));
  const fiatWorth=$derived(valuation(fiatAccounts,[],usdRates,baseCurrency));
  let mobileMasked=$state(localStorage.getItem('vt-mobile-mask')==='yes');
  const mobileCodes=$derived(allWorth.entries.flatMap(({account})=>account.currency===baseCurrency?[]:[account.currency,baseCurrency]));
  const mobileRates=$derived(rateStatus(quotes,mobileCodes,rateClock));
  const scopedNetWorth=$derived(worth.total);
  const scopedNetWorthPln=$derived(valuation(worthAccounts,worthScope,usdRates,'PLN').total);

  let scopedTimelineItems = $derived(
    buildLedgerTimeline(
      transactionsList,
      [],
      accountsList,
      categoriesList,
      {
        accountId: selectedAccountIds.length === 1 ? selectedAccountIds[0]! : '',
        accountIds: selectedAccountIds,
        search: '',
        category: '',
        project: '',
        type: 'all',
        dateFrom: '',
        dateTo: '',
      },
      reconciliation.runningBalanceByTxId,
      reconciliation.assertStatusById,
    ),
  );

  let scopedEnrichedTransactions = $derived(
    scopedTimelineItems.flatMap((item) => (item.kind === 'transaction' ? [item.tx] : [])),
  );

  let scopedFailingAsserts = $derived.by(() => {
    if (selectedAccountIds.length === 0) return reconciliation.failingAsserts;
    const set = new Set(selectedAccountIds);
    return reconciliation.failingAsserts.filter((f) => set.has(f.accountId));
  });

  function persistScopeSelection() {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem('ocm-preset-id', activePresetId);
    localStorage.setItem('ocm-account-ids', JSON.stringify(filter.accountIds || []));
  }

  function applyBuiltinPreset(kind: 'all' | 'no-crypto') {
    activePresetId = kind;
    if (kind === 'all') {
      filter.accountId = '';
      filter.accountIds = [];
    } else {
      const ids = accountsList.filter((a) => !CRYPTO_CURRENCIES.has(a.currency)).map((a) => a.id);
      filter.accountId = '';
      filter.accountIds = ids;
    }
    visibleRowLimit = 250;
    persistScopeSelection();
  }

  function applyUserPreset(preset: AccountPreset) {
    activePresetId = preset.id;
    filter.accountId = preset.accountIds.length === 1 ? preset.accountIds[0]! : '';
    filter.accountIds = [...preset.accountIds];
    visibleRowLimit = 250;
    persistScopeSelection();
  }

  function toggleAccountInScope(accId: string) {
    const allIds = accountsList.map((a) => a.id);
    const current = new Set(selectedAccountIds.length === 0 ? allIds : selectedAccountIds);
    if (current.has(accId)) {
      if (current.size > 1) current.delete(accId);
    } else {
      current.add(accId);
    }
    const next = [...current];
    if (next.length === allIds.length) {
      applyBuiltinPreset('all');
      return;
    }
    filter.accountIds = next;
    filter.accountId = next.length === 1 ? next[0]! : '';
    const match = presetsList.find(
      (p) => p.accountIds.length === next.length && p.accountIds.every((id) => current.has(id)),
    );
    activePresetId = match ? match.id : 'custom';
    visibleRowLimit = 250;
    persistScopeSelection();
  }

  function focusSingleAccount(accId: string) {
    filter.accountId = accId;
    filter.accountIds = [accId];
    activePresetId = 'custom';
    visibleRowLimit = 250;
    persistScopeSelection();
    setActiveTab('ledger');
    mobileSidebarOpen = false;
  }

  async function saveAccountPreset(name: string, accountIds: string[]) {
    const existing = presetsList.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const preset: AccountPreset = {
      id: existing?.id || uid(11),
      name,
      accountIds: [...accountIds],
      order: existing?.order ?? presetsList.length,
    };
    await commitEvents([{ type: existing ? 'PRESET_UPDATED' : 'PRESET_CREATED', payload: preset }]);
    activePresetId = preset.id;
    filter.accountIds = [...preset.accountIds];
    filter.accountId = preset.accountIds.length === 1 ? preset.accountIds[0]! : '';
    persistScopeSelection();
    notify(`Zapisano preset „${name}”`);
  }

  async function deleteAccountPreset(id: string) {
    await commitEvents([{ type: 'PRESET_DELETED', payload: { id } }]);
    if (activePresetId === id) applyBuiltinPreset('all');
    notify('Usunięto preset');
  }

  // "Revolut PLN", "Revolut EUR", "Revolut USD" share the "revolut" family.
  function accountFamily(name: string): string {
    return (name || '').trim().split(/\s+/)[0].toLocaleLowerCase('pl');
  }

  let accountsByType = $derived.by(() => {
    const groups: Record<AccountType, typeof visibleAccounts> = {
      Bank: [],
      Cash: [],
      Invst: [],
      CCard: [],
    };
    for (const acc of visibleAccounts) {
      // Crypto accounts belong to investments even if an old backup says CCard.
      const t: AccountType = CRYPTO_CURRENCIES.has(acc.currency)
        ? 'Invst'
        : (groups[acc.type] ? acc.type : 'Bank');
      groups[t].push(acc);
    }

    // Keep same-family accounts adjacent (Revolut, Wise, Millennium, ...).
    // Within a family the existing `order` still decides the sequence.
    for (const key of Object.keys(groups) as AccountType[]) {
      groups[key].sort((a, b) => {
        const familyA = accountFamily(a.name);
        const familyB = accountFamily(b.name);
        if (familyA !== familyB) return familyA.localeCompare(familyB, 'pl');
        return (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'pl');
      });
    }

    return groups;
  });

  const sidebarGroups=$derived.by(()=>{
    const groups=new Map<string,typeof visibleAccounts>();
    if(accountGroup==='type'){
      groups.set('Konta bankowe',accountsByType.Bank);
      groups.set('Gotówka',accountsByType.Cash);
      groups.set('Krypto i inwestycje',accountsByType.Invst);
      groups.set('Karty i pożyczki',accountsByType.CCard);
      return [...groups];
    }
    for(const account of visibleAccounts){
      const label=accountGroup==='currency'?account.currency:account.bankName?.trim()||'Bez banku';
      if(!groups.has(label))groups.set(label,[]);
      groups.get(label)!.push(account);
    }
    return [...groups].sort(([a],[b])=>a.localeCompare(b,'pl'));
  });
  const trend=$derived(worthSeries(transactionsList,activePresetId==='no-crypto'?Object.fromEntries(fiatAccounts.map(a=>[a.id,a])):appState.accounts,worthScope,toDateInput(new Date()),(amount,c)=>amount*(worthRate(usdRates,c,baseCurrency)??NaN)));

  function convertCurrency(amount: number, from: string, to: string): number {
    return amount===0?0:amount*(worthRate(usdRates,from,to)??NaN);
  }

  function toDateInput(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function setAnalyticsRange(days: number) {
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - (days - 1));
    filter.dateFrom = toDateInput(start);
    filter.dateTo = toDateInput(end);
    // The range drives the default granularity; manual grouping can still override it.
    analyticsGrouping = 'auto';
  }

  function clearAnalyticsRange() {
    filter.dateFrom = '';
    filter.dateTo = '';
    analyticsGrouping = 'auto';
  }

  function groupingLabel(grouping: string): string {
    const labels: Record<string, string> = {
      day: 'Dzień',
      week: 'Tydzień',
      month: 'Miesiąc',
      quarter: 'Kwartał',
      year: 'Rok',
    };
    return labels[grouping] || grouping;
  }

  function cashflowBarHeight(value: number): number {
    if (value <= 0 || cashflowMax <= 0) return 0;
    return Math.max(3, (value / cashflowMax) * 100);
  }

  function shouldShowChartLabel(index: number, total: number): boolean {
    if (total <= 12) return true;
    const step = Math.ceil(total / 10);
    return index % step === 0 || index === total - 1;
  }

  function chartLabel(label: string): string {
    if (/^\d{4}-\d{2}-\d{2}$/.test(label)) {
      return `${label.slice(8, 10)}.${label.slice(5, 7)}`;
    }
    if (/^\d{4}-\d{2}$/.test(label)) {
      return `${label.slice(5, 7)}/${label.slice(2, 4)}`;
    }
    if (/^\d{4}-Q[1-4]$/.test(label)) {
      return `${label.slice(5)}/${label.slice(2, 4)}`;
    }
    if (/^\d{4}-W\d{2}$/.test(label)) {
      return `W${label.slice(6)}`;
    }
    return label;
  }

  // hidden on every start, so opening the app next to someone does not show it; the eye shows it until reload
  let netWorthShown = $state(false);
  const MASK = '••• •••,••';

  const groupRows=$derived.by(()=>{
    const ids=groupIds;
    return ids?transactionsList.filter(t=>ids.has(t.id)):transactionsList;
  });
  let timelineItems = $derived(
    buildLedgerTimeline(
      groupRows,
      groupIds?[]:assertsList,
      accountsList,
      categoriesList,
      filter,
      reconciliation.runningBalanceByTxId,
      reconciliation.assertStatusById
    )
  );

  let splitGroupSizes = $derived.by(() => {
    const sizes = new Map<string, number>();
    for (const t of transactionsList) {
      if (t.splitId) sizes.set(t.splitId, (sizes.get(t.splitId) ?? 0) + 1);
    }
    return sizes;
  });

  // One row per split group (Cash Droid style); summaries still use every member.
  let ledgerRows = $derived(groupSplitRows(timelineItems, splitGroupSizes));

  let grouping=$state('');
  let closed=$state.raw(new Set<string>());
  let ledgerScroll=0;
  function restoreLedger(node:HTMLElement){
    tick().then(()=>node.scrollTop=ledgerScroll);
  }
  function togglePeriod(date:string){
    const next=new Set(closed);
    if(next.has(date))next.delete(date);else next.add(date);
    closed=next;
  }
  const displayRows=$derived(groupedRows(ledgerRows,grouping,closed,t=>convertCurrency(t.amount,t.currency,filteredSummary.currency)));
  const visibleTimeline=$derived(displayRows.slice(0,visibleRowLimit));

  let selectedExpenses = $state.raw(new Set<string>());
  let anchorExpense = $state<string>();
  let savingExpenses = $state(false);
  const visibleExpenses = $derived(activeTab === 'ledger' ? visibleTimeline.flatMap(item =>
    item.kind === 'transaction' && selectableExpense(item.tx) ? [item.tx.id] : []) : []);
  const checkedExpenses = $derived(visibleExpenses.filter(id => selectedExpenses.has(id)));

  const selectedSum = $derived.by(() => {
    const currency = filteredSummary.currency;
    const total = visibleTimeline.reduce((sum, item) => {
      if (item.kind !== 'transaction' || !selectedExpenses.has(item.tx.id)) return sum;
      return sum + convertCurrency(item.tx.amount, item.tx.currency, currency);
    }, 0);
    return formatMoney(total, currency);
  });

  // Hidden rows must never take part in an edit or silently reappear as selected.
  $effect(() => {
    if (checkedExpenses.length !== selectedExpenses.size) selectedExpenses = new Set(checkedExpenses);
    if (anchorExpense && !visibleExpenses.includes(anchorExpense)) anchorExpense = undefined;
  });

  function selectVisible(all: boolean) {
    selectedExpenses = new Set(all ? visibleExpenses : []);
    anchorExpense = undefined;
  }

  function toggleExpense(id: string, range = false) {
    if (savingExpenses) return;
    selectedExpenses = selectRange(selectedExpenses, visibleExpenses, id, range ? anchorExpense : undefined);
    anchorExpense = id;
  }

  async function recategorizeSelection(category: string, ids = checkedExpenses, single = false) {
    if (savingExpenses || !categoriesList.some(c => c.category === category)) return;
    const originals = ids.map(id => appState.transactions[id]).filter((tx): tx is Transaction => !!tx);
    if (originals.length !== ids.length) {
      notifyError('Lista wydatków zmieniła się. Sprawdź zaznaczenie.');
      return;
    }
    const at = Date.now();
    const originalById = new Map(originals.map(t=>[t.id,t]));
    const changes = categoryUpdates(originals, category, single).map(event => ({
      ...event, payload: corrected(appState.transactions[event.payload.id], event.payload, at),
    }));
    if (!changes.length) {
      notify('Zaznaczone wydatki mają już tę kategorię');
      return;
    }
    savingExpenses = true;
    try {
      const result = await recordEvents(appState, changes, latest => {
        if (!Object.values(latest.categories).some(c => c.category === category) ||
            originals.some(tx => JSON.stringify(latest.transactions[tx.id]) !== JSON.stringify(tx))) {
          throw new Error('Dane zmieniły się podczas edycji. Odśwież księgę i sprawdź zaznaczenie.');
        }
      });
      appState = { ...result.nextState };
      eventCount += result.events.length;
      undoBatch=changes.map(({payload})=>({before:originalById.get(payload.id)!,after:result.nextState.transactions[payload.id]}));
      if(!single) selectVisible(false);
      notify(`Zmieniono kategorię na „${category}” dla ${result.events.length} operacji`);
      triggerBackgroundSync();
    } catch (error) {
      notifyError(error instanceof Error ? error.message : 'Nie zapisano kategorii');
    } finally {
      savingExpenses = false;
    }
  }

  let filteredSummary = $derived.by(() => {
    let income = 0;
    let expense = 0;
    let txCount = 0;
    // A text query spans all accounts, so the summary must use the base currency.
    const searchActive = filter.search.trim().length > 0;
    const selectedAcc = !groupIds && !searchActive && filter.accountId
      ? appState.accounts[filter.accountId]
      : null;
    const summaryCurrency: Currency = selectedAcc ? selectedAcc.currency : baseCurrency;

    for (const item of timelineItems) {
      if (item.kind !== 'transaction') continue;
      txCount++;
      const t = item.tx;
      const val = selectedAcc
        ? t.amount
        : convertCurrency(t.amount, t.currency, summaryCurrency);
      if (!t.isTransfer) {
        if (t.amount > 0) income += val;
        else expense += val;
      }
    }
    // a split group counts as one operation, as it is shown as one row
    txCount -= timelineItems.length - ledgerRows.length;
    return {
      txCount,
      currency: summaryCurrency,
      income: roundCurrency(income, summaryCurrency),
      expense: roundCurrency(expense, summaryCurrency),
      net: roundCurrency(income + expense, summaryCurrency),
    };
  });

  // Analytics uses the account and date range, not the ledger's search/category filters.
  let analyticsTransactions = $derived(
    buildLedgerTimeline(
      transactionsList,
      [],
      accountsList,
      categoriesList,
      {
        accountId: filter.accountId,
        search: '',
        category: '',
        project: '',
        type: 'all',
        dateFrom: filter.dateFrom,
        dateTo: filter.dateTo,
      },
      reconciliation.runningBalanceByTxId,
      reconciliation.assertStatusById,
    ).flatMap((item) => (item.kind === 'transaction' ? [item.tx] : [])),
  );

  let analyticsSummary = $derived.by(() => {
    let income = 0;
    let expense = 0;
    let transfers = 0;
    let transferVolume = 0;
    const countedTransfers = new Set<string>();

    for (const t of analyticsTransactions) {
      const value = convertCurrency(t.amount, t.currency, baseCurrency);
      if (t.isTransfer) {
        const key = t.transferHash ? `hash:${t.transferHash}` : `id:${t.id}`;
        if (countedTransfers.has(key)) continue;
        countedTransfers.add(key);
        transfers += 1;
        transferVolume += Math.abs(value);
        continue;
      }

      const category = t.categoryName || '';
      if (category.startsWith('Other:Clearing')) continue;
      if (category.startsWith('Income')) {
        // Negative income rows are reversals and reduce income, not expenses.
        income += value;
        continue;
      }

      if (value > 0) income += value;
      else expense += Math.abs(value);
    }

    return {
      txCount: analyticsTransactions.length,
      income: roundCurrency(income, baseCurrency),
      expense: roundCurrency(expense, baseCurrency),
      net: roundCurrency(income - expense, baseCurrency),
      transfers,
      transferVolume: roundCurrency(transferVolume, baseCurrency),
    };
  });

  let cashflowAnalytics = $derived(
    buildCashflowAnalytics(
      analyticsTransactions,
      baseCurrency,
      filter.dateFrom,
      filter.dateTo,
      analyticsGrouping,
      (amount, from, to) => convertCurrency(amount, from, to),
      240,
    ),
  );

  let cashflowMax = $derived(cashflowAnalytics.maxValue);

  let bulkMatchingTransactions = $derived.by(() => {
    const q = normalizeSearchText(bulkSearch);
    if (!q && !bulkOnlyUncategorized) return [];
    return transactionsList.filter((t) => {
      const { categoryName } = parseCategoryAndProject(t.category);
      if (bulkOnlyUncategorized && !isUncategorizedCategory(categoryName)) return false;
      if (q) {
        const hay = normalizeSearchText([
          t.payee,
          t.memo,
          t.category,
          t.account,
          t.amount,
          t.externalId,
          JSON.stringify(t.rawSource || {}),
        ].join(' '));
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });

  // --- Lifecycle & Helpers ---
  function notify(msg: string) {
    statusNotice = msg;
    setTimeout(() => {
      if (statusNotice === msg) statusNotice = null;
    }, 3800);
  }

  function notifyError(msg: string) {
    console.error(msg);
    const existing = errorNotices.find((e) => e.message === msg);
    const time = new Date().toLocaleTimeString('pl-PL');
    if (existing) {
      existing.count += 1;
      existing.time = time;
      return;
    }
    errorNotices = [...errorNotices, { id: ++errorSeq, message: msg, time, count: 1 }];
  }

  function dismissError(id: number) {
    errorNotices = errorNotices.filter((e) => e.id !== id);
  }

  async function copyError(message: string) {
    try {
      await navigator.clipboard.writeText(message);
      notify('Skopiowano treść błędu');
    } catch {
      // clipboard blocked (e.g. no HTTPS): the text is selectable as a fallback
      notify('Zaznacz tekst błędu i skopiuj ręcznie');
    }
  }

  function addSyncLog(msg: string) {
    const ts = new Date().toLocaleTimeString('pl-PL');
    syncLogs = [`[${ts}] ${msg}`, ...syncLogs.slice(0, 49)];
  }

  async function refreshConnectorStatus() {
    if (!derivedGroupId) return;
    try {
      const response = await fetch(`${backendUrl}/connectors/status`, {
        headers: { 'x-sync-group-id': derivedGroupId },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      connectorStatus = data.connectors || [];
      connectorStatusError = null;
      await refreshBankLinks();
      await refreshAgentKeys();
    } catch (e: any) {
      connectorStatusError = e.message;
    }
  }

  // --- AI agents (MCP): keys that open /mcp for this account ---
  type AgentKey = { id: string; name: string; scope: 'full' | 'read'; prefix: string; createdAt: number; expiresAt: number | null; lastUsedAt: number | null };
  let agentKeys = $state<AgentKey[]>([]);
  let agentKeyName = $state('claude');
  let agentKeyScope = $state<'full' | 'read'>('full');
  let agentKeyDays = $state<number | null>(null);
  let agentKeyBusy = $state(false);
  let newAgentCommand = $state('');

  async function agentKeysRequest(method: 'GET' | 'POST' | 'DELETE', path = '', body?: object) {
    const response = await fetch(`${backendUrl}/agents/keys${path}`, {
      method,
      headers: { 'x-sync-group-id': derivedGroupId, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function refreshAgentKeys() {
    if (!derivedGroupId) return;
    try {
      agentKeys = (await agentKeysRequest('GET')).keys;
    } catch (e: any) {
      addSyncLog(`Klucze agentów: ${e.message}`);
    }
  }

  async function createAgentKey(e: Event) {
    e.preventDefault();
    if (!agentKeyName.trim() || agentKeyBusy) return;
    agentKeyBusy = true;
    try {
      const { key } = await agentKeysRequest('POST', '', { name: agentKeyName.trim(), scope: agentKeyScope, days: agentKeyDays });
      const url = `${(useDevProxy ? productionApi : backendUrl).replace(/\/api$/, '')}/mcp`;
      newAgentCommand = `claude mcp add --transport http vaulttrack ${url} --header "Authorization: Bearer ${key}"`;
      await refreshAgentKeys();
    } catch (e: any) {
      notifyError(`Nie udało się utworzyć klucza: ${e.message}`);
    } finally {
      agentKeyBusy = false;
    }
  }

  async function revokeAgentKey(key: AgentKey) {
    if (!confirm(`Odwołać klucz „${key.name}”? Agent od razu straci dostęp.`)) return;
    try {
      await agentKeysRequest('DELETE', `/${key.id}`);
      newAgentCommand = '';
      await refreshAgentKeys();
    } catch (e: any) {
      notifyError(`Nie udało się odwołać klucza: ${e.message}`);
    }
  }

  async function copyAgentCommand() {
    try {
      await navigator.clipboard.writeText(newAgentCommand);
      notify('Skopiowano polecenie');
    } catch {
      notify('Zaznacz polecenie i skopiuj ręcznie');
    }
  }

  async function refreshBankLinks() {
    if (!derivedGroupId) return;
    try {
      const response = await fetch(`${backendUrl}/connectors/enablebanking/status`, {
        headers: { 'x-sync-group-id': derivedGroupId },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bankLinks = (await response.json()).links || [];
    } catch (e: any) {
      connectorStatusError = e.message;
    }
  }

  // A new consent for the same bank and account: the bank asks to log in again, then the link replaces the old one.
  async function renewBankLink(link: BankLink) {
    if (!derivedGroupId || !link.aspspName || !link.vaulttrackAccountId) return;
    bankBusy = link.id;
    try {
      const response = await fetch(`${backendUrl}/connectors/enablebanking/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-group-id': derivedGroupId },
        body: JSON.stringify({
          aspspName: link.aspspName,
          country: 'PL',
          vaulttrackAccountId: link.vaulttrackAccountId,
          // no psuType: the backend repeats the kind of login of the last consent, or tries the other after a failure
          validUntilDays: 180,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.url) throw new Error(data.error || `HTTP ${response.status}`);
      window.open(data.url, '_blank', 'noopener');
      notify(`Zaloguj się w ${link.aspspName}, potem kliknij „Synchronizuj”`);
    } catch (e: any) {
      notify(`Nie udało się odnowić zgody: ${e.message}`);
    } finally {
      bankBusy = null;
    }
  }

  async function syncBankLinks(linkId?: string) {
    if (!derivedGroupId) return;
    bankBusy = linkId || 'sync';
    try {
      const response = await fetch(`${backendUrl}/connectors/enablebanking/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-group-id': derivedGroupId },
        body: JSON.stringify(linkId ? { linkId } : {}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      const imported = (data.results || []).reduce((sum: number, r: any) => sum + Number(r.imported || 0), 0);
      notify(`Banki: +${imported} operacji`);
      await refreshBankLinks();
      await handleManualSync();
    } catch (e: any) {
      notify(`Synchronizacja banków nie powiodła się: ${e.message}`);
    } finally {
      bankBusy = null;
    }
  }

  async function unmapBankLink(linkId: string) {
    if (!derivedGroupId) return;
    if (!confirm('Odłączyć ten kanał bankowy? Transakcje już pobrane pozostaną w księdze.')) return;
    bankBusy = linkId;
    try {
      const response = await fetch(`${backendUrl}/connectors/enablebanking/unmap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-group-id': derivedGroupId },
        body: JSON.stringify({ linkId }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      notify('Odłączono połączenie bankowe');
      await refreshBankLinks();
    } catch (e: any) {
      notify(`Nie udało się odłączyć: ${e.message}`);
    } finally {
      bankBusy = null;
    }
  }

  /** Replaces the local state with the server snapshot; changes not sent yet are pushed first. */
  async function reloadFromServer() {
    if (!derivedGroupId || isSyncing) return;
    isSyncing = true;
    try {
      await requestRebuild();
      await syncOnce();
      addSyncLog('Przeładowano dane z serwera (snapshot).');
      notify('Dane przeładowane z serwera');
    } catch (e: any) {
      addSyncLog(`Błąd przeładowania: ${e.message}`);
      notifyError('Błąd przeładowania danych');
    } finally {
      isSyncing = false;
    }
  }

  async function refreshQr(text: string) {
    if (!text) {
      qrDataUrl = '';
      return;
    }
    try {
      qrDataUrl = await QRCode.toDataURL(text, { margin: 1, width: 180 });
    } catch {
      qrDataUrl = '';
    }
  }

  async function fetchLiveExchangeRates() {
    if(fetchingRates)return;
    fetchingRates=true;
    try {
      const res = await fetch(backendUrl+'/currency/rates?base=USD', {
        signal: AbortSignal.timeout(15000),cache:'no-store'
      });
      if(!res.ok)throw Error();
      const batch=parseQuotes(await res.json());
      latestBatch=batch;
      quotes=mergeQuotes(quotes,batch);
      ratesFailed=false;
      try{
        const stored=await saveQuotes(quotes);
        quotes=mergeQuotes(quotes,stored);
        cacheFailed=false;
      }catch{cacheFailed=true}
    } catch {
      ratesFailed=true;
    } finally {fetchingRates=false;rateClock=Date.now();}
  }
  onMount(()=>{
    const refresh=()=>{
      if(!document.hidden)void fetchLiveExchangeRates();
    };
    const timer=setInterval(refresh,refreshMs);
    window.addEventListener('online',refresh);
    return ()=>{clearInterval(timer);window.removeEventListener('online',refresh)};
  });

  async function fetchCurrencyHistory() {
    try {
      const res = await fetch(`${backendUrl}/currency/history`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        currencyHistory = (await res.json()) as CurrencyHistoryData;
      }
    } catch {
      // Analytics degrades cleanly to live rates
    }
  }

  onMount(async () => {
    void readQuotes().then(saved=>{quotes=mergeQuotes(saved,quotes)}).catch(()=>{cacheFailed=true});
    const savedTheme = localStorage.getItem('ocm-theme');
    theme = savedTheme==='hacker'||savedTheme==='dark'?savedTheme:'light';
    compact=localStorage.getItem('vt-density')==='compact';
    collapsed=localStorage.getItem('vt-collapsed')==='yes';
    accountGroup=localStorage.getItem('vt-account-group')||'type';
    document.documentElement.setAttribute('data-theme', theme);

    const background = () => setInBackground(document.visibilityState === 'hidden');
    background();
    document.addEventListener('visibilitychange', async () => {
      background();
      if (document.visibilityState === 'hidden') return stopLiveSync();
      if (loading) return; // the start below goes on by itself
      rateClock=Date.now();
      if(ratesFailed||rateClock-statusRates.fetched>=refreshMs)void fetchLiveExchangeRates();
      if (staleInBackground) {
        staleInBackground = false;
        await reloadFromLocalDB();
      }
      void startLiveSync();
    });

    const slow = setTimeout(() => (databaseBusy = true), 3000);
    deviceId = await getDeviceId();
    const storedMnemonic = localStorage.getItem('ocm-mnemonic') || '';
    if (storedMnemonic) {
      mnemonicInput = storedMnemonic;
      savedMnemonic = storedMnemonic;
      derivedGroupId = await deriveGroupId(storedMnemonic);
      localStorage.setItem('ocm-sync-group-id', derivedGroupId);
    }

    // the ledger comes from this device; nothing from the network may hold it back
    const initial = await loadInitialState();
    appState = initial.state;
    eventCount = initial.eventCount;
    clearTimeout(slow);
    loading = false;

    readUrlState();
    // Restore saved preset selection if URL did not specify a single account
    if (!filter.accountId) {
      const savedPreset = localStorage.getItem('ocm-preset-id');
      const savedIdsRaw = localStorage.getItem('ocm-account-ids');
      if (savedPreset && savedPreset !== 'all') {
        try {
          const parsedIds = JSON.parse(savedIdsRaw || '[]');
          if (Array.isArray(parsedIds) && parsedIds.length > 0) {
            activePresetId = savedPreset;
            filter.accountIds = parsedIds;
            if (parsedIds.length === 1) filter.accountId = parsedIds[0];
          }
        } catch {
          // ignore malformed localStorage
        }
      }
    }
    urlReady = true;
    window.addEventListener('popstate', readUrlState);

    if (storedMnemonic) {
      void refreshQr(storedMnemonic);
      void refreshConnectorStatus();
    }

    onOtherTabChange(() => {
      if (document.visibilityState === 'hidden') staleInBackground = true;
      else void reloadFromLocalDB();
    });
    window.addEventListener('online', () => void startLiveSync());
    void startLiveSync();

    fetchLiveExchangeRates();
    void fetchCurrencyHistory();
  });

  // --- Actions: Transactions ---
  function openNewTransactionDrawer() {
    editingTxId = null;
    scannedExecutedAt = null;
    txFormMode = 'expense';
    const defaultAccId = filter.accountId || visibleAccounts[0]?.id || '';
    txFormAccountId = defaultAccId;
    txFormTargetAccountId =
      visibleAccounts.find((a) => a.id !== defaultAccId)?.id || defaultAccId;
    txFormAmount = 0;
    txFormTargetAmount = 0;
    txFormDate = new Date().toISOString().split('T')[0]!;
    txFormPayee = '';
    txFormCategory = '';
    txFormCategoryAuto = null;
    txFormProject = '';
    txFormMemo = '';
    txFormCreateCounterpart = true;
    txFormSplits = [];
    editingSplitId = null;
    editingSplitMemberIds = [];
    activeDrawer = 'tx';
  }

  function openEditTransactionDrawer(tx: Transaction) {
    editingTxId = tx.id;
    scannedExecutedAt = null;
    txFormAccountId = tx.accountId;
    txFormDate = (tx.date || '').split('T')[0] || '';
    txFormPayee = tx.payee || '';
    txFormMemo = tx.memo || '';
    txFormCategoryAuto = null;
    txFormSplits = [];
    editingSplitId = null;
    editingSplitMemberIds = [];

    if (tx.splitId) {
      const members = transactionsList.filter((t) => t.splitId === tx.splitId);
      editingSplitId = tx.splitId;
      editingSplitMemberIds = members.map((t) => t.id);
      txFormMode = 'split';
      txFormPayee = decodeSplitId(tx.splitId).payee ?? '';
      txFormMemo = '';
      txFormAmount = roundCurrency(
        members.reduce((sum, t) => sum + Math.abs(t.amount), 0),
        appState.accounts[tx.accountId]?.currency ?? 'PLN'
      );
      txFormProject = '';
      txFormSplits = members.map((t) => {
        const { categoryName, projectName } = parseCategoryAndProject(t.category);
        if (projectName && !txFormProject) txFormProject = projectName;
        return {
          id: t.id,
          amount: Math.abs(t.amount),
          payee: t.payee || '',
          category: categoryName,
          memo: t.memo || '',
        };
      });
      activeDrawer = 'tx';
      return;
    }

    if (tx.category && tx.category.startsWith('[') && tx.category.includes(']')) {
      txFormMode = 'transfer';
      const match = tx.category.match(/^\[(.*?)\]/);
      const targetName = match ? match[1] : '';
      const targetAcc = accountsList.find((a) => a.name === targetName);
      txFormTargetAccountId = targetAcc?.id || '';
      txFormAmount = Math.abs(tx.amount);
      txFormTargetAmount = Math.abs(tx.amount);
      const [, proj] = tx.category.split('/');
      txFormProject = proj || '';
      txFormCategory = '';
      txFormCreateCounterpart = false;
    } else {
      txFormMode = tx.amount >= 0 ? 'income' : 'expense';
      txFormAmount = Math.abs(tx.amount);
      const { categoryName, projectName } = parseCategoryAndProject(tx.category);
      txFormCategory = categoryName;
      txFormProject = projectName;
    }
    activeDrawer = 'tx';
  }

  function setTxFormMode(mode: typeof txFormMode) {
    if (mode === txFormMode) return;
    if (mode === 'split' && txFormSplits.length === 0) {
      txFormSplits = [
        {
          id: editingTxId || uid(11),
          amount: Math.abs(Number(txFormAmount) || 0),
          payee: '',
          category: txFormCategory,
          memo: txFormMemo,
        },
      ];
    } else if (txFormMode === 'split' && mode !== 'split') {
      txFormCategory = txFormSplits[0]?.category ?? '';
      txFormSplits = [];
    }
    const edited = editingTxId ? appState.transactions[editingTxId] : undefined;
    if (mode === 'transfer' && edited && !isTransferCategory(edited.category)) {
      // a row becoming a transfer: an inflow stays on its account as the target side, the other side is added
      txFormCreateCounterpart = true;
      txFormTargetAmount = 0;
      if (edited.amount > 0) {
        txFormTargetAccountId = edited.accountId;
        txFormAccountId = visibleAccounts.find((a) => a.id !== edited.accountId)?.id ?? txFormAccountId;
      } else if (!txFormTargetAccountId || txFormTargetAccountId === txFormAccountId) {
        txFormTargetAccountId = visibleAccounts.find((a) => a.id !== txFormAccountId)?.id ?? '';
      }
    }
    txFormMode = mode;
  }

  function addSplitLine() {
    const rest = splitRemaining(txFormAmount, txFormSplits);
    txFormSplits = [
      ...txFormSplits,
      { id: uid(11), amount: rest > 0 ? rest : 0, payee: '', category: '', memo: '' },
    ];
  }

  function removeSplitLine(id: string) {
    txFormSplits = txFormSplits.filter((l) => l.id !== id);
  }

  function matchCategory(guess: string): string {
    const g = guess.trim().toLowerCase();
    if (!g) return '';
    const hit = categoriesList.find((c) => {
      const name = c.category.toLowerCase();
      return name === g || name.split(':').pop() === g;
    });
    return hit?.category ?? guess;
  }

  async function handleReceiptFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!derivedGroupId) {
      notify('Skanowanie paragonów wymaga połączenia Sync (zakładka Sync & MCP)');
      return;
    }
    isScanningReceipt = true;
    try {
      const result = await analyzeReceipt(backendUrl, derivedGroupId, file);
      if (result.payee) txFormPayee = result.payee;
      const day = result.date?.split('T')[0];
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) txFormDate = day;
      scannedExecutedAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(result.date ?? '') ? result.date!.slice(0, 19) : null;

      const lines = (result.splits ?? []).filter((l) => l.amount > 0);
      if (lines.length > 0) {
        const sum = lines.reduce((acc, l) => acc + l.amount, 0);
        txFormMode = 'split';
        txFormSplits = lines.map((l) => ({
          id: uid(11),
          amount: Math.round(l.amount * 100) / 100,
          payee: l.payee || '',
          category: matchCategory(l.category === 'Uncategorized' ? '' : l.category || ''),
          memo: l.memo || '',
        }));
        txFormAmount =
          typeof result.receipt_total === 'number' && result.receipt_total > 0
            ? result.receipt_total
            : Math.round(sum * 100) / 100;
        const rest = splitRemaining(txFormAmount, txFormSplits);
        notify(
          Math.abs(rest) < 0.01
            ? `Odczytano paragon: ${lines.length} pozycji`
            : `Odczytano ${lines.length} pozycji — różnica ${rest.toFixed(2)} do wyjaśnienia`
        );
      } else {
        notifyError('Nie znaleziono pozycji na paragonie');
      }
    } catch (err: any) {
      notifyError(`Błąd skanowania: ${err?.message || err}`);
    } finally {
      isScanningReceipt = false;
    }
  }

  function openCopyTransactionDrawer(tx: Transaction) {
    openEditTransactionDrawer(tx);
    editingTxId = null;
    editingSplitId = null;
    editingSplitMemberIds = [];
    txFormSplits = txFormSplits.map((l) => ({ ...l, id: uid(11) }));
    txFormDate = new Date().toISOString().split('T')[0]!;
    txFormCreateCounterpart = txFormMode === 'transfer';
    if (txFormMode === 'transfer') txFormTargetAmount = 0;
  }

  // One save at a time: on a slow phone the form stays open for a moment, and every extra tap added the entry again.
  let savingTx = $state(false);
  async function saveTransactionForm(e: Event) {
    e.preventDefault();
    if (savingTx) return;
    savingTx = true;
    try {
      await storeTransactionForm();
    } catch (err: any) {
      notifyError(`Nie zapisano transakcji: ${err?.message || err}`);
    } finally {
      savingTx = false;
    }
  }

  async function storeTransactionForm() {
    const sourceAcc = appState.accounts[txFormAccountId];
    if (!sourceAcc) {
      notifyError('Wybierz konto źródłowe');
      return;
    }

    if (txFormMode === 'split') {
      if (!isSplitValid(txFormAmount, txFormSplits)) {
        notifyError('Suma podziału musi być równa kwocie całkowitej');
        return;
      }
      const events = buildSplitEvents({
        transactions: appState.transactions,
        account: sourceAcc,
        lines: txFormSplits,
        groupPayee: txFormPayee,
        project: txFormProject,
        memo: txFormMemo,
        date: txFormDate,
        existingSplitId: editingSplitId,
        previousIds: editingTxId
          ? Array.from(new Set([...editingSplitMemberIds, editingTxId]))
          : [],
        round: (amount) => roundCurrency(amount, sourceAcc.currency),
        executed: receiptExecution() ?? (editingTxId ? undefined : { executedAtPrecision: 'day', executedAtSource: 'manual' }),
      });
      const wasEditing = Boolean(editingTxId);
      const res = await recordEvents(appState, events);
      appState = { ...res.nextState };
      eventCount += res.events.length;
      activeDrawer = null;
      notify(wasEditing ? 'Zaktualizowano podział' : `Dodano podział (${txFormSplits.length} pozycji)`);
      triggerBackgroundSync();
      return;
    }

    const absAmount = Math.abs(Number(txFormAmount) || 0);
    const edited = editingTxId ? appState.transactions[editingTxId] : undefined;
    // a row already on the target account (a bank inflow turned into a transfer) stays there as the inflow
    const inflowSide =
      txFormMode === 'transfer' && transferSide(edited, sourceAcc.id, txFormTargetAccountId) === 'target';
    const rowAcc = inflowSide ? appState.accounts[txFormTargetAccountId]! : sourceAcc;
    const otherAcc = inflowSide ? sourceAcc : appState.accounts[txFormTargetAccountId];
    const signedAmount =
      txFormMode === 'income' || inflowSide ? absAmount : -absAmount;

    let composedCategory = txFormCategory.trim();
    if (txFormMode === 'transfer') {
      if (!otherAcc || otherAcc.id === rowAcc.id) {
        notifyError('Wybierz konto docelowe transferu');
        return;
      }
      composedCategory = `[${otherAcc.name}]`;
    }
    if (txFormProject.trim()) {
      composedCategory = `${composedCategory}/${txFormProject.trim()}`;
    }

    const txId = editingTxId || uid(11);
    const mainTx: Transaction = {
      // keep fields the form does not edit (externalId, hash, clearedStatus...)
      ...(editingTxId ? appState.transactions[editingTxId] : {}),
      splitId: undefined,
      id: txId,
      account: rowAcc.name,
      accountId: rowAcc.id,
      amount: roundCurrency(signedAmount, rowAcc.currency),
      date: txFormDate,
      // a new day typed by hand replaces the moment of execution; an untouched day keeps the precise one
      ...((!editingTxId || appState.transactions[editingTxId]?.date !== txFormDate) && {
        executedAt: undefined,
        executedAtPrecision: 'day' as const,
        executedAtSource: 'manual' as const,
      }),
      ...receiptExecution(),
      payee: txFormPayee.trim() || undefined,
      category: composedCategory || undefined,
      sources: editingTxId ? appState.transactions[editingTxId]?.sources : [manualSource()],
      memo: txFormMemo.trim() || undefined,
    };

    const eventsToEmit: Array<{ type: any; payload: any }> = [
      {
        type: editingTxId ? 'TRANSACTION_UPDATED' : 'TRANSACTION_ADDED',
        payload: txFormCategoryAuto ? mainTx : corrected(edited, mainTx),
      },
    ];

    // Converting a split group back to a single transaction: drop the other members
    for (const id of editingSplitMemberIds) {
      if (id !== txId && appState.transactions[id]) {
        eventsToEmit.push({ type: 'TRANSACTION_DELETED', payload: { id } });
      }
    }

    // The other side of a new transfer (or of a row that becomes one now): the inflow on the target account,
    // or the outflow of the source when the edited row is the inflow
    if (txFormMode === 'transfer' && addsCounterpart(edited, txFormCreateCounterpart)) {
      if (otherAcc && otherAcc.id !== rowAcc.id) {
        const otherAmount =
          txFormTargetAmount > 0 ? Number(txFormTargetAmount) : absAmount;
        let counterCategory = `[${rowAcc.name}]`;
        if (txFormProject.trim()) {
          counterCategory = `${counterCategory}/${txFormProject.trim()}`;
        }
        const counterTx: Transaction = {
          id: uid(11),
          account: otherAcc.name,
          accountId: otherAcc.id,
          amount: roundCurrency(inflowSide ? -Math.abs(otherAmount) : Math.abs(otherAmount), otherAcc.currency),
          date: txFormDate,
          executedAtPrecision: 'day',
          executedAtSource: 'manual',
          sources: [manualSource()],
          payee: txFormPayee.trim() || undefined,
          category: counterCategory,
          memo: txFormMemo.trim() || undefined,
        };
        eventsToEmit.push({
          type: 'TRANSACTION_ADDED',
          payload: counterTx,
        });
      }
    }

    const res = await recordEvents(appState, eventsToEmit);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    activeDrawer = null;
    notify(editingTxId ? 'Zaktualizowano transakcję' : 'Dodano transakcję');
    triggerBackgroundSync();
  }

  async function deleteCurrentTransaction() {
    if (!editingTxId) return;
    const ids = Array.from(new Set([editingTxId, ...editingSplitMemberIds]));
    const res = await recordEvents(
      appState,
      ids.map((id) => ({ type: 'TRANSACTION_DELETED' as const, payload: { id } }))
    );
    appState = { ...res.nextState };
    eventCount += res.events.length;
    activeDrawer = null;
    notify('Usunięto transakcję');
    triggerBackgroundSync();
  }

  // --- Actions: Accounts ---
  function openNewAccountDrawer() {
    mobileSidebarOpen = false;
    editingAccountId = null;
    accFormName = '';
    accFormType = 'Bank';
    accFormCurrency = 'PLN';
    accDetails = accountDetails();
    accFormHidden = false;
    activeDrawer = 'account';
  }

  function openEditAccountDrawer(acc: Account) {
    mobileSidebarOpen = false;
    editingAccountId = acc.id;
    accFormName = acc.name;
    accFormType = acc.type;
    accFormCurrency = acc.currency;
    accDetails = accountDetails(acc);
    accFormHidden = Boolean(acc.hidden);
    activeDrawer = 'account';
  }

  async function saveAccountForm(e: Event) {
    e.preventDefault();
    if (!accFormName.trim()) return;
    const id = editingAccountId || uid(11);
    const existing = editingAccountId ? appState.accounts[editingAccountId] : undefined;
    const accPayload: Account = {
      ...existing,
      id,
      name: accFormName.trim(),
      type: accFormType,
      currency: accFormCurrency,
      ...accountFields(accDetails),
      hidden: accFormHidden,
      order: existing?.order ?? accountsList.length,
    };

    const res = await recordEvents(appState, [
      {
        type: editingAccountId ? 'ACCOUNT_UPDATED' : 'ACCOUNT_CREATED',
        payload: accPayload,
      },
    ]);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    activeDrawer = null;
    notify(editingAccountId ? 'Zaktualizowano konto' : 'Utworzono konto');
    triggerBackgroundSync();
  }

  // --- Actions: Balance Asserts & Reconciliation ---
  function openNewAssertDrawer(accountId?: string) {
    editingAssertId = null;
    const targetAccId = accountId || filter.accountId || visibleAccounts[0]?.id || allSelectableAccounts[0]?.id || '';
    assertFormAccountId = targetAccId;
    assertFormDate = new Date().toISOString().split('T')[0]!;
    const accMeta = reconciliation.accountsWithMeta.find((a) => a.id === targetAccId);
    assertFormValue = accMeta ? accMeta.balance : 0;
    activeDrawer = 'assert';
  }

  function openEditAssertDrawer(a: Assert) {
    editingAssertId = a.id;
    assertFormAccountId = a.accountId;
    assertFormDate = a.date;
    assertFormValue = a.value;
    activeDrawer = 'assert';
  }

  async function saveAssertForm(e: Event) {
    e.preventDefault();
    if (!assertFormAccountId) return;
    const id = editingAssertId || uid(11);
    const payload: Assert = {
      id,
      accountId: assertFormAccountId,
      date: assertFormDate,
      value: Number(assertFormValue),
      updatedAt: new Date().toISOString(),
    };
    const res = await recordEvents(appState, [
      {
        type: editingAssertId ? 'ASSERT_UPDATED' : 'ASSERT_CREATED',
        payload,
      },
    ]);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    activeDrawer = null;
    notify('Zapisano checkpoint salda (Assert)');
    triggerBackgroundSync();
  }

  async function deleteCurrentAssert() {
    if (!editingAssertId) return;
    const res = await recordEvents(appState, [
      { type: 'ASSERT_DELETED', payload: { id: editingAssertId } },
    ]);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    activeDrawer = null;
    notify('Usunięto Assert');
    triggerBackgroundSync();
  }

  async function autoFixFailingAssert(fail: FailingAssert) {
    const acc = appState.accounts[fail.accountId];
    if (!acc) return;
    const adjustment = roundCurrency(-fail.diff, acc.currency);
    if (Math.abs(adjustment) < 0.005) return;

    const adjTx: Transaction = {
      id: uid(11),
      account: acc.name,
      accountId: acc.id,
      amount: adjustment,
      date: fail.date,
      payee: 'Korekta Salda (Reconciliation)',
      category: 'Korekta',
      memo: `Wyrównanie do assertu ${formatMoney(fail.expected, acc.currency)} (było ${formatMoney(fail.actual, acc.currency)})`,
    };

    const res = await recordEvents(appState, [
      { type: 'TRANSACTION_ADDED', payload: adjTx },
    ]);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    notify(`Dodano korektę ${formatMoney(adjustment, acc.currency)} na koncie ${acc.name}`);
    triggerBackgroundSync();
  }

  // Only the fields used for training leave the main thread. All inference is local.
  let categoryWorker=$state.raw<Worker|null>(null);
  let trainingCount=$state<number|null>(null);
  let hints=$state.raw(new Map<string,ModelHint>());
  let formHint=$state.raw<ModelHint|null>(null);
  let request=0;
  $effect(()=>{
    const rows=transactionsList;
    const categories=categoriesList;
    if(!rows.length||!categories.length){trainingCount=0;return;}
    const worker=new Worker(new URL('./lib/category.worker.ts',import.meta.url),{type:'module'});
    categoryWorker=worker;
    worker.onmessage=({data})=>{
      if(data.kind==='trained'){
        hints=new Map(data.hints);
        trainingCount=data.count;
      }else if(data.request===request)formHint=data.hint;
    };
    worker.onerror=()=>{trainingCount=-1};
    const timer=setTimeout(()=>worker.postMessage({kind:'train',
      categories:categories.map(c=>c.category),
      rows:rows.map(({id,date,amount,accountId,payee,memo,category,categoryCorrections,splitId,transferHash})=>
        ({id,date,amount,accountId,payee,memo,category,categoryCorrections,splitId,transferHash}))
    }),300);
    return ()=>{
      clearTimeout(timer);
      worker.terminate();
      categoryWorker=null;
      hints=new Map();
      trainingCount=null;
    };
  });
  $effect(()=>{
    const worker=categoryWorker;
    const id=++request;
    formHint=null;
    if(activeDrawer!=='tx'||!worker||txFormCategory.trim()||!txFormAmount||
      txFormMode==='split'||txFormMode==='transfer'||trainingCount===null)return;
    const tx={payee:txFormPayee,memo:txFormMemo,accountId:txFormAccountId,
      amount:Math.abs(txFormAmount)*(txFormMode==='income'?1:-1)};
    if(suggestCategory(tx))return;
    const timer=setTimeout(()=>worker.postMessage({kind:'predict',tx,request:id}),160);
    return ()=>clearTimeout(timer);
  });
  const learnedSuggestions=$derived.by(()=>{
    if(activeTab!=='categories')return [];
    return [...hints].flatMap(([id,hint])=>{
      const tx=appState.transactions[id];
      return tx&&!suggestCategory(tx)?[{tx,hint}]:[];
    }).sort((a,b)=>b.tx.date.localeCompare(a.tx.date));
  });

  // --- Actions: Automatic categories ---
  function suggestFormCategory(payee: string, memo = txFormMemo) {
    if (txFormMode === 'transfer' || txFormMode === 'split') return;
    if (txFormCategory.trim() && !txFormCategoryAuto) return;
    const sign = txFormMode === 'income' ? 1 : txFormMode === 'expense' ? -1 : 0;
    const suggestion = suggestCategory({ payee, memo, amount: sign });
    txFormCategory = suggestion?.category ?? '';
    txFormCategoryAuto = suggestion;
  }

  let autoIncludeUncategorized = $state(false);
  let autoSuggestions = $derived.by(() => {
    if (activeTab !== 'categories') return [];
    const out: Array<{ tx: Transaction; suggestion: CategorySuggestion }> = [];
    for (const tx of transactionsList) {
      const category = (tx.category ?? '').trim();
      if (category.startsWith('[')) continue;
      const empty = category === '' || (autoIncludeUncategorized && !isMeaningfulCategory(category));
      if (!empty) continue;
      const suggestion = suggestCategory(tx);
      if (suggestion) out.push({ tx, suggestion });
    }
    return out.sort((a, b) => b.tx.date.localeCompare(a.tx.date));
  });

  async function applyAutoCategories() {
    if (autoSuggestions.length === 0) return;
    const items = autoSuggestions.map(({ tx, suggestion }) => {
      const { projectName } = parseCategoryAndProject(tx.category);
      return {
        type: 'TRANSACTION_UPDATED' as const,
        payload: { ...tx, category: projectName ? `${suggestion.category}/${projectName}` : suggestion.category },
      };
    });
    const res = await recordEvents(appState, items);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    notify(`Uzupełniono kategorię w ${items.length} transakcjach`);
    triggerBackgroundSync();
  }

  let categoryUsage = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const tx of transactionsList) {
      const { categoryName } = parseCategoryAndProject(tx.category);
      if (categoryName) counts.set(categoryName, (counts.get(categoryName) ?? 0) + 1);
    }
    return counts;
  });
  let categoryDrafts = $state<Record<string, { description: string; keywords: string }>>({});

  function categoryDraft(cat: PersistedCategory) {
    return categoryDrafts[cat.id] ?? {
      description: cat.description ?? '',
      keywords: (cat.keywords ?? []).join(', '),
    };
  }

  function editCategoryDraft(cat: PersistedCategory, field: 'description' | 'keywords', value: string) {
    categoryDrafts[cat.id] = { ...categoryDraft(cat), [field]: value };
  }

  async function commitCategoryEdit(edit:CategoryEdit){
    if(savingExpenses)return false;
    savingExpenses=true;
    try{
      const changes=planCategoryEdit(appState,edit);
      if(!changes.length)return false;
      const snapshot=JSON.stringify(appState.categories);
      const result=await recordEvents(appState,changes,latest=>{
        if(JSON.stringify(latest.categories)!==snapshot || JSON.stringify(planCategoryEdit(latest,edit))!==JSON.stringify(changes))
          throw Error('Dane się zmieniły. Sprawdź podgląd ponownie.');
      });
      appState={...result.nextState};
      eventCount+=result.events.length;
      undoBatch=[];
      triggerBackgroundSync();
      notify('Zapisano zmiany kategorii');
      return true;
    } catch(e){notifyError((e as Error).message);return false;}
    finally{savingExpenses=false;}
  }

  async function saveCategoryDetails(cat: PersistedCategory) {
    const draft = categoryDraft(cat);
    const keywords = draft.keywords.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
    const res = await recordEvents(appState, [
      {
        type: 'CATEGORY_UPDATED',
        payload: { ...cat, description: draft.description.trim() || undefined, keywords: keywords.length ? keywords : undefined },
      },
    ]);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    delete categoryDrafts[cat.id];
    notify(`Zapisano kategorię ${cat.category}`);
    triggerBackgroundSync();
  }

  // --- Actions: Bulk Categorization ---
  async function applyBulkCategorization() {
    const matches = bulkMatchingTransactions;
    if (matches.length === 0) return;
    if (!bulkTargetCategory.trim() && !bulkTargetProject.trim()) {
      notify('Podaj docelową kategorię lub projekt');
      return;
    }

    const items = matches.map((t) => {
      const existing = parseCategoryAndProject(t.category);
      const nextCat = bulkTargetCategory.trim() || existing.categoryName;
      const nextProj = bulkTargetProject.trim() || existing.projectName;
      const composed = nextProj ? `${nextCat}/${nextProj}` : nextCat;
      return {
        type: 'TRANSACTION_UPDATED' as const,
        payload: corrected(t, { ...t, category: composed }),
      };
    });

    const res = await recordEvents(appState, items);
    appState = { ...res.nextState };
    eventCount += res.events.length;
    notify(`Zaktualizowano kategorię dla ${items.length} transakcji`);
    triggerBackgroundSync();
  }

  // --- Actions: Sync & Backup ---
  async function generateNewMnemonic() {
    const { generateMnemonic } = await import('bip39');
    mnemonicInput = generateMnemonic();
    await refreshQr(mnemonicInput);
  }

  async function savePairingMnemonic() {
    const phrase = mnemonicInput.trim();
    if (!phrase) return;
    localStorage.setItem('ocm-mnemonic', phrase);
    savedMnemonic = phrase;
    derivedGroupId = await deriveGroupId(phrase);
    localStorage.setItem('ocm-sync-group-id', derivedGroupId);
    await refreshQr(phrase);
    addSyncLog(`Zapisano klucz synchronizacji. Group ID: ${derivedGroupId.substring(0, 16)}...`);
    notify('Klucz synchronizacji aktywny');
    await handleManualSync();
    stopLiveSync(); // restart the loop on the new group
    void startLiveSync();
  }

  function disconnectSync() {
    stopLiveSync();
    undoBatch=[];
    recent=[];
    localStorage.removeItem('vt-recent');
    localStorage.removeItem('ocm-mnemonic');
    localStorage.removeItem('ocm-sync-group-id');
    savedMnemonic = '';
    derivedGroupId = '';
    mnemonicInput = '';
    qrDataUrl = '';
    connectorStatus = [];
    connectorStatusError = null;
    agentKeys = [];
    newAgentCommand = '';
    addSyncLog('Rozłączono synchronizację.');
    notify('Rozłączono synchronizację');
  }

  // Syncs never overlap: each one reads the push/pull cursors and applies pulled events to appState.
  let syncChain: Promise<unknown> = Promise.resolve();
  function syncOnce(): Promise<Awaited<ReturnType<typeof syncWithBackend>>> {
    const groupId = derivedGroupId;
    const run = syncChain.then(async () => {
      const res = await syncWithBackend(backendUrl, groupId, appState, false);
      appState = { ...res.state };
      eventCount = res.eventCount;
      if (res.rebuilt) addSyncLog('Stan lokalny odbudowany ze snapshotu serwera.');
      lastSyncText = new Date().toLocaleTimeString('pl-PL');
      return res;
    });
    syncChain = run.catch(() => {});
    return run;
  }

  async function handleManualSync() {
    if (!derivedGroupId || isSyncing) return;
    isSyncing = true;
    try {
      addSyncLog(`Synchronizacja z ${backendUrl}...`);
      const res = await syncOnce();
      if (pendingTxId && appState.transactions[pendingTxId]) {
        openEditTransactionDrawer(appState.transactions[pendingTxId]);
        pendingTxId = null;
      }
      addSyncLog(`Sync OK: wysłano ${res.pushed}, pobrano ${res.pulled} zdarzeń.`);
      notify(`Zsynchronizowano (↑${res.pushed} ↓${res.pulled})`);
      await refreshConnectorStatus();
    } catch (e: any) {
      if (e instanceof InBackgroundError) return; // goes on when the tab is back
      addSyncLog(`Błąd syncu: ${e.message}`);
      notifyError(`Błąd syncu: ${e.message}`);
    } finally {
      isSyncing = false;
    }
  }

  let syncTimeout: ReturnType<typeof setTimeout> | null = null;
  function triggerBackgroundSync() {
    if (!derivedGroupId) return;
    if (syncTimeout) clearTimeout(syncTimeout);
    syncTimeout = setTimeout(() => {
      handleManualSync();
    }, 800);
  }

  /**
   * Live sync: long-poll the server while the tab is visible and pull as soon as another device or browser pushes.
   * Silent on purpose - errors (offline, server restart) only go to the sync log and are retried after a pause.
   */
  let liveSyncAbort: AbortController | null = null;
  async function startLiveSync() {
    if (liveSyncAbort || !derivedGroupId || document.visibilityState === 'hidden') return;
    const abort = new AbortController();
    liveSyncAbort = abort;
    const groupId = derivedGroupId;
    let catchUp = true; // first round pulls whatever changed while the loop was not running
    while (!abort.signal.aborted && groupId === derivedGroupId) {
      try {
        if (catchUp || (await waitForRemoteEvents(backendUrl, groupId, abort.signal))) {
          const res = await syncOnce();
          if (res.pulled > 0) addSyncLog(`Live sync: pobrano ${res.pulled} zdarzeń.`);
        }
        catchUp = false;
      } catch (e: any) {
        if (abort.signal.aborted) break;
        addSyncLog(`Live sync: ${e.message} - ponowienie za 5 s`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    if (liveSyncAbort === abort) liveSyncAbort = null;
  }

  function stopLiveSync() {
    liveSyncAbort?.abort();
    liveSyncAbort = null;
  }

  // Another tab of this browser wrote to the shared IndexedDB.
  async function reloadFromLocalDB() {
    const local = await loadInitialState();
    appState = local.state;
    eventCount = local.eventCount;
  }

  async function handleBackupFileUpload(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const imported = await importBackupIntoLocalDB(json);
      appState = imported.state;
      eventCount = imported.eventCount;
      addSyncLog(`Zaimportowano plik ${file.name} (${eventCount} zdarzeń).`);
      notify(`Zaimportowano ${Object.keys(appState.transactions).length} transakcji`);
      triggerBackgroundSync();
    } catch (e: any) {
      notifyError(`Błąd importu JSON: ${e.message}`);
    }
  }

  function exportBackupJson() {
    const dump = {
      transactions: Object.values(appState.transactions),
      accounts: Object.values(appState.accounts),
      categories: Object.values(appState.categories),
      projects: Object.values(appState.projects),
      asserts: Object.values(appState.asserts),
      presets: Object.values(appState.presets || {}),
    };
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backup-${Math.floor(Date.now() / 1000)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Pobrano plik backupu JSON');
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Skopiowano ${label}`);
    } catch {
      notifyError('Nie udało się skopiować');
    }
  }
  let commands: ReturnType<typeof Commands>;
  let undoBatch = $state.raw<{before:Transaction; after:Transaction}[]>([]);
  async function undoCategories() {
    if (!undoBatch.length || savingExpenses) return;
    savingExpenses = true;
    try {
      const result = await recordEvents(appState, undoBatch.map(({before})=>({type:'TRANSACTION_UPDATED' as const,payload:before})), latest=>{
        if (undoBatch.some(({after,before})=>JSON.stringify(latest.transactions[after.id])!==JSON.stringify(after)
          || latest.accounts[before.accountId] == null)) throw new Error('Dane się zmieniły. Cofanie przerwane.');
      });
      appState = {...result.nextState};
      eventCount += result.events.length;
      undoBatch=[];
      triggerBackgroundSync();
      notify('Cofnięto zmianę kategorii');
    } catch (e) { notifyError(e instanceof Error ? e.message : 'Nie udało się cofnąć zmiany'); }
    finally { savingExpenses=false; }
  }

  function duplicate(t:Transaction) {
    openNewTransactionDrawer();
    const {categoryName,projectName}=parseCategoryAndProject(t.category);
    txFormDate=toDateInput(new Date());
    txFormAccountId=t.accountId;
    txFormMode=t.amount<0?'expense':'income';
    txFormAmount=Math.abs(t.amount);
    txFormCategory=categoryName;
    txFormProject=projectName;
    txFormMemo=t.memo||'';
    txFormPayee=t.payee||'';
  }
  function changeOne(t:Transaction, category:string) {
    if (JSON.stringify(appState.transactions[t.id])!==JSON.stringify(t)) return notifyError('Transakcja uległa zmianie');
    void recategorizeSelection(category,[t.id],true);
  }
  function pickCategory(t:Transaction,anchor?:DOMRect){
    const current=parseCategoryAndProject(t.category).categoryName;
    const hint=hints.has(t.id)&&!suggestCategory(t)?hints.get(t.id):null;
    commands.show('Zmień kategorię · '+(t.payee||t.date),
      categoriesList.filter(c=>!isTransferCategory(c.category))
      .sort((a,b)=>Number(b.category===hint?.category)-Number(a.category===hint?.category)).map(c=>({
        label:c.category,hint:c.category===current?'✓':c.category===hint?.category?'Model · podobne operacje':'',run:()=>changeOne(t,c.category)
      })),anchor);
  }
  function rowMenu(t:Transaction,anchor:DOMRect) {
    const simple=!t.transferHash && !t.splitId && !isTransferCategory(t.category);
    commands.show(t.payee||t.date,[
      {label:'Edytuj transakcję',hint:'Enter',run:()=>openEditTransactionDrawer(t)},
      ...(simple ? [
        {label:'Zmień kategorię',hint:'C',run:()=>pickCategory(t,anchor)},
        {label:'Duplikuj jako nową',hint:'D',run:()=>duplicate(t)}
      ]:[]),
      ...(t.payee?[{label:'Pokaż tego odbiorcę',hint:'Księga',run:()=>goLedger('', '', '', t.payee!)}]:[])
    ],anchor);
  }
  function goLedger(category='',dateFrom='',dateTo='',search='') {
    ledgerScroll=0;closed=new Set();
    Object.assign(filter,{category,dateFrom,dateTo,search,project:'',type:'all'});
    visibleRowLimit=250;
    setActiveTab('ledger');
    tick().then(()=>document.querySelector('.ledger-container')?.scrollTo(0,0));
  }
  function readQueries(key:string):string[] {
    try {const values=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(values)?values.filter(s=>typeof s==='string'):[];} catch{return [];}
  }
  let recent=$state(readQueries('vt-recent'));
  let saved=$state(readQueries('vt-saved'));
  function remember(pin=false){
    const q=filter.search.trim();
    if(!q)return;
    if(pin) saved=saved.includes(q)?saved.filter(v=>v!==q):[q,...saved];
    else recent=[q,...recent.filter(v=>v!==q)].slice(0,8);
    try {localStorage.setItem(pin?'vt-saved':'vt-recent', JSON.stringify(pin?saved:recent));} catch {}
  }
  function transferDrawer(){ openNewTransactionDrawer(); setTxFormMode('transfer'); }
  function palette(){
    commands.show('Polecenia i filtry',[
      {label:'Nowa transakcja',hint:'N',run:openNewTransactionDrawer},
      {label:'Nowy transfer',hint:'T',run:transferDrawer},
      {label:'Sprawdź saldo · dodaj assert',hint:'A',run:()=>openNewAssertDrawer(selectedAccountIds.length===1?selectedAccountIds[0]:undefined)},
      ...(undoBatch.length?[{label:'Cofnij zmianę kategorii',hint:'Ctrl Z',run:undoCategories}]:[]),
      ...['Księga','Analityka','Kategorie','Synchronizacja','Rachunki'].map((label,i)=>({label,hint:String(i+1),run:()=>setActiveTab((['ledger','analytics','categories','sync','accounts'] as Tab[])[i])})),
      ...[...new Set([...saved,...recent,'is:uncategorized','is:transfer amount:>10000'])].map(q=>({label:q,hint:saved.includes(q)?'★ Zapisane':'Filtr',run:()=>goLedger('','','',q)})),
      ...accountsList.map(a=>({label:a.name,hint:'Konto · '+a.currency,run:()=>{goLedger();focusSingleAccount(a.id)}})),
      ...categoriesList.map(c=>({label:c.category,hint:'Kategoria',run:()=>goLedger(c.category)}))
    ]);
  }
  let shortcutHelp: ReturnType<typeof ShortcutHelp>;
  let ledgerBody: HTMLTableSectionElement;

  async function handleShortcut(event: KeyboardEvent) {
    if (loading || event.defaultPrevented || presetDrawerOpen || mobileSidebarOpen) return;
    if (activeDrawer) {
      if (event.key === 'Escape' && !event.isComposing) activeDrawer = null;
      return;
    }
    if (event.key === 'Escape' && event.target instanceof HTMLInputElement &&
        event.target.type === 'search' && !event.target.value) event.target.blur();
    if (document.querySelector('dialog[open]') || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      if(event.key.toLowerCase()==='k'){event.preventDefault();palette();return;}
      if(event.key.toLowerCase()==='z' && undoBatch.length && activeTab==='ledger' &&
        !(event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable]'))){
        event.preventDefault();void undoCategories();return;
      }
    }
    const key = shortcutKey(event);
    if (!key) return;
    const tabs: Tab[] = ['ledger', 'analytics', 'categories', 'sync', 'accounts'];
    if(key==='t') transferDrawer();
    else if (key === '?') shortcutHelp.show();
    else if (/^[1-5]$/.test(key)) setActiveTab(tabs[Number(key) - 1]!);
    else if (key === 'n') {
      openNewTransactionDrawer();
      await tick();
      const amount = document.querySelector<HTMLInputElement>('#tx-amount');
      amount?.focus();
      amount?.select();
    } else if (key === '/' && (activeTab === 'categories' || activeTab === 'ledger' || activeTab === 'accounts')) {
      event.preventDefault();
      const search = document.querySelector<HTMLInputElement>(activeTab === 'ledger' ? '.search-input' : activeTab === 'accounts' ? '#account-search' : '#category-search');
      search?.focus();
      search?.select();
    } else if (activeTab === 'ledger' && key === 'a') {
      openNewAssertDrawer(selectedAccountIds.length === 1 ? selectedAccountIds[0] : undefined);
    } else if (activeTab === 'ledger' && ledgerBody && ledgerRows.length) {
      const row = document.activeElement;
      const index = row instanceof HTMLTableRowElement && row.parentElement === ledgerBody ? row.sectionRowIndex : -1;
      const current = visibleTimeline[index];
      if ((key==='d'||key==='c') && current?.kind==='transaction' && !current.tx.isTransfer && !current.tx.transferHash && !current.tx.splitId) {
        const t=appState.transactions[current.tx.id];
        if(key==='d') duplicate(t);
        else pickCategory(t,row?.querySelector('.quick')?.getBoundingClientRect());
      } else if (key === 'escape' && selectedExpenses.size) {
        selectVisible(false);
      } else if (key === ' ' && index >= 0) {
        event.preventDefault();
        const item = visibleTimeline[index];
        if (item?.kind === 'transaction') toggleExpense(item.tx.id);
      } else if (key === 'enter' && index >= 0) {
        ledgerBody.rows[index]?.click();
      } else if (key === 'j' || key === 'k') {
        event.preventDefault();
        const next = Math.max(0, Math.min(displayRows.length - 1, index + (key === 'j' ? 1 : -1)));
        if (next >= visibleRowLimit) {
          visibleRowLimit += 300;
          await tick();
        }
        const target = ledgerBody?.rows[next];
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
      }
    }
  }
</script>

<svelte:window onkeydown={handleShortcut} />
{#snippet reportRates()}
  {#if reportStatus.stale || reportCached.length}
    <div class="report-rates">
      {reportStatus.stale?'Nieaktualne kursy · najstarsze notowanie z '+reportStatus.oldest:'Kursy z pamięci · '+reportCached.join(', ')}
      <button onclick={fetchLiveExchangeRates} disabled={fetchingRates}>{fetchingRates?'Odświeżam…':'Odśwież ↻'}</button>
    </div>
  {/if}
{/snippet}
<Commands bind:this={commands} />
<ShortcutHelp bind:this={shortcutHelp} />

<dialog bind:this={worthDialog} class="worth-dialog" closedby="any" aria-label="Skład wartości netto">
  <header><strong>Wartość netto · {activePresetLabel}</strong><button onclick={()=>worthDialog.close()}>Zamknij</button></header>
  {#if netWorthShown}
    <p>Salda niezerowe · {rateDate?'najstarsze notowanie z '+rateDate:'bez przeliczeń lub brak kursów'}</p>
    {#each [...new Set(rateCurrencies)].filter(c=>c!=='USD') as c}
      <small>{c} · {quotes[c]?quotes[c].date+' · pobrano '+rateTime(quotes[c].fetched):'brak kursu'}{cachedCodes.includes(c)?' · z pamięci':''}</small>
    {/each}
    <table>
      <thead><tr><th>Rachunek</th><th>Saldo</th><th>Wartość w {baseCurrency}</th></tr></thead>
      <tbody>
        {#each worth.entries as row}
          <tr><td>{row.account.name}{row.account.hidden?' · archiwum':''}</td>
            <td>{formatMoney(row.account.balance,row.account.currency)}</td>
            <td>{row.value===null?'Brak kursu':formatMoney(row.value,baseCurrency)}
              {#if row.rate!==null && row.account.currency!==baseCurrency}<small>× {row.rate.toLocaleString('pl-PL',{maximumSignificantDigits:8})}</small>{/if}
            </td></tr>
        {/each}
      </tbody>
      <tfoot><tr><th colspan="2">Razem</th><th>{scopedNetWorth===null?'Brak wyceny':formatMoney(scopedNetWorth,baseCurrency)}</th></tr></tfoot>
    </table>
  {/if}
</dialog>
<MerchantHistory bind:this={merchantHistory} rows={transactionsList} accounts={appState.accounts} edit={openEditTransactionDrawer}/>
<div class="app-shell" class:collapsed class:compact>
  {#if errorNotices.length > 0}
    <div class="error-stack" role="alert" aria-live="assertive">
      {#each errorNotices as err (err.id)}
        <div class="error-notice">
          <div class="error-text">
            <span class="error-meta mono">
              {err.time}{err.count > 1 ? ` · ×${err.count}` : ''}
            </span>
            <span class="error-message">{err.message}</span>
          </div>
          <div class="error-actions">
            <button class="btn-xs" onclick={() => copyError(err.message)}>Kopiuj</button>
            <button class="btn-xs" title="Zamknij" onclick={() => dismissError(err.id)}>✕</button>
          </div>
        </div>
      {/each}
      {#if errorNotices.length > 1}
        <button class="btn-xs error-clear" onclick={() => (errorNotices = [])}>
          Zamknij wszystkie ({errorNotices.length})
        </button>
      {/if}
    </div>
  {/if}
  {#if mobileSidebarOpen}
    <div
      class="sidebar-scrim"
      role="presentation"
      onclick={() => (mobileSidebarOpen = false)}
    ></div>
  {/if}
  <!-- LEFT SIDEBAR: ACCOUNTS & NET WORTH -->
  <aside class="sidebar {mobileSidebarOpen ? 'open' : ''}">
    <div class="brand-bar">
      <div class="brand-title">
        <span class="brand-dot"></span>
        <span>VAULT<strong>TRACK</strong></span>

      </div>
      <button class="icon-btn" title="Dodaj konto" onclick={openNewAccountDrawer}>
        + Konto
      </button>
    </div>

    <!-- Net Worth Box -->
    <div class="net-worth-panel">
      <div class="nw-header">
        <span class="nw-label">
          WARTOŚĆ NETTO
          <button
            type="button"
            class="nw-eye"
            title={netWorthShown ? 'Ukryj wartość netto' : 'Pokaż wartość netto'}
            aria-label={netWorthShown ? 'Ukryj wartość netto' : 'Pokaż wartość netto'}
            aria-pressed={netWorthShown}
            onclick={() => (netWorthShown = !netWorthShown)}
          >
            {#if netWorthShown}
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
            {:else}
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>
            {/if}
          </button>
        </span>
        <select class="currency-select mono" bind:value={baseCurrency}>
          {#each ALL_CURRENCIES as cur}
            <option value={cur}>{cur}</option>
          {/each}
        </select>
      </div>
      <div
        class="nw-value mono {netWorthShown && scopedNetWorth!==null ? (scopedNetWorth >= 0 ? 'pos' : 'neg') : 'masked'}"
        role="button"
        tabindex="0"
        title={netWorthShown ? 'Kliknij, aby ukryć saldo' : 'Kliknij, aby pokazać saldo'}
        onclick={() => (netWorthShown = !netWorthShown)}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            netWorthShown = !netWorthShown;
          }
        }}
      >
        {netWorthShown ? scopedNetWorth===null ? '— '+baseCurrency : formatMoney(scopedNetWorth, baseCurrency) : `${MASK} ${baseCurrency}`}
      </div>
      {#if baseCurrency !== 'PLN' && scopedNetWorthPln!==null && scopedNetWorth!==null}
        <div class="nw-subvalue mono">≈ {netWorthShown ? formatMoney(scopedNetWorthPln, 'PLN') : `${MASK} PLN`}</div>
      {/if}
      {#if netWorthShown}
        {#if scopedNetWorth!==null && trend.values.every(Number.isFinite)}
          <WorthTrend values={trend.values} delta={trend.delta} currency={baseCurrency}/>
        {/if}
        <div class="rate-info">
          <button onclick={()=>worthDialog.showModal()}>Skład wyceny ↗</button>
          <button title="Odśwież kursy" disabled={fetchingRates} onclick={fetchLiveExchangeRates}>
            {fetchingRates?'Odświeżam…':rateDate?'Kursy · '+rateTime(statusRates.fetched)+' ↻':'Pobierz kursy ↻'}
          </button>
        </div>
        {#if !fetchingRates && worth.missing.length}
          <div class="rate-alert">Brak kursów dla {worth.missing.join(', ')}. Nie można obliczyć sumy.</div>
        {/if}
        {#if statusRates.stale}
          <div class="rate-alert">Nieaktualne kursy · najstarsze notowanie z {rateDate}</div>
        {:else if cachedCodes.length && !fetchingRates}
          <div class="rate-alert" style:color="var(--warning)">Ostatnie znane kursy · {cachedCodes.join(', ')}</div>
        {/if}
        {#if cacheFailed}
          <div class="rate-alert">Pamięć kursów niedostępna.</div>
        {/if}
      {/if}
      <div class="nw-meta">
        <span>{activePresetLabel}</span>
        <span>·</span>
        <span>Konta ({selectedAccountIds.length||accountsList.filter(a=>!a.hidden).length})</span>
        <span>·</span>
        <span>Operacje ({trend.count.toLocaleString('pl-PL')})</span>
      </div>
    </div>

    <!-- All Accounts & Synced Presets -->
    <div class="sb-presets">
      <div class="sb-presets-head">
        <span>PRESETY KONT</span>
        <button type="button" class="sb-preset-add" onclick={() => (presetDrawerOpen = true)}>
          ⚙ Zarządzaj
        </button>
      </div>
      <div class="sb-preset-chips">
        <button
          type="button"
          class="preset-chip {activePresetId === 'all' ? 'active' : ''}"
          onclick={() => applyBuiltinPreset('all')}
        >
          Wszystko
        </button>
        <button
          type="button"
          class="preset-chip {activePresetId === 'no-crypto' ? 'active' : ''}"
          onclick={() => applyBuiltinPreset('no-crypto')}
        >
          Bez krypto
        </button>
        {#each presetsList as preset (preset.id)}
          <button
            type="button"
            class="preset-chip {activePresetId === preset.id ? 'active' : ''}"
            onclick={() => applyUserPreset(preset)}
          >
            {preset.name}
          </button>
        {/each}
      </div>
    </div>

    <div class="account-list">
      <button
        class="account-row all-accounts {selectedAccountIds.length === 0 ? 'selected' : ''}"
        onclick={() => {
          applyBuiltinPreset('all');
          mobileSidebarOpen = false;
        }}
      >
        <div class="acc-main">
          <span class="acc-name">Wszystkie konta</span>
          <span class="acc-sub">{transactionsList.length} tx</span>
        </div>
        {#if reconciliation.failingAsserts.length > 0}
          <span class="assert-badge fail mono" title="Niezgodne asserty">
            ! {reconciliation.failingAsserts.length}
          </span>
        {:else}
          <span class="assert-badge ok mono">✓ OK</span>
        {/if}
      </button>

      <label class="group-control">Grupuj
        <select aria-label="Grupowanie rachunków" value={accountGroup} onchange={e=>{
          accountGroup=e.currentTarget.value;localStorage.setItem('vt-account-group',accountGroup);
        }}>
          <option value="type">Typ rachunku</option><option value="bank">Bank</option><option value="currency">Waluta</option>
        </select>
      </label>
      {#each sidebarGroups as [label,list]}
        {#if list.length > 0}
          <div class="acc-group-header">{label}<span class="mono">{list.length}</span></div>
          {#each list as acc (acc.id)}
            {@const isChecked = selectedAccountIds.length === 0 || selectedAccountIds.includes(acc.id)}
            {@const isSingleFocused = selectedAccountIds.length === 1 && selectedAccountIds[0] === acc.id}
            <div
              class="account-row {isSingleFocused ? 'selected' : ''}"
              role="button"
              tabindex="0"
              onclick={() => focusSingleAccount(acc.id)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  focusSingleAccount(acc.id);
                }
              }}
            >
              <input
                type="checkbox"
                class="sb-acc-check"
                checked={isChecked}
                title="Włącz/wyłącz konto w aktywnym zakresie"
                onclick={(e) => e.stopPropagation()}
                onchange={() => toggleAccountInScope(acc.id)}
              />
              <div class="acc-main">
                <div class="acc-title-line">
                  <span class="acc-name" style:--bank={bankColor(acc.id)}>{acc.name}</span>
                  {#if acc.failedAssertsCount > 0}
                    <span
                      class="acc-dot fail"
                      title="{acc.failedAssertsCount} niezgodnych assertów"
                    ></span>
                  {/if}
                </div>
                <div class="acc-sub">
                  {#if acc.iban || acc.accountNumber}
                    <span class="mono">•• {(acc.iban || acc.accountNumber || '').slice(-4)} · </span>
                  {/if}
                  <span>{acc.txCount} tx</span>
                  {#if acc.lastAssertDate}
                    <span>· assert {acc.lastAssertDate}</span>
                  {/if}
                </div>
              </div>
              <div class="acc-right">
                <span class="acc-bal mono {acc.balance < 0 ? 'neg' : 'pos'}">
                  {formatMoney(acc.balance, acc.currency)}
                </span>
                <button
                  class="acc-edit-btn"
                  title="Edytuj konto"
                  onclick={(e) => {
                    e.stopPropagation();
                    openEditAccountDrawer(acc);
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m3 21 5-1L21 7l-4-4L4 16Z M14 6l4 4"/></svg>
                </button>
              </div>
            </div>
          {/each}
        {/if}
      {/each}
    </div>

    <div class="sidebar-footer">
      {#if hiddenZeroAccountsCount > 0 || showZeroBalanceAccounts}
        <label class="toggle-hidden">
          <input type="checkbox" bind:checked={showZeroBalanceAccounts} />
          <span>Pokaż konta z saldem 0 ({hiddenZeroAccountsCount})</span>
        </label>
      {/if}
      <label class="toggle-hidden">
        <input type="checkbox" bind:checked={showHiddenAccounts} />
        <span>Pokaż zarchiwizowane ({hiddenArchivedAccountsCount})</span>
      </label>
    </div>
  </aside>

  <!-- MAIN WORKSPACE -->
  <div class="main-area">
    <!-- TOP BAR -->
    <header class="topbar">
      <div class="mobile-brand mobile-only">
        <span class="mobile-brand-mark">V</span>
        <strong>VaultTrack</strong>
        {#if isSyncing}
          <span class="sync-live-dot" title="Synchronizacja w tle…"></span>
        {/if}
      </div>

      <nav class="nav-tabs desktop-only">
        <button class="icon-btn side-toggle" aria-expanded={!collapsed} title={collapsed?'Pokaż rachunki':'Zwiń rachunki'} onclick={()=>{
          collapsed=!collapsed;localStorage.setItem('vt-collapsed',collapsed?'yes':'no');
        }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>
        </button>
        <button
          class="nav-tab {activeTab === 'ledger' ? 'active' : ''}"
          onclick={() => setActiveTab('ledger')}
        >
          Księga
        </button>
        <button
          class="nav-tab {activeTab === 'analytics' ? 'active' : ''}"
          onclick={() => setActiveTab('analytics')}
        >
          Analityka
        </button>
        <button
          class="nav-tab {activeTab === 'categories' ? 'active' : ''}"
          onclick={() => setActiveTab('categories')}
        >
          Kategorie
        </button>
        <button
          class="nav-tab {activeTab === 'sync' ? 'active' : ''}"
          onclick={() => setActiveTab('sync')}
        >
          Sync & Banki
          {#if derivedGroupId}
            <span class="sync-pill">{isSyncing ? 'SYNC' : 'ONLINE'}</span>
          {/if}
        </button>
        <button class="nav-tab {activeTab === 'accounts' ? 'active' : ''}" onclick={() => setActiveTab('accounts')}>Rachunki</button>
      </nav>

      <div class="topbar-actions">
        <button class="btn btn-secondary mobile-only" onclick={() => setActiveTab('accounts')} title="Rachunki" aria-label="Rachunki"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 9h20L12 3 2 9Zm3 2v8m5-8v8m4-8v8m5-8v8M2 21h20"/></svg></button>
        <button class="icon-btn desktop-only" title="Polecenia (Ctrl + K)" onclick={palette}>⌘K</button>
        <button class="icon-btn desktop-only" aria-label="Skróty klawiaturowe" title="Skróty klawiaturowe (?)" onclick={() => shortcutHelp.show()}>?</button>
        {#if statusNotice}
          <span class="status-toast">{statusNotice}</span>
        {/if}
        {#if expiringBankLinks.length > 0}
          <button
            class="btn btn-ghost btn-xs text-danger desktop-only"
            onclick={() => {
              syncSubTab = 'banks';
              setActiveTab('sync');
            }}
          >
            Odnów zgodę: {expiringBankLinks.map((l) => l.aspspName).join(', ')}
          </button>
        {/if}

        <button
          class="btn btn-secondary mobile-only"
          onclick={() => setActiveTab('categories')}
          title="Kategorie"
          aria-label="Kategorie"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3h9l9 9-9 9-9-9Z"/><circle cx="8" cy="8" r="1"/></svg>
        </button>

        <button
          class="btn btn-secondary"
          onclick={toggleTheme}
          title="Przełącz motyw · Light / Dark / Hacker" aria-label={'Motyw '+theme+' · przełącz'}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
            {#if theme==='light'}<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>
            {:else if theme==='dark'}<path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/>
            {:else}<path d="m3 6 6 6-6 6m8 0h10"/>{/if}
          </svg><span class="desktop-only">{theme==='light'?'Light':theme==='dark'?'Dark':'Hacker'}</span>
        </button>

        <button class="btn btn-primary desktop-only" onclick={openNewTransactionDrawer}>
          + Transakcja
        </button>
      </div>
    </header>

    {#if activeTab==='ledger' && !loading}
      <section class="mobile-balances" aria-label="Wartość netto aktywnych rachunków">
        {#each [allWorth,fiatWorth] as v,i}
          <div>
            <span>{i===0?'Netto · wszystkie konta':'Netto · bez krypto'}</span>
            <strong class="mono" class:neg={!mobileMasked && v.total!==null && v.total<0}>
              {mobileMasked?MASK:v.total===null?'— '+baseCurrency:formatMoney(v.total,baseCurrency)}
            </strong>
          </div>
        {/each}
        <button aria-label={mobileMasked?'Pokaż salda':'Ukryj salda'} aria-pressed={mobileMasked} onclick={()=>{
          mobileMasked=!mobileMasked;localStorage.setItem('vt-mobile-mask',mobileMasked?'yes':'no');
        }}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
            <path d="M2 12Q12 -2 22 12Q12 26 2 12Z"/><circle cx="12" cy="12" r="3"/>
            {#if mobileMasked}<path d="M3 3l18 18"/>{/if}
          </svg>
        </button>
        {#if !mobileMasked && (mobileRates.missing.length||mobileRates.stale||ratesFailed&&mobileRates.oldest)}
          <button class="mobile-rate" disabled={fetchingRates} onclick={fetchLiveExchangeRates}>
            {fetchingRates?'Pobieram kursy…':mobileRates.missing.length?'Brak kursów · '+mobileRates.missing.join(', ')+' ↻':'Kursy z '+mobileRates.oldest+' ↻'}
          </button>
        {/if}
      </section>
    {/if}
    <!-- MOBILE GLOBAL PRESET STRIP -->
    <div class="mobile-preset-strip mobile-only">
      <button
        type="button"
        class="preset-chip {activePresetId === 'all' ? 'active' : ''}"
        onclick={() => applyBuiltinPreset('all')}
      >
        Wszystko
      </button>
      <button
        type="button"
        class="preset-chip {activePresetId === 'no-crypto' ? 'active' : ''}"
        onclick={() => applyBuiltinPreset('no-crypto')}
      >
        Bez krypto
      </button>
      {#each presetsList as preset (preset.id)}
        <button
          type="button"
          class="preset-chip {activePresetId === preset.id ? 'active' : ''}"
          onclick={() => applyUserPreset(preset)}
        >
          <span title={preset.name}>{preset.name}</span>
        </button>
      {/each}
      <button
        type="button"
        class="preset-chip {activePresetId === 'custom' ? 'active' : ''}"
        onclick={() => (presetDrawerOpen = true)}
      >
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>
        </svg>
        <span title={activePresetId === 'custom' ? activePresetLabel : 'Konta'}>{activePresetId === 'custom' ? activePresetLabel : 'Konta'}</span>
      </button>
    </div>

    {#if loading}
      <div class="empty-state">
        <p class="mono">Ładowanie bazy IndexedDB...</p>
        {#if databaseBusy}
          <p>Bazę blokuje inna otwarta karta VaultTrack. Zamknij pozostałe karty, a ta otworzy się sama.</p>
        {/if}
      </div>
    {:else if activeTab === 'ledger'}
      <!-- RECONCILIATION DISCREPANCY BANNER -->
      {@const relevantFailures = scopedFailingAsserts}
      {#if relevantFailures.length > 0}
        <section class="reconcile-banner">
          <div class="reconcile-header">
            <div>
              <strong>Niezgodność Sald (Balance Assertions): {relevantFailures.length}</strong>
              <span class="reconcile-sub">
                Wyliczone saldo z transakcji różni się od zadeklarowanego stanu konta z wyciągu.
              </span>
            </div>
            {#if relevantFailures.length > 4}
              <button
                class="btn-link"
                onclick={() => (showAllReconciliationAlerts = !showAllReconciliationAlerts)}
              >
                {showAllReconciliationAlerts
                  ? 'Zwiń listę'
                  : `Pokaż wszystkie (${relevantFailures.length})`}
              </button>
            {/if}
          </div>
          <div class="reconcile-list">
            {#each showAllReconciliationAlerts ? relevantFailures : relevantFailures.slice(0, 4) as fail (fail.id)}
              <div class="reconcile-item">
                <div class="reconcile-info">
                  <span class="reconcile-acc">{fail.accountName}</span>
                  <span class="mono reconcile-date">{fail.date}</span>
                  <span class="mono">
                    Oczekiwano: <strong>{formatMoney(fail.expected, fail.currency)}</strong>
                  </span>
                  <span class="mono">
                    Wyliczono: <strong>{formatMoney(fail.actual, fail.currency)}</strong>
                  </span>
                  <span class="mono diff-pill">
                    Δ {formatMoney(fail.diff, fail.currency, true)}
                  </span>
                </div>
                <div class="reconcile-actions">
                  <button
                    class="btn-xs"
                    onclick={() => {
                      filter.accountId = fail.accountId;
                    }}
                  >
                    Filtruj konto
                  </button>
                  <button class="btn-xs fix" onclick={() => autoFixFailingAssert(fail)}>
                    Wyrównaj saldo (Auto-Fix)
                  </button>
                </div>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <!-- FILTER & SUMMARY BAR -->
      {#snippet clearLedgerFilters()}
        {#if groupFilter || filter.search || filter.category || filter.project || filter.type !== 'all' || filter.dateFrom || filter.dateTo || filter.accountId}
          <button
            class="btn btn-ghost"
            onclick={() => {
              clearGroup();
              filter.accountId = '';
              filter.search = '';
              filter.category = '';
              filter.project = '';
              filter.type = 'all';
              filter.dateFrom = '';
              filter.dateTo = '';
            }}
          >
            Wyczyść filtry
          </button>
        {/if}
      {/snippet}
      <section class="filter-bar">
        {#if groupFilter}
          <div class="group-scope">
            <button onclick={()=>{clearGroup();filter.type='all';setActiveTab('analytics')}}>← Analityka</button>
            <span>Grupa · {groupFilter.name} · pozycji {timelineItems.length} z {groupFilter.ids.length}</span>
            <button onclick={clearGroup}>Usuń grupę ×</button>
          </div>
        {/if}
        <div class="filter-inputs">
          <input
            type="search"
            class="input search-input"
            placeholder="Szukaj… np. category:Food amount:>100" list="queries"
            onkeydown={e=>{if(e.key==='Enter') remember()}}
            aria-label="Szukaj w księdze" class:filtered={!!filter.search} bind:value={filter.search}
          />
          <datalist id="queries">
            {#each [...new Set([...saved,...recent,'is:uncategorized','is:transfer','amount:>100','currency:EUR',...categoriesList.map(c=>'category:"'+c.category+'"'),...accountsList.map(a=>'account:"'+a.name+'"')])] as q}<option value={q}></option>{/each}
          </datalist>
          <button class="icon-btn" disabled={!filter.search.trim()} title="Zapisz lub usuń zapytanie" onclick={()=>remember(true)}>{saved.includes(filter.search.trim())?'★':'☆'}</button>
          {#if undoBatch.length}<button class="input" onclick={undoCategories} disabled={savingExpenses}>↶ Cofnij ({undoBatch.length})</button>{/if}
          {#if filter.search.trim() && filter.accountId && !filter.accountIds?.length}
            <span class="search-scope-note">Szukam we wszystkich kontach</span>
          {/if}

          <button
            class="btn btn-secondary"
            onclick={() => openNewAssertDrawer(selectedAccountIds.length === 1 ? selectedAccountIds[0] : undefined)}
          >
            + Assert
          </button>

          <button
            class="btn btn-secondary mobile-only"
            class:filtered={filter.type !== "all" || !!filter.category || !!filter.project || !!filter.dateFrom || !!filter.dateTo}
            onclick={() => (mobileFiltersOpen = !mobileFiltersOpen)}
          >
            {mobileFiltersOpen ? 'Ukryj filtry' : 'Filtry'}
          </button>

          <div class="extra-filters {mobileFiltersOpen ? 'open' : ''}">
          <select class="input" aria-label="Typ operacji" class:filtered={filter.type !== 'all'} bind:value={filter.type}>
            <option value="all">Wszystkie typy</option>
            <option value="expense">Tylko wydatki (−)</option>
            <option value="income">Tylko przychody (+)</option>
            <option value="transfer">Tylko transfery [Konto]</option>
            <option value="uncategorized">Bez kategorii</option>
          </select>

          <select class="input" aria-label="Kategoria" class:filtered={!!filter.category} bind:value={filter.category}>
            <option value="">Wszystkie kategorie</option>
            {#if filter.category && !categoriesList.some(c=>c.category===filter.category)}
              <option value={filter.category}>{filter.category}</option>
            {/if}
            {#each categoriesList as cat (cat.id)}
              <option value={cat.category}>{cat.category}</option>
            {/each}
          </select>

          <select class="input" aria-label="Projekt" class:filtered={!!filter.project} bind:value={filter.project}>
            <option value="">Wszystkie projekty</option>
            {#each projectsList as proj (proj.id)}
              <option value={proj.project}>{proj.project}</option>
            {/each}
          </select>

          <input type="date" class="input date-input" aria-label="Od daty" class:filtered={!!filter.dateFrom} bind:value={filter.dateFrom} title="Od daty" />
          <input type="date" class="input date-input" aria-label="Do daty" class:filtered={!!filter.dateTo} bind:value={filter.dateTo} title="Do daty" />

          <div class="mobile-only">{@render clearLedgerFilters()}</div>
          </div>
        </div>

        {#if !Number.isFinite(filteredSummary.net)}
          <div class="rate-alert">Brak kursów do pełnego podsumowania. <button disabled={fetchingRates} onclick={fetchLiveExchangeRates}>{fetchingRates?'Pobieram…':'Ponów pobieranie'}</button></div>
        {:else if filteredSummary.currency===baseCurrency && !filter.accountId}
          {@render reportRates()}
        {/if}
        <div class="summary-strip">
          <button class="period-select density" title="Zmień gęstość księgi" aria-pressed={compact}
            onclick={()=>{compact=!compact;localStorage.setItem('vt-density',compact?'compact':'comfortable')}}>
            <svg width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.5"><path d={compact?'M1 2h14M1 6h14M1 10h14M1 14h14':'M1 3h14M1 8h14M1 13h14'}/></svg>
            {compact?'Compact':'Comfortable'}
          </button>
          <select class="period-select" aria-label="Grupowanie księgi" bind:value={grouping} onchange={()=>{closed=new Set();document.querySelector('.ledger-container')?.scrollTo(0,0)}}>
            <option value="">Lista</option><option value="day">Dni</option><option value="month">Miesiące</option>
          </select>
          <span>Operacje <strong>{filteredSummary.txCount}</strong></span>
          <span>Przychody <strong class:pos={filteredSummary.income > 0}>+{formatMoney(filteredSummary.income, filteredSummary.currency)}</strong></span>
          <span>Wydatki <strong class:neg={filteredSummary.expense !== 0}>{formatMoney(filteredSummary.expense, filteredSummary.currency)}</strong></span>
          <div class="desktop-only">{@render clearLedgerFilters()}</div>
          <span class="net-result">
            Bilans
            <strong class:pos={filteredSummary.net > 0} class:neg={filteredSummary.net < 0}>
              {formatMoney(filteredSummary.net, filteredSummary.currency, true)}
            </strong>
          </span>
        </div>
      </section>

      {#if checkedExpenses.length}
        <SelectionBar total={selectedSum} count={checkedExpenses.length} categories={categoriesList} busy={savingExpenses}
          onApply={recategorizeSelection} onClear={() => selectVisible(false)} />
      {/if}

      <!-- LEDGER TABLE -->
      <div class="ledger-container" use:restoreLedger onscroll={e=>ledgerScroll=e.currentTarget.scrollTop}>
        <table class="ledger-table">
          <thead use:ledgerColumns>
            <tr>
              <th class="col-date">
                <input type="checkbox" class="expense-check" aria-label="Zaznacz widoczne wydatki"
                  title={`Widoczne wydatki bez transferów i podziałów (${visibleExpenses.length})`}
                  checked={visibleExpenses.length > 0 && checkedExpenses.length === visibleExpenses.length}
                  indeterminate={checkedExpenses.length > 0 && checkedExpenses.length < visibleExpenses.length}
                  disabled={savingExpenses || !visibleExpenses.length}
                  onchange={e => selectVisible(e.currentTarget.checked)} />
                Data
              </th>
              <th class="col-account">Konto</th>
              <th class="col-payee">Odbiorca / Opis</th>
              <th class="col-category">Kategoria / Projekt</th>
              <th class="col-amount">Kwota</th>
              <th class="col-balance">Saldo po operacji</th>
            </tr>
          </thead>
          <tbody bind:this={ledgerBody}>
            {#each visibleTimeline as item, i (item.kind==='period'?'period-'+item.date:item.kind === 'transaction' ? item.tx.id : item.kind === 'split' ? `split-${item.tx.accountId}-${item.splitId}` : `assert-${item.assertion.id}`)}
              {@const newDay = i > 0 && visibleTimeline[i - 1]?.date !== item.date}
              {#if item.kind==='period'}
                <tr class="period" tabindex="-1" onclick={()=>togglePeriod(item.date)}>
                  <td colspan="6"><button aria-expanded={!closed.has(item.date)} class="period-button mono" onclick={e=>{e.stopPropagation();togglePeriod(item.date)}}>
                    <strong>{closed.has(item.date)?'▸':'▾'} {item.date} ({item.count})</strong>
                    <span class="pos">+{formatMoney(item.income,filteredSummary.currency)}</span>
                    <span class="neg">{formatMoney(item.expense,filteredSummary.currency)}</span>
                    <strong>{formatMoney(item.income+item.expense,filteredSummary.currency,true)}</strong>
                  </button></td>
                </tr>
              {:else if item.kind === 'split'}
                <tr tabindex="-1" class="tx-row split-row" class:new-day={newDay} onclick={() => openEditTransactionDrawer(item.tx)}>
                  <td class="mono col-date"><span class="check-space"></span>{item.date.split('T')[0]}</td>
                  <td class="col-account">
                    <span class="account-pill" style:--bank={bankColor(item.tx.accountId)}>{item.tx.account}</span>
                  </td>
                  <td class="col-payee">
                    <div class="payee-main">{item.payee || '—'}</div>
                    <div class="payee-memo">
                      {item.members
                        .map((m) => m.payee)
                        .filter(Boolean)
                        .slice(0, 4)
                        .join(', ')}{item.members.length > 4 ? '…' : ''}
                    </div>
                  </td>
                  <td class="col-category">
                    <span class="cat-badge split">
                      ✂ Podział · {item.members.length === item.totalCount
                        ? `${item.totalCount} poz.`
                        : `${item.members.length} z ${item.totalCount} poz.`}
                    </span>
                    {#each item.categories.slice(0, 3) as cat}
                      <span class="proj-badge">{cat}</span>
                    {/each}
                    {#if item.categories.length > 3}
                      <span class="proj-badge">+{item.categories.length - 3}</span>
                    {/if}
                  </td>
                  <td class="mono col-amount {item.amount < 0 ? 'neg' : 'pos'}">
                    {formatMoney(item.amount, item.tx.currency, true)}
                  </td>
                  <td class="mono col-balance">
                    {formatMoney(item.tx.runningBalance, item.tx.currency)}
                  </td>
                </tr>
              {:else if item.kind === 'assert'}
                {@const a = item.assertion}
                <tr
                  tabindex="-1"
                  class:new-day={newDay} class="assert-row {a.passed ? 'passed' : 'failed'}"
                  onclick={() => openEditAssertDrawer(a)}
                >
                  <td class="mono col-date"><span class="check-space"></span>{a.date}</td>
                  <td class="col-account">
                    <span class="account-pill" style:--bank={bankColor(a.accountId)}>{a.accountName}</span>
                  </td>
                  <td class="col-payee assert-desc">
                    {#if a.passed}
                      <span class="assert-status ok mono">✓ Assert zgodny</span>
                    {:else}
                      <span class="assert-status fail mono">
                        ✗ Rozbieżność (Δ {formatMoney(a.diff, a.currency, true)})
                      </span>
                    {/if}
                  </td>
                  <td class="col-category"></td>
                  <td class="mono col-amount assert-val">
                    Cel: {formatMoney(a.value, a.currency)}
                  </td>
                  <td class="mono col-balance">
                    Stan: {formatMoney(a.actualBalance, a.currency)}
                  </td>
                </tr>
              {:else}
                {@const t = item.tx}
                {@const canSelect = selectableExpense(t)}
                <tr tabindex="-1" class="tx-row" class:new-day={newDay} class:chosen={selectedExpenses.has(t.id)}
                  oncontextmenu={e=>{e.preventDefault();rowMenu(appState.transactions[t.id],new DOMRect(e.clientX,e.clientY))}}
                  onclick={(e) => {
                    if(e.target instanceof Element && e.target.closest('.tx-detail'))return;
                    if (canSelect && (e.shiftKey || e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      toggleExpense(t.id, e.shiftKey);
                    } else openEditTransactionDrawer(t);
                  }}>
                  <td class="mono col-date">
                    {#if canSelect}
                      <input type="checkbox" class="expense-check" checked={selectedExpenses.has(t.id)}
                        disabled={savingExpenses} aria-label={`Zaznacz wydatek ${t.payee || t.date}`}
                        onclick={e => {
                          e.stopPropagation();
                          toggleExpense(t.id, e.shiftKey);
                          e.currentTarget.closest('tr')?.focus({ preventScroll: true });
                        }} />
                    {:else}<span class="check-space"></span>{/if}
                    {t.date.split('T')[0]}
                    {#if t.executedAt && t.executedAtPrecision && t.executedAtPrecision !== 'day'}
                      <span class="muted tx-time">{t.executedAt.slice(11, 16)}</span>
                    {/if}
                    {#if t.bookingDate === null}
                      <span class="tx-pending" title="Bank jeszcze nie zaksięgował; liczy się do stanu konta">niezaksięgowana</span>
                    {:else if t.bookingDate && t.bookingDate !== t.date.split('T')[0]}
                      <span class="muted tx-time" title="Data zaksięgowania">ks. {t.bookingDate.slice(5)}</span>
                    {/if}
                  </td>
                  <td class="col-account">
                    <span class="account-pill" style:--bank={bankColor(t.accountId)}>{t.account}</span>
                  </td>
                  <td class="col-payee">
                    <div class="payee-main">
                      <details class="tx-detail">
                        <summary title="Rozwiń szczegóły" onclick={e=>e.stopPropagation()}>{t.payee || '—'}</summary>
                        <div class="detail-body">
                          <strong>{t.account}</strong> · {t.date.slice(0,10)}
                          <div>{t.category || 'Bez kategorii'}</div>
                          {#if t.memo}<div>{t.memo}</div>{/if}
                          {#if t.externalId}<div class="mono">ID · {t.externalId}</div>{/if}
                          {#each t.categoryCorrections||[] as correction}
                            <div>{new Date(correction.at).toLocaleDateString('pl-PL')} · {correction.from||'—'} → {correction.to}</div>
                          {/each}
                          <button class="detail-edit" onclick={e=>{e.stopPropagation();openEditTransactionDrawer(t)}}>Edytuj operację</button>
                        </div>
                      </details>
                      {#if merchantKey(t.payee,t.memo)}
                        <button class="history-btn" title="Historia kontrahenta" aria-label={'Historia · '+(t.payee||t.memo)} onclick={e=>{e.stopPropagation();merchantHistory.show(t)}}>
                          <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round"><path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2"/></svg>
                        </button>
                      {/if}
                    </div>
                    {#if t.memo}
                      <div class="payee-memo">{t.memo}</div>
                    {/if}
                    <div class="tx-sources" title={sourcesOf(t).map((src) => [SOURCE_LABEL[src.kind], src.source, src.id, src.at?.slice(0, 16)].filter(Boolean).join(' · ')).join('\n')}>
                      {sourcesOf(t).map((src) => SOURCE_LABEL[src.kind]).join(' + ')}
                    </div>
                  </td>
                  <td class="col-category">
                    {#if t.isTransfer}
                      <span class="cat-badge transfer">
                        ⇄ Transfer: {t.transferTarget}
                      </span>
                    {:else if !t.transferHash && !t.splitId}
                      <button class="cat-badge quick" style:--category={t.categoryColor} class:uncategorized={!t.categoryName} disabled={savingExpenses}
                        title="Zmień kategorię (C)" onclick={e=>{
                          e.stopPropagation();
                          pickCategory(appState.transactions[t.id],e.currentTarget.getBoundingClientRect());
                        }}>
                        <span class="cat-color-dot" style:background={t.categoryColor}></span>
                        {t.categoryName || 'Bez kategorii'} ⌄
                      </button>
                    {:else}<span class="cat-badge">{t.categoryName || 'Bez kategorii'}</span>{/if}
                    {#if t.projectName}
                      <span class="proj-badge">/{t.projectName}</span>
                    {/if}

                  </td>
                  <td class="mono col-amount {t.amount < 0 ? 'neg' : 'pos'}">
                    {formatMoney(t.amount, t.currency, true)}
                  </td>
                  <td class="mono col-balance">
                    {formatMoney(t.runningBalance, t.currency)}
                  </td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>

        {#if displayRows.length > visibleRowLimit}
          <div class="load-more-bar">
            <button
              class="btn btn-secondary"
              onclick={() => (visibleRowLimit += 300)}
            >
              Pokaż kolejne 300 (wyświetlono {visibleRowLimit} z {displayRows.length})
            </button>
            <button
              class="btn btn-ghost"
              onclick={() => (visibleRowLimit = displayRows.length)}
            >
              Pokaż wszystkie ({displayRows.length})
            </button>
          </div>
        {/if}
      </div>
    {:else if activeTab === 'analytics'}
      <div class="view-scroll">
        {@render reportRates()}
        {#if reportMissing.length}
          <div class="rate-alert">Brak kursów dla {reportMissing.join(', ')}. <button onclick={fetchLiveExchangeRates}>Ponów pobieranie</button></div>
        {:else}
        <AnalyticsView
          accounts={accountsList}
          accountsWithMeta={reconciliation.accountsWithMeta}
          allTransactions={transactionsList}
          scopedTransactions={scopedEnrichedTransactions}
          {selectedAccountIds}
          presetLabel={activePresetLabel}
          {baseCurrency}
          dateFrom={filter.dateFrom}
          dateTo={filter.dateTo}
          grouping={analyticsGrouping}
          {usdRates}
          history={currencyHistory}
          {convertCurrency}
          onSetDateRange={(from, to) => {
            filter.dateFrom = from;
            filter.dateTo = to;
            analyticsGrouping = 'auto';
          }}
          onSetGrouping={(g) => (analyticsGrouping = g)}
          onCluster={showGroup}
          onDrillCategory={(cat) => {
            if (cat) {
              filter.category = cat;
              filter.type = 'all';
            } else {
              filter.category = '';
              filter.type = 'uncategorized';
            }
            setActiveTab('ledger');
          }}
          onDrillPayee={(payee) => {
            filter.search = payee;
            setActiveTab('ledger');
          }}
        />
        {/if}
      </div>
    {:else if activeTab === 'accounts'}
      <div class="view-scroll">
        <AccountsView links={bankLinksByAccount} accounts={reconciliation.accountsWithMeta} edit={openEditAccountDrawer} create={openNewAccountDrawer} />
      </div>
    {:else if activeTab === 'categories'}
      <div class="view-scroll">
        {@render reportRates()}
        {#if reportMissing.length}
          <div class="rate-alert">Do wyceny kategorii brakuje kursów dla {reportMissing.join(', ')}. <button onclick={fetchLiveExchangeRates}>Ponów pobieranie</button></div>
        {:else}
        <CategoryTree rows={scopedEnrichedTransactions} categories={categoriesList} currency={baseCurrency}
          convert={convertCurrency} money={formatMoney} drill={(c,from,to)=>{goLedger(c,from,to);filter.type='expense'}} />
        {/if}
        <CategoryEditor data={appState} categories={categoriesList} save={commitCategoryEdit} busy={savingExpenses}/>
        <CategoriesView
          {trainingCount} {learnedSuggestions} acceptHint={changeOne}
          transactions={transactionsList}
          revise={recategorizeSelection}
          busy={savingExpenses}
          accounts={appState.accounts}
          suggest={suggestCategory}
          open={openEditTransactionDrawer}
          categories={categoriesList}
          usage={categoryUsage}
          suggestions={autoSuggestions}
          bind:includeUncategorized={autoIncludeUncategorized}
          draftFor={categoryDraft}
          edit={editCategoryDraft}
          save={saveCategoryDetails}
          apply={applyAutoCategories}
        />
      </div>
    {:else if activeTab === 'sync'}
      <div class="view-scroll">
        <SyncView
          wiseTransactions={transactionsList} wiseAsserts={assertsList}
          wiseDraft={(id,date,amount)=>{
            openNewTransactionDrawer();
            txFormAccountId=id;
            txFormMode=amount>0?'income':'expense';
            txFormDate=date;
            txFormAmount=Math.abs(amount);
            txFormPayee='Wise';
            txFormMemo='Wise Interest – '+date.slice(0,7);
            txFormCategory=amount>0?'Income:Other':'';
          }}
          activeSubTab={syncSubTab}
          {derivedGroupId}
          {deviceId}
          {backendUrl}
          {eventCount}
          {lastSyncText}
          {isSyncing}
          {mnemonicInput}
          {savedMnemonic}
          {qrDataUrl}
          {bankLinks}
          {bankLinksByAccount}
          accountsById={accountsMetaById}
          {bankBusy}
          {connectorStatus}
          {connectorStatusError}
          {agentKeys}
          {agentKeyName}
          {agentKeyScope}
          {agentKeyDays}
          {agentKeyBusy}
          {newAgentCommand}
          {syncLogs}
          onChangeSubTab={(t) => (syncSubTab = t)}
          onMnemonicInput={(v) => (mnemonicInput = v)}
          onGenerateMnemonic={generateNewMnemonic}
          onSavePairing={savePairingMnemonic}
          onDisconnect={disconnectSync}
          onCopyText={copyText}
          onManualSync={handleManualSync}
          onReloadFromServer={reloadFromServer}
          onRefreshConnectors={refreshConnectorStatus}
          onSyncBankLinks={(id) => syncBankLinks(id)}
          onRenewBankLink={renewBankLink}
          onUnmapBankLink={unmapBankLink}
          onCreateAgentKey={createAgentKey}
          onRevokeAgentKey={revokeAgentKey}
          onCopyAgentCommand={copyAgentCommand}
          onAgentKeyNameChange={(v) => (agentKeyName = v)}
          onAgentKeyScopeChange={(v) => (agentKeyScope = v)}
          onAgentKeyDaysChange={(v) => (agentKeyDays = v)}
          onExportBackup={exportBackupJson}
          onImportBackupFile={handleBackupFileUpload}
          onClearIndexedDB={async () => {
            if (confirm('Wyczyścić lokalną bazę IndexedDB w przeglądarce?')) {
              appState = await clearAllLocalData();
              eventCount = 0;
              notify('Wyczyszczono lokalną bazę IndexedDB');
            }
          }}
        />
      </div>
    {/if}
  </div>

  <!-- MOBILE BOTTOM NAV -->
  <nav class="mobile-bottom-nav mobile-only" aria-label="Nawigacja główna">
    <button
      type="button"
      class="mnav-item {activeTab === 'ledger' && !mobileSidebarOpen ? 'active' : ''}"
      onclick={() => {
        mobileSidebarOpen = false;
        setActiveTab('ledger');
      }}
    >
      <span class="mnav-ico">☰</span>
      <span>Księga</span>
    </button>
    <button
      type="button"
      class="mnav-item {mobileSidebarOpen ? 'active' : ''}"
      onclick={() => (mobileSidebarOpen = !mobileSidebarOpen)}
    >
      <span class="mnav-ico">▤</span>
      <span>Konta</span>
    </button>
    <button
      type="button"
      class="mnav-add"
      title="Nowa transakcja / Transfer / Paragon"
      aria-label="Dodaj transakcję"
      onclick={() => {
        mobileSidebarOpen = false;
        openNewTransactionDrawer();
      }}
    >
      +
    </button>
    <button
      type="button"
      class="mnav-item {activeTab === 'analytics' && !mobileSidebarOpen ? 'active' : ''}"
      onclick={() => {
        mobileSidebarOpen = false;
        setActiveTab('analytics');
      }}
    >
      <span class="mnav-ico">◔</span>
      <span>Analityka</span>
    </button>
    <button
      type="button"
      class="mnav-item {activeTab === 'sync' && !mobileSidebarOpen ? 'active' : ''}"
      onclick={() => {
        mobileSidebarOpen = false;
        setActiveTab('sync');
      }}
    >
      <span class="mnav-ico">⇄</span>
      <span>Sync</span>
    </button>
  </nav>

  {#if presetDrawerOpen}
    <PresetDrawer
      accounts={reconciliation.accountsWithMeta}
      presets={presetsList}
      {activePresetId}
      {selectedAccountIds}
      onSelectBuiltin={applyBuiltinPreset}
      onSelectPreset={applyUserPreset}
      onToggleAccount={toggleAccountInScope}
      onSavePreset={saveAccountPreset}
      onDeletePreset={deleteAccountPreset}
      onClose={() => (presetDrawerOpen = false)}
    />
  {/if}

  <!-- SLIDE-OVER DRAWER FOR EDITING TRANSACTIONS, ACCOUNTS, ASSERTS -->
  {#if activeDrawer}
    <div
      class="drawer-backdrop"
      role="presentation"
      onclick={() => (activeDrawer = null)}
    >
      <div
        class="drawer-panel"
        role="dialog"
        tabindex="-1"
        onclick={(e) => e.stopPropagation()}
        onkeydown={(e) => {
          if (e.key === 'Escape') activeDrawer = null;
        }}
      >
        {#if activeDrawer === 'tx'}
          <div class="drawer-header">
            <h3>{editingTxId ? 'Edytuj transakcję' : 'Nowa transakcja'}</h3>
            <button class="close-btn" onclick={() => (activeDrawer = null)}>✕</button>
          </div>

          <form class="drawer-form" onsubmit={saveTransactionForm}>
            <button
              type="button"
              class="btn btn-secondary scan-btn"
              disabled={isScanningReceipt}
              onclick={() => receiptInput?.click()}
              title={derivedGroupId ? 'Zrób zdjęcie lub wybierz zdjęcie paragonu' : 'Wymaga połączenia Sync'}
            >
              {isScanningReceipt ? 'Analizuję paragon…' : '📷 Skanuj paragon'}
            </button>
            <input
              bind:this={receiptInput}
              type="file"
              accept="image/*"
              hidden
              onchange={handleReceiptFile}
            />

            <div class="mode-switch">
              <button
                type="button"
                class="mode-btn expense {txFormMode === 'expense' ? 'active' : ''}"
                onclick={() => setTxFormMode('expense')}
              >
                Wydatek (−)
              </button>
              <button
                type="button"
                class="mode-btn income {txFormMode === 'income' ? 'active' : ''}"
                onclick={() => setTxFormMode('income')}
              >
                Przychód (+)
              </button>
              <button
                type="button"
                class="mode-btn transfer {txFormMode === 'transfer' ? 'active' : ''}"
                onclick={() => setTxFormMode('transfer')}
              >
                Transfer [⇄]
              </button>
              <button
                type="button"
                class="mode-btn split {txFormMode === 'split' ? 'active' : ''}"
                onclick={() => setTxFormMode('split')}
              >
                Podział ✂
              </button>
            </div>

            <div class="field">
              <label for="tx-acc">
                {txFormMode === 'transfer' ? 'Z konta (źródłowe)' : 'Konto'}
              </label>
              <select id="tx-acc" class="input" bind:value={txFormAccountId} required>
                {#each allSelectableAccounts as a (a.id)}
                  <option value={a.id}>{a.name} ({a.currency}){a.hidden ? ' [archiwum]' : ''}</option>
                {/each}
              </select>
            </div>

            {#if txFormMode === 'transfer'}
              <div class="field">
                <label for="tx-target-acc">Na konto (docelowe)</label>
                <select id="tx-target-acc" class="input" bind:value={txFormTargetAccountId} required>
                  {#each allSelectableAccounts as a (a.id)}
                    <option value={a.id}>{a.name} ({a.currency}){a.hidden ? ' [archiwum]' : ''}</option>
                  {/each}
                </select>
              </div>
            {/if}

            <div class="field-row">
              <div class="field">
                <label for="tx-amount">{txFormMode === 'split' ? 'Kwota całkowita' : 'Kwota'}</label>
                <input
                  id="tx-amount"
                  type="number"
                  step="any"
                  class="input mono"
                  bind:value={txFormAmount}
                  required
                />
              </div>
              <div class="field">
                <label for="tx-date">Data</label>
                <input
                  id="tx-date"
                  type="date"
                  class="input mono"
                  bind:value={txFormDate}
                  required
                />
              </div>
            </div>

            {#if txFormMode === 'transfer' && addsCounterpart(editingTxId ? appState.transactions[editingTxId] : undefined, true)}
              <label class="checkbox-line">
                <input type="checkbox" bind:checked={txFormCreateCounterpart} />
                <span>Utwórz automatycznie drugą stronę transferu na drugim koncie</span>
              </label>
              {#if txFormCreateCounterpart}
                <div class="field">
                  <label for="tx-target-amount">
                    Kwota na drugim koncie (0 = taka sama)
                  </label>
                  <input
                    id="tx-target-amount"
                    type="number"
                    step="any"
                    class="input mono"
                    bind:value={txFormTargetAmount}
                  />
                </div>
              {/if}
            {/if}

            <div class="field">
              <label for="tx-payee">
                {txFormMode === 'split' ? 'Sklep / nazwa grupy' : 'Odbiorca / Płatnik (Payee)'}
              </label>
              <input
                id="tx-payee"
                type="text"
                class="input"
                placeholder="np. Biedronka, Wise, Allegro..."
                bind:value={txFormPayee}
                oninput={e => suggestFormCategory(e.currentTarget.value)}
              />
            </div>

            {#if txFormMode === 'split'}
              {@const rest = splitRemaining(txFormAmount, txFormSplits)}
              <section class="split-editor">
                <div class="split-head">
                  <strong>Pozycje ({txFormSplits.length})</strong>
                  <span class="mono split-rest {Math.abs(rest) < 0.01 ? 'ok' : 'bad'}">
                    Pozostało: {rest.toFixed(2)}
                  </span>
                </div>
                {#each txFormSplits as line, i (line.id)}
                  <div class="split-line">
                    <input
                      class="input split-payee"
                      type="text"
                      placeholder="Produkt / odbiorca"
                      aria-label="Pozycja {i + 1}: produkt"
                      bind:value={line.payee}
                    />
                    <input
                      class="input mono split-amount"
                      type="number"
                      step="any"
                      min="0"
                      aria-label="Pozycja {i + 1}: kwota"
                      bind:value={line.amount}
                    />
                    <input
                      class="input split-cat"
                      type="text"
                      list="categories-datalist"
                      placeholder="Kategoria"
                      aria-label="Pozycja {i + 1}: kategoria"
                      bind:value={line.category}
                    />
                    <input
                      class="input split-memo"
                      type="text"
                      placeholder="Notatka"
                      aria-label="Pozycja {i + 1}: notatka"
                      bind:value={line.memo}
                    />
                    <button
                      type="button"
                      class="btn btn-ghost split-remove"
                      title="Usuń pozycję"
                      onclick={() => removeSplitLine(line.id)}
                    >
                      ✕
                    </button>
                  </div>
                {/each}
                <button type="button" class="btn btn-secondary" onclick={addSplitLine}>
                  + Dodaj pozycję
                </button>
              </section>
            {:else if txFormMode !== 'transfer'}
              <div class="field">
                <label for="tx-cat">Kategoria (np. Jedzenie:Miasto)</label>
                <input
                  id="tx-cat"
                  type="text"
                  class="input"
                  list="categories-datalist"
                  placeholder="Wybierz lub wpisz kategorię..."
                  bind:value={txFormCategory}
                  oninput={() => (txFormCategoryAuto = null)}
                />
                {#if formHint && !txFormCategory}
                  <button type="button" class="btn btn-secondary" onclick={()=>{if(formHint)txFormCategory=formHint.category}}>
                    Model proponuje {formHint.category} · podobne operacje ({formHint.support})
                  </button>
                {/if}
                {#if txFormCategoryAuto}
                  <small class="muted">
                    Podpowiedź: {txFormCategoryAuto.reason === 'manual'
                      ? `ręczna korekta dla „${txFormCategoryAuto.match}”`
                      : txFormCategoryAuto.reason === 'history'
                      ? `jak poprzednio dla „${txFormCategoryAuto.match}”`
                      : txFormCategoryAuto.reason === 'mcc'
                        ? `kod branży ${txFormCategoryAuto.match}`
                        : `słowo „${txFormCategoryAuto.match}”`}
                  </small>
                {/if}
              </div>
            {/if}

            <div class="field">
              <label for="tx-proj">Projekt (opcjonalny tag po /)</label>
              <input
                id="tx-proj"
                type="text"
                class="input"
                list="projects-datalist"
                placeholder="np. Studia, Dom, Wyjazd..."
                bind:value={txFormProject}
              />
            </div>

            <div class="field">
              <label for="tx-memo">Notatka (Memo)</label>
              <input
                id="tx-memo"
                type="text"
                class="input"
                placeholder="Dodatkowy opis..."
                bind:value={txFormMemo}
                oninput={e => suggestFormCategory(txFormPayee, e.currentTarget.value)}
              />
            </div>

            {#if editingTxId && appState.transactions[editingTxId]}
              <TxDetails
                tx={appState.transactions[editingTxId]}
                transactions={transactionsList}
                {backendUrl}
                groupId={derivedGroupId}
                onOpen={openEditTransactionDrawer}
              />
            {/if}

            <div class="drawer-footer">
              {#if editingTxId}
                {@const original = appState.transactions[editingTxId]}
                <button
                  type="button"
                  class="btn btn-danger"
                  onclick={deleteCurrentTransaction}
                >
                  Usuń
                </button>
                {#if original}
                  <button
                    type="button"
                    class="btn btn-secondary"
                    onclick={() => openCopyTransactionDrawer(original)}
                  >
                    Kopiuj
                  </button>
                {/if}
              {/if}
              <div class="spacer"></div>
              <button
                type="button"
                class="btn btn-ghost"
                onclick={() => (activeDrawer = null)}
              >
                Anuluj
              </button>
              <button
                type="submit"
                class="btn btn-primary"
                disabled={savingTx || (txFormMode === 'split' && !isSplitValid(txFormAmount, txFormSplits))}
              >
                {savingTx ? 'Zapisuję…' : 'Zapisz transakcję'}
              </button>
            </div>
          </form>
        {:else if activeDrawer === 'account'}
          <div class="drawer-header">
            <h3>{editingAccountId ? 'Edytuj konto' : 'Nowe konto'}</h3>
            <button class="close-btn" onclick={() => (activeDrawer = null)}>✕</button>
          </div>

          <form class="drawer-form" onsubmit={saveAccountForm}>
            <div class="field">
              <label for="acc-name">Nazwa konta</label>
              <input
                id="acc-name"
                type="text"
                class="input"
                placeholder="np. mBank Prywatne, Wise EUR..."
                bind:value={accFormName}
                required
              />
            </div>

            <div class="field-row">
              <div class="field">
                <label for="acc-type">Typ konta</label>
                <select id="acc-type" class="input" bind:value={accFormType}>
                  <option value="Bank">Bank</option>
                  <option value="Cash">Gotówka (Cash)</option>
                  <option value="Invst">Inwestycje / Krypto (Invst)</option>
                  <option value="CCard">Karta / Pożyczki (CCard)</option>
                </select>
              </div>
              <div class="field">
                <label for="acc-cur">Waluta</label>
                <select id="acc-cur" class="input mono" bind:value={accFormCurrency}>
                  {#each ALL_CURRENCIES as cur}
                    <option value={cur}>{cur}</option>
                  {/each}
                </select>
              </div>
            </div>

            <div class="field-row">
              <div class="field">
                <label for="acc-bank">Bank / instytucja</label>
                <input id="acc-bank" class="input" bind:value={accDetails.bankName} />
              </div>
              <div class="field">
                <label for="acc-holder">Właściciel</label>
                <input id="acc-holder" class="input" bind:value={accDetails.accountHolder} />
              </div>
            </div>
            <div class="field">
              <label for="acc-iban">IBAN</label>
              <input id="acc-iban" autocomplete="off" class="input mono" bind:value={accDetails.iban} />
            </div>
            <div class="field-row">
              <div class="field">
                <label for="acc-number">Lokalny numer rachunku</label>
                <input id="acc-number" autocomplete="off" class="input mono" bind:value={accDetails.accountNumber} />
              </div>
              <div class="field">
                <label for="acc-bic">BIC / SWIFT</label>
                <input id="acc-bic" class="input mono" bind:value={accDetails.bic} />
              </div>
            </div>
            <details open={!!accDetails.additionalIbans}>
              <summary>Dodatkowe numery IBAN</summary>
              <textarea aria-label="Dodatkowe numery IBAN" class="input mono" rows="2" placeholder="Jeden IBAN w wierszu" bind:value={accDetails.additionalIbans}></textarea>
            </details>
            <div class="field">
              <label for="acc-desc">Opis i historia konta</label>
              <textarea id="acc-desc" rows="4" class="input" bind:value={accDetails.notes}></textarea>
            </div>

            <label class="checkbox-line">
              <input type="checkbox" bind:checked={accFormHidden} />
              <span>Ukryj konto na liście bocznej (archiwum)</span>
            </label>

            <div class="drawer-footer">
              <div class="spacer"></div>
              <button
                type="button"
                class="btn btn-ghost"
                onclick={() => (activeDrawer = null)}
              >
                Anuluj
              </button>
              <button type="submit" class="btn btn-primary">
                Zapisz konto
              </button>
            </div>
          </form>
        {:else if activeDrawer === 'assert'}
          <div class="drawer-header">
            <h3>{editingAssertId ? 'Edytuj Assert Salda' : 'Nowy Assert Salda'}</h3>
            <button class="close-btn" onclick={() => (activeDrawer = null)}>✕</button>
          </div>

          <form class="drawer-form" onsubmit={saveAssertForm}>
            <div class="field">
              <label for="as-acc">Konto</label>
              <select id="as-acc" class="input" bind:value={assertFormAccountId} required>
                {#each allSelectableAccounts as a (a.id)}
                  <option value={a.id}>{a.name} ({a.currency}){a.hidden ? ' [archiwum]' : ''}</option>
                {/each}
              </select>
            </div>

            <div class="field">
              <label for="as-date">Data sprawdzenia salda (koniec dnia)</label>
              <input
                id="as-date"
                type="date"
                class="input mono"
                bind:value={assertFormDate}
                required
              />
            </div>

            <div class="field">
              <label for="as-val">Rzeczywiste saldo w banku / portfelu</label>
              <input
                id="as-val"
                type="number"
                step="any"
                class="input mono"
                bind:value={assertFormValue}
                required
              />
            </div>

            <div class="drawer-footer">
              {#if editingAssertId}
                <button
                  type="button"
                  class="btn btn-danger"
                  onclick={deleteCurrentAssert}
                >
                  Usuń Assert
                </button>
              {/if}
              <div class="spacer"></div>
              <button
                type="button"
                class="btn btn-ghost"
                onclick={() => (activeDrawer = null)}
              >
                Anuluj
              </button>
              <button type="submit" class="btn btn-primary">
                Zapisz Assert
              </button>
            </div>
          </form>
        {/if}
      </div>
    </div>
  {/if}

  <!-- DATALISTS FOR FAST AUTOCOMPLETE -->
  <datalist id="categories-datalist">
    {#each categoriesList as c (c.id)}
      <option value={c.category}></option>
    {/each}
  </datalist>
  <datalist id="projects-datalist">
    {#each projectsList as p (p.id)}
      <option value={p.project}></option>
    {/each}
  </datalist>
</div>

<style>
  @media(min-width:769px){
    .app-shell.collapsed{grid-template-columns:minmax(0,1fr)}
    .collapsed .sidebar{display:none}
    .compact .ledger-table td{padding-block:4px;font-size:12px}
    .compact .account-row{padding-block:4px}
    .compact .tx-sources{display:inline;font-size:10px}
    .compact .payee-memo{display:inline;margin-right:6px}
  }
  .rate-info,.worth-dialog header{display:flex;justify-content:space-between;align-items:center;gap:8px}
  .rate-info,.rate-alert{font-size:11px;padding:4px 0}
  .rate-info button,.worth-dialog button{color:var(--accent-primary)}
  .rate-alert{color:var(--expense)}
  .report-rates{padding:5px 10px;background:var(--warning-bg);color:var(--text-secondary);font-size:12px}
  .report-rates button,.rate-alert button{color:var(--accent-primary);margin-left:6px}
  .worth-dialog{width:min(720px,96vw);max-height:85dvh;margin:auto;padding:16px;border:1px solid var(--border-strong);border-radius:8px;background:var(--bg-surface);color:var(--text-primary)}
  .worth-dialog::backdrop{background:var(--backdrop-bg)}
  .worth-dialog table{width:100%;border-collapse:collapse;font-size:12px}
  .worth-dialog p,.worth-dialog small{color:var(--text-secondary);display:block;margin:4px 0}
  .worth-dialog td,.worth-dialog th{padding:7px 4px;border-bottom:1px solid var(--border-subtle);text-align:right;font-variant-numeric:tabular-nums}
  .worth-dialog :is(td,th):first-child{text-align:left}
  .group-control,.density{display:flex;align-items:center;gap:7px}
  .group-control{justify-content:space-between;font-size:12px;color:var(--text-secondary);padding:8px}
  .group-control select{color:inherit;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:5px;padding:4px;font:inherit}
  .density[aria-pressed=true]{color:var(--accent-primary);background:var(--accent-primary-bg)}
  .acc-name::before{content:'';display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--bank);margin:0 6px 2px 0}
  .ledger-table .account-pill{background:color-mix(in srgb,var(--bank) 9%,var(--bg-surface));border:0;border-left:3px solid var(--bank);border-radius:4px}
  .ledger-table .quick{border-color:transparent;background:color-mix(in srgb,var(--category) 11%,var(--bg-surface));cursor:pointer}
  .ledger-table .quick:hover{border-color:var(--category)}
  .payee-main{display:flex;align-items:flex-start;gap:6px}
  .tx-detail{min-width:0;overflow-wrap:anywhere}
  .tx-detail summary{cursor:pointer;font-weight:600;list-style:none}
  .tx-detail summary::before{content:'›';display:inline-block;margin-right:6px;color:var(--text-muted)}
  .tx-detail[open] summary::before{transform:rotate(90deg)}
  .history-btn{color:var(--text-muted);padding:1px 3px;display:inline-flex}
  .history-btn:hover,.tx-detail summary:hover,.detail-edit{color:var(--accent-primary)}
  .detail-body{padding:10px;margin:6px 0;border-radius:6px;background:var(--bg-elevated);font-size:12px;line-height:1.6;max-width:380px;color:var(--text-secondary)}
  .detail-edit{margin-top:5px;font-weight:600}
  .ledger-table td.mono{font-variant-numeric:tabular-nums;letter-spacing:-.02em}
  .app-shell {
    display: grid;
    grid-template-columns: 320px minmax(0,1fr);
    height: 100vh;
    width: 100vw;
    overflow: hidden;
    background: var(--bg-canvas);
  }

  /* SIDEBAR */
  .sidebar {
    background: var(--bg-surface);
    border-right: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  .brand-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .brand-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 15px;
    letter-spacing: -0.02em;
  }

  .brand-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--accent-primary);
    box-shadow: 0 0 10px var(--accent-primary);
  }

  .version-pill {
    font-size: 10px;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
  }

  .icon-btn {
    font-size: 12px;
    font-weight: 600;
    padding: 4px 9px;
    border-radius: var(--radius-btn);
    background: var(--bg-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
  }
  .icon-btn:hover {
    background: var(--bg-hover);
  }

  .net-worth-panel {
    padding: 13px 15px;
    margin:10px 12px;
    border-radius:10px;
    background:linear-gradient(115deg,var(--nw-bg),var(--bg-surface));
    border:1px solid var(--border-subtle);
    box-shadow:0 2px 5px #00000005;
    overflow-wrap:anywhere;
  }

  .nw-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 4px;
  }

  .nw-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: var(--text-secondary);
  }

  .nw-eye {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 3px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .nw-eye:hover,
  .nw-eye:focus-visible {
    color: var(--text-primary);
    background: var(--bg-elevated);
  }

  .nw-value.masked {
    color: var(--text-secondary);
  }

  .currency-select {
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
    border-radius: var(--radius-btn);
    padding: 3px 6px;
    font-size: 11px;
    max-width: 92px;
  }

  .nw-value {
    font-size: 22px;
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1.2;
  }

  .nw-subvalue {
    margin-top: 2px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .nw-meta {
    flex-wrap:wrap;
    margin-top: 4px;
    font-size: 12px;
    color: var(--text-secondary);
    display: flex;
    gap: 6px;
  }

  .account-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    content-visibility: auto;
  }

  .acc-group-header {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--text-muted);
    padding: 12px 8px 4px;
  }

  .acc-group-header::after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--border-subtle);
  }
  .account-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    border-radius: var(--radius-btn);
    margin-bottom: 2px;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s ease;
  }
  .account-row:hover {
    background: var(--bg-hover);
  }
  .account-row.selected {
    background: var(--bg-active);
    box-shadow: inset 2px 0 0 var(--accent-primary);
  }

  .acc-main {
    min-width: 0;
    flex: 1;
  }

  .acc-title-line {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .acc-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .acc-sub {
    font-size: 11px;
    color: var(--text-muted);
  }

  .acc-dot.fail {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--expense);
    flex-shrink: 0;
  }

  .acc-right {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: 8px;
  }

  .acc-bal {
    font-size: 12.5px;
    font-weight: 500;
  }

  .acc-edit-btn {
    opacity: 0;
    font-size: 12px;
    color: var(--text-secondary);
    padding: 2px 4px;
    border-radius: 4px;
  }
  .account-row:focus-within .acc-edit-btn,
  .account-row:hover .acc-edit-btn {
    opacity: 1;
  }
  .acc-edit-btn:hover {
    background: var(--bg-elevated);
    color: var(--text-primary);
  }

  .agent-key-form {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .agent-key-form .input {
    flex: 1 1 120px;
    min-width: 0;
  }
  .agent-command {
    display: block;
    margin: 8px 0;
    overflow-wrap: anywhere;
    user-select: all;
  }
  .assert-badge {
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    font-weight: 600;
  }
  .assert-badge.fail {
    background: var(--expense-bg);
    color: var(--expense);
  }
  .assert-badge.ok {
    background: var(--income-bg);
    color: var(--income);
  }

  .sidebar-footer {
    padding: 10px 14px;
    border-top: 1px solid var(--border-subtle);
    font-size: 12px;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .toggle-hidden {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }

  /* MAIN AREA */
  .main-area {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    gap: 20px;
    flex-wrap: wrap;
    row-gap: 10px;
  }

  .nav-tabs {
    display: flex;
    flex: 1 1 auto;
    flex-wrap: wrap;
    gap: 8px;
    min-width: 0;
  }

  .nav-tab {
    padding: 8px 9px;
    border-radius: var(--radius-btn);
    font-weight: 600;
    font-size: 13px;
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
  }
  .nav-tab:hover {
    color: var(--text-primary);
    background: var(--bg-elevated);
  }
  .nav-tab.active {
    color: var(--accent-primary);
    background: var(--accent-primary-bg);
  }

  .sync-pill {
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 99px;
    background: var(--income-bg);
    color: var(--income);
  }

  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-left: auto;
  }

  .status-toast {
    font-size: 12px;
    padding: 5px 10px;
    border-radius: 6px;
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
    border: 1px solid rgba(56, 189, 248, 0.3);
  }

  /* BUTTONS & INPUTS */
  .btn {
    padding: 7px 13px;
    border-radius: var(--radius-btn);
    font-weight: 600;
    font-size: 13px;
    transition: background 0.12s ease;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .btn-primary {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--accent-primary-hover);
  }
  .btn-secondary {
    background: var(--bg-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
  }
  .btn-secondary:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .btn-ghost {
    color: var(--text-secondary);
  }
  .btn-ghost:hover:not(:disabled) {
    color: var(--text-primary);
    background: var(--bg-elevated);
  }
  .btn-danger {
    background: var(--expense-bg);
    color: var(--expense);
    border: 1px solid rgba(244, 63, 94, 0.35);
  }

  .input {
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
    padding: 7px 10px;
    border-radius: var(--radius-btn);
    font-size: 13px;
  }

  /* RECONCILIATION BANNER */
  .reconcile-banner {
    background: var(--reconcile-banner-bg);
    border-bottom: 1px solid var(--reconcile-banner-border);
    padding: 10px 20px;
  }

  .reconcile-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
    color: var(--reconcile-header-fg);
    margin-bottom: 6px;
  }

  .reconcile-sub {
    color: var(--text-secondary);
    margin-left: 8px;
    font-size: 12px;
  }

  .btn-link {
    font-size: 12px;
    color: var(--accent-primary);
    text-decoration: underline;
  }

  .reconcile-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 150px;
    overflow-y: auto;
  }

  .reconcile-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 5px 10px;
    background: var(--reconcile-item-bg);
    border: 1px solid var(--reconcile-banner-border);
    border-radius: 5px;
    font-size: 12px;
  }

  .reconcile-info {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .reconcile-acc {
    font-weight: 700;
    color: var(--text-primary);
  }

  .reconcile-date {
    color: var(--text-secondary);
  }

  .diff-pill {
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--expense-bg);
    color: var(--expense);
    font-weight: 600;
  }

  .reconcile-actions {
    display: flex;
    gap: 6px;
  }

  .btn-xs {
    font-size: 11px;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 4px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
  }
  .btn-xs.fix {
    background: var(--expense-bg);
    border-color: var(--reconcile-banner-border);
    color: var(--expense);
  }
  .btn-xs:hover {
    filter: brightness(0.96);
  }

  /* FILTER BAR */
  .filter-bar {
    padding: 10px 20px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  @media (min-width: 769px) {
    .extra-filters select {
      flex: 1 1 132px;
      padding-inline: 5px;
      min-width: 132px;
      max-width: 240px;
    }
  }

  .filter-inputs {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }

  .search-input {
    flex: 1;
    min-width: 220px;
  }

  .search-scope-note {
    align-self: center;
    font-size: 11px;
    color: var(--text-muted, #94a3b8);
    white-space: nowrap;
  }

  .date-input {
    width: 138px;
  }

  .filter-inputs .filtered {
    border-color: var(--accent-primary);
    background-color: var(--accent-primary-bg);
  }

  .summary-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px 22px;
    font-size: 12px;
    color: var(--text-secondary);
    padding-top: 7px;
    border-top: 1px solid var(--border-subtle);
  }

  .summary-strip .btn-ghost {
    padding: 2px 6px;
    font-size: 12px;
    color: var(--accent-primary);
  }

  .summary-strip span {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 7px;
  }

  .summary-strip strong {
    font: 600 13px var(--font-mono);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  .net-result {
    margin-left: auto;
    font-weight: 600;
    padding: 3px 9px;
    background: var(--bg-elevated);
    border-radius: var(--radius-btn);
  }

  /* LEDGER TABLE */
  .ledger-container {
    flex: 1;
    overflow: auto;
    container-type: inline-size;
  }

  .ledger-table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: 13px;
  }

  .period-select {font:inherit;color:inherit;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:5px;padding:3px}
  .ledger-table tr.period{display:table-row;background:var(--bg-elevated)}
  .period-button{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;width:100%;background:none;color:inherit;border:0;cursor:pointer}
  .period-button strong:first-child{margin-right:auto}
  .ledger-table thead {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
    background: var(--bg-elevated);
  }

  .ledger-table th :global(.column-grip) {
    position:absolute;right:0;top:0;width:8px;height:100%;border:0;border-right:1px solid var(--border-subtle);
    padding:0;background:transparent;cursor:col-resize;touch-action:none
  }
  .ledger-table th :global(.column-grip:hover), .ledger-table th :global(.column-grip:focus-visible) {
    border-right:2px solid var(--accent-primary)
  }
  .ledger-table th {
    position:relative;
    text-align: left;
    padding: 9px 14px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
    border-bottom: 1px solid var(--border-strong);
  }

  .ledger-table td {
    padding: 8px 14px;
    border-bottom: 1px solid var(--border-subtle);
    vertical-align: middle;
  }

  .tx-sources {
    font-size: 0.7em;
    color: var(--text-muted);
  }
  .tx-time {
    display: block;
    font-size: 0.75em;
  }
  .tx-pending {
    display: block;
    font-size: 0.7em;
    color: var(--warning, #b45309);
  }
  .expense-check, .check-space {
    display: inline-block;
    width: 15px;
    height: 15px;
    margin-right: 5px;
    vertical-align: middle;
    accent-color: var(--accent-primary);
    cursor: pointer;
  }
  .ledger-table .new-day td { border-top: 1px solid var(--border-strong); }
  .ledger-table .chosen { background: var(--bg-active); box-shadow: inset 3px 0 var(--accent-primary); }
  .ledger-table .chosen:hover { background: var(--bg-active); }
  .ledger-table td.col-amount { font-weight: 600; }
  .ledger-table td.col-balance { color: var(--text-secondary); font-size: 12px; }
  .col-date {
    width: 135px;
    white-space: nowrap;
    color: var(--text-secondary);
  }
  .col-account {
    width: 155px;
    white-space: nowrap;
  }
  .col-amount,
  .col-balance {
    text-align: right;
    width: 145px;
    white-space: nowrap;
  }
  .ledger-table th.col-amount,
  .ledger-table th.col-balance {
    text-align: right;
  }

  .cat-badge.split {
    background: var(--bg-active);
    color: var(--text-primary);
    font-weight: 600;
  }

  .ledger-table tr[tabindex] { scroll-margin-block: 42px; }
  .ledger-table tr[tabindex]:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: -2px;
    background: var(--bg-active);
  }

  .tx-row {
    cursor: pointer;
    content-visibility: auto;
    contain-intrinsic-size: auto 41px;
  }
  .tx-row:hover {
    background: var(--bg-hover);
  }

  .assert-row {
    cursor: pointer;
    font-size: 12px;
  }
  .assert-row.passed {
    background: rgba(16, 185, 129, 0.06);
  }
  .assert-row.failed {
    background: rgba(244, 63, 94, 0.11);
  }
  .assert-row:hover {
    filter: brightness(1.12);
  }

  .assert-desc {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .assert-status {
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 11px;
  }
  .assert-status.ok {
    background: var(--income-bg);
    color: var(--income);
  }
  .assert-status.fail {
    background: var(--expense-bg);
    color: var(--expense);
  }

  .account-pill {
    font-size: 12px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--bg-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
  }

  .payee-main {
    font-weight: 500;
    color: var(--text-primary);
  }
  .payee-memo {
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .cat-badge {
    border: 1px solid var(--border-subtle);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 12px;
    background: var(--bg-elevated);
    color: var(--text-primary);
  }
  .quick:hover,.quick:focus-visible {border-color:var(--accent-primary);cursor:pointer}
  .cat-badge.transfer {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
  }
  .cat-badge.uncategorized {
    background: var(--warning-bg);
    color: var(--warning);
  }

  .cat-color-dot {
    width: 5px;
    height: 12px;
    border-radius: 2px;
    flex-shrink: 0;
  }

  .proj-badge {
    margin-left: 4px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent-primary);
  }

  .pos {
    color: var(--income);
  }
  .neg {
    color: var(--expense);
  }
  .muted {
    color: var(--text-muted);
  }

  .load-more-bar {
    padding: 16px;
    display: flex;
    justify-content: center;
    gap: 12px;
  }

  /* ANALYTICS & SYNC GRIDS */
  .analytics-grid,
  .analytics-range-panel,
  .analytics-cashflow-panel {
    grid-column: 1 / -1;
  }

  .analytics-range-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
  }

  .range-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .range-field label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
  }

  .range-quick {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .analytics-range-meta {
    margin-left: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    color: var(--text-secondary);
    text-align: right;
  }

  .range-note {
    font-size: 10px;
    color: var(--text-muted);
  }

  .analytics-summary {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
    font-size: 12px;
    color: var(--text-secondary);
  }

  .chart-scroll {
    overflow-x: auto;
    padding-bottom: 4px;
  }

  .chart-columns {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 156px;
    width: 100%;
  }

  .chart-col {
    flex: 1 1 0;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
  }

  .chart-bars {
    height: 100%;
    width: 100%;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 2px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .chart-bar {
    width: 44%;
    max-width: 22px;
    min-width: 3px;
    border-radius: 3px 3px 0 0;
    transition: height 0.2s ease;
  }
  .chart-bar.income {
    background: var(--income);
  }
  .chart-bar.expense {
    background: var(--expense);
  }
  .chart-bar.transfer {
    width: 44%;
    background: #8b5cf6;
  }

  .chart-axis {
    display: flex;
    gap: 2px;
    width: 100%;
    height: 24px;
    padding-top: 4px;
  }

  .chart-axis-col {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }

  .chart-axis-label {
    font-size: 9.5px;
    color: var(--text-muted);
    white-space: nowrap;
    pointer-events: none;
  }

  .chart-legend {
    display: flex;
    gap: 16px;
    margin-top: 8px;
    font-size: 11px;
    color: var(--text-secondary);
  }

  .legend-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    margin-right: 4px;
  }
  .legend-dot.income {
    background: var(--income);
  }
  .legend-dot.expense {
    background: var(--expense);
  }

  @media (max-width: 1100px) {
    .analytics-grid {
      grid-template-columns: 1fr;
    }
  }

  .panel {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 20px;
  }

  .panel-header {
    margin-bottom: 16px;
  }
  .panel-header h2 {
    font-size: 16px;
    font-weight: 700;
    margin-bottom: 4px;
  }
  .panel-sub {
    font-size: 12.5px;
    color: var(--text-secondary);
  }

  .cat-breakdown-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .cat-stat-row {
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--bg-canvas);
    border: 1px solid var(--border-subtle);
    cursor: pointer;
  }
  .cat-stat-row:hover {
    border-color: var(--border-strong);
  }

  .cat-stat-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
    font-size: 13px;
  }

  .cat-stat-name {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .cat-stat-numbers {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 12.5px;
  }

  .share-pill {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }

  .progress-track {
    height: 5px;
    background: var(--bg-elevated);
    border-radius: 99px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    border-radius: 99px;
  }

  /* BULK FORM & SYNC */
  .bulk-form,
  .sync-box {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1;
  }
  .field label {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .drawer-form > .field {
    flex: 0 0 auto;
  }

  .field-row {
    display: flex;
    gap: 12px;
  }

  .input-group {
    display: flex;
    gap: 8px;
  }
  .input-group .input {
    flex: 1;
  }

  .checkbox-line {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .bulk-preview {
    background: var(--bg-canvas);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 10px;
  }

  .bulk-preview-header {
    font-size: 12px;
    margin-bottom: 8px;
    color: var(--text-secondary);
  }

  .bulk-sample-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
  }

  .bulk-sample-item {
    display: grid;
    grid-template-columns: 90px 110px 1fr 80px;
    gap: 8px;
    padding: 3px 0;
    border-bottom: 1px solid var(--border-subtle);
  }

  .truncate {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .group-id-card {
    background: var(--bg-canvas);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .gid-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .gid-label {
    font-size: 11px;
    color: var(--text-secondary);
    margin-bottom: 4px;
  }

  .gid-code {
    font-size: 12px;
    color: var(--accent-primary);
    word-break: break-all;
  }

  .gid-buttons {
    display: flex;
    gap: 8px;
  }

  .qr-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
  }

  .qr-img {
    width: 110px;
    height: 110px;
    border-radius: 6px;
    background: #fff;
    padding: 4px;
  }

  .qr-info {
    font-size: 12.5px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    color: var(--text-secondary);
  }

  .backup-actions-box {
    margin-top: 20px;
    padding-top: 16px;
    border-top: 1px solid var(--border-subtle);
  }
  .backup-actions-box h3 {
    font-size: 14px;
    margin-bottom: 10px;
  }

  .btn-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .file-label {
    cursor: pointer;
  }

  .connector-cards {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 16px;
  }

  .conn-card {
    padding: 12px;
    border-radius: 6px;
    background: var(--bg-canvas);
    border: 1px solid var(--border-subtle);
    font-size: 12.5px;
    color: var(--text-secondary);
  }

  .conn-title {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-primary);
    margin-bottom: 4px;
  }

  .conn-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .conn-dot.active {
    background: var(--income);
  }
  .conn-dot.ready {
    background: var(--accent-primary);
  }
  .conn-dot.planned {
    background: var(--text-muted, #94a3b8);
  }
  .conn-dot.error {
    background: var(--expense);
  }

  .connector-run {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0;
    border-top: 1px solid var(--border-subtle);
  }

  .btn-xs {
    padding: 2px 8px;
    font-size: 11px;
    margin-left: auto;
  }

  .text-danger {
    color: var(--expense);
  }

  .logs-box h4 {
    font-size: 12px;
    color: var(--text-secondary);
    margin-bottom: 6px;
  }

  .logs-scroll {
    background: var(--bg-canvas);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 10px;
    height: 140px;
    overflow-y: auto;
    font-size: 11.5px;
  }

  /* DRAWER */
  .drawer-backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop-bg);
    backdrop-filter: blur(2px);
    z-index: 50;
    display: flex;
    justify-content: flex-end;
  }

  .drawer-panel {
    width: 440px;
    max-width: 95vw;
    height: 100vh;
    background: var(--bg-surface);
    border-left: 1px solid var(--border-strong);
    padding: 20px;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }

  .drawer-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--border-subtle);
    margin-bottom: 16px;
  }

  .close-btn {
    font-size: 16px;
    color: var(--text-secondary);
    padding: 4px 8px;
  }

  .drawer-form {
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1;
  }

  .mode-switch {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
    background: var(--bg-canvas);
    padding: 4px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
  }

  .mode-btn {
    padding: 7px;
    border-radius: var(--radius-btn);
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-secondary);
  }
  .mode-btn.expense.active {
    background: var(--expense-bg);
    color: var(--expense);
  }
  .mode-btn.income.active {
    background: var(--income-bg);
    color: var(--income);
  }
  .mode-btn.split.active {
    background: var(--bg-active);
    color: var(--text-primary);
  }
  .scan-btn {
    width: 100%;
    justify-content: center;
  }
  .split-editor {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    background: var(--bg-canvas);
  }
  .split-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
  }
  .split-rest.ok {
    color: var(--income);
  }
  .split-rest.bad {
    color: var(--expense);
  }
  .split-line {
    display: grid;
    grid-template-columns: 1fr 96px 32px;
    grid-template-areas:
      'payee amount remove'
      'cat memo memo';
    gap: 6px;
    padding-bottom: 8px;
    border-bottom: 1px dashed var(--border-subtle);
  }
  .split-payee {
    grid-area: payee;
    min-width: 0;
  }
  .split-amount {
    grid-area: amount;
    min-width: 0;
    text-align: right;
  }
  .split-cat {
    grid-area: cat;
    min-width: 0;
  }
  .split-memo {
    grid-area: memo;
    min-width: 0;
  }
  .split-remove {
    grid-area: remove;
    padding: 0;
  }
  .mode-btn.transfer.active {
    background: var(--accent-primary-bg);
    color: var(--accent-primary);
  }

  .drawer-footer {
    margin-top: auto;
    padding-top: 16px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .spacer {
    flex: 1;
  }

  .empty-state {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
  }

  .extra-filters {
    display: contents;
  }

  .error-stack {
    position: fixed;
    top: 12px;
    right: 12px;
    width: min(520px, calc(100vw - 24px));
    max-height: 50vh;
    overflow-y: auto;
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .error-notice {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--expense);
    background: color-mix(in srgb, var(--expense) 12%, var(--bg-surface));
    color: var(--expense);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
    backdrop-filter: blur(8px);
  }
  .error-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .error-meta {
    font-size: 11px;
    opacity: 0.8;
  }
  .error-message {
    font-size: 13px;
    font-weight: 600;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
  .error-actions {
    display: flex;
    gap: 4px;
    flex-shrink: 0;
  }
  .error-clear {
    align-self: flex-end;
  }

  .mobile-only,
  .sidebar-scrim {
    display: none;
  }

  .fab {
    position: fixed;
    right: 18px;
    bottom: calc(18px + env(safe-area-inset-bottom));
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--accent-primary);
    color: var(--bg-canvas);
    font-size: 30px;
    font-weight: 600;
    line-height: 1;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    z-index: 40;
  }

  /* MOBILE */
  @media (max-width: 768px) {
    .mobile-only {
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .desktop-only {
      display: none;
    }

    .app-shell {
      grid-template-columns: 1fr;
      height: auto;
      min-height: 100dvh;
      overflow: visible;
    }

    .sidebar {
      position: fixed;
      inset: 0 auto 0 0;
      width: min(320px, 86vw);
      height: 100dvh;
      z-index: 45;
      transform: translateX(-100%);
      transition: transform 0.2s ease;
    }
    .sidebar.open {
      transform: translateX(0);
      box-shadow: 0 0 40px rgba(0, 0, 0, 0.5);
    }
    .sidebar-scrim {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 44;
      background: var(--backdrop-bg);
    }

    .main-area {
      height: auto;
      min-height: 100dvh;
      overflow: visible;
      min-width: 0;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
    }
    .sidebar,
    .drawer-panel {
      overscroll-behavior: contain;
    }
    .analytics-grid {
      flex: none;
      overflow: visible;
      padding: 6px;
    }

    .topbar {
      padding: 6px 8px;
      gap: 6px;
      flex-wrap: wrap;
    }
    .accounts-toggle {
      max-width: 55vw;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      display: inline-block;
    }
    .nav-tabs {
      order: 3;
      flex: 1 1 100%;
      flex-wrap: nowrap;
      overflow-x: auto;
      gap: 4px;
    }
    .nav-tab {
      padding: 6px 10px;
    }
    .topbar-actions {
      gap: 6px;
    }
    .status-toast {
      position: fixed;
      left: 12px;
      right: 12px;
      bottom: calc(86px + env(safe-area-inset-bottom));
      z-index: 60;
      text-align: center;
      background: var(--bg-elevated);
    }

    .filter-bar {
      padding: 6px 8px;
    }
    .search-input {
      min-width: 0;
    }
    .extra-filters {
      display: none;
    }
    .extra-filters.open {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      width: 100%;
    }
    .extra-filters .input {
      flex: 1 1 140px;
      width: auto;
    }
    .summary-strip {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 5px 12px;
    }
    .summary-strip strong {
      font-size: 12px;
    }
    .summary-strip span:nth-child(even) {
      justify-content: flex-end;
    }
    .net-result {
      padding: 2px 5px;
    }

    .compact .ledger-table tr.tx-row{padding-block:4px;gap:0 6px;font-size:12px}
    .compact .account-row{padding-block:4px}
    .tx-detail summary{overflow:hidden;text-overflow:ellipsis}
    .detail-body,.tx-detail[open] summary{white-space:normal}
    .history-btn{padding:3px 6px}
    .ledger-table .quick{white-space:normal;text-align:left;overflow-wrap:anywhere;max-width:100%}
    /* Ledger table as stacked cards */
    .ledger-container {
      flex: none;
      overflow: visible;
      padding-bottom: 90px;
    }
    .ledger-table thead {
      display: none;
    }
    .ledger-table,
    .ledger-table tbody {
      display: block;
    }
    .ledger-table tr.period{display:block}
    .ledger-table tr:has(.tx-detail[open]){grid-template-areas:"payee payee" "cat amount" "cat balance" "meta meta"}
    .ledger-table tr {
      display: grid;
      grid-template-columns: 1fr auto;
      grid-template-areas:
        'payee amount'
        'cat balance'
        'meta meta';
      gap: 2px 8px;
      padding: 8px 8px;
      border-bottom: 1px solid var(--border-subtle);
      contain-intrinsic-size: auto 72px;
    }
    .ledger-table td {
      padding: 0;
      border: none;
      width: auto;
      min-width: 0;
    }
    .ledger-table .new-day td { border-top: none; }
    .ledger-table .new-day { border-top: 1px solid var(--border-strong); }
    .expense-check { width: 19px; height: 19px; }
    .check-space { display: none; }
    .ledger-table td.col-payee {
      grid-area: payee;
      overflow: hidden;
    }
    .ledger-table td.col-amount {
      grid-area: amount;
      font-weight: 600;
    }
    .ledger-table td.col-category {
      grid-area: cat;
      min-width: 0;
    }
    .ledger-table td.col-balance {
      grid-area: balance;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .ledger-table td.col-date,
    .ledger-table td.col-account {
      grid-area: meta;
      font-size: 11.5px;
    }
    .ledger-table td.col-account {
      justify-self: end;
    }
    .payee-main,
    .payee-memo {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .load-more-bar {
      flex-wrap: wrap;
    }

    .drawer-panel {
      width: 100vw;
      max-width: 100vw;
      height: 100dvh;
      border-left: none;
      padding: 10px 10px 0;
    }
    .drawer-footer {
      position: sticky;
      bottom: 0;
      background: var(--bg-surface);
      padding: 12px 0 calc(12px + env(safe-area-inset-bottom));
      flex-wrap: wrap;
    }
    .field-row {
      flex-wrap: wrap;
    }
    .drawer-panel .input {
      font-size: 16px; /* prevents iOS zoom on focus */
    }
  }

  /* ===== NEOBANK CARDS REDESIGN ADDITIONS ===== */
  .view-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .sb-presets {
    padding: 10px 12px 6px;
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sb-presets-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }
  .sb-preset-add {
    font-size: 11px;
    font-weight: 700;
    color: var(--accent-primary);
    padding: 2px 6px;
    border-radius: var(--radius-btn);
    border: 1px solid var(--border-subtle);
  }
  .sb-preset-add:hover {
    background: var(--accent-primary-bg);
    border-color: var(--accent-primary);
  }
  .sb-preset-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .preset-chip {
    padding: 4px 9px;
    border-radius: var(--radius-btn);
    border: 1px solid var(--border-subtle);
    font-size: 11.5px;
    font-weight: 600;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .preset-chip:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .preset-chip.active {
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
    border-color: var(--accent-primary);
  }

  .sb-acc-check {
    width: 14px;
    height: 14px;
    accent-color: var(--accent-primary);
    flex-shrink: 0;
    margin-right: 4px;
    cursor: pointer;
  }

  .mobile-brand {
    display: none;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    letter-spacing: 0.02em;
    text-transform: uppercase;
  }
  .mobile-brand-mark {
    width: 24px;
    height: 24px;
    border-radius: 0;
    background: var(--accent-primary);
    color: var(--accent-primary-fg);
    display: grid;
    place-items: center;
    font-weight: 800;
    font-size: 12px;
  }
  .sync-live-dot {
    width: 6px;
    height: 6px;
    border-radius: 0;
    background: var(--accent-primary);
    animation: pulseDot 1.2s ease-in-out infinite;
  }
  @keyframes pulseDot {
    0%, 100% { opacity: 0.3; }
    50% { opacity: 1; }
  }

  .group-scope{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;padding:7px 10px;background:var(--accent-primary-bg);border-radius:5px;overflow-wrap:anywhere}
  .group-scope button{color:var(--accent-primary);font-weight:600}
  .group-scope button:last-child{margin-left:auto}
  .mobile-balances{display:none}
  @media(max-width:768px){
    .mobile-balances{display:grid;grid-template-columns:repeat(2,minmax(0,1fr)) 32px;align-items:center;gap:5px;padding:8px 8px 3px;background:var(--bg-surface)}
    .mobile-balances div{padding:0 4px;min-width:0}
    .mobile-balances div+div{padding-left:9px;border-left:1px solid var(--border-subtle)}
    .mobile-balances span{display:block;color:var(--text-secondary);font-size:11px}
    .mobile-balances strong{display:block;font-size:clamp(12px,3.55vw,16px);letter-spacing:-.04em;overflow-wrap:anywhere}
    .mobile-balances button{color:var(--text-secondary);padding:6px 0}
    .mobile-balances .mobile-rate{grid-column:1/-1;color:var(--warning);font-size:11px;padding:0}
  }
  .mobile-preset-strip {
    display: none;
  }

  .mobile-bottom-nav {
    display: none;
  }

  .panel,
  .drawer-panel,
  .sync-pill,
  .kpi-card,
  .reconcile-banner,
  .reconcile-item,
  .status-toast,
  .brand-dot,
  .acc-dot,
  .mobile-fab {
    border-radius: 0;
    box-shadow: none;
  }

  @media (max-width: 768px) {
    .view-scroll {
      flex: none;
      overflow: visible;
    }
    .mobile-brand {
      display: inline-flex;
    }
    .topbar {
      flex-wrap: nowrap;
      justify-content: space-between;
      padding: 6px 8px;
    }
    .mobile-preset-strip {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 5px 8px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
      overflow-x: auto;
      scrollbar-width: none;
      max-width: 100vw;
    }
    .mobile-preset-strip .preset-chip {
      flex: 1 0 96px;
      min-width: 0;
      height: 34px;
      padding: 0 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      line-height: 1.2;
      font-size: 12px;
    }
    .mobile-preset-strip .preset-chip svg { flex: none; }
    .mobile-preset-strip .preset-chip span {
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mobile-preset-strip::-webkit-scrollbar {
      display: none;
    }
    .mobile-bottom-nav {
      display: grid;
      grid-template-columns: 1fr 1fr auto 1fr 1fr;
      align-items: center;
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 42;
      background: var(--bg-surface);
      border-top: 1px solid var(--border-strong);
      border-radius: 0;
      padding: 6px 6px calc(6px + env(safe-area-inset-bottom));
      box-shadow: none;
    }
    .mnav-item {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 4px 2px;
      color: var(--text-muted);
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .mnav-item.active {
      color: var(--accent-primary);
    }
    .mnav-ico {
      font-size: 16px;
      line-height: 1.1;
    }
    .mnav-add {
      width: 40px;
      height: 36px;
      border-radius: var(--radius-btn);
      background: var(--accent-primary);
      color: var(--accent-primary-fg);
      font-size: 22px;
      font-weight: 700;
      display: grid;
      place-items: center;
      margin: 0 4px;
      box-shadow: none;
    }
    .drawer-panel {
      border-radius: 0;
    }
  }
</style>
