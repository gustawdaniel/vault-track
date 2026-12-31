import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { isAllowedCorsOrigin } from './utils/cors';
import { clearRevokedTokens, generateToken } from './utils/adminToken';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulttrack-security-'));

function buildMultipart(filename: string, contentType: string, content: Buffer) {
    const boundary = '----VaultTrackTestBoundary';
    const head = Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return {
        body: Buffer.concat([head, content, tail]),
        contentType: `multipart/form-data; boundary=${boundary}`,
    };
}

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);
const VALID_HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic')]);

describe('CORS allowlist', () => {
    it('allows trusted origins and blocks arbitrary origins in production', () => {
        const prodEnv = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;
        expect(isAllowedCorsOrigin(undefined, prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://vaulttrack.org', prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://www.vaulttrack.org', prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://admin.vaulttrack.org', prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://app.vaulttrack.org', prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('tauri://localhost', prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('http://tauri.localhost', prodEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://tauri.localhost', prodEnv)).toBe(true);

        expect(isAllowedCorsOrigin('https://evil.example', prodEnv)).toBe(false);
        expect(isAllowedCorsOrigin('http://localhost:3005', prodEnv)).toBe(false);
    });

    it('allows localhost in non-production and extra CORS_ORIGINS env entries', () => {
        const devEnv = { NODE_ENV: 'development', CORS_ORIGINS: 'https://preview.vaulttrack.org, https://staging.vaulttrack.org' } as NodeJS.ProcessEnv;
        expect(isAllowedCorsOrigin('http://localhost:3005', devEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://preview.vaulttrack.org', devEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://staging.vaulttrack.org', devEnv)).toBe(true);
        expect(isAllowedCorsOrigin('https://evil.example', devEnv)).toBe(false);
    });
});

describe('Image magic-byte sniffing', () => {
    it('detects supported image formats and rejects non-images', async () => {
        process.env.DATABASE_URL = `file:${path.join(dir, 'test.db')}`;
        const { sniffImageMime } = await import('./modules/receipts/routes');
        expect(sniffImageMime(VALID_JPEG)).toBe('image/jpeg');
        expect(sniffImageMime(VALID_PNG)).toBe('image/png');
        expect(sniffImageMime(VALID_WEBP)).toBe('image/webp');
        expect(sniffImageMime(VALID_HEIC)).toBe('image/heic');
        expect(sniffImageMime(Buffer.from('<html>not an image</html>'))).toBeNull();
        expect(sniffImageMime(Buffer.from('%PDF-1.7'))).toBeNull();
    });
});

describe('Security hardening integration', () => {
    let app: FastifyInstance;
    let db: typeof import('./db/client').db;
    let resetSyncRegisterRateLimit: () => void;
    let resetEnableBankingCaches: () => void;
    let ebKeyPath: string;

    beforeAll(async () => {
        process.env.DATABASE_URL = `file:${path.join(dir, 'test.db')}`;
        ({ db } = await import('./db/client'));
        const { initDB } = await import('./db/client');
        await initDB();

        const usersMod = await import('./modules/users/routes');
        resetSyncRegisterRateLimit = usersMod.resetSyncRegisterRateLimit;
        const { receiptsRoutes } = await import('./modules/receipts/routes');
        const { adminRoutes } = await import('./modules/admin/routes');
        const { currencyRoutes } = await import('./modules/currency/routes');
        const ebMod = await import('./modules/connectors/enablebanking.routes');
        resetEnableBankingCaches = ebMod.resetEnableBankingCaches;

        // Write a temporary RSA private key for Enable Banking tests
        const { privateKey } = crypto.generateKeyPairSync('rsa', {
            modulusLength: 2048,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        ebKeyPath = path.join(dir, 'eb-test.pem');
        fs.writeFileSync(ebKeyPath, privateKey);

        app = Fastify();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        await app.register(fastifyMultipart, { limits: { fileSize: 10_000_000, files: 1 } });
        await app.register(usersMod.usersRoutes, { prefix: '/api/users' });
        await app.register(receiptsRoutes, { prefix: '/api/receipts' });
        await app.register(adminRoutes, { prefix: '/api/admin' });
        await app.register(currencyRoutes, { prefix: '/api/currency' });
        await app.register(ebMod.enableBankingRoutes, { prefix: '/api/connectors/enablebanking' });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        clearRevokedTokens();
        resetSyncRegisterRateLimit();
        resetEnableBankingCaches();
    });

    afterAll(async () => {
        await app?.close();
        db?.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('validates syncGroupId format and rate limits new registrations per IP', async () => {
        const bad = await app.inject({
            method: 'POST',
            url: '/api/users/sync-register',
            payload: { syncGroupId: 'not-a-sha256' },
        });
        expect(bad.statusCode).toBe(400);

        const ids = Array.from({ length: 6 }, (_, i) => i.toString(16).repeat(64));
        for (let i = 0; i < 5; i++) {
            const res = await app.inject({
                method: 'POST',
                url: '/api/users/sync-register',
                payload: { syncGroupId: ids[i] },
            });
            expect(res.statusCode).toBe(200);
            expect(res.json().isNew).toBe(true);
        }

        // Re-registering an existing user still works without consuming quota
        const existing = await app.inject({
            method: 'POST',
            url: '/api/users/sync-register',
            payload: { syncGroupId: ids[0] },
        });
        expect(existing.statusCode).toBe(200);
        expect(existing.json().isNew).toBe(false);

        // 6th brand new ID from the same IP is rate-limited
        const blocked = await app.inject({
            method: 'POST',
            url: '/api/users/sync-register',
            payload: { syncGroupId: ids[5] },
        });
        expect(blocked.statusCode).toBe(429);
    });

    it('prevents TOCTOU receipt credit double-spend, validates MIME+magic, strips debug, and refunds on error', async () => {
        vi.stubEnv('GOOGLE_API_KEY', 'test-key');
        vi.stubEnv('NODE_ENV', 'production');
        const groupId = 'c'.repeat(64);
        await db.execute({ sql: 'INSERT INTO users (id, credits) VALUES (?, ?)', args: [groupId, 1] });

        // Rejects non-image MIME
        const textUpload = buildMultipart('a.txt', 'text/plain', Buffer.from('hello'));
        const badMime = await app.inject({
            method: 'POST',
            url: '/api/receipts/analyze',
            headers: { 'x-sync-group-id': groupId, 'content-type': textUpload.contentType },
            payload: textUpload.body,
        });
        expect(badMime.statusCode).toBe(400);

        // Rejects spoofed MIME (claims image/jpeg, body is HTML)
        const spoofUpload = buildMultipart('a.jpg', 'image/jpeg', Buffer.from('<html>evil</html>'));
        const badMagic = await app.inject({
            method: 'POST',
            url: '/api/receipts/analyze',
            headers: { 'x-sync-group-id': groupId, 'content-type': spoofUpload.contentType },
            payload: spoofUpload.body,
        });
        expect(badMagic.statusCode).toBe(400);

        // Concurrent requests with 1 credit: only 1 calls Gemini, others get 402
        let fetchCalls = 0;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            fetchCalls++;
            await new Promise((r) => setTimeout(r, 40));
            return new Response(
                JSON.stringify({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify({
                                    shop_name: 'Biedronka',
                                    date: '2026-12-31',
                                    receipt_total: 10.5,
                                    items: [{ product_name: 'Chleb', final_price: 10.5, raw_line_text: 'Chleb 10,50' }],
                                }),
                            }],
                        },
                    }],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        });

        const validUpload = buildMultipart('r.jpg', 'image/jpeg', VALID_JPEG);
        const [r1, r2, r3] = await Promise.all([
            app.inject({ method: 'POST', url: '/api/receipts/analyze', headers: { 'x-sync-group-id': groupId, 'content-type': validUpload.contentType }, payload: validUpload.body }),
            app.inject({ method: 'POST', url: '/api/receipts/analyze', headers: { 'x-sync-group-id': groupId, 'content-type': validUpload.contentType }, payload: validUpload.body }),
            app.inject({ method: 'POST', url: '/api/receipts/analyze', headers: { 'x-sync-group-id': groupId, 'content-type': validUpload.contentType }, payload: validUpload.body }),
        ]);

        const statuses = [r1.statusCode, r2.statusCode, r3.statusCode].sort();
        expect(statuses).toEqual([200, 402, 402]);
        expect(fetchCalls).toBe(1);

        const okBody = [r1, r2, r3].find((r) => r.statusCode === 200)!.json();
        expect(okBody.payee).toBe('Biedronka');
        expect(okBody.debug).toBeUndefined();

        // Refund credit when Gemini fails, and do not leak raw Gemini error text in production
        await db.execute({ sql: 'UPDATE users SET credits = 1 WHERE id = ?', args: [groupId] });
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('SECRET_UPSTREAM_QUOTA_TRACE', { status: 500 }));
        const failed = await app.inject({
            method: 'POST',
            url: '/api/receipts/analyze',
            headers: { 'x-sync-group-id': groupId, 'content-type': validUpload.contentType },
            payload: validUpload.body,
        });
        expect(failed.statusCode).toBe(500);
        expect(failed.body).not.toContain('SECRET_UPSTREAM_QUOTA_TRACE');
        const creditsAfter = await db.execute({ sql: 'SELECT credits FROM users WHERE id = ?', args: [groupId] });
        expect(creditsAfter.rows[0].credits).toBe(1);
    });

    it('locks down admin login fail-closed, preHandler early returns, logout revocation, and currency sync routes', async () => {
        // Fail closed when GOOGLE_CLIENT_ID / ADMIN_EMAIL missing
        vi.stubEnv('GOOGLE_CLIENT_ID', '');
        vi.stubEnv('ADMIN_EMAIL', '');
        const misconfigured = await app.inject({
            method: 'POST',
            url: '/api/admin/login',
            payload: { token: 'anything' },
        });
        expect(misconfigured.statusCode).toBe(503);

        // Unauthenticated requests to protected routes return 401 and do not execute handlers
        expect((await app.inject({ method: 'GET', url: '/api/users' })).statusCode).toBe(401);
        expect((await app.inject({ method: 'PUT', url: `/api/users/${'a'.repeat(64)}/credits`, payload: { credits: 999 } })).statusCode).toBe(401);
        expect((await app.inject({ method: 'POST', url: '/api/admin/query', payload: { query: 'SELECT 1' } })).statusCode).toBe(401);
        expect((await app.inject({ method: 'POST', url: '/api/currency/rates/sync' })).statusCode).toBe(401);
        expect((await app.inject({ method: 'POST', url: '/api/currency/benchmarks/sync' })).statusCode).toBe(401);

        // Authenticated admin works, then logout revokes token jti
        vi.stubEnv('ADMIN_EMAIL', 'admin@vaulttrack.org');
        vi.stubEnv('ADMIN_TOKEN_SECRET', 'super-secret-admin-key-for-tests');
        const token = generateToken('admin@vaulttrack.org');
        const auth = { authorization: `Bearer ${token}` };

        expect((await app.inject({ method: 'GET', url: '/api/admin/me', headers: auth })).json()).toEqual({
            loggedIn: true,
            email: 'admin@vaulttrack.org',
        });
        expect((await app.inject({ method: 'POST', url: '/api/admin/query', headers: auth, payload: { query: 'SELECT 1 AS ok' } })).statusCode).toBe(200);

        expect((await app.inject({ method: 'POST', url: '/api/admin/logout', headers: auth })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/api/admin/me', headers: auth })).json()).toEqual({ loggedIn: false });
        expect((await app.inject({ method: 'POST', url: '/api/admin/query', headers: auth, payload: { query: 'SELECT 1 AS ok' } })).statusCode).toBe(401);
    });

    it('hardens Enable Banking aspsps, connect redirectUrl, and callback replay protection', async () => {
        vi.stubEnv('ENABLE_BANKING_APP_ID', 'test-app-id');
        vi.stubEnv('ENABLE_BANKING_PRIVATE_KEY_PATH', ebKeyPath);
        vi.stubEnv('ENABLE_BANKING_REDIRECT_URL', 'https://api.vaulttrack.org/api/connectors/enablebanking/callback');

        const groupId = 'd'.repeat(64);
        await db.execute({
            sql: `INSERT INTO accounts (group_id, id, name, type, currency, data_json, updated_at)
                  VALUES (?, 'acc-1', 'Main', 'bank', 'PLN', '{}', ?)`,
            args: [groupId, Date.now()],
        });

        // /aspsps requires valid 64-hex x-sync-group-id
        expect((await app.inject({ method: 'GET', url: '/api/connectors/enablebanking/aspsps' })).statusCode).toBe(400);
        expect((await app.inject({ method: 'GET', url: '/api/connectors/enablebanking/aspsps', headers: { 'x-sync-group-id': 'bad' } })).statusCode).toBe(400);

        // /aspsps caches for 6 hours per country
        let ebCalls = 0;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            ebCalls++;
            if (url.includes('/aspsps')) {
                return new Response(JSON.stringify({ aspsps: [{ name: 'mBank', country: 'PL' }] }), { status: 200 });
            }
            if (url.includes('/sessions')) {
                return new Response(JSON.stringify({ session_id: 'sess-1', accounts: [{ uid: 'uid-1', currency: 'PLN' }] }), { status: 200 });
            }
            return new Response(JSON.stringify({ url: 'https://bank.example/auth' }), { status: 200 });
        });

        const aspsps1 = await app.inject({ method: 'GET', url: '/api/connectors/enablebanking/aspsps?country=PL', headers: { 'x-sync-group-id': groupId } });
        const aspsps2 = await app.inject({ method: 'GET', url: '/api/connectors/enablebanking/aspsps?country=pl', headers: { 'x-sync-group-id': groupId } });
        expect(aspsps1.statusCode).toBe(200);
        expect(aspsps2.statusCode).toBe(200);
        expect(ebCalls).toBe(1);

        // /connect rejects arbitrary client redirectUrl
        const badRedirect = await app.inject({
            method: 'POST',
            url: '/api/connectors/enablebanking/connect',
            headers: { 'x-sync-group-id': groupId },
            payload: {
                aspspName: 'mBank',
                vaulttrackAccountId: 'acc-1',
                redirectUrl: 'https://evil.example/steal-code',
            },
        });
        expect(badRedirect.statusCode).toBe(400);

        // /callback rejects expired pending state (> 30 min)
        await db.execute({
            sql: `INSERT INTO connector_links (id, group_id, provider, aspsp_name, state, vaulttrack_account_id, status, created_at)
                  VALUES ('expired-link', ?, 'enablebanking', 'mBank', 'expired-state', 'acc-1', 'pending', ?)`,
            args: [groupId, Date.now() - 31 * 60 * 1000],
        });
        const expiredCb = await app.inject({
            method: 'GET',
            url: '/api/connectors/enablebanking/callback?code=abc&state=expired-state',
        });
        expect(expiredCb.statusCode).toBe(400);

        // /callback succeeds once for fresh pending state and rejects replay
        await db.execute({
            sql: `INSERT INTO connector_links (id, group_id, provider, aspsp_name, state, vaulttrack_account_id, status, created_at)
                  VALUES ('fresh-link', ?, 'enablebanking', 'mBank', 'fresh-state', 'acc-1', 'pending', ?)`,
            args: [groupId, Date.now()],
        });
        const firstCb = await app.inject({
            method: 'GET',
            url: '/api/connectors/enablebanking/callback?code=abc&state=fresh-state',
        });
        expect(firstCb.statusCode).toBe(200);

        const replayCb = await app.inject({
            method: 'GET',
            url: '/api/connectors/enablebanking/callback?code=abc&state=fresh-state',
        });
        expect(replayCb.statusCode).toBe(400);
    });
});
