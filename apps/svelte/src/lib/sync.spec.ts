import 'fake-indexeddb/auto';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppEvent, AppState } from './types';

type Sync = typeof import('./sync');
type Row = { serverRowId: number; eventId: string; deviceId: string; counter: number; timestamp: number; payload: string };

let sync: Sync;
let log: Row[];
let onPull: (() => Promise<unknown>) | null;

const tx = (id: string, amount = -10) => ({ id, accountId: 'A', amount, date: '2026-12-01' });

function serverEvent(eventId: string, type: AppEvent['type'], payload: unknown, deviceId = 'other', timestamp = Date.now()) {
  if (log.some((row) => row.eventId === eventId)) return;
  log.push({ serverRowId: log.length + 1, eventId, deviceId, counter: 1, timestamp, payload: JSON.stringify({ type, payload }) });
}

/** The state of the server: its log replayed in row order. */
function serverState(): AppState {
  const state = sync.createEmptyState();
  for (const row of log) sync.applyEventMutable(state, JSON.parse(row.payload));
  return state;
}

/** Opens the app again on the same database, like after the phone killed the tab. */
async function restart(): Promise<AppState> {
  vi.resetModules();
  sync = await import('./sync');
  return (await sync.loadInitialState()).state;
}

const run = (state: AppState) => sync.syncWithBackend('http://server', 'g', state);
const amounts = (state: AppState) => Object.fromEntries(Object.values(state.transactions).map((t) => [t.id, t.amount]));

beforeEach(async () => {
  log = [];
  onPull = null;
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('fetch', async (input: string, init?: { body: string }) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/push')) {
      for (const e of JSON.parse(init!.body).events) {
        const event = JSON.parse(e.payload);
        serverEvent(e.eventId, event.type, event.payload, e.deviceId, e.timestamp);
      }
      return Response.json({ success: true });
    }
    if (url.pathname.endsWith('/snapshot')) {
      const state = serverState();
      const lists = Object.fromEntries(Object.entries(state).map(([key, items]) => [key, Object.values(items)]));
      return Response.json({ ...lists, timestamp: Math.max(0, ...log.map((r) => r.timestamp)), cursor: log.length });
    }
    const cursor = Number(url.searchParams.get('cursor') || 0);
    const events = log.filter((row) => row.serverRowId > cursor);
    await onPull?.();
    return Response.json({ events });
  });
  await restart();
  serverEvent('acc', 'ACCOUNT_CREATED', { id: 'A', name: 'A', currency: 'PLN' });
  serverEvent('t1', 'TRANSACTION_ADDED', tx('t1'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('a sync cut off while writing loses nothing: the next one pulls the same events again', async () => {
  const { state } = await run(sync.createEmptyState());
  serverEvent('t2', 'TRANSACTION_ADDED', tx('t2'));

  const put = IDBObjectStore.prototype.put;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: any, value: any, key?: any) {
    if (value?.key === 'tail') throw new Error('tab killed');
    return put.call(this, value, key);
  });
  await expect(run(state)).rejects.toThrow('tab killed');
  spy.mockRestore();

  const after = await run(await restart());
  expect(after.pulled).toBe(1);
  expect(amounts(after.state)).toEqual({ t1: -10, t2: -10 });
});

it('a device that lost events before is rebuilt once, and keeps what it had not sent', async () => {
  // as left by the old version: the state misses t1, its event is stored and the cursor is past it
  const db = await new Promise<IDBDatabase>((resolve) => {
    void sync.saveSnapshotCache({ ...sync.createEmptyState(), accounts: { A: { id: 'A', name: 'A', currency: 'PLN' } as any } }).then(() => {
      const open = indexedDB.open('vaulttrack-v2-db');
      open.onsuccess = () => resolve(open.result);
    });
  });
  const old = db.transaction(['events', 'meta'], 'readwrite');
  old.objectStore('events').put({ eventId: 't1', deviceId: 'other', counter: 1, timestamp: 1, type: 'TRANSACTION_ADDED', payload: tx('t1') });
  old.objectStore('meta').put({ key: 'lastServerRowId', value: 2 });
  await new Promise((resolve) => (old.oncomplete = resolve));

  const { nextState } = await sync.recordEvents(await restart(), [{ type: 'TRANSACTION_ADDED', payload: tx('mine', -3) }]);
  expect(amounts(nextState)).toEqual({ mine: -3 });
  const first = await run(nextState);
  expect(first.rebuilt).toBe(true);
  expect(amounts(first.state)).toEqual({ t1: -10, mine: -3 });
  expect((await run(first.state)).rebuilt).toBe(false);
});

