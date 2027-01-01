import { withDates } from './dates';
import { openDB, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { uid } from 'uid';
import type {
  Account,
  AccountPreset,
  AppEvent,
  AppState,
  Assert,
  PersistedCategory,
  PersistedProject,
  Transaction,
} from './types';

const DB_NAME = 'vaulttrack-v2-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('events')) {
          const store = db.createObjectStore('events', { keyPath: 'eventId' });
          store.createIndex('by-timestamp', 'timestamp');
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export function createEmptyState(): AppState {
  return {
    accounts: {},
    transactions: {},
    categories: {},
    projects: {},
    asserts: {},
    presets: {},
  };
}

export function applyEventMutable(state: AppState, event: AppEvent): void {
  const p = event.payload;
  if (!p) return;

  switch (event.type) {
    case 'TRANSACTION_ADDED':
    case 'TRANSACTION_UPDATED':
      if (p.id) state.transactions[p.id] = withDates(p);
      break;
    case 'TRANSACTION_DELETED':
      if (p.id) delete state.transactions[p.id];
      break;
    case 'ACCOUNT_CREATED':
    case 'ACCOUNT_UPDATED':
      if (p.id) state.accounts[p.id] = p;
      break;
    case 'ACCOUNT_DELETED':
      if (p.id) delete state.accounts[p.id];
      break;
    case 'ACCOUNT_REORDERED':
      if (Array.isArray(p)) {
        for (const item of p) {
          const account = item?.accountId && state.accounts[item.accountId];
          if (account) state.accounts[item.accountId] = { ...account, order: item.order };
        }
      }
      break;
    case 'CATEGORY_CREATED':
    case 'CATEGORY_UPDATED':
      if (p.id) state.categories[p.id] = p;
      break;
    case 'CATEGORY_DELETED':
      if (p.id) delete state.categories[p.id];
      break;
    case 'PROJECT_CREATED':
    case 'PROJECT_UPDATED':
      if (p.id) state.projects[p.id] = p;
      break;
    case 'PROJECT_DELETED':
      if (p.id) delete state.projects[p.id];
      break;
    case 'ASSERT_CREATED':
    case 'ASSERT_UPDATED':
      if (p.id) state.asserts[p.id] = p;
      break;
    case 'ASSERT_DELETED':
      if (p.id) delete state.asserts[p.id];
      break;
    case 'PRESET_CREATED':
    case 'PRESET_UPDATED':
      if (!state.presets) state.presets = {};
      if (p.id) state.presets[p.id] = p;
      break;
    case 'PRESET_DELETED':
      if (state.presets && p.id) delete state.presets[p.id];
      break;
  }
}

export async function deriveGroupId(mnemonic: string): Promise<string> {
  const enc = new TextEncoder();
  const data = enc.encode(mnemonic.trim());
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashEntityId(entityId: string): Promise<string> {
  const enc = new TextEncoder();
  const data = enc.encode(String(entityId));
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('').substring(0, 16);
}

export async function getDeviceId(): Promise<string> {
  const db = await getDB();
  const existing = await db.get('meta', 'deviceId');
  if (existing?.value) return existing.value as string;
  const newId = `web-${uid(8)}`;
  await db.put('meta', { key: 'deviceId', value: newId });
  return newId;
}

async function reserveCounters(count: number): Promise<number> {
  const db = await getDB();
  const existing = await db.get('meta', 'counter');
  const start = (existing?.value ? Number(existing.value) : 0) + 1;
  await db.put('meta', { key: 'counter', value: start + count - 1 });
  return start;
}

/**
 * Tabs of one browser share this IndexedDB but each keeps its own in-memory state. Every snapshot write is announced
 * here so the other tabs can reload it instead of showing stale data until their next sync.
 */
export const LOCAL_CHANGE_CHANNEL = 'vaulttrack-local-change';

// one channel object per tab, for sending and listening: a channel never hears itself, a second one in the same tab
// would, and the tab would load the whole database again after each of its own writes
let localChanges: BroadcastChannel | null = null;
function localChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  return (localChanges ??= new BroadcastChannel(LOCAL_CHANGE_CHANNEL));
}

function announceLocalChange(): void {
  localChannel()?.postMessage('changed');
}

/** Calls back when another tab of this browser changed the local database. */
export function onOtherTabChange(callback: () => void): void {
  const channel = localChannel();
  if (channel) channel.onmessage = callback;
}

/**
 * A phone freezes the tabs in the background, also in the middle of a database transaction, and a frozen transaction
 * keeps every other tab waiting for as long as the tab sleeps. So a tab in the background does not touch the database:
 * its sync is cut off (nothing is lost, the cursors move together with the data) and goes on when the tab is back.
 */
export class InBackgroundError extends Error {
  constructor() {
    super('karta jest w tle');
  }
}
let inBackground = false;
const interruptible = new Set<WriteTx>();

export function setInBackground(value: boolean): void {
  inBackground = value;
  if (!value) return;
  for (const tx of interruptible) {
    try {
      tx.abort();
    } catch {
      // already finished
    }
  }
}

/** Fails when another tab holds the database, before anything is written: the change can safely be made again. */
async function databaseFree(timeout = 6000): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['events', 'meta'], 'readwrite');
  const timer = setTimeout(() => tx.abort(), timeout);
  try {
    await tx.objectStore('meta').getKey('rev');
    await tx.done;
  } catch {
    tx.done.catch(() => {});
    throw new Error('bazę blokuje inna otwarta karta VaultTrack. Zamknij pozostałe karty i spróbuj ponownie');
  } finally {
    clearTimeout(timer);
  }
}

