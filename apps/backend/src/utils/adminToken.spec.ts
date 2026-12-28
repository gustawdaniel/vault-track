import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateToken, verifyToken } from './adminToken';

beforeEach(() => {
    vi.stubEnv('ADMIN_EMAIL', 'admin@example.com');
    vi.stubEnv('ADMIN_TOKEN_SECRET', 'a-secret-only-for-this-test');
});
afterEach(() => vi.unstubAllEnvs());

it('an admin token works for 12 hours', () => {
    expect(verifyToken(generateToken('admin@example.com'))).toBe('admin@example.com');
    expect(verifyToken(generateToken('admin@example.com', Date.now() - 13 * 3_600_000))).toBeNull();
    expect(verifyToken(generateToken('other@example.com'))).toBeNull();
});

it('refuses a changed token and the old kind without an expiry', async () => {
    const [, signature] = generateToken('admin@example.com').split('.');
    const forged = Buffer.from(JSON.stringify({ email: 'admin@example.com', exp: Date.now() + 1e12 })).toString('base64url');
    expect(verifyToken(`${forged}.${signature}`)).toBeNull();
    const { createHmac } = await import('node:crypto');
    const old = Buffer.from('admin@example.com').toString('base64url');
    expect(verifyToken(`${old}.${createHmac('sha256', 'a-secret-only-for-this-test').update(old).digest('hex')}`)).toBeNull();
});
