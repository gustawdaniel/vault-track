import { Client } from '@libsql/client';
import { db as defaultDb } from '../../db/client';

export type BenchmarkMetric = 'CPI_PL' | 'WAGE_PL' | 'BIGMAC_PLN' | 'GOLD_PLN' | 'BTC_PLN';

export interface BenchmarkPoint {
    date: string;
    value: number;
}

export interface CurrencyHistoryPayload {
    rates: Record<string, Record<string, number>>;
    benchmarks: Record<BenchmarkMetric, BenchmarkPoint[]>;
}

// Curated 2013-2026 baseline series (Poland / PLN). Live updaters overwrite/extend with official API points.
// CPI_PL uses the Eurostat HICP 2015=100 scale so live prc_hicp_midx updates merge seamlessly.
const SEED_BENCHMARKS: Record<BenchmarkMetric, Array<[string, number]>> = {
    CPI_PL: [
        ['2013-01-01', 100.3], ['2013-07-01', 100.6],
        ['2014-01-01', 100.9], ['2014-07-01', 100.6],
        ['2015-01-01', 99.9],  ['2015-07-01', 100.1],
        ['2016-01-01', 99.5],  ['2016-07-01', 99.6],
        ['2017-01-01', 100.9], ['2017-07-01', 101.2],
        ['2018-01-01', 102.3], ['2018-07-01', 102.6],
        ['2019-01-01', 103.0], ['2019-07-01', 105.1],
        ['2020-01-01', 106.9], ['2020-07-01', 108.9],
        ['2021-01-01', 110.8], ['2021-07-01', 114.1],
        ['2022-01-01', 120.4], ['2022-07-01', 130.3],
        ['2023-01-01', 139.5], ['2023-07-01', 143.7],
        ['2024-01-01', 145.8], ['2024-07-01', 149.4],
        ['2025-01-01', 152.1], ['2025-07-01', 155.3],
        ['2026-01-01', 158.0], ['2026-07-01', 160.2],
    ],
    // Przeciętne miesięczne wynagrodzenie brutto w gospodarce narodowej (GUS, PLN)
    WAGE_PL: [
        ['2013-01-01', 3650], ['2014-01-01', 3783], ['2015-01-01', 3900],
        ['2016-01-01', 4047], ['2017-01-01', 4272], ['2018-01-01', 4585],
        ['2019-01-01', 4918], ['2020-01-01', 5167], ['2021-01-01', 5663],
        ['2022-01-01', 6346], ['2023-01-01', 7155], ['2024-01-01', 8182],
        ['2025-01-01', 8748], ['2026-01-01', 9120],
    ],
    // The Economist Big Mac Index — Poland (PLN)
    BIGMAC_PLN: [
        ['2013-01-01', 9.20],  ['2014-01-01', 9.20],  ['2015-01-01', 9.20],  ['2015-07-01', 9.60],
        ['2016-01-01', 9.60],  ['2016-07-01', 9.70],  ['2017-01-01', 9.60],  ['2017-07-01', 10.10],
        ['2018-01-01', 10.10], ['2019-01-01', 10.50], ['2020-01-01', 11.00], ['2021-01-01', 12.14],
        ['2021-07-01', 13.79], ['2022-01-01', 14.37], ['2022-07-01', 16.57], ['2023-01-01', 18.67],
        ['2023-07-01', 19.30], ['2024-01-01', 20.14], ['2024-07-01', 20.30], ['2025-01-01', 21.00],
        ['2025-07-01', 21.50], ['2026-01-01', 21.90],
    ],
    // NBP cena 1 g złota (PLN/g)
    GOLD_PLN: [
        ['2013-01-01', 166], ['2013-07-01', 136], ['2014-01-01', 123], ['2014-07-01', 129],
        ['2015-01-01', 142], ['2015-07-01', 140], ['2016-01-01', 142], ['2016-07-01', 169],
        ['2017-01-01', 156], ['2017-07-01', 148], ['2018-01-01', 146], ['2018-07-01', 148],
        ['2019-01-01', 155], ['2019-07-01', 173], ['2020-01-01', 190], ['2020-07-01', 228],
        ['2021-01-01', 225], ['2021-07-01', 224], ['2022-01-01', 236], ['2022-07-01', 262],
        ['2023-01-01', 264], ['2023-07-01', 256], ['2024-01-01', 263], ['2024-07-01', 302],
        ['2025-01-01', 348], ['2025-07-01', 375], ['2026-01-01', 392],
    ],
    // Bitcoin (PLN/BTC) historical baseline
    BTC_PLN: [
        ['2013-01-01', 45],     ['2013-07-01', 290],    ['2014-01-01', 2400],   ['2014-07-01', 1900],
        ['2015-01-01', 950],    ['2015-07-01', 1050],   ['2016-01-01', 1720],   ['2016-07-01', 2650],
        ['2017-01-01', 4100],   ['2017-07-01', 9400],   ['2018-01-01', 48000],  ['2018-07-01', 24000],
        ['2019-01-01', 14200],  ['2019-07-01', 41000],  ['2020-01-01', 28000],  ['2020-07-01', 36000],
        ['2021-01-01', 110000], ['2021-07-01', 135000], ['2022-01-01', 188000], ['2022-07-01', 95000],
        ['2023-01-01', 74000],  ['2023-07-01', 124000], ['2024-01-01', 172000], ['2024-07-01', 248000],
        ['2025-01-01', 390000], ['2025-07-01', 410000], ['2026-01-01', 375000],
    ],
};