it('ends with the state of the server when another device changed the same entry first', async () => {
  const { state } = await run(sync.createEmptyState());
  serverEvent('remote', 'TRANSACTION_UPDATED', tx('t1', -20));
  const { nextState } = await sync.recordEvents(state, [{ type: 'TRANSACTION_UPDATED', payload: tx('t1', -30) }]);
  const after = await run(nextState);
  expect(amounts(after.state)).toEqual({ t1: -30 });
  expect(amounts(serverState())).toEqual({ t1: -30 });
});

it('keeps a change made while a sync is running', async () => {
  const { state } = await run(sync.createEmptyState());
  serverEvent('remote', 'TRANSACTION_UPDATED', tx('t1', -20));
  onPull = async () => {
    onPull = null;
    await sync.recordEvents(state, [{ type: 'TRANSACTION_UPDATED', payload: tx('t1', -40) }]);
  };
  const during = await run(state);
  expect(amounts(during.state)).toEqual({ t1: -40 });
  await run(during.state);
  expect(amounts(serverState())).toEqual({ t1: -40 });
});

it('sends an own change also after pulling an event from a clock that runs ahead', async () => {
  serverEvent('future', 'TRANSACTION_ADDED', tx('t2'), 'other', Date.now() + 3_600_000);
  const { state } = await run(sync.createEmptyState());
  serverEvent('future2', 'TRANSACTION_ADDED', tx('t3'), 'other', Date.now() + 3_600_000);
  const pulled = await run(state);
  await run(pulled.state);
  const { nextState } = await sync.recordEvents(pulled.state, [{ type: 'TRANSACTION_ADDED', payload: tx('mine') }]);
  expect((await run(nextState)).pushed).toBe(1);
});

it('a small change does not write the whole snapshot again, and survives a restart', async () => {
  const { state } = await run(sync.createEmptyState());
  const keys: string[] = [];
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: any, value: any, key?: any) {
    if (value?.key) keys.push(value.key);
    return put.call(this, value, key);
  });
  const { nextState } = await sync.recordEvents(state, [{ type: 'TRANSACTION_ADDED', payload: tx('mine', -5) }]);
  await run(nextState);
  expect(keys).not.toContain('snapshot');
  expect(amounts(state)).toEqual({ t1: -10 }); // the state on the screen is not edited behind its back
  expect(amounts(await restart())).toEqual({ t1: -10, mine: -5 });
});

it('folds a long tail into the snapshot', async () => {
  let { state } = await run(sync.createEmptyState());
  for (let i = 0; i < 4; i++) {
    const items = Array.from({ length: 100 }, (_, k) => ({ type: 'TRANSACTION_ADDED' as const, payload: tx(`n${i}-${k}`) }));
    state = (await sync.recordEvents(state, items)).nextState;
  }
  expect(Object.keys((await restart()).transactions)).toHaveLength(401);
});

it('sees what another tab wrote', async () => {
  const { state } = await run(sync.createEmptyState());
  const first = sync;
  const other = await restart();
  await sync.recordEvents(other, [{ type: 'TRANSACTION_ADDED', payload: tx('other-tab') }]);
  const { nextState } = await first.recordEvents(state, [{ type: 'TRANSACTION_ADDED', payload: tx('this-tab') }]);
  expect(Object.keys(nextState.transactions).sort()).toEqual(['other-tab', 't1', 'this-tab']);
  expect(Object.keys((await restart()).transactions).sort()).toEqual(['other-tab', 't1', 'this-tab']);
});

