import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { db } from '../../db/client';
import { createAgentKey, findAgentKey, listAgentKeys, revokeAgentKey } from './keys';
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
        { schema: { body: z.object({ name: z.string().trim().min(1).max(60), scope: z.enum(['full', 'read']) }) } },
        async (req) => createAgentKey(db, group(req), req.body.name, req.body.scope),
    );

    app.delete('/:id', { schema: { params: z.object({ id: z.string() }) } }, async (req, reply) => {
        if (!(await revokeAgentKey(db, group(req), req.params.id))) return reply.code(404).send({ error: 'Key not found' });
        return { success: true };
    });
}

/** MCP for AI agents: stateless streamable HTTP, authenticated with "Authorization: Bearer vt_...". */
export async function mcpRoutes(fastify: FastifyInstance) {
    fastify.all('/mcp', async (req, reply) => {
        if (req.method !== 'POST') {
            return reply.code(405).header('allow', 'POST').send({ error: 'Use POST, this MCP server is stateless' });
        }
        const token = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() ?? '';
        const key = await findAgentKey(db, token);
        if (!key) {
            return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'Agent key required: Authorization: Bearer vt_... (make one in the app)' });
        }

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
