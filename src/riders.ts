import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, redis } from './db.js';
import { requireRole } from './auth.js';
import { HttpError } from './errors.js';
import { notifyOrder, notifyRider } from './tracking.js';

const location = z.object({
  lat: z.number().min(-85).max(85),
  lng: z.number().min(-180).max(180),
});

// A rider may only act as themselves
function self(req: FastifyRequest) {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  if (id !== req.user.sub) throw new HttpError(403, 'FORBIDDEN', 'Not your account');
  return id;
}

export async function riderRoutes(app: FastifyInstance) {
  const auth = { preHandler: requireRole('rider') };

  app.post('/api/riders/:id/location', auth, async (req) => {
    const id = self(req);
    const { lat, lng } = location.parse(req.body);
    await redis.pipeline()
      .geoadd('riders:geo', lng, lat, id)
      .zadd('riders:seen', Date.now(), id)
      .exec();
    notifyRider(id, { lat, lng });
    return { ok: true };
  });

  app.get('/api/riders/:id/offers', auth, async (req) => {
    const id = self(req);
    const { rows } = await db.query(
      `SELECT id AS offer_id, order_id FROM offers
       WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()`, [id]);
    return { offers: rows };
  });

  app.post('/api/riders/:id/offers/:offerId/accept', auth, async (req) => {
    const id = self(req);
    const { offerId } = z.object({ offerId: z.uuid() }).parse(req.params);
    const found = await db.query(
      'SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2', [offerId, id]);
    if (!found.rows[0]) throw new HttpError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    const orderId = found.rows[0].order_id;

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const order = await client.query(
        'SELECT status, rider_id FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
      const accepted = await client.query(
        `UPDATE offers SET status = 'ACCEPTED'
         WHERE id = $1 AND status = 'PENDING' AND expires_at > now()`, [offerId]);
      if (accepted.rowCount) {
        await client.query('UPDATE orders SET rider_id = $2 WHERE id = $1',
          [orderId, id]);
      } else if (order.rows[0].rider_id !== id) {
        throw new HttpError(409, 'OFFER_EXPIRED', 'Offer is no longer available');
      }
      await client.query('COMMIT');
      notifyOrder(orderId);
      return { accepted: true, order_id: orderId };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  // Stops in order: pickups first, then drops by nearest next
  app.get('/api/riders/:id/route', auth, async (req) => {
    const id = self(req);
    const { rows } = await db.query(
      `SELECT o.id, o.status, o.drop_lat, o.drop_lng, r.lat, r.lng
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.rider_id = $1 AND o.status NOT IN ('DELIVERED','CANCELLED')
       ORDER BY o.created_at`, [id]);

    const pickups = rows.filter((o) => o.status !== 'PICKED_UP').map((o) =>
      ({ type: 'pickup', order_id: o.id, lat: o.lat, lng: o.lng }));
    const left = rows.map((o) =>
      ({ type: 'drop', order_id: o.id, lat: o.drop_lat, lng: o.drop_lng }));
    const drops: typeof left = [];
    let at = { lat: rows[0]?.lat ?? 0, lng: rows[0]?.lng ?? 0 };
    const gap = (p: { lat: number; lng: number }) =>
      (p.lat - at.lat) ** 2 + (p.lng - at.lng) ** 2;
    while (left.length) {
      left.sort((a, b) => gap(a) - gap(b));
      const next = left.shift()!;
      drops.push(next);
      at = next;
    }
    return { stops: [...pickups, ...drops] };
  });
}