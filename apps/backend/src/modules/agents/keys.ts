import crypto from 'node:crypto';
import { Client } from '@libsql/client';

/**
 * Keys of AI agents. A key opens one group, only on /mcp; the 12 words stay with the user, and a key can be revoked
 * without changing them. The plain key is returned once, the database keeps its hash. A key works until revoked, or until the day the user chose.
 */
export type AgentScope = 'full' | 'read';

export interface AgentKey {
    id: string;
    groupId: string;
    name: string;
    scope: AgentScope;
}

const PREFIX = 'vt_';
const DAY_MS = 86_400_000;
export const MAX_KEYS = 20;
const hash = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

export async function initAgentKeys(db: Client): Promise<void> {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS agent_keys (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            name TEXT NOT NULL,
            scope TEXT NOT NULL,
            prefix TEXT NOT NULL,
            hash TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            expires_at INTEGER,
            last_used_at INTEGER
        );
    `);
}

export async function createAgentKey(db: Client, groupId: string, name: string, scope: AgentScope, days: number | null) {
    if ((await listAgentKeys(db, groupId)).length >= MAX_KEYS) return null;
    const key = PREFIX + crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomUUID();
    await db.execute({
        sql: `INSERT INTO agent_keys (id, group_id, name, scope, prefix, hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [id, groupId, name, scope, key.slice(0, PREFIX.length + 5), hash(key), Date.now(), days === null ? null : Date.now() + days * DAY_MS],
    });
    return { id, key };
}

export async function listAgentKeys(db: Client, groupId: string) {
    const result = await db.execute({
        sql: `SELECT id, name, scope, prefix, created_at, expires_at, last_used_at FROM agent_keys WHERE group_id = ? ORDER BY created_at DESC`,
        args: [groupId],
    });
    return result.rows.map((row: any) => ({
        id: String(row.id),
        name: String(row.name),
        scope: String(row.scope) as AgentScope,
        prefix: String(row.prefix),
        createdAt: Number(row.created_at),
        expiresAt: row.expires_at === null ? null : Number(row.expires_at),
        lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    }));
}

export async function revokeAgentKey(db: Client, groupId: string, id: string): Promise<boolean> {
    const result = await db.execute({ sql: `DELETE FROM agent_keys WHERE group_id = ? AND id = ?`, args: [groupId, id] });
    return result.rowsAffected > 0;
}

export async function findAgentKey(db: Client, key: string): Promise<AgentKey | null> {
    if (!key.startsWith(PREFIX)) return null;
    const result = await db.execute({
        sql: `UPDATE agent_keys SET last_used_at = ? WHERE hash = ? AND (expires_at IS NULL OR expires_at > ?) RETURNING id, group_id, name, scope`,
        args: [Date.now(), hash(key), Date.now()],
    });
    const row = result.rows[0] as any;
    if (!row) return null;
    return { id: String(row.id), groupId: String(row.group_id), name: String(row.name), scope: row.scope === 'full' ? 'full' : 'read' };
}
