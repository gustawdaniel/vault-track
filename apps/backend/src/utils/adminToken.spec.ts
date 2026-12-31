import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearRevokedTokens, generateToken, revokeToken, verifyToken } from './adminToken';

beforeEach(() => {
    clearRevokedTokens();
    vi.stubEnv('ADMIN_EMAIL', 'admin@example.com');
    vi.stubEnv('ADMIN_TOKEN_SECRET', 'a-secret-only-for-this-test');
});
afterEach(() => vi.unstubAllEnvs());

it('an admin token works for 12 hours', () => {
    expect(verifyToken(generateToken('admin@example.com'))).toBe('admin@example.com');
    expect(verifyToken(generateToken('admin@example.com', Date.now() - 13 * 3_600_000))).toBeNull();
    expect(verifyToken(generateToken('other@example.com'))).toBeNull();
});

it('refuses a changed token and the old kind without an expiry or jti', async () => {
    const [, signature] = generateToken('admin@example.com').split('.');
    const forged = Buffer.from(JSON.stringify({ email: 'admin@example.com', exp: Date.now() + 1e12, jti: 'x' })).toString('base64url');
    expect(verifyToken(`${forged}.${signature}`)).toBeNull();
    const { createHmac } = await import('node:crypto');
    const old = Buffer.from('admin@example.com').toString('base64url');
    expect(verifyToken(`${old}.${createHmac('sha256', 'a-secret-only-for-this-test').update(old).digest('hex')}`)).toBeNull();
    const withoutJti = Buffer.from(JSON.stringify({ email: 'admin@example.com', exp: Date.now() + 1e12 })).toString('base64url');
    expect(verifyToken(`${withoutJti}.${createHmac('sha256', 'a-secret-only-for-this-test').update(withoutJti).digest('hex')}`)).toBeNull();
});

it('revokes a token by jti without affecting other active tokens', () => {
    const first = generateToken('admin@example.com');
    const second = generateToken('admin@example.com');
    expect(verifyToken(first)).toBe('admin@example.com');
    expect(revokeToken(first)).toBe(true);
    expect(verifyToken(first)).toBeNull();
    expect(verifyToken(second)).toBe('admin@example.com');
});
