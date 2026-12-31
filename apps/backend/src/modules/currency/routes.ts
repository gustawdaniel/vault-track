import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import cron from 'node-cron';
import { currencyService } from './service';
import {
    backfillMonthlyFxRates,
    getCurrencyHistory,
    seedHistoricalBenchmarks,
    syncDailyBenchmarks,
    syncMonthlyBenchmarks,
} from './benchmarks';
import { extractBearerToken, verifyToken } from '../../utils/adminToken';

const CurrencyQuerySchema = z.object({
    base: z.string().default('USD'), // Default to USD as we store relative to USD
    date: z.string().optional(),
});

async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    const token = extractBearerToken(req);
    if (!token || !verifyToken(token)) {
        return reply.code(401).send({ error: 'Unauthorized' });
    }
}

export async function currencyRoutes(server: FastifyInstance) {
    // Seed baseline 2013-2026 benchmarks on startup (idempotent, instant, offline-safe).
    void seedHistoricalBenchmarks().catch((err) => server.log.error(err, 'Benchmark seed failed'));

    // Schedule Daily Update at Midnight UTC: FX + crypto + NBP gold + BTC_PLN.
    cron.schedule('0 0 * * *', async () => {
        server.log.info('Running Daily Exchange Rate & Benchmark Sync...');
        await currencyService.fetchAndStoreRates();
        await syncDailyBenchmarks();
    });

    // Schedule Monthly Update on 1st and 18th (after GUS/Eurostat CPI and semi-annual Big Mac updates).
    cron.schedule('15 3 1,18 * *', async () => {
        server.log.info('Running Monthly Macro Benchmark Sync...');
        await syncMonthlyBenchmarks();
        await backfillMonthlyFxRates();
    });

    server.post('/rates/sync', { preHandler: requireAdmin }, async () => {
        await currencyService.fetchAndStoreRates();
        await syncDailyBenchmarks();
        return { success: true };
    });

    server.post('/benchmarks/sync', { preHandler: requireAdmin }, async () => {
        const seeded = await seedHistoricalBenchmarks();
        const fx = await backfillMonthlyFxRates();
        const daily = await syncDailyBenchmarks();
        const monthly = await syncMonthlyBenchmarks();
        return { success: true, seeded, fx, daily, monthly };
    });

    server.get('/history', async (_request, reply) => {
        try {
            return await getCurrencyHistory();
        } catch (error) {
            server.log.error(error);
            return reply.code(502).send({ error: 'Failed to load currency & benchmark history' });
        }
    });

    server.get(
        '/rates',
        {
            schema: {
                querystring: CurrencyQuerySchema,
                response: {
                    200: z.object({
                        base: z.string(),
                        date: z.string(),
                        rates: z.record(z.string(), z.number()),
                    }),
                    502: z.object({
                        error: z.string(),
                    }),
                },
            },
        },
        async (request, reply) => {
            const { base, date } = request.query as z.infer<typeof CurrencyQuerySchema>;
            const targetDate = date || new Date().toISOString().split('T')[0];

            try {
                // Get rates from DB (Base USD)
                let rates = await currencyService.getRates(targetDate);

                // If rates empty and it's today, try fetch
                if (Object.keys(rates).length === 0 && targetDate === new Date().toISOString().split('T')[0]) {
                    await currencyService.fetchAndStoreRates();
                    rates = await currencyService.getRates(targetDate);
                }

                // If requesting different base, we need to convert?
                // Our DB stores "1 USD = X Currency".
                // So rates = { EUR: 0.92, BTC: 0.00002 } relative to USD.
                // If user asks base=EUR, we divide everything by EUR rate.
                // New Rate for Currency C = (Rate C / Rate Base)

                if (base !== 'USD' && rates[base]) {
                    const baseRate = rates[base];
                    const convertedRates: Record<string, number> = {};
                    for (const [curr, rate] of Object.entries(rates)) {
                        convertedRates[curr] = rate / baseRate; // 1 Base = (Rate/BaseRate) Curr
                    }
                    rates = convertedRates;
                } else if (base !== 'USD' && !rates[base]) {
                    // Base currency not found
                    // fallback or return as is (USD based)
                }

                return {
                    base,
                    date: targetDate,
                    rates
                };
            } catch (error) {
                server.log.error(error);
                return reply.code(502).send({ error: 'Failed to fetch currency rates' });
            }
        }
    );
}
