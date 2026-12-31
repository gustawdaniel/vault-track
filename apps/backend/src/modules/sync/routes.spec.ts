import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulttrack-routes-'));
const GROUP_ID = 'a'.repeat(64);
const headers = { 'x-sync-group-id': GROUP_ID };

describe('sync routes', () => {
    let app: FastifyInstance;
    let db: typeof import('../../db/client').db;

    beforeAll(async () => {
        process.env.DATABASE_URL = `file:${path.join(dir, 'test.db')}`; // read when db/client is imported
        ({ db } = await import('../../db/client'));
        const { syncRoutes } = await import('./routes');
        app = Fastify();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        await app.register(syncRoutes);
        // more than a page of encrypted events of the first version, older than everything else
        await db.execute({
            sql: `
                WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2100)
                INSERT INTO events (group_id, event_id, device_id, counter, timestamp, payload)
                SELECT ?, 'old' || i, 'old', i, i, 'U2FsdGVk' FROM n
            `,
            args: [GROUP_ID],
        });
        await app.inject({
            method: 'POST', url: '/push', headers,
            payload: { events: [{ eventId: 'e1', deviceId: 'web-1', counter: 1, timestamp: 5000, type: 'ACCOUNT_CREATED', payload: { id: 'A', name: 'A', currency: 'PLN' } }] },
        });
    });

    afterAll(async () => {
        await app?.close();
        db?.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('pull does not end at a page of unreadable events', async () => {
        for (const url of ['/pull?since=0', '/pull?cursor=1']) {
            const { events } = (await app.inject({ url, headers })).json();
            expect(events.map((e: any) => e.eventId)).toEqual(['e1']);
        }
    });

    it('snapshot tells the row to continue the pull from', async () => {
        const snapshot = (await app.inject({ url: '/snapshot', headers })).json();
        expect(snapshot.accounts).toHaveLength(1);
        expect(snapshot.cursor).toBeGreaterThan(2100);
        const { events } = (await app.inject({ url: `/pull?cursor=${snapshot.cursor}`, headers })).json();
        expect(events).toEqual([]);
    });

    it('rejects missing or non-64-hex x-sync-group-id headers', async () => {
        for (const bad of ['', 'short', 'g'.repeat(64), 'A'.repeat(64)]) {
            const res = await app.inject({ url: '/pull?since=0', headers: { 'x-sync-group-id': bad } });
            expect(res.statusCode).toBe(400);
        }
    });

    it('caps concurrent /pull?wait=true waiters per group and cleans up after wake', async () => {
        const { MAX_WAITERS_PER_GROUP } = await import('./routes');
        const { notifySyncClients } = await import('./notify');
        const waitGroup = 'b'.repeat(64);
        const waitHeaders = { 'x-sync-group-id': waitGroup };

        // Start MAX_WAITERS_PER_GROUP long-polling waiters
        const pending = Array.from({ length: MAX_WAITERS_PER_GROUP }, () =>
            app.inject({ url: '/pull?since=999999&wait=true', headers: waitHeaders }),
        );
        // Let waiters register
        await new Promise((r) => setTimeout(r, 30));

        // Next waiter for the same group should be rejected with 429
        const overflow = await app.inject({ url: '/pull?since=999999&wait=true', headers: waitHeaders });
        expect(overflow.statusCode).toBe(429);

        // Wake all waiters and verify they complete cleanly
        notifySyncClients(waitGroup);
        const responses = await Promise.all(pending);
        expect(responses.every((r) => r.statusCode === 200)).toBe(true);

        // After cleanup, a new waiter can connect again
        const afterWake = app.inject({ url: '/pull?since=999999&wait=true', headers: waitHeaders });
        await new Promise((r) => setTimeout(r, 20));
        notifySyncClients(waitGroup);
        expect((await afterWake).statusCode).toBe(200);
    });
});
