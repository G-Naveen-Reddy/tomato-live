import type { FastifyInstance } from 'fastify';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db } from './db.js';
import { HttpError } from './errors.js';

const secret = process.env.PAYMENT_WEBHOOK_SECRET;
if (!secret) throw new Error('PAYMENT_WEBHOOK_SECRET is required');

const event = z.object({
  id: z.string().min(1).max(200),
  type: z.literal('payment.succeeded'),
  data: z.object({ order_id: z.uuid(), amount: z.number().int().positive() }),
});

function verify(header: unknown, raw: Buffer) {
  const match = /^t=(\d+),v1=([a-f0-9]{64})$/i.exec(String(header ?? ''));
  if (!match) return false;
  const [, t = '', sig = ''] = match;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // too old
  const expected = createHmac('sha256', secret!)
    .update(`${t}.`).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(sig, 'hex'));
}

export async function paymentRoutes(app: FastifyInstance) {
  // Keep the exact bytes: the signature is over the raw body
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' },
    (_req, body, done) => done(null, body));

  app.post('/api/payments/webhook', async (req) => {
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || !verify(req.headers['x-signature'], raw)) {
      throw new HttpError(401, 'INVALID_SIGNATURE', 'Signature check failed');
    }
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Body is not valid JSON');
    }
    const { id, data } = event.parse(json);

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // The primary key lets each event be processed only once
      const saved = await client.query(
        'INSERT INTO payment_events (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      if (!saved.rowCount) {
        throw new HttpError(409, 'DUPLICATE_EVENT', 'Event already processed');
      }
      const { rows } = await client.query(
        'SELECT total, status FROM orders WHERE id = $1 FOR UPDATE',
        [data.order_id]);
      if (!rows[0]) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (rows[0].status === 'CANCELLED') {
        throw new HttpError(409, 'ORDER_CANCELLED', 'Order is cancelled');
      }
      if (rows[0].total !== data.amount) {
        throw new HttpError(400, 'AMOUNT_MISMATCH', 'Amount does not match');
      }
      await client.query('UPDATE orders SET paid = true WHERE id = $1',
        [data.order_id]);
      await client.query('COMMIT');
      return { received: true };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
}