it('a tab in the background leaves the database free and catches up later', async () => {
  const { state } = await run(sync.createEmptyState());
  serverEvent('t2', 'TRANSACTION_ADDED', tx('t2'));
  sync.setInBackground(true);
  await expect(run(state)).rejects.toBeInstanceOf(sync.InBackgroundError);
  expect(amounts(await (async () => (await sync.loadInitialState()).state)())).toEqual({ t1: -10 });
  sync.setInBackground(false);
  expect(amounts((await run(state)).state)).toEqual({ t1: -10, t2: -10 });
});

it('going to the background cuts off a sync that is writing', async () => {
  const { state } = await run(sync.createEmptyState());
  serverEvent('t2', 'TRANSACTION_ADDED', tx('t2'));
  const put = IDBObjectStore.prototype.put;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: any, value: any, key?: any) {
    const request = put.call(this, value, key);
    if (value?.key === 'tail') sync.setInBackground(true);
    return request;
  });
  await expect(run(state)).rejects.toBeInstanceOf(sync.InBackgroundError);
  spy.mockRestore();
  sync.setInBackground(false);
  expect(amounts((await run(await restart())).state)).toEqual({ t1: -10, t2: -10 });
});

it('a save says so when another tab holds the database, and saves nothing', async () => {
  const { state } = await run(sync.createEmptyState());
  const db = await new Promise<IDBDatabase>((resolve) => {
    const open = indexedDB.open('vaulttrack-v2-db');
    open.onsuccess = () => resolve(open.result);
  });
  const held = db.transaction('meta', 'readwrite');
  let hold = true;
  const spin = () => { if (hold) held.objectStore('meta').get('x').onsuccess = spin; };
  spin();
  await expect(sync.recordEvents(state, [{ type: 'TRANSACTION_ADDED', payload: tx('mine') }])).rejects.toThrow('inna otwarta karta');
  hold = false;
  expect(amounts(await restart())).toEqual({ t1: -10 });
}, 15000);

it('notices what a tab with an older version pulled', async () => {
  const { state } = await run(sync.createEmptyState());
  const db = await new Promise<IDBDatabase>((resolve) => {
    const open = indexedDB.open('vaulttrack-v2-db');
    open.onsuccess = () => resolve(open.result);
  });
  const old = db.transaction('meta', 'readwrite');
  old.objectStore('meta').put({ key: 'snapshot', value: { ...state, transactions: { ...state.transactions, old: tx('old') } } });
  old.objectStore('meta').put({ key: 'lastServerRowId', value: 9 });
  await new Promise((resolve) => (old.oncomplete = resolve));
  expect(Object.keys((await sync.loadInitialState()).state.transactions).sort()).toEqual(['old', 't1']);
});

it('rejects stale batch edits before any event is persisted', async () => {
  const { state } = await run(sync.createEmptyState());
  await expect(sync.recordEvents(state, [{ type:'TRANSACTION_UPDATED', payload:{...tx('t1'),category:'New'} }],
    () => { throw new Error('conflict'); })).rejects.toThrow('conflict');
  expect((await restart()).transactions.t1?.category).not.toBe('New');
});

it('keeps category metadata and account fields after sync and restart', async () => {
  const category = { id:'c1', category:'Transport', description:'Train', keywords:['train'] };
  const account = {id:'A', name:'A', currency:'PLN', iban:'PL000000', notes:'Local', accountNumber:'0123'};
  serverEvent('c1','CATEGORY_UPDATED',category);
  serverEvent('a2','ACCOUNT_UPDATED',account);
  await run(sync.createEmptyState());
  const restored = await restart();
  expect(restored.categories.c1).toEqual(category);
  expect(restored.accounts.A).toEqual(account);
});
