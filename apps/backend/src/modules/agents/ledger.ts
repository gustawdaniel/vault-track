import crypto from 'node:crypto';
import { Client } from '@libsql/client';
import { buildEventMaterializeStatements } from '../sync/materializer';
import { notifySyncClients } from '../sync/notify';

export type Kind = 'TRANSACTION' | 'ACCOUNT' | 'CATEGORY' | 'PROJECT' | 'ASSERT';
export interface Change {
    type: string;
    payload: any;
}

const TABLE: Record<Kind, string> = {
    TRANSACTION: 'transactions',
    ACCOUNT: 'accounts',
    CATEGORY: 'categories',
    PROJECT: 'projects',
    ASSERT: 'asserts',
};

const CRYPTO = ['BTC', 'ETH', 'SOL', 'DOGE'];

/** The same rounding as the app (apps/svelte/src/lib/engine.ts). */
export function roundMoney(value: number, currency: string): number {
    const scale = CRYPTO.includes(currency) ? 1e8 : 100;
    return Math.round(value * scale) / scale;
}

/** An id like the app makes: 11 hex characters. */
export const newId = () => crypto.randomBytes(6).toString('hex').slice(0, 11);

export async function loadAll(db: Client, groupId: string, kind: Kind): Promise<Map<string, any>> {
    const result = await db.execute({ sql: `SELECT id, data_json FROM ${TABLE[kind]} WHERE group_id = ?`, args: [groupId] });
    return new Map(result.rows.map((row: any) => [String(row.id), JSON.parse(String(row.data_json))]));
}

/** The entities with these ids; an unknown id is an error, so a batch is written whole or not at all. */
export async function loadByIds(db: Client, groupId: string, kind: Kind, ids: string[]): Promise<Map<string, any>> {
    const result = await db.execute({
        sql: `SELECT id, data_json FROM ${TABLE[kind]} WHERE group_id = ? AND id IN (SELECT value FROM json_each(?))`,
        args: [groupId, JSON.stringify(ids)],
    });
    const found = new Map(result.rows.map((row: any) => [String(row.id), JSON.parse(String(row.data_json))]));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) throw new Error(`Not found, nothing was changed: ${missing.slice(0, 10).join(', ')}`);
    return found;
}

/**
 * Writes changes as events, in one database transaction, and wakes the devices that wait for them. Every write of an
 * agent goes through here: a row changed in SQL without an event would never reach a phone. The batch id undoes it.
 */
export async function applyChanges(db: Client, groupId: string, agent: string, changes: Change[]): Promise<string | null> {
    if (changes.length === 0) return null;
    const batch = crypto.randomUUID();
    const timestamp = Date.now();
    const events = changes.map((change, index) => ({
        eventId: `agent:${batch}:${index}`,
        deviceId: `agent:${agent}`,
        counter: index + 1,
        timestamp,
        type: change.type,
        payload: change.payload,
    }));
    await db.batch(buildEventMaterializeStatements(groupId, events), 'write');
    notifySyncClients(groupId);
    return batch;
}

export async function undoBatch(db: Client, groupId: string, agent: string, batch: string, force: boolean) {
    // events of the first version are not JSON; CASE keeps json_extract away from them
    const ID = `CASE WHEN json_valid(payload) THEN json_extract(payload, '$.payload.id') END`;
    const prefix = `agent:${batch}:`;
    const rows = (await db.execute({
        sql: `SELECT rowid AS row, event_id, payload FROM events WHERE group_id = ? AND ${ID} IN (
                SELECT json_extract(payload, '$.payload.id') FROM events WHERE group_id = ? AND substr(event_id, 1, ?) = ?
              ) ORDER BY rowid`,
        args: [groupId, groupId, prefix.length, prefix],
    })).rows.map((row: any) => {
        const event = JSON.parse(String(row.payload));
        const kind = String(event.type).split('_')[0] as Kind;
        return { own: String(row.event_id).startsWith(prefix), kind, deleted: String(event.type).endsWith('_DELETED'), payload: event.payload };
    });
    const entities = new Map<string, typeof rows>();
    for (const row of rows) {
        const key = `${row.kind}:${row.payload.id}`;
        entities.set(key, [...(entities.get(key) ?? []), row]);
    }
    const changes: Change[] = [];
    const changedSince: string[] = [];
    for (const history of entities.values()) {
        const first = history.findIndex((row) => row.own);
        if (first < 0) continue; // another kind of entity with the same id
        const { kind, payload } = history[first]!;
        if (!force && !history[history.length - 1]!.own) {
            changedSince.push(String(payload.id));
            continue;
        }
        const before = history[first - 1];
        changes.push(
            before && !before.deleted
                ? { type: `${kind}_UPDATED`, payload: before.payload }
                : { type: `${kind}_DELETED`, payload: { id: payload.id } },
        );
    }
    if (entities.size === 0) throw new Error('No such batch');
    return { restored: changes.length, changed_since: changedSince, batch_id: await applyChanges(db, groupId, agent, changes) };
}

/** Balance of every account, and every assert against the balance at the end of its day (as lib/engine.ts counts it). */
export async function reconcile(db: Client, groupId: string) {
    const accounts = [...(await loadAll(db, groupId, 'ACCOUNT')).values()];
    const asserts = [...(await loadAll(db, groupId, 'ASSERT')).values()];
    const rows = (await db.execute({
        sql: `SELECT account_id, COALESCE(NULLIF(booking_date, ''), date) AS day, amount FROM transactions WHERE group_id = ? ORDER BY day`,
        args: [groupId],
    })).rows as any[];
    const byAccount = new Map<string, any[]>();
    for (const row of rows) {
        const list = byAccount.get(String(row.account_id));
        if (list) list.push(row);
        else byAccount.set(String(row.account_id), [row]);
    }
    const failing: any[] = [];
    const balances = accounts.map((account) => {
        const txs = byAccount.get(account.id) ?? [];
        let balance = 0;
        let i = 0;
        const own = asserts.filter((a) => a.accountId === account.id).sort((a, b) => (a.date < b.date ? -1 : 1));
        for (const a of own) {
            for (; i < txs.length && String(txs[i].day) <= a.date; i++) balance = roundMoney(balance + Number(txs[i].amount), account.currency);
            const diff = roundMoney(balance - a.value, account.currency);
            if (Math.abs(diff) >= 0.005) {
                failing.push({ id: a.id, account_id: account.id, account: account.name, currency: account.currency, date: a.date, expected: a.value, actual: balance, diff });
            }
        }
        for (; i < txs.length; i++) balance = roundMoney(balance + Number(txs[i].amount), account.currency);
        return { ...account, balance, transactions: txs.length, last_assert: own[own.length - 1]?.date ?? null };
    });
    balances.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    return { accounts: balances, failing };
}
