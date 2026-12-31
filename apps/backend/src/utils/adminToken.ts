import { FastifyRequest } from 'fastify';
import crypto from 'node:crypto';

// No default secret: a missing ADMIN_TOKEN_SECRET must disable admin auth, not
// fall back to a public value anyone could sign tokens with.
function getSecret(): string | null {
    const secret = process.env.ADMIN_TOKEN_SECRET;
    return secret && secret.length >= 16 ? secret : null;
}

// The admin can run SQL on the whole database, so a stolen token must stop working by itself.
const TOKEN_LIFETIME_MS = 12 * 60 * 60 * 1000;

// In-memory revocation list: jti -> token expiry timestamp (ms). Pruned past expiry.
const revokedTokens = new Map<string, number>();

function pruneRevokedTokens(now: number): void {
    for (const [jti, exp] of revokedTokens) {
        if (exp <= now) revokedTokens.delete(jti);
    }
}

export function clearRevokedTokens(): void {
    revokedTokens.clear();
}

export function generateToken(email: string, now = Date.now()): string {
    const payload = Buffer.from(
        JSON.stringify({ email, exp: now + TOKEN_LIFETIME_MS, jti: crypto.randomUUID() }),
    ).toString('base64url');
    const secret = getSecret();
    if (!secret) throw new Error('ADMIN_TOKEN_SECRET is not configured');
    const hash = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    return `${payload}.${hash}`;
}

interface VerifiedPayload {
    email: string;
    exp: number;
    jti: string;
}

function parseVerifiedToken(token: string): VerifiedPayload | null {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, hash] = parts;

    const secret = getSecret();
    if (!secret || !process.env.ADMIN_EMAIL) return null;
    const expectedHash = crypto.createHmac('sha256', secret).update(payload).digest('hex');

    const a = Buffer.from(hash);
    const b = Buffer.from(expectedHash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return null;
    }

    try {
        const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
        if (
            typeof parsed?.email === 'string' &&
            typeof parsed?.exp === 'number' &&
            typeof parsed?.jti === 'string' &&
            parsed.jti.length > 0
        ) {
            return { email: parsed.email, exp: parsed.exp, jti: parsed.jti };
        }
    } catch {
        return null;
    }
    return null;
}

export function revokeToken(token: string, now = Date.now()): boolean {
    const parsed = parseVerifiedToken(token);
    if (!parsed || parsed.exp <= now) return false;
    pruneRevokedTokens(now);
    revokedTokens.set(parsed.jti, parsed.exp);
    return true;
}

export function verifyToken(token: string, now = Date.now()): string | null {
    const parsed = parseVerifiedToken(token);
    if (!parsed) return null;
    if (parsed.email !== process.env.ADMIN_EMAIL || parsed.exp <= now) return null;
    pruneRevokedTokens(now);
    if (revokedTokens.has(parsed.jti)) return null;
    return parsed.email;
}

export function extractBearerToken(req: FastifyRequest): string | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    return authHeader.substring(7);
}