export function parseBigMacCsv(csv: string): BenchmarkPoint[] {
    const lines = csv.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const header = lines[0]!.split(',');
    const dateIdx = header.indexOf('date');
    const isoIdx = header.indexOf('iso_a3');
    const priceIdx = header.indexOf('local_price');
    if (dateIdx < 0 || isoIdx < 0 || priceIdx < 0) return [];

    const points: BenchmarkPoint[] = [];
    for (let i = 1; i < lines.length; i++) {
        const cols = lines[i]!.split(',');
        if (cols[isoIdx] !== 'POL') continue;
        const date = cols[dateIdx]?.slice(0, 10);
        const value = Number(cols[priceIdx]);
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(value) && value > 0) {
            points.push({ date, value });
        }
    }
    return points;
}

export function parseEurostatHicp(json: any): BenchmarkPoint[] {
    const timeIdx: Record<string, number> | undefined = json?.dimension?.time?.category?.index;
    const values: Record<string, number> | undefined = json?.value;
    if (!timeIdx || !values) return [];

    const points: BenchmarkPoint[] = [];
    for (const [ym, idx] of Object.entries(timeIdx)) {
        const val = values[String(idx)];
        if (/^\d{4}-\d{2}$/.test(ym) && typeof val === 'number' && Number.isFinite(val) && val > 0) {
            points.push({ date: `${ym}-01`, value: val });
        }
    }
    return points.sort((a, b) => a.date.localeCompare(b.date));
}

export async function seedHistoricalBenchmarks(db: Client = defaultDb): Promise<number> {
    const statements = Object.entries(SEED_BENCHMARKS).flatMap(([metric, rows]) =>
        rows.map(([date, value]) => ({
            sql: `INSERT OR IGNORE INTO benchmarks (date, metric, value, source) VALUES (?, ?, ?, 'seed')`,
            args: [date, metric, value],
        })),
    );
    if (statements.length > 0) await db.batch(statements, 'write');
    return statements.length;
}

