export const SYNC_GROUP_ID_RE = /^[0-9a-f]{64}$/;

export function isValidSyncGroupId(value: unknown): value is string {
    return typeof value === 'string' && SYNC_GROUP_ID_RE.test(value);
}

export function extractSyncGroupId(headerValue: unknown): string | null {
    return isValidSyncGroupId(headerValue) ? headerValue : null;
}
