import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulttrack-routes-'));
const headers = { 'x-sync-group-id': 'g' };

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
        await db.execute(`
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2100)
            INSERT INTO events (group_id, event_id, device_id, counter, timestamp, payload)
            SELECT 'g', 'old' || i, 'old', i, i, 'U2FsdGVk' FROM n
        `);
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
});