type WriteTx = IDBPTransaction<unknown, string[], 'readwrite'>;

/**
 * Events, the state built from them and the sync cursors are written in one transaction. A phone can kill the tab at
 * any moment: with separate writes the events could be stored without the state, and were then skipped as already
 * known for good. The state is read from the database inside the transaction, so tabs do not overwrite each other.
 */
async function writeAtomically<T>(work: (tx: WriteTx) => Promise<T>, canInterrupt = false): Promise<T> {
  const db = await getDB();
  if (canInterrupt && inBackground) throw new InBackgroundError();
  const tx = db.transaction(['events', 'meta'], 'readwrite');
  if (canInterrupt) interruptible.add(tx);
  try {
    const result = await work(tx);
    await tx.done;
    return result;
  } catch (e) {
    tx.done.catch(() => {}); // the abort is reported by the error below
    try {
      tx.abort();
    } catch {
      // already aborted
    }
    throw canInterrupt && inBackground ? new InBackgroundError() : e;
  } finally {
    interruptible.delete(tx);
  }
}

/**
 * The stored state is a snapshot (megabytes, slow to read and write on a phone) and the events written after it, the
 * tail. A change adds to the tail; the snapshot is written again only when the tail gets long. `rev` changes with every
 * write, so a tab whose memory is at the stored rev does not read the database again.
 */
const TAIL_LIMIT = 300;
// with the server cursor at that write: a tab still running an older version moves the cursor but not the rev
type Rev = string;
let memory: { rev: Rev; state: AppState } | null = null;
type MetaReader = { get(key: string): Promise<any> };

/** A state that can take events without changing the one the screen shows. */
function copyOf(state: AppState): AppState {
  return {
    accounts: { ...state.accounts },
    transactions: { ...state.transactions },
    categories: { ...state.categories },
    projects: { ...state.projects },
    asserts: { ...state.asserts },
    presets: { ...(state.presets || {}) },
  };
}

async function readStored(meta: MetaReader): Promise<{ state: AppState; rev: Rev | undefined } | null> {
  const id = (await meta.get('rev'))?.value;
  const rev: Rev | undefined = id && `${id}@${(await meta.get('lastServerRowId'))?.value ?? 0}`;
  if (rev && memory?.rev === rev) return { state: copyOf(memory.state), rev };
  const cached = await meta.get('snapshot');
  if (!cached?.value) return null;
  const state = cached.value as AppState;
  if (!state.presets) state.presets = {};
  for (const ev of ((await meta.get('tail'))?.value ?? []) as AppEvent[]) applyEventMutable(state, ev);
  return { state, rev };
}

async function storedState(tx: WriteTx, fallback: AppState): Promise<{ state: AppState; stored: boolean }> {
  const found = await readStored(tx.objectStore('meta'));
  return found ? { state: found.state, stored: true } : { state: plain(fallback), stored: false };
}

