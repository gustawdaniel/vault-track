import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { db, UserSchema, User } from '../../db/client';
import { verifyToken, extractBearerToken } from '../../utils/adminToken';
import { SYNC_GROUP_ID_RE } from '../../utils/syncGroup';

const REGISTRATION_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_NEW_REGISTRATIONS_PER_IP_PER_DAY = 5;
const MAX_TRACKED_IPS = 50_000;

// Maps client IP -> timestamps (ms) of new registrations created within the last 24 hours.
const registrationsByIp = new Map<string, number[]>();

export function resetSyncRegisterRateLimit(): void {
    registrationsByIp.clear();
}

function allowNewRegistration(ip: string, now = Date.now()): boolean {
    const cutoff = now - REGISTRATION_WINDOW_MS;
    if (registrationsByIp.size >= MAX_TRACKED_IPS) {
        for (const [key, timestamps] of registrationsByIp) {
            const recent = timestamps.filter((t) => t > cutoff);
            if (recent.length === 0) registrationsByIp.delete(key);
            else registrationsByIp.set(key, recent);
        }
    }
    const existing = (registrationsByIp.get(ip) ?? []).filter((t) => t > cutoff);
    if (existing.length >= MAX_NEW_REGISTRATIONS_PER_IP_PER_DAY) {
        registrationsByIp.set(ip, existing);
        return false;
    }
    existing.push(now);
    registrationsByIp.set(ip, existing);
    return true;
}

export async function usersRoutes(fastify: FastifyInstance) {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // Register user via Sync ID
    app.post(
        '/sync-register',
        {
            schema: {
                body: z.object({
                    syncGroupId: z.string().regex(SYNC_GROUP_ID_RE, 'Invalid syncGroupId format'),
                }),
                response: {
                    200: z.object({
                        success: z.boolean(),
                        user: UserSchema,
                        isNew: z.boolean(),
                    }),
                    429: z.object({ error: z.string() }),
                },
            },
        },
        async (req, reply) => {
            const { syncGroupId } = req.body as { syncGroupId: string };

            // Check if user exists
            const result = await db.execute({
                sql: 'SELECT * FROM users WHERE id = ?',
                args: [syncGroupId],
            });

            if (result.rows.length > 0) {
                return {
                    success: true,
                    user: result.rows[0] as unknown as User,
                    isNew: false,
                };
            }

            const ip = req.ip || 'unknown';
            if (!allowNewRegistration(ip)) {
                return reply.code(429).send({
                    error: 'Too many new registrations from this IP. Please try again tomorrow.',
                });
            }

            // Create new user (OR IGNORE avoids races if two requests register the same ID simultaneously)
            const inserted = await db.execute({
                sql: 'INSERT OR IGNORE INTO users (id, credits) VALUES (?, ?)',
                args: [syncGroupId, 5], // Start with 5 free credits
            });

            const newUser = await db.execute({
                sql: 'SELECT * FROM users WHERE id = ?',
                args: [syncGroupId],
            });

            return {
                success: true,
                user: newUser.rows[0] as unknown as User,
                isNew: Number(inserted.rowsAffected ?? 0) > 0,
            };
        }
    );

    // List users (Admin only)
    app.get(
        '/',
        {
            schema: {
                response: {
                    200: z.array(UserSchema.extend({ event_count: z.number().optional() })),
                    401: z.object({ error: z.string() }),
                },
            },
            preHandler: async (req, reply) => {
                const token = extractBearerToken(req);
                if (!token || !verifyToken(token)) {
                    return reply.code(401).send({ error: 'Unauthorized' });
                }
            },
        },
        async (req, reply) => {
            const result = await db.execute(`
                SELECT u.*, COALESCE(e.event_count, 0) as event_count
                FROM users u
                LEFT JOIN (
                    SELECT group_id, COUNT(*) as event_count
                    FROM events
                    GROUP BY group_id
                ) e ON e.group_id = u.id
                ORDER BY u.created_at DESC
            `);
            return result.rows as unknown as { id: string; credits: number; email: string | null; created_at?: string; event_count?: number }[];
        }
    );

    // Update credits (Admin only)
    app.put(
        '/:id/credits',
        {
            schema: {
                params: z.object({ id: z.string() }),
                body: z.object({ credits: z.number() }),
                response: {
                    200: z.object({ success: z.boolean(), credits: z.number() }),
                    401: z.object({ error: z.string() }),
                },
            },
            preHandler: async (req, reply) => {
                const token = extractBearerToken(req);
                if (!token || !verifyToken(token)) {
                    return reply.code(401).send({ error: 'Unauthorized' });
                }
            },
        },
        async (req, reply) => {
            const { id } = req.params as { id: string };
            const { credits } = req.body as { credits: number };

            await db.execute({
                sql: 'UPDATE users SET credits = ? WHERE id = ?',
                args: [credits, id],
            });

            return { success: true, credits };
        }
    );
}
