import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';

import { db } from '../../db/client';
import { extractSyncGroupId } from '../../utils/syncGroup';

// Type definitions for LLM response
interface LLMReceiptItem {
    product_name: string;
    final_price: number | string;
    raw_line_text: string;
    category_guess?: string;
}

interface LLMReceiptResult {
    shop_name: string;
    date: string;
    receipt_total?: number | string;
    items?: LLMReceiptItem[];
}

interface ReceiptSplit {
    amount: number;
    memo: string;
    category: string;
    payee: string;
}

interface ReceiptAnalysisResult {
    payee: string;
    date: string;
    splits: ReceiptSplit[];
    receipt_total?: number;
}

export const ALLOWED_RECEIPT_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif',
]);

const HEIF_BRANDS = new Set([
    'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1',
]);

export function sniffImageMime(buf: Buffer): string | null {
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }
    if (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
    ) {
        return 'image/png';
    }
    if (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'image/webp';
    }
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
        const majorBrand = buf.subarray(8, 12).toString('ascii').toLowerCase();
        if (HEIF_BRANDS.has(majorBrand)) {
            return majorBrand.startsWith('hei') ? 'image/heic' : 'image/heif';
        }
    }
    return null;
}

function isMatchingImageMime(declared: string, sniffed: string | null): boolean {
    if (!sniffed) return false;
    if (declared === sniffed) return true;
    const isHeif = (m: string) => m === 'image/heic' || m === 'image/heif';
    return isHeif(declared) && isHeif(sniffed);
}

// ~1 grosz per receipt (measured 2026-10: ~1450 input / ~780 output tokens at
// $0.30 / $2.50 per 1M). Override with GEMINI_MODEL.
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
// Used when the configured model has been retired (404), so scanning keeps working.
const FALLBACK_GEMINI_MODELS = [DEFAULT_GEMINI_MODEL, 'gemini-flash-lite-latest'];

async function callGemini(model: string, apiKey: string, payload: unknown): Promise<Response> {
    return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        // header instead of ?key= so the key never ends up in URL logs
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(payload),
    });
}