/** Stores a state inside the transaction: only the new events when they fit the tail, else the whole snapshot. */
async function putState(tx: WriteTx, state: AppState, added: AppEvent[] | null, cursor?: number): Promise<Rev> {
  const meta = tx.objectStore('meta');
  const id = uid(16);
  const tail = added ? [...(((await meta.get('tail'))?.value ?? []) as AppEvent[]), ...added] : [];
  if (added && tail.length <= TAIL_LIMIT) {
    await meta.put({ key: 'tail', value: tail });
  } else {
    await meta.put({ key: 'snapshot', value: state });
    await meta.put({ key: 'tail', value: [] });
  }
  await meta.put({ key: 'rev', value: id });
  return `${id}@${cursor ?? (await meta.get('lastServerRowId'))?.value ?? 0}`;
}

/** A copy without any proxy wrapper, which IndexedDB cannot store. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function byTime(a: AppEvent, b: AppEvent): number {
  return a.timestamp - b.timestamp || a.counter - b.counter;
}

export async function saveSnapshotCache(state: AppState): Promise<void> {
  await writeAtomically((tx) => putState(tx, plain(state), null));
  announceLocalChange();
}

export async function loadInitialState(): Promise<{ state: AppState; eventCount: number }> {
  const db = await getDB();
  const tx = db.transaction(['events', 'meta']); // one view of the snapshot, its tail and the rev
  const found = await readStored(tx.objectStore('meta'));
  const eventCount = await tx.objectStore('events').count();

  if (found && Object.keys(found.state.accounts || {}).length > 0) {
    if (found.rev) memory = { rev: found.rev, state: found.state };
    return { state: found.state, eventCount };
  }

  if (eventCount > 0) {
    const allEvents = (await db.getAll('events')) as AppEvent[];
    allEvents.sort(byTime);
    const state = createEmptyState();
    for (const ev of allEvents) {
      applyEventMutable(state, ev);
    }
    await saveSnapshotCache(state);
    return { state, eventCount };
  }

  return { state: createEmptyState(), eventCount: 0 };
}

export async function recordEvents(
  currentState: AppState,
  items: Array<{ type: AppEvent['type']; payload: any }>,
  checkCurrent?: (state: AppState) => void,
): Promise<{ nextState: AppState; events: AppEvent[] }> {
  if (items.length === 0) return { nextState: currentState, events: [] };

  await databaseFree();
  const deviceId = await getDeviceId();
  const startCounter = await reserveCounters(items.length);
  const timestamp = Date.now();

  const events: AppEvent[] = items.map((item, idx) => ({
    eventId: `${deviceId}:${startCounter + idx}:${uid(6)}`,
    deviceId,
    counter: startCounter + idx,
    timestamp,
    type: item.type,
    payload: JSON.parse(JSON.stringify(item.payload)),
  }));

  const written = await writeAtomically(async (tx) => {
    const { state, stored } = await storedState(tx, currentState);
    checkCurrent?.(state);
    for (const ev of events) {
      void tx.objectStore('events').put(ev);
      applyEventMutable(state, ev);
    }
    return { state, rev: await putState(tx, state, stored ? events : null) };
  });
  memory = written;
  announceLocalChange();
  return { nextState: written.state, events };
}

export async function importBackupIntoLocalDB(backup: {
  accounts?: Account[];
  transactions?: Transaction[];
  categories?: PersistedCategory[];
  projects?: PersistedProject[];
  asserts?: Assert[];
  presets?: AccountPreset[];
}): Promise<{ state: AppState; eventCount: number }> {
  const deviceId = await getDeviceId();
  const accounts = backup.accounts || [];
  const transactions = backup.transactions || [];
  const categories = backup.categories || [];
  const projects = backup.projects || [];
  const asserts = backup.asserts || [];
  const presets = backup.presets || [];

  // Extract projects from transaction categories if projects array is empty
  const projectSet = new Set<string>(projects.map((p) => p.project));
  for (const t of transactions) {
    if (t.category && t.category.includes('/')) {
      const proj = t.category.split('/')[1];
      if (proj) projectSet.add(proj);
    }
  }
  const mergedProjects: PersistedProject[] =
    projects.length > 0
      ? projects
      : Array.from(projectSet).map((p) => ({ id: uid(11), project: p }));

  const total =
    accounts.length +
    transactions.length +
    categories.length +
    mergedProjects.length +
    asserts.length;

  const startCounter = await reserveCounters(total);
  let counter = startCounter;
  const timestamp = Date.now();
  const events: AppEvent[] = [];

  for (const item of accounts) {
    const h = await hashEntityId(item.id);
    events.push({
      eventId: `${deviceId}:migration:acc:${h}`,
      deviceId,
      counter: counter++,
      timestamp,
      type: 'ACCOUNT_CREATED',
      payload: item,
    });
  }

  for (const item of transactions) {
    const h = await hashEntityId(item.id);
    events.push({
      eventId: `${deviceId}:migration:tx:${h}`,
      deviceId,
      counter: counter++,
      timestamp,
      type: 'TRANSACTION_ADDED',
      payload: item,
    });
  }

  for (const item of categories) {
    const h = await hashEntityId(item.id);
    events.push({
      eventId: `${deviceId}:migration:cat:${h}`,
      deviceId,
      counter: counter++,
      timestamp,
      type: 'CATEGORY_CREATED',
      payload: item,
    });
  }

  for (const item of mergedProjects) {
    const h = await hashEntityId(item.id);
    events.push({
      eventId: `${deviceId}:migration:proj:${h}`,
      deviceId,
      counter: counter++,
      timestamp,
      type: 'PROJECT_CREATED',
      payload: item,
    });
  }

  for (const item of asserts) {
    const h = await hashEntityId(item.id);
    events.push({
      eventId: `${deviceId}:migration:assert:${h}`,
      deviceId,
      counter: counter++,
      timestamp,
      type: 'ASSERT_CREATED',
      payload: item,
    });
  }

  for (const item of presets) {
    const h = await hashEntityId(item.id);
    events.push({
      eventId: `${deviceId}:migration:preset:${h}`,
      deviceId,
      counter: counter++,
      timestamp,
      type: 'PRESET_CREATED',
      payload: item,
    });
  }

  const state = createEmptyState();
  const rev = await writeAtomically(async (tx) => {
    for (const ev of events) {
      void tx.objectStore('events').put(ev);
      applyEventMutable(state, ev);
    }
    return putState(tx, state, null);
  });
  memory = { rev, state };
  announceLocalChange();

  const db = await getDB();
  const count = await db.count('events');
  return { state, eventCount: count };
}

export async function clearAllLocalData(): Promise<AppState> {
  const db = await getDB();
  await db.clear('events');
  memory = null;
  await db.delete('meta', 'snapshot');
  await db.delete('meta', 'tail');
  await db.delete('meta', 'rev');
  await db.delete('meta', 'lastPushedTimestamp');
  await db.delete('meta', 'lastServerTimestamp');
  await db.delete('meta', 'lastServerRowId');
  await db.delete('meta', REBUILT_KEY);
  announceLocalChange();
  return createEmptyState();
}

/**
 * Set once the local state was built from the server snapshot by this version. Missing on a new device, and on devices
 * whose state may have missed events before multi-tab rev tracking was fixed: both load the snapshot on their next sync.
 */