/** Daily update: NBP gold price (PLN/g) + BTC_PLN derived from today's exchange_rates. */
export async function syncDailyBenchmarks(db: Client = defaultDb): Promise<{ gold: number; btc: number }> {
    let gold = 0;
    let btc = 0;

    try {
        const res = await fetch('https://api.nbp.pl/api/cenyzlota/last/30?format=json', {
            signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
            const rows = (await res.json()) as Array<{ data: string; cena: number }>;
            const stmts = rows
                .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.data) && Number.isFinite(r.cena) && r.cena > 0)
                .map((r) => ({
                    sql: `INSERT INTO benchmarks (date, metric, value, source) VALUES (?, 'GOLD_PLN', ?, 'nbp')
                          ON CONFLICT(date, metric) DO UPDATE SET value = excluded.value, source = excluded.source`,
                    args: [r.data, r.cena],
                }));
            if (stmts.length > 0) {
                await db.batch(stmts, 'write');
                gold = stmts.length;
            }
        }
    } catch (err) {
        console.error('[Benchmarks] NBP gold sync failed:', err);
    }

    // Derive BTC_PLN from exchange_rates (1 USD = rate_pln PLN and 1 USD = rate_btc BTC => 1 BTC = rate_pln / rate_btc PLN)
    try {
        const res = await db.execute(`
            SELECT p.date, (p.rate / b.rate) AS btc_pln
            FROM exchange_rates p
            JOIN exchange_rates b ON b.date = p.date
            WHERE p.currency = 'PLN' AND b.currency = 'BTC' AND b.rate > 0
            ORDER BY p.date DESC
            LIMIT 60
        `);
        const stmts = res.rows
            .filter((r: any) => Number.isFinite(Number(r.btc_pln)) && Number(r.btc_pln) > 0)
            .map((r: any) => ({
                sql: `INSERT INTO benchmarks (date, metric, value, source) VALUES (?, 'BTC_PLN', ?, 'exchange_rates')
                      ON CONFLICT(date, metric) DO UPDATE SET value = excluded.value, source = excluded.source`,
                args: [String(r.date), Math.round(Number(r.btc_pln) * 100) / 100],
            }));
        if (stmts.length > 0) {
            await db.batch(stmts, 'write');
            btc = stmts.length;
        }
    } catch (err) {
        console.error('[Benchmarks] BTC_PLN derive failed:', err);
    }

    return { gold, btc };
}

/** Monthly update: Eurostat HICP (CPI_PL) + The Economist Big Mac Index (BIGMAC_PLN). */
export async function syncMonthlyBenchmarks(db: Client = defaultDb): Promise<{ cpi: number; bigmac: number }> {
    let cpi = 0;
    let bigmac = 0;

    // 1. Eurostat Polish HICP (monthly, official, free, no API key)
    try {
        const res = await fetch(
            'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_midx?format=JSON&geo=PL&coicop=CP00&unit=I15&sinceTimePeriod=2013-01',
            { signal: AbortSignal.timeout(15_000) },
        );
        if (res.ok) {
            const points = parseEurostatHicp(await res.json());
            const stmts = points.map((p) => ({
                sql: `INSERT INTO benchmarks (date, metric, value, source) VALUES (?, 'CPI_PL', ?, 'eurostat')
                      ON CONFLICT(date, metric) DO UPDATE SET value = excluded.value, source = excluded.source`,
                args: [p.date, p.value],
            }));
            if (stmts.length > 0) {
                for (let i = 0; i < stmts.length; i += 200) await db.batch(stmts.slice(i, i + 200), 'write');
                cpi = stmts.length;
            }
        }
    } catch (err) {
        console.error('[Benchmarks] Eurostat CPI sync failed:', err);
    }

    // 2. The Economist Big Mac Index CSV (semi-annual, official GitHub repo)
    try {
        const res = await fetch(
            'https://raw.githubusercontent.com/TheEconomist/big-mac-data/master/output-data/big-mac-full-index.csv',
            { signal: AbortSignal.timeout(15_000) },
        );
        if (res.ok) {
            const points = parseBigMacCsv(await res.text());
            const stmts = points.map((p) => ({
                sql: `INSERT INTO benchmarks (date, metric, value, source) VALUES (?, 'BIGMAC_PLN', ?, 'economist')
                      ON CONFLICT(date, metric) DO UPDATE SET value = excluded.value, source = excluded.source`,
                args: [p.date, p.value],
            }));
            if (stmts.length > 0) {
                await db.batch(stmts, 'write');
                bigmac = stmts.length;
            }
        }
    } catch (err) {
        console.error('[Benchmarks] Big Mac CSV sync failed:', err);
    }

    return { cpi, bigmac };
}

