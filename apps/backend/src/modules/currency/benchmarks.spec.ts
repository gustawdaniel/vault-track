import { createClient } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { getCurrencyHistory, parseBigMacCsv, parseEurostatHicp, seedHistoricalBenchmarks } from './benchmarks';
import { buildEventMaterializeStatements, getMaterializedSnapshot } from '../sync/materializer';

async function makeDb() {
    const db = createClient({ url: 'file::memory:' });
    await db.execute(`CREATE TABLE exchange_rates (date TEXT NOT NULL, currency TEXT NOT NULL, rate REAL NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (date, currency))`);
    await db.execute(`CREATE TABLE benchmarks (date TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, source TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (date, metric))`);
    await db.execute(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, event_id TEXT NOT NULL, device_id TEXT NOT NULL, counter INTEGER NOT NULL, timestamp INTEGER NOT NULL, payload TEXT NOT NULL)`);
    await db.execute(`CREATE UNIQUE INDEX idx_events_unique ON events(group_id, event_id)`);
    await db.execute(`CREATE TABLE accounts (group_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, currency TEXT NOT NULL, description TEXT, "order" INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, external_id TEXT, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, id))`);
    await db.execute(`CREATE TABLE transactions (group_id TEXT NOT NULL, id TEXT NOT NULL, account_id TEXT NOT NULL, account TEXT NOT NULL, amount REAL NOT NULL, date TEXT NOT NULL, category TEXT, payee TEXT, memo TEXT, cleared_status TEXT, split_id TEXT, transfer_hash TEXT, hash TEXT, external_id TEXT, raw_source TEXT, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, executed_at TEXT, executed_at_precision TEXT, executed_at_source TEXT, booking_date TEXT, PRIMARY KEY (group_id, id))`);
    await db.execute(`CREATE TABLE categories (group_id TEXT NOT NULL, id TEXT NOT NULL, category TEXT NOT NULL, color TEXT, "order" INTEGER DEFAULT 0, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, id))`);
    await db.execute(`CREATE TABLE projects (group_id TEXT NOT NULL, id TEXT NOT NULL, project TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, id))`);
    await db.execute(`CREATE TABLE asserts (group_id TEXT NOT NULL, id TEXT NOT NULL, account_id TEXT NOT NULL, date TEXT NOT NULL, value REAL NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, id))`);
    await db.execute(`CREATE TABLE presets (group_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, "order" INTEGER DEFAULT 0, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, id))`);
    return db;
}

describe('benchmarks & presets', () => {
    it('parses The Economist Big Mac CSV for Poland', () => {
        const csv = [
            'date,iso_a3,currency_code,name,local_price,dollar_ex,dollar_price',
            '2024-01-01,USA,USD,United States,5.69,1,5.69',
            '2024-01-01,POL,PLN,Poland,20.14,4.01,5.02',
            '2024-07-01,POL,PLN,Poland,20.30,3.95,5.14',
        ].join('\n');
        expect(parseBigMacCsv(csv)).toEqual([
            { date: '2024-01-01', value: 20.14 },
            { date: '2024-07-01', value: 20.3 },
        ]);
    });

    it('parses Eurostat HICP JSON time series', () => {
        const json = {
            dimension: { time: { category: { index: { '2024-01': 0, '2024-02': 1 } } } },
            value: { '0': 145.8, '1': 146.3 },
        };
        expect(parseEurostatHicp(json)).toEqual([
            { date: '2024-01-01', value: 145.8 },
            { date: '2024-02-01', value: 146.3 },
        ]);
    });

    it('seeds historical benchmarks and returns monthly FX + benchmarks', async () => {
        const db = await makeDb();
        await db.execute(`INSERT INTO exchange_rates (date, currency, rate) VALUES ('2025-11-10', 'PLN', 4.05), ('2025-11-28', 'PLN', 4.01), ('2025-12-30', 'PLN', 3.96)`);
        const seeded = await seedHistoricalBenchmarks(db);
        expect(seeded).toBeGreaterThan(50);

        const history = await getCurrencyHistory(db);
        expect(history.rates['2025-11']?.PLN).toBe(4.01);
        expect(history.rates['2025-12']?.PLN).toBe(3.96);
        expect(history.benchmarks.CPI_PL.length).toBeGreaterThan(10);
        expect(history.benchmarks.WAGE_PL.length).toBeGreaterThan(10);
        expect(history.benchmarks.BIGMAC_PLN.length).toBeGreaterThan(10);
        expect(history.benchmarks.GOLD_PLN.length).toBeGreaterThan(10);
        expect(history.benchmarks.BTC_PLN.length).toBeGreaterThan(10);
    });

    it('materializes PRESET_CREATED, PRESET_UPDATED, PRESET_DELETED in snapshot', async () => {
        const db = await makeDb();
        const stmts = buildEventMaterializeStatements('g1', [
            { eventId: 'e1', deviceId: 'd1', counter: 1, timestamp: 100, type: 'PRESET_CREATED', payload: { id: 'p1', name: 'Prywatne', accountIds: ['a1', 'a2'], order: 0 } },
            { eventId: 'e2', deviceId: 'd1', counter: 2, timestamp: 101, type: 'PRESET_CREATED', payload: { id: 'p2', name: 'Spółka', accountIds: ['a3'], order: 1 } },
            { eventId: 'e3', deviceId: 'd1', counter: 3, timestamp: 102, type: 'PRESET_UPDATED', payload: { id: 'p1', name: 'Osobiste', accountIds: ['a1'], order: 0 } },
            { eventId: 'e4', deviceId: 'd1', counter: 4, timestamp: 103, type: 'PRESET_DELETED', payload: { id: 'p2' } },
        ]);
        await db.batch(stmts, 'write');
        const snap = await getMaterializedSnapshot(db, 'g1');
        expect(snap.presets).toEqual([{ id: 'p1', name: 'Osobiste', accountIds: ['a1'], order: 0 }]);
    });
});