const REBUILT_KEY = 'rebuiltFromSnapshot:2';

/** The next sync replaces the local state with the server snapshot, after pushing what was not sent yet. */
export async function requestRebuild(): Promise<void> {
  const db = await getDB();
  await db.delete('meta', REBUILT_KEY);
}

/**
 * The backend materializes every event into SQL tables, so the whole state comes in one request instead of paging
 * through the event log. Null when the server has nothing for this group.
 */
async function fetchSnapshot(
  backendUrl: string,
  groupId: string,
): Promise<{ state: AppState; timestamp: number; cursor: number } | null> {
  const response = await fetch(`${backendUrl}/sync/snapshot`, {
    headers: { 'X-Sync-Group-ID': groupId },
  });
  if (!response.ok) throw new Error(`Sync snapshot failed: ${response.status} ${response.statusText}`);

  const snapshot = await response.json();
  if (!snapshot.accounts?.length) return null;
  const byId = <T extends { id: string }>(items: T[] | undefined): Record<string, T> =>
    Object.fromEntries((items || []).map((item) => [item.id, item]));
  return {
    state: {
      accounts: byId<Account>(snapshot.accounts),
      transactions: byId<Transaction>(
        ((snapshot.transactions || []) as Transaction[]).map((item) => withDates(item)),
      ),
      categories: byId<PersistedCategory>(snapshot.categories),
      projects: byId<PersistedProject>(snapshot.projects),
      asserts: byId<Assert>(snapshot.asserts),
      presets: byId<AccountPreset>(snapshot.presets),
    },
    timestamp: Number(snapshot.timestamp || 0),
    cursor: Number(snapshot.cursor || 0),
  };
}

