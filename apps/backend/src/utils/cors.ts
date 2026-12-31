const DEFAULT_ALLOWED_ORIGINS = [
    'https://vaulttrack.org',
    'https://www.vaulttrack.org',
    'https://admin.vaulttrack.org',
    'https://app.vaulttrack.org',
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
];

const LOCALHOST_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function getAllowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
    const origins = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
    const extra = env.CORS_ORIGINS;
    if (extra) {
        for (const item of extra.split(',')) {
            const trimmed = item.trim();
            if (trimmed) origins.add(trimmed);
        }
    }
    return origins;
}

export function isAllowedCorsOrigin(
    origin: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    // Requests without an Origin header (curl, server-to-server, native clients) are not browser CORS requests.
    if (!origin) return true;
    const allowed = getAllowedCorsOrigins(env);
    if (allowed.has(origin)) return true;
    if (env.NODE_ENV !== 'production' && LOCALHOST_ORIGIN_RE.test(origin)) {
        return true;
    }
    return false;
}