/** One-time backfill of monthly fiat FX rates (2013–today) from Frankfurter so historical Net Worth is accurate. */
export async function backfillMonthlyFxRates(db: Client = defaultDb): Promise<number> {
    try {
        const check = await db.execute(`SELECT MIN(date) AS min_d FROM exchange_rates WHERE currency = 'PLN'`);
        const minDate = check.rows[0]?.min_d ? String(check.rows[0].min_d) : null;
        if (minDate && minDate <= '2014-01-31') return 0;

        const today = new Date().toISOString().slice(0, 10);
        const currencies = 'PLN,EUR,GBP,JPY,CAD,AUD,HUF,NZD,SGD,TRY,THB,MYR,PHP';
        const res = await fetch(`https://api.frankfurter.app/2013-01-01..${today}?from=USD&to=${currencies}`, {
            signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) return 0;
        const data = (await res.json()) as { rates?: Record<string, Record<string, number>> };
        if (!data.rates) return 0;

        // Keep one snapshot per YYYY-MM (the last trading day of each month) to keep the DB lean.
        const byMonth = new Map<string, { date: string; rates: Record<string, number> }>();
        for (const [date, map] of Object.entries(data.rates)) {
            const ym = date.slice(0, 7);
            const cur = byMonth.get(ym);
            if (!cur || date > cur.date) byMonth.set(ym, { date, rates: map });
        }

        const stmts: Array<{ sql: string; args: any[] }> = [];
        for (const { date, rates } of byMonth.values()) {
            for (const [currency, rate] of Object.entries(rates)) {
                if (!Number.isFinite(rate) || rate <= 0) continue;
                stmts.push({
                    sql: `INSERT OR IGNORE INTO exchange_rates (date, currency, rate) VALUES (?, ?, ?)`,
                    args: [date, currency, rate],
                });
            }
        }
        for (let i = 0; i < stmts.length; i += 400) await db.batch(stmts.slice(i, i + 400), 'write');
        return stmts.length;
    } catch (err) {
        console.error('[Benchmarks] Monthly FX backfill failed:', err);
        return 0;
    }
}

/** Returns monthly sampled FX rates (per YYYY-MM) + all macro benchmark series in one payload. */
export async function getCurrencyHistory(db: Client = defaultDb): Promise<CurrencyHistoryPayload> {
    await seedHistoricalBenchmarks(db);

    const [fxRes, benchRes] = await Promise.all([
        db.execute(`
            SELECT e.date, e.currency, e.rate
            FROM exchange_rates e
            JOIN (
                SELECT substr(date, 1, 7) AS ym, MAX(date) AS max_date
                FROM exchange_rates
                GROUP BY substr(date, 1, 7)
            ) m ON e.date = m.max_date
            ORDER BY e.date ASC
        `),
        db.execute(`SELECT date, metric, value FROM benchmarks ORDER BY date ASC`),
    ]);

    const rates: Record<string, Record<string, number>> = {};
    for (const row of fxRes.rows as any[]) {
        const ym = String(row.date).slice(0, 7);
        if (!rates[ym]) rates[ym] = { USD: 1 };
        rates[ym]![String(row.currency)] = Number(row.rate);
    }

    const benchmarks: Record<BenchmarkMetric, BenchmarkPoint[]> = {
        CPI_PL: [],
        WAGE_PL: [],
        BIGMAC_PLN: [],
        GOLD_PLN: [],
        BTC_PLN: [],
    };
    for (const row of benchRes.rows as any[]) {
        const metric = String(row.metric) as BenchmarkMetric;
        if (metric in benchmarks) {
            benchmarks[metric].push({ date: String(row.date), value: Number(row.value) });
        }
    }

    return { rates, benchmarks };
}