export async function receiptsRoutes(fastify: FastifyInstance) {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    app.post(
        '/analyze',
        {
            schema: {
                // schema for multipart is tricky in fastify-zod, usually we skip body validation or use explicit types
                // We'll rely on manual check for now or basic schema
            },
        },
        async (req, reply) => {
            const syncGroupId = extractSyncGroupId(req.headers['x-sync-group-id']);
            if (!syncGroupId) {
                return reply.code(401).send({ error: 'Unauthorized: Missing or invalid sync group ID' });
            }

            const data = await req.file();
            if (!data) {
                return reply.code(400).send({ error: 'No file uploaded' });
            }

            const mimeType = (data.mimetype || '').toLowerCase();
            if (!ALLOWED_RECEIPT_MIME_TYPES.has(mimeType)) {
                return reply.code(400).send({
                    error: 'Unsupported file type. Allowed: JPEG, PNG, WebP, HEIC, HEIF.',
                });
            }

            const buffer = await data.toBuffer();
            const sniffedMime = sniffImageMime(buffer);
            if (!isMatchingImageMime(mimeType, sniffedMime)) {
                return reply.code(400).send({ error: 'Invalid image file content.' });
            }

            // Check for API Key before touching credits
            const apiKey = process.env.GOOGLE_API_KEY;
            if (!apiKey) {
                req.log.error('Missing GOOGLE_API_KEY');
                return reply.code(500).send({ error: 'Receipt analysis is currently unavailable' });
            }

            // Atomically reserve 1 credit before calling Gemini (prevents TOCTOU race)
            const reserved = await db.execute({
                sql: 'UPDATE users SET credits = credits - 1 WHERE id = ? AND credits > 0 RETURNING credits',
                args: [syncGroupId],
            });

            if (reserved.rows.length === 0) {
                const userResult = await db.execute({
                    sql: 'SELECT credits FROM users WHERE id = ?',
                    args: [syncGroupId],
                });
                if (userResult.rows.length === 0) {
                    return reply.code(401).send({ error: 'User not found. Please sync first to register.' });
                }
                return reply.code(402).send({ error: 'Insufficient credits. Please top up.' });
            }

            const base64Image = buffer.toString('base64');

            try {
                // Construct Gemini API Payload (using fetch)
                const configuredModel = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

                const promptText = `You are an expert receipt analyzer. Extract data from the receipt image into a JSON format.

Rules:
1. **Shop Name**: Extract the store name (e.g. Biedronka).
2. **Date**: The date and time of the sale as printed, local time (YYYY-MM-DDTHH:mm, with :ss if seconds are printed).
   For a ticket it is the issue time ("Wystawiono"). If no time is printed, return only YYYY-MM-DD; never invent a time.
3. **Items**: Extract ALL line items.
   - **product_name**: The specific NAME of the product (e.g. "Masło Ekstra", "Coca-Cola 0.5L"). 
     - NEVER use the Shop Name here. 
     - If it's a deposit, use "Kaucja".
   - **final_price**: The price the user ACTUALLY PAYS for this line item. 
     - SUBTRACT any discounts immediately. 
     - If line is 10.00 and next line is "Discount -2.00", final_price is 8.00.
     - Ensure the sum of all final_prices equals the Receipt Total.
   - **raw_line_text**: The exact text shown on the line.
   - **category_guess**: 'Food', 'Home', 'Transport', etc.
4. **Receipt Total**: Extract the "To Pay" (Do zapłaty) amount shown on receipt.

Ensure the output is valid JSON matching this structure:
{
  "shop_name": "string",
  "date": "string",
  "receipt_total": number,
  "items": [
    { "product_name": "string", "final_price": number, "raw_line_text": "string", "category_guess": "string" }
  ]
}`;

                const payload = {
                    contents: [{
                        parts: [
                            { text: promptText },
                            {
                                inline_data: {
                                    mime_type: sniffedMime!,
                                    data: base64Image
                                }
                            }
                        ]
                    }],
                    generationConfig: {
                        response_mime_type: "application/json",
                        temperature: 0.2
                    }
                };

                let model = configuredModel;
                let response = await callGemini(model, apiKey, payload);
                for (const fallback of FALLBACK_GEMINI_MODELS) {
                    if (response.status !== 404 || fallback === model) continue;
                    req.log.warn({ model, fallback }, 'Gemini model unavailable, falling back');
                    model = fallback;
                    response = await callGemini(model, apiKey, payload);
                }

                if (!response.ok) {
                    const errText = await response.text();
                    req.log.error({ status: response.status, errText }, 'Gemini API error');
                    throw new Error(`Gemini upstream error (${response.status})`);
                }

                const jsonResponse: any = await response.json();
                req.log.info({ model, usage: jsonResponse.usageMetadata }, 'Gemini receipt usage');

                // Gemini response structure: candidates[0].content.parts[0].text
                const textResult = jsonResponse.candidates?.[0]?.content?.parts?.[0]?.text;
                if (!textResult) {
                    throw new Error('Empty response from Gemini');
                }

                const llmResult = JSON.parse(textResult) as LLMReceiptResult;

                // Map LLM result to App Model
                const result: ReceiptAnalysisResult = {
                    payee: llmResult.shop_name,
                    date: llmResult.date,
                    splits: []
                };

                if (llmResult.items && Array.isArray(llmResult.items)) {
                    result.splits = llmResult.items.map((item: LLMReceiptItem) => {
                        // Handle potential string numbers with commas (e.g. "5,99")
                        const priceStr = String(item.final_price).replace(',', '.');
                        let amount = parseFloat(priceStr);
                        if (isNaN(amount)) amount = 0;

                        amount = Math.round(amount * 100) / 100;

                        let payee = item.product_name || '';

                        const shopName = (llmResult.shop_name || '').toLowerCase();
                        const payeeLower = payee.toLowerCase();

                        // Fallback: if product name is basically the shop name or contains it, try to use raw text
                        if (shopName && (payeeLower === shopName || payeeLower.includes(shopName))) {
                            payee = item.raw_line_text;
                        }

                        return {
                            amount: amount,
                            memo: item.raw_line_text,
                            category: item.category_guess || 'Uncategorized',
                            payee: payee || item.raw_line_text
                        };
                    })
                        .filter((split: ReceiptSplit) => split.amount > 0);
                }

                if (llmResult.receipt_total) {
                    const totalStr = String(llmResult.receipt_total).replace(',', '.');
                    result.receipt_total = parseFloat(totalStr);
                }

                return result;
            } catch (error) {
                // Refund reserved credit on failure
                try {
                    await db.execute({
                        sql: 'UPDATE users SET credits = credits + 1 WHERE id = ?',
                        args: [syncGroupId],
                    });
                } catch (refundError) {
                    req.log.error(refundError, 'Failed to refund receipt credit');
                }

                req.log.error(error, 'Receipt analysis failed');
                const message = process.env.NODE_ENV === 'production'
                    ? 'Failed to analyze receipt'
                    : (error instanceof Error ? error.message : 'Failed to analyze receipt');
                return reply.code(500).send({ error: message });
            }
        }
    );
}
