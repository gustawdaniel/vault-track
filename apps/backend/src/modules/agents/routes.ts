import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { db } from '../../db/client';
import { AgentKey, createAgentKey, findAgentKey, listAgentKeys, MAX_KEYS, revokeAgentKey } from './keys';
import { CallApi, createMcpServer } from './mcpServer';

/** Keys are managed by the app, with the sync key of the user. An agent key opens only /mcp, so it cannot make keys. */
export async function agentKeyRoutes(fastify: FastifyInstance) {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    app.addHook('preHandler', async (req, reply) => {
        if (!req.headers['x-sync-group-id']) return reply.code(400).send({ error: 'Missing X-Sync-Group-ID header' });
    });
    const group = (req: { headers: Record<string, unknown> }) => String(req.headers['x-sync-group-id']);

    app.get('/', async (req) => ({ keys: await listAgentKeys(db, group(req)) }));

    app.post(
        '/',
        { schema: { body: z.object({ name: z.string().trim().min(1).max(60), scope: z.enum(['full', 'read']), days: z.number().int().min(1).max(365).nullable().default(null) }) } },
        async (req, reply) => {
            const created = await createAgentKey(db, group(req), req.body.name, req.body.scope, req.body.days);
            return created ?? reply.code(409).send({ error: `At most ${MAX_KEYS} keys, revoke one first` });
        },
    );

    app.delete('/:id', { schema: { params: z.object({ id: z.string() }) } }, async (req, reply) => {
        if (!(await revokeAgentKey(db, group(req), req.params.id))) return reply.code(404).send({ error: 'Key not found' });
        return { success: true };
    });
}

export const CALLS_PER_MINUTE = 240;
const calls = new Map<string, { since: number; count: number }>();

function allowCall(keyId: string): boolean {
    const now = Date.now();
    for (const [id, window] of calls) if (now - window.since >= 60_000) calls.delete(id);
    const window = calls.get(keyId) ?? { since: now, count: 0 };
    calls.set(keyId, window);
    return ++window.count <= CALLS_PER_MINUTE;
}

/** MCP for AI agents: stateless streamable HTTP, authenticated with "Authorization: Bearer vt_...". */
export async function mcpRoutes(fastify: FastifyInstance) {
    const keys = new WeakMap<object, AgentKey>();
    // before the body is read: a stranger cannot make the server parse anything
    const authorize = async (req: FastifyRequest, reply: FastifyReply) => {
        if (req.method !== 'POST') {
            return reply.code(405).header('allow', 'POST').send({ error: 'Use POST, this MCP server is stateless' });
        }
        const token = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() ?? '';
        const key = await findAgentKey(db, token);
        if (!key) {
            return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'Agent key required: Authorization: Bearer vt_... (make one in the app)' });
        }
        if (!allowCall(key.id)) {
            return reply.code(429).header('retry-after', '60').send({ error: `At most ${CALLS_PER_MINUTE} calls a minute` });
        }
        keys.set(req, key);
    };

    fastify.all('/mcp', { onRequest: authorize }, async (req, reply) => {
        const key = keys.get(req)!;
        const api: CallApi = async (method, url, body) => {
            const res = await fastify.inject({ method, url, headers: { 'x-sync-group-id': key.groupId }, ...(body !== undefined && { payload: body as object }) });
            const data = res.json();
            if (res.statusCode >= 400) throw new Error(data?.error || data?.message || `HTTP ${res.statusCode}`);
            return data;
        };
        const server = createMcpServer({ db, key, api });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        reply.raw.on('close', () => {
            void transport.close();
            void server.close();
        });
        await server.connect(transport);
        reply.hijack();
        await transport.handleRequest(req.raw, reply.raw, req.body);
    });
}
