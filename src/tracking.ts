import type { FastifyInstance } from 'fastify';
import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { db, redis } from './db.js';
import { requireRole } from './auth.js';
import { HttpError } from './errors.js';

type Point = { lat: number; lng: number };

const bus = new EventEmitter();
bus.setMaxListeners(0);
export const notifyOrder = (id: string) => bus.emit(`order:${id}`);
export const notifyRider = (id: string, p: Point) => bus.emit(`rider:${id}`, p);

// Straight-line distance in km
function km(a: Point, b: Point) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) *
    Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
// Assumes 20 km/h and roads 1.3 times longer than a straight line
const travel = (a: Point, b: Point) => Math.round((km(a, b) * 1.3 / 20) * 3600);

export function eta(o: any, rider: Point | null) {
  if (o.status === 'DELIVERED') return 0;
  if (o.status === 'CANCELLED') return null;
  const shop = { lat: o.shop_lat, lng: o.shop_lng };
  const drop = { lat: o.drop_lat, lng: o.drop_lng };
  if (o.status === 'PICKED_UP') return travel(rider ?? shop, drop);
  const prep = o.status === 'READY' ? 0 : 600;
  const pickup = rider ? travel(rider, shop) : 300;
  return Math.max(prep, pickup) + travel(shop, drop);
}

export const load = async (id: string) => (await db.query(
  `SELECT o.*, r.lat AS shop_lat, r.lng AS shop_lng
   FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
   WHERE o.id = $1`, [id])).rows[0];

export async function trackingRoutes(app: FastifyInstance) {
  app.get('/api/orders/:id/track',
    { preHandler: requireRole('customer', 'admin') },
    async (req, reply) => {
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      let order = await load(id);
      if (!order || (req.user.role !== 'admin' && order.customer_id !== req.user.sub)) {
        throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }

      reply.hijack(); // we write the stream ourselves
      const res = reply.raw;
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'x-accel-buffering': 'no',
      });
      const send = (event: string, data: object) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      let riderId: string | null = null;
      let position: Point | null = null;
      const onMove = (p: Point) => {
        position = p;
        send('location', { order_id: id, status: order.status, ...p,
          eta_seconds: eta(order, position) });
      };

      const refresh = async () => {
        order = await load(id);
        if (order.rider_id && order.rider_id !== riderId) {
          riderId = order.rider_id as string;
          const [found] = await redis.geopos('riders:geo', riderId);
          if (found) position = { lat: Number(found[1]), lng: Number(found[0]) };
          if (res.destroyed) return;
          bus.on(`rider:${riderId}`, onMove);
        }
        send('status', { order_id: id, status: order.status,
          rider_id: order.rider_id, rider_location: position,
          eta_seconds: eta(order, position) });
        if (['DELIVERED', 'CANCELLED'].includes(order.status)) res.end();
      };

      // Run refreshes one after another so events stay in order
      let chain = Promise.resolve();
      const onChange = () => {
        chain = chain.then(refresh).catch((err) => req.log.error(err));
      };

      const beat = setInterval(() => res.write(': ping\n\n'), 15_000);
      res.on('close', () => {
        clearInterval(beat);
        bus.off(`order:${id}`, onChange);
        if (riderId) bus.off(`rider:${riderId}`, onMove);
      });
      bus.on(`order:${id}`, onChange);
      onChange(); // send the current state first
    });
}