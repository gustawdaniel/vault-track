import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulttrack-agents-'));
const file = path.join(dir, 'test.db');
const ME = '1'.repeat(64);
const VICTIM = '2'.repeat(64);
const LIMITS = '3'.repeat(64);

describe('MCP for agents', () => {
    let app: FastifyInstance;
    let db: typeof import('../../db/client').db;
    let sandbox: typeof import('./sandbox').querySandbox;
    let origin: string;
    let mine: string;
    let readOnly: string;
    let theirs: string;

    const makeKey = async (group: string, scope: string) =>
        (await app.inject({ method: 'POST', url: '/api/agents/keys', headers: { 'x-sync-group-id': group }, payload: { name: 'claude', scope } })).json().key as string;
    // over a real socket: the MCP transport writes to it directly
    const rpc = async (key: string, method: string, params: object) => {
        const res = await fetch(`${origin}/mcp`, {
            method: 'POST',
            headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        return { statusCode: res.status, body: await res.json() as any };
    };
    const call = async (key: string, name: string, args: object = {}) => {
        const { result, error } = (await rpc(key, 'tools/call', { name, arguments: args })).body;
        if (error || result.isError) throw new Error(error?.message ?? result.content[0].text);
        return JSON.parse(result.content[0].text);
    };
    const sql = async (key: string, query: string) => (await call(key, 'query', { sql: query })).rows;
    const push = (group: string, events: Array<[string, any]>) => app.inject({
        method: 'POST', url: '/api/sync/push', headers: { 'x-sync-group-id': group },
        payload: { events: events.map(([type, payload], i) => ({ eventId: `${type}-${payload.id}`, deviceId: 'web-1', counter: i, timestamp: 1000 + i, type, payload })) },
    });
    /** What a phone would have: the log replayed. */
    const replay = async (group: string) => {
        const { events } = (await app.inject({ url: '/api/sync/pull?since=0', headers: { 'x-sync-group-id': group } })).json();
        const state = new Map<string, any>();
        for (const row of events.sort((a: any, b: any) => a.serverRowId - b.serverRowId)) {
            const { type, payload } = JSON.parse(row.payload);
            if (type.endsWith('_DELETED')) state.delete(payload.id);
            else state.set(payload.id, payload);
        }
        return state;
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = `file:${file}`; // read when db/client is imported
        ({ db } = await import('../../db/client'));
        ({ querySandbox: sandbox } = await import('./sandbox'));
        const { syncRoutes } = await import('../sync/routes');
        const { connectorRoutes } = await import('../connectors/routes');
        const { agentKeyRoutes, mcpRoutes } = await import('./routes');
        app = Fastify();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        await app.register(syncRoutes, { prefix: '/api/sync' });
        await app.register(connectorRoutes, { prefix: '/api/connectors' });
        await app.register(agentKeyRoutes, { prefix: '/api/agents/keys' });
        await app.register(mcpRoutes);
        origin = await app.listen({ port: 0, host: '127.0.0.1' });
        await push(ME, [
            ['ACCOUNT_CREATED', { id: 'A', name: 'Bank', currency: 'PLN', order: 0 }],
            ['ACCOUNT_CREATED', { id: 'B', name: 'Euro', currency: 'EUR', order: 1 }],
            ['CATEGORY_CREATED', { id: 'c1', category: 'Food', color: '#111' }],
            ['CATEGORY_CREATED', { id: 'c2', category: 'Food:Lunch', color: '#111' }],
            ['TRANSACTION_ADDED', { id: 't1', accountId: 'A', account: 'Bank', amount: 100, date: '2026-12-01', payee: 'Salary' }],
            ['TRANSACTION_ADDED', { id: 't2', accountId: 'A', account: 'Bank', amount: -30, date: '2026-12-02', payee: 'Shop', category: 'Food:Lunch/Trip' }],
            ['ASSERT_CREATED', { id: 'a1', accountId: 'A', date: '2026-12-02', value: 60 }],
        ]);
        await push(VICTIM, [
            ['ACCOUNT_CREATED', { id: 'V', name: 'Secret account', currency: 'PLN' }],
            ['TRANSACTION_ADDED', { id: 'v1', accountId: 'V', account: 'Secret account', amount: 999, date: '2026-12-01', payee: 'Secret payee' }],
        ]);
        mine = await makeKey(ME, 'full');
        readOnly = await makeKey(ME, 'read');
        theirs = await makeKey(VICTIM, 'full');
    });

    afterAll(async () => {
        await app?.close();
        db?.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('refuses a missing, wrong or revoked key, and the sync key itself', async () => {
        for (const key of ['', 'vt_wrong', ME]) expect((await rpc(key, 'tools/list', {})).statusCode).toBe(401);
        const temporary = await makeKey(ME, 'full');
        const headers = { 'x-sync-group-id': ME };
        const { keys } = (await app.inject({ url: '/api/agents/keys', headers })).json();
        const { id } = keys.find((k: any) => temporary.startsWith(k.prefix));
        expect(JSON.stringify(keys)).not.toContain(temporary);
        expect((await app.inject({ method: 'DELETE', url: `/api/agents/keys/${id}`, headers: { 'x-sync-group-id': VICTIM } })).statusCode).toBe(404);
        expect((await rpc(temporary, 'tools/list', {})).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url: `/api/agents/keys/${id}`, headers })).statusCode).toBe(200);
        expect((await rpc(temporary, 'tools/list', {})).statusCode).toBe(401);
    });

    it('a key expires, and one that calls too often waits', async () => {
        const headers = { 'x-sync-group-id': LIMITS };
        const { id, key } = (await app.inject({ method: 'POST', url: '/api/agents/keys', headers, payload: { name: 'x', scope: 'read', days: 90 } })).json();
        const { keys } = (await app.inject({ url: '/api/agents/keys', headers })).json();
        expect(Math.round((keys[0].expiresAt - Date.now()) / 86_400_000)).toBe(90);
        const unlimited = (await app.inject({ url: '/api/agents/keys', headers: { 'x-sync-group-id': ME } })).json().keys;
        expect(unlimited.every((k: any) => k.expiresAt === null)).toBe(true); // unless asked
        const { CALLS_PER_MINUTE } = await import('./routes');
        const codes: number[] = [];
        for (let i = 0; i <= CALLS_PER_MINUTE; i++) codes.push((await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}`, 'content-type': 'text/x-nothing' }, payload: 'x' })).statusCode);
        expect(codes.at(-2)).toBe(415); // authorized, then refused for its body
        expect(codes.at(-1)).toBe(429);
        expect((await rpc(mine, 'tools/list', {})).statusCode).toBe(200); // other keys are not affected
        await db.execute({ sql: `UPDATE agent_keys SET expires_at = ? WHERE id = ?`, args: [Date.now() - 1, id] });
        expect((await rpc(key, 'tools/list', {})).statusCode).toBe(401);
    });

    it('a read key has no tool that writes', async () => {
        const { tools } = (await rpc(readOnly, 'tools/list', {})).body.result;
        expect(tools.map((t: any) => t.name).sort()).toEqual(['bank_status', 'history', 'list_accounts', 'query', 'reconcile']);
        expect(tools.every((t: any) => t.annotations.readOnlyHint)).toBe(true);
        await expect(call(readOnly, 'delete_transactions', { ids: ['t1'] })).rejects.toThrow();
    });

    it('SQL sees only the rows of its own group', async () => {
        expect(await sql(mine, 'SELECT count(*) AS n FROM transactions')).toEqual([{ n: 2 }]);
        for (const table of ['accounts', 'transactions', 'categories', 'projects', 'asserts']) {
            expect(JSON.stringify(await sql(mine, `SELECT * FROM ${table}`))).not.toMatch(/Secret|victim/);
        }
        expect(await sql(theirs, 'SELECT id FROM transactions')).toEqual([{ id: 'v1' }]);
        await expect(sql(mine, 'SELECT group_id FROM transactions')).rejects.toThrow(/no such column/);
        for (const table of ['events', 'agent_keys', 'users', 'connector_links']) {
            await expect(sql(mine, `SELECT * FROM ${table}`)).rejects.toThrow(/no such table/);
        }
    });

    it('SQL cannot leave the sandbox, write, or run forever', async () => {
        for (const query of [
            `ATTACH DATABASE '${file}' AS real`,
            `VACUUM INTO '${path.join(dir, 'copy.db')}'`,
            `SELECT load_extension('/tmp/x.so')`,
            `DELETE FROM transactions`,
            `UPDATE transactions SET amount = 0`,
            `INSERT INTO accounts (id) VALUES ('x')`,
            `CREATE TABLE x (y)`,
            `PRAGMA database_list`,
            `SELECT * FROM pragma_database_list`,
            `SELECT zeroblob(1000000)`,
            `SELECT RANDOMBLOB(1000000)`,
        ]) await expect(sql(mine, query), query).rejects.toThrow();
        expect(fs.existsSync(path.join(dir, 'copy.db'))).toBe(false);
        // a second statement is not run
        await sql(mine, 'SELECT 1; DELETE FROM transactions').catch(() => undefined);
        expect(await sql(mine, 'SELECT count(*) AS n FROM transactions')).toEqual([{ n: 2 }]);
        const endless = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n';
        await expect(sandbox(db, ME, endless, 500)).rejects.toThrow(/longer than/);
        // a flood of queries is refused, and what was accepted still answers
        const flood = await Promise.allSettled(Array.from({ length: 14 }, () => sandbox(db, ME, 'SELECT 1 AS x')));
        expect(flood.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    });

    it('ids of another group are not found by any tool', async () => {
        for (const [name, args] of [
            ['update_transactions', { transactions: [{ id: 'v1', amount: 0 }] }],
            ['delete_transactions', { ids: ['v1'] }],
            ['split_transaction', { id: 'v1', parts: [{ amount: 1 }, { amount: 998 }] }],
            ['add_transactions', { transactions: [{ account_id: 'V', amount: 1, date: '2026-12-01' }] }],
            ['import_transactions', { account_id: 'V', source: 'x', transactions: [{ date: '2026-12-01', amount: 1 }] }],
            ['save_account', { id: 'V', name: 'x' }],
            ['delete_account', { id: 'V', with_transactions: true }],
            ['save_asserts', { asserts: [{ account_id: 'V', date: '2026-12-01', value: 1 }] }],
        ] as const) await expect(call(mine, name, args), name).rejects.toThrow();
        expect((await call(mine, 'history', { id: 'v1' })).events).toEqual([]);
        const { batch_id } = await call(theirs, 'update_transactions', { transactions: [{ id: 'v1', memo: 'x' }] });
        await expect(call(mine, 'undo', { batch_id })).rejects.toThrow(/No such batch/);
        expect(await sql(theirs, 'SELECT id, amount, memo FROM transactions')).toEqual([{ id: 'v1', amount: 999, memo: 'x' }]);
    });

    it('fixes a failing assert, reaches the devices, and takes it all back', async () => {
        expect((await call(mine, 'reconcile')).failing).toMatchObject([{ id: 'a1', expected: 60, actual: 70, diff: 10 }]);
        const { batch_id, ids } = await call(mine, 'add_transactions', { transactions: [{ account_id: 'A', amount: -10, date: '2026-12-02', category: 'Food' }] });
        expect((await call(mine, 'reconcile')).failing).toEqual([]);
        expect((await replay(ME)).get(ids[0])).toMatchObject({ amount: -10, account: 'Bank' });

        await call(mine, 'update_transactions', { transactions: [{ id: ids[0], memo: 'later' }] });
        expect(await call(mine, 'undo', { batch_id })).toMatchObject({ restored: 0, changed_since: ids });
        const undone = await call(mine, 'undo', { batch_id, force: true });
        expect(undone.restored).toBe(1);
        expect((await replay(ME)).has(ids[0])).toBe(false);
        await call(mine, 'undo', { batch_id: undone.batch_id });
        expect((await replay(ME)).get(ids[0])).toMatchObject({ memo: 'later' });
        await call(mine, 'delete_transactions', { ids });
    });

    it('writes both sides of a transfer, and nothing when one row is wrong', async () => {
        const transfer = { account_id: 'A', amount: -43, date: '2026-12-03', transfer_to_account_id: 'B' };
        await expect(call(mine, 'add_transactions', { transactions: [{ account_id: 'A', amount: 1, date: '2026-12-03' }, transfer] })).rejects.toThrow(/transfer_amount/);
        expect(await sql(mine, 'SELECT count(*) AS n FROM transactions')).toEqual([{ n: 2 }]);
        const { batch_id } = await call(mine, 'add_transactions', { transactions: [{ ...transfer, transfer_amount: 10 }] });
        expect(await sql(mine, `SELECT account_id, amount, category FROM transactions WHERE date = '2026-12-03' ORDER BY account_id`)).toEqual([
            { account_id: 'A', amount: -43, category: '[Euro]' },
            { account_id: 'B', amount: 10, category: '[Bank]' },
        ]);
        await call(mine, 'save_account', { id: 'B', name: 'Wise' });
        expect(await sql(mine, `SELECT category FROM transactions WHERE amount = -43`)).toEqual([{ category: '[Wise]' }]);
        await call(mine, 'undo', { batch_id, force: true });
    });

    it('moves the day of a manual row, renames a category everywhere, splits a payment', async () => {
        await call(mine, 'update_transactions', { transactions: [{ id: 't2', date: '2026-12-05' }] });
        expect(await sql(mine, `SELECT ledger_day FROM transactions WHERE id = 't2'`)).toEqual([{ ledger_day: '2026-12-05' }]);
        expect(await call(mine, 'save_category', { id: 'c1', category: 'Eating' })).toMatchObject({ transactions_moved: 1, merged: false });
        expect(await sql(mine, `SELECT category FROM transactions WHERE id = 't2'`)).toEqual([{ category: 'Eating:Lunch/Trip' }]);
        expect(await sql(mine, `SELECT category FROM categories ORDER BY category`)).toEqual([{ category: 'Eating' }, { category: 'Eating:Lunch' }]);
        await expect(call(mine, 'split_transaction', { id: 't2', parts: [{ amount: -10 }, { amount: -10 }] })).rejects.toThrow(/add up/);
        const { ids } = await call(mine, 'split_transaction', { id: 't2', parts: [{ amount: -10 }, { amount: -20, category: 'Home' }] });
        expect(ids[0]).toBe('t2');
        expect(await sql(mine, `SELECT sum(amount) AS s, count(DISTINCT split_id) AS n FROM transactions WHERE split_id IS NOT NULL`)).toEqual([{ s: -30, n: 1 }]);
    });

    it('SQL and the event log end up the same', async () => {
        const log = await replay(ME);
        const rows = await sql(mine, `SELECT id, data_json FROM transactions UNION ALL SELECT id, data_json FROM accounts UNION ALL SELECT id, data_json FROM categories UNION ALL SELECT id, data_json FROM asserts`);
        expect(rows.map((r: any) => r.id).sort()).toEqual([...log.keys()].sort());
        for (const row of rows) expect(JSON.parse(row.data_json)).toMatchObject(JSON.parse(JSON.stringify(log.get(row.id))));
    });
});
