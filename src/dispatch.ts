import { Queue, Worker } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import { db, redis } from './db.js';

const url = new URL(process.env.REDIS_URL!);
const connection = {
  host: url.hostname,
  port: Number(url.port),
  username: url.username || undefined,
  password: decodeURIComponent(url.password) || undefined,
  tls: url.protocol === 'rediss:' ? {} : undefined,
  maxRetriesPerRequest: null,
};

type Job = { orderId?: string; offerId?: string; attempt?: number };
const QUEUE = process.env.QUEUE_NAME ?? 'dispatch';
const queue = new Queue<Job>(QUEUE, {
  connection,
  defaultJobOptions: {
    removeOnComplete: true, removeOnFail: 100,
    attempts: 3, backoff: { type: 'fixed', delay: 1000 },
  },
});

export const enqueueDispatch = (orderId: string, delay = 0, attempt = 1) =>
  queue.add('offer', { orderId, attempt }, { delay });
const enqueueExpiry = (offerId: string, delay: number) =>
  queue.add('expire', { offerId }, { delay });

// Online riders within the radius, nearest first
async function nearbyRiders(lat: number, lng: number, radiusKm: number) {
  // Riders silent for 60 seconds go offline
  const stale = await redis.zrangebyscore('riders:seen', 0, Date.now() - 60_000);
  if (stale.length) {
    await redis.pipeline()
      .zrem('riders:geo', ...stale)
      .zrem('riders:seen', ...stale)
      .exec();
  }
  return (await redis.geosearch('riders:geo', 'FROMLONLAT', lng, lat,
    'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', 200)) as string[];
}

const WAITING = `o.status = 'READY' AND o.rider_id IS NULL
  AND o.status_at > now() - interval '30 minutes'
  AND NOT EXISTS (SELECT 1 FROM offers f
                  WHERE f.order_id = o.id AND f.status = 'PENDING')`;
const isSurge = (waiting: number, free: number) => waiting >= 5 && waiting > free;

async function freeSlots(riderIds: string[]) {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(capacity - load), 0)::int AS free
     FROM riders WHERE id = ANY($1::uuid[])`, [riderIds]);
  return rows[0].free as number;
}

export async function surgeReport() {
  const { rows } = await db.query(
    `SELECT count(*)::int AS waiting FROM orders o WHERE ${WAITING}`);
  const online = await redis.zrangebyscore('riders:seen', Date.now() - 60_000, '+inf');
  const free = await freeSlots(online);
  return { waiting_orders: rows[0].waiting, online_riders: online.length,
    free_slots: free, surge: isSurge(rows[0].waiting, free) };
}

async function offerOrder(orderId: string, attempt: number, log: FastifyBaseLogger) {
  const { rows } = await db.query(
    `SELECT r.lat, r.lng,
       EXTRACT(EPOCH FROM now() - o.status_at)::float AS waited
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1 AND o.status = 'READY' AND o.rider_id IS NULL`, [orderId]);
  if (!rows[0]) return;
  const { lat, lng, waited } = rows[0];

  // How busy is this area?
  const area = await db.query(
    `SELECT count(*)::int AS waiting
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE ${WAITING} AND abs(r.lat - $1) < 0.07 AND abs(r.lng - $2) < 0.07`,
    [lat, lng]);
  let candidates = await nearbyRiders(lat, lng, 5);
  const surge = isSurge(area.rows[0].waiting, await freeSlots(candidates));
  if (surge) candidates = await nearbyRiders(lat, lng, 8);

  // Batching: prefer a rider already collecting a nearby order here
  const batch = await db.query(
    `SELECT f.rider_id AS id FROM offers f
     JOIN orders p ON p.id = f.order_id
     JOIN orders n ON n.id = $1
     WHERE f.status IN ('PENDING','ACCEPTED') AND p.status = 'READY'
       AND p.restaurant_id = n.restaurant_id
       AND abs(p.drop_lat - n.drop_lat) < 0.018
       AND abs(p.drop_lng - n.drop_lng) < 0.018`, [orderId]);
  const mates = new Set<string>(batch.rows.map((r) => r.id));
  candidates = [...candidates.filter((id) => mates.has(id)),
    ...candidates.filter((id) => !mates.has(id))];

  const client = await db.connect();
  let offerId: string | undefined;
  try {
    await client.query('BEGIN');
    // Lock the order, then check again
    const order = await client.query(
      `SELECT 1 FROM orders WHERE id = $1 AND status = 'READY'
       AND rider_id IS NULL FOR UPDATE`, [orderId]);
    const live = await client.query(
      `SELECT 1 FROM offers WHERE order_id = $1
       AND status IN ('PENDING','ACCEPTED')`, [orderId]);
    if (!order.rowCount || live.rowCount) {
      await client.query('COMMIT');
      return;
    }
    // Reserve one slot on the first suitable rider that has room
    const rider = await client.query(
      `UPDATE riders SET load = load + 1 WHERE id = (
         SELECT id FROM riders
         WHERE id = ANY($1::uuid[]) AND load < capacity
           AND id NOT IN (SELECT rider_id FROM offers WHERE order_id = $2
                          AND expires_at > now() - interval '60 seconds')
         ORDER BY array_position($1::uuid[], id)
         LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id`, [candidates, orderId]);
    if (rider.rows[0]) {
      const offer = await client.query(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         VALUES ($1, $2, now() + interval '30 seconds') RETURNING id`,
        [orderId, rider.rows[0].id]);
      offerId = offer.rows[0].id;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (offerId) await enqueueExpiry(offerId, 30_500);
  else if (waited < 30 * 60) {
    const delay = surge ? (waited > 60 ? 15_000 : 30_000)
      : Math.min(3000 * attempt, 20_000);
    await enqueueDispatch(orderId, delay, attempt + 1);
  } else log.warn({ orderId }, 'no rider found, giving up');
}

async function expireOffer(offerId: string) {
  const found = await db.query('SELECT order_id FROM offers WHERE id = $1', [offerId]);
  if (!found.rows[0]) return;
  const orderId: string = found.rows[0].order_id;

  const client = await db.connect();
  let expired = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const { rows } = await client.query(
      `UPDATE offers SET status = 'EXPIRED'
       WHERE id = $1 AND status = 'PENDING' AND expires_at <= now()
       RETURNING rider_id`, [offerId]);
    if (rows[0]) {
      expired = true;
      await client.query('UPDATE riders SET load = load - 1 WHERE id = $1',
        [rows[0].rider_id]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (expired) await enqueueDispatch(orderId);
  else {
    const pending = await db.query(
      `SELECT 1 FROM offers WHERE id = $1 AND status = 'PENDING'`, [offerId]);
    if (pending.rowCount) await enqueueExpiry(offerId, 1000); // fired early
  }
}

export async function startDispatchWorker(log: FastifyBaseLogger) {
  const worker = new Worker<Job>(QUEUE, async (job) => {
    if (job.name === 'offer') {
      await offerOrder(job.data.orderId!, job.data.attempt ?? 1, log);
    } else {
      await expireOffer(job.data.offerId!);
    }
  }, { connection, concurrency: 5 });
  worker.on('failed', (_job, err) => log.error(err, 'dispatch job failed'));

  // After a restart, pick up anything left unfinished
  const waiting = await db.query(
    `SELECT id FROM orders WHERE status = 'READY' AND rider_id IS NULL`);
  for (const o of waiting.rows) await enqueueDispatch(o.id);
  const pending = await db.query(`SELECT id FROM offers WHERE status = 'PENDING'`);
  for (const o of pending.rows) await enqueueExpiry(o.id, 30_500);
}