/** Page size of `/sync/pull` on the backend. */
const PULL_PAGE = 2000;

function parseRemoteEvent(raw: any): AppEvent | null {
  if (typeof raw.payload !== 'string' || !raw.payload.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw.payload);
    if (!parsed || !parsed.type || parsed.payload === undefined) return null;
    return {
      eventId: raw.eventId,
      deviceId: raw.deviceId || parsed.deviceId,
      counter: Number(raw.counter ?? parsed.counter ?? 0),
      timestamp: Number(raw.timestamp ?? parsed.timestamp ?? Date.now()),
      type: parsed.type,
      payload: parsed.payload,
    };
  } catch {
    return null; // malformed
  }
}

export async function syncWithBackend(
  backendUrl: string,
  groupId: string,
  currentState: AppState,
  wait = false,
): Promise<{ state: AppState; pushed: number; pulled: number; eventCount: number; rebuilt: boolean }> {
  const db = await getDB();
  const meta = async (key: string) => (await db.get('meta', key))?.value;
  const lastPushed = Number((await meta('lastPushedTimestamp')) || 0);

  // Only this device's own events: pulled ones are on the server already, and their timestamps (another clock) must
  // not move the push cursor past an own event.
  const deviceId = await getDeviceId();
  const unsent = (after: number, events: AppEvent[]) =>
    events.filter((e) => e.deviceId === deviceId && e.timestamp > after).sort(byTime);
  const toPush = unsent(lastPushed, await db.getAllFromIndex('events', 'by-timestamp', IDBKeyRange.lowerBound(lastPushed, true)));

  let pushed = 0;
  if (toPush.length > 0) {
    // Push in chunks of 1000 events
    const CHUNK = 1000;
    for (let i = 0; i < toPush.length; i += CHUNK) {
      const slice = toPush.slice(i, i + CHUNK).map((e) => ({
        eventId: e.eventId,
        deviceId: e.deviceId,
        counter: e.counter,
        timestamp: e.timestamp,
        type: e.type,
        payload: JSON.stringify(e),
      }));

      const res = await fetch(`${backendUrl}/sync/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sync-Group-ID': groupId,
        },
        body: JSON.stringify({ events: slice }),
      });

      if (!res.ok) throw new Error(`Sync push failed: ${res.status} ${res.statusText}`);
      pushed += slice.length;
    }

    await db.put('meta', { key: 'lastPushedTimestamp', value: toPush[toPush.length - 1]!.timestamp });
  }

  // After the push, so the snapshot already contains what this device had not sent.
  const snapshot = (await meta(REBUILT_KEY)) ? null : await fetchSnapshot(backendUrl, groupId);

  // Pull new events from backend. The server returns at most PULL_PAGE events per request, so keep pulling until
  // a page comes back short. Prefer the server row cursor (`cursor`, exclusive): it is assigned by the server, so it
  // neither re-sends the last event nor depends on device clocks. The timestamp cursor (`since`, inclusive) is only
  // used until we have seen a row id.
  const remoteEvents: AppEvent[] = [];
  let maxRemoteTs = snapshot ? snapshot.timestamp : Number((await meta('lastServerTimestamp')) || 0);
  let maxRowId = snapshot ? snapshot.cursor : Number((await meta('lastServerRowId')) || 0);

  for (let page = 0; ; page++) {
    const since = maxRemoteTs;
    const rowCursor = maxRowId;
    const waitParam = wait && page === 0 ? '&wait=true' : '';
    const query = rowCursor > 0 ? `cursor=${rowCursor}` : `since=${since}`;
    const pullRes = await fetch(`${backendUrl}/sync/pull?${query}${waitParam}`, {
      headers: { 'X-Sync-Group-ID': groupId },
    });

    if (!pullRes.ok) {
      throw new Error(`Sync pull failed: ${pullRes.status} ${pullRes.statusText}`);
    }

    const pullData = (await pullRes.json()) as { events: any[] };
    const events = pullData.events || [];
    for (const raw of events) {
      if (typeof raw.timestamp === 'number' && raw.timestamp > maxRemoteTs) {
        maxRemoteTs = raw.timestamp;
      }
      if (typeof raw.serverRowId === 'number' && raw.serverRowId > maxRowId) {
        maxRowId = raw.serverRowId;
      }
      const ev = parseRemoteEvent(raw);
      if (ev) remoteEvents.push(ev);
    }

    // A short page is the last one. A full page that did not move the cursor (more than a page of events with
    // one timestamp, on the `since` path) cannot be paged further, so stop instead of asking for it forever.
    if (events.length < PULL_PAGE) break;
    if (rowCursor > 0 ? maxRowId === rowCursor : maxRemoteTs === since) break;
  }

  const base = snapshot?.state ?? currentState;
  const result = await writeAtomically(async (tx) => {
    const events = tx.objectStore('events');
    const metaStore = tx.objectStore('meta');
    const current = snapshot ? { state: base, stored: false } : await storedState(tx, base);
    const { state } = current;
    let pulled = snapshot ? Object.keys(snapshot.state.transactions).length : 0;
    let rev: Rev | null = null;

    // Everything in the order of the server log, this device's own events too: the last one on the server wins here
    // as well, also when another device changed the same entry in between.
    for (const ev of remoteEvents) {
      if ((await events.getKey(ev.eventId)) === undefined) pulled++;
      void events.put(ev);
      applyEventMutable(state, ev);
    }
    if (snapshot || remoteEvents.length > 0) {
      // Changes made here during this sync are not on the server yet; they stay on top.
      const pushedUntil = Number((await metaStore.get('lastPushedTimestamp'))?.value || 0);
      const later = await events.index('by-timestamp').getAll(IDBKeyRange.lowerBound(pushedUntil, true));
      const onTop = unsent(pushedUntil, later);
      for (const ev of onTop) applyEventMutable(state, ev);
      rev = await putState(tx, state, current.stored ? [...remoteEvents, ...onTop] : null, maxRowId);
      void metaStore.put({ key: 'lastServerTimestamp', value: maxRemoteTs });
      void metaStore.put({ key: 'lastServerRowId', value: maxRowId });
    }
    if (snapshot) void metaStore.put({ key: REBUILT_KEY, value: true });
    return { state, rev, pulled, eventCount: await events.count() };
  }, true);

  const { rev, ...synced } = result;
  if (rev) {
    memory = { rev, state: synced.state };
    announceLocalChange();
  }
  return { ...synced, pushed, rebuilt: snapshot !== null };
}

/**
 * Long poll: resolves once the server has events this device has not pulled yet (true) or the server-side wait
 * timed out (false). Does not touch local state - the caller runs a regular `syncWithBackend` afterwards.
 */
export async function waitForRemoteEvents(
  backendUrl: string,
  groupId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const db = await getDB();
  const rowId = Number((await db.get('meta', 'lastServerRowId'))?.value || 0);
  const since = Number((await db.get('meta', 'lastServerTimestamp'))?.value || 0);
  // Without a row cursor `since` is inclusive and answers immediately; the sync that follows records a row id,
  // so from the next round on the request really waits.
  const query = rowId > 0 ? `cursor=${rowId}` : `since=${since}`;
  const res = await fetch(`${backendUrl}/sync/pull?${query}&wait=true`, {
    headers: { 'X-Sync-Group-ID': groupId },
    signal,
  });
  if (!res.ok) throw new Error(`Sync pull failed: ${res.status} ${res.statusText}`);
  const data = (await res.json()) as { events?: unknown[] };
  return (data.events?.length ?? 0) > 0;
}
