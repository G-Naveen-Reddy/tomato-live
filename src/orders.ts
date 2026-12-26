import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db } from './db.js';
import { requireRole } from './auth.js';
import { HttpError } from './errors.js';
import { checkTransition } from './state.js';
import { enqueueDispatch } from './dispatch.js';
import { notifyOrder } from './tracking.js';

const createBody = z.object({
  restaurant_id: z.uuid(),
  items: z.array(z.object({
    name: z.string().min(1).max(100),
    qty: z.number().int().min(1).max(100),
    price: z.number().int().min(1).max(1_000_000),
  })).min(1).max(50),
  drop: z.object({
    lat: z.number().min(-85).max(85),
    lng: z.number().min(-180).max(180),
  }),
});
const params = z.object({ id: z.uuid() });
const statusBody = z.object({
  status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
});

const view = (o: any) => ({
  id: o.id, status: o.status, total: o.total, paid: o.paid,
  restaurant_id: o.restaurant_id, rider_id: o.rider_id, items: o.items,
  drop: { lat: o.drop_lat, lng: o.drop_lng }, created_at: o.created_at,
});

const owns = (o: any, user: { sub: string; role: string }) =>
  user.role === 'admin' || o[`${user.role}_id`] === user.sub;

export async function orderRoutes(app: FastifyInstance) {
  app.post('/api/orders', { preHandler: requireRole('customer') },
    async (req, reply) => {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !key || key.length > 200) {
        throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED',
          'Send an Idempotency-Key header');
      }
      const input = createBody.parse(req.body);
      const hash = createHash('sha256')
        .update(JSON.stringify(input)).digest('hex');

      const found = await db.query(
        'SELECT 1 FROM restaurants WHERE id = $1', [input.restaurant_id]);
      if (!found.rowCount) {
        throw new HttpError(404, 'RESTAURANT_NOT_FOUND', 'No such restaurant');
      }
      const total = input.items.reduce((sum, i) => sum + i.qty * i.price, 0);

      // The unique (customer_id, idempotency_key) rule stops duplicates
      const created = await db.query(
        `INSERT INTO orders (customer_id, restaurant_id, total, idempotency_key,
           items, drop_lat, drop_lng, request_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (customer_id, idempotency_key) DO NOTHING RETURNING *`,
        [req.user.sub, input.restaurant_id, total, key,
         JSON.stringify(input.items), input.drop.lat, input.drop.lng, hash]);
      if (created.rows[0]) return reply.code(201).send(view(created.rows[0]));

      const { rows } = await db.query(
        'SELECT * FROM orders WHERE customer_id = $1 AND idempotency_key = $2',
        [req.user.sub, key]);
      if (rows[0].request_hash !== hash) {
        throw new HttpError(409, 'IDEMPOTENCY_CONFLICT',
          'This key was used for a different order');
      }
      return view(rows[0]);
    });

  app.get('/api/orders/:id',
    { preHandler: requireRole('customer', 'restaurant', 'rider', 'admin') },
    async (req) => {
      const { id } = params.parse(req.params);
      const { rows } = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
      if (!rows[0] || !owns(rows[0], req.user)) {
        throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }
      return view(rows[0]);
    });

  app.post('/api/orders/:id/status',
    { preHandler: requireRole('customer', 'restaurant', 'rider', 'admin') },
    async (req) => {
      const { id } = params.parse(req.params);
      const { status } = statusBody.parse(req.body);
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        // Lock the row so two requests cannot change it together
        const { rows } = await client.query(
          'SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
        const order = rows[0];
        if (!order || !owns(order, req.user)) {
          throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
        }
        const result = checkTransition(order.status, status, req.user.role);
        if (result === 'ILLEGAL') {
          throw new HttpError(409, 'ILLEGAL_TRANSITION',
            `Cannot go from ${order.status} to ${status}`);
        }
        if (result === 'FORBIDDEN') {
          throw new HttpError(403, 'FORBIDDEN', 'Your role cannot do this');
        }
        if (status === 'ACCEPTED' && !order.paid) {
          throw new HttpError(409, 'PAYMENT_REQUIRED', 'Order is not paid yet');
        }

        // Free the rider's slot when the order ends
        if (status === 'DELIVERED') {
          await client.query('UPDATE riders SET load = load - 1 WHERE id = $1',
            [order.rider_id]);
        }
        if (status === 'CANCELLED') {
          const freed = await client.query(
            `UPDATE offers SET status = 'CANCELLED'
             WHERE order_id = $1 AND status IN ('PENDING','ACCEPTED')
             RETURNING rider_id`, [id]);
          for (const offer of freed.rows) {
            await client.query('UPDATE riders SET load = load - 1 WHERE id = $1',
              [offer.rider_id]);
          }
        }

        const updated = await client.query(
          'UPDATE orders SET status = $2, status_at = now() WHERE id = $1 RETURNING *', [id, status]);
        await client.query('COMMIT');
        if (status === 'READY') await enqueueDispatch(id); // new: start dispatch
        notifyOrder(id);
        return view(updated.rows[0]);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    });
}