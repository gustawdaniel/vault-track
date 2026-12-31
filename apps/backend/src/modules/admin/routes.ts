import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { OAuth2Client } from 'google-auth-library';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { db } from '../../db/client';
import { generateToken, verifyToken, extractBearerToken, revokeToken } from '../../utils/adminToken';

const client = new OAuth2Client();

export async function adminRoutes(fastify: FastifyInstance) {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // Verify Google Token and Issue Admin Session Token
    app.post(
        '/login',
        {
            schema: {
                body: z.object({
                    token: z.string(),
                }),
                response: {
                    200: z.object({ success: z.boolean(), email: z.string(), token: z.string() }),
                    401: z.object({ error: z.string() }),
                    403: z.object({ error: z.string() }),
                    503: z.object({ error: z.string() }),
                },
            },
        },
        async (req, reply) => {
            const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
            const adminEmail = process.env.ADMIN_EMAIL?.trim();
            if (!googleClientId || !adminEmail) {
                req.log.error('Admin auth misconfigured: GOOGLE_CLIENT_ID or ADMIN_EMAIL is not set');
                return reply.code(503).send({ error: 'Admin authentication is not configured' });
            }

            const { token } = req.body as { token: string };

            try {
                const ticket = await client.verifyIdToken({
                    idToken: token,
                    audience: googleClientId,
                });

                const payload = ticket.getPayload();
                const email = payload?.email || '';

                if (!email || !payload?.email_verified || email !== adminEmail) {
                    return reply.code(403).send({ error: 'Access denied. Only specific admin allowed.' });
                }

                const sessionToken = generateToken(email);

                return { success: true, email, token: sessionToken };
            } catch (error) {
                req.log.error(error, 'Google Auth Error');
                const message = process.env.NODE_ENV === 'production'
                    ? 'Invalid token'
                    : 'Invalid token: ' + (error as Error).message;
                return reply.code(401).send({ error: message });
            }
        }
    );

    // SQL Query (Admin only)
    app.post(
        '/query',
        {
            schema: {
                body: z.object({ query: z.string() }),
                response: {
                    200: z.object({
                        success: z.boolean(),
                        columns: z.array(z.string()),
                        rows: z.array(z.any()),
                        error: z.string().optional(),
                    }),
                    400: z.object({ error: z.string() }),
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
            const { query } = req.body as { query: string };
            try {
                const result = await db.execute(query);
                return {
                    success: true,
                    columns: result.columns,
                    rows: result.rows,
                };
            } catch (e: any) {
                return reply.code(400).send({ error: e.message });
            }
        }
    );

    // Check login status
    app.get(
        '/me',
        async (req, reply) => {
            const token = extractBearerToken(req);
            const email = token ? verifyToken(token) : null;

            if (email) {
                return { loggedIn: true, email };
            }
            return { loggedIn: false };
        }
    );

    // Logout (revokes current admin session token jti)
    app.post(
        '/logout',
        async (req, reply) => {
            const token = extractBearerToken(req);
            if (token) {
                revokeToken(token);
            }
            return { success: true };
        }
    );
}
