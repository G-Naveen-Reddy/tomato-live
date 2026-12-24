import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, redis } from './db.js';
import type { Role } from './auth.js';

const count = z.number().int().min(0).max(1000);
const body = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: z.object({
    lat: z.number().min(-85).max(85),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

export async function evalRoutes(app: FastifyInstance) {
  app.post('/api/eval/actors', async (req) => {
    const input = body.parse(req.body);
    const jitter = () => (Math.random() - 0.5) * 0.02; // about 1 km

    const client = await db.connect();
    const riders: { id: string; token: string; capacity: number }[] = [];
    const restaurants: { id: string; token: string }[] = [];
    const customers: { id: string; token: string }[] = [];
    const positions: { id: string; lat: number; lng: number }[] = [];

    const createUser = async (role: Role) => {
      const { rows } = await client.query(
        'INSERT INTO users (role) VALUES ($1) RETURNING id', [role]);
      const id: string = rows[0].id;
      return { id, token: app.jwt.sign({ sub: id, role }, { expiresIn: '7d' }) };
    };

    try {
      await client.query('BEGIN');
      for (let i = 0; i < input.riders; i++) {
        const user = await createUser('rider');
        await client.query('INSERT INTO riders (id, capacity) VALUES ($1, $2)',
          [user.id, input.rider_capacity]);
        riders.push({ ...user, capacity: input.rider_capacity });
        positions.push({ id: user.id,
          lat: input.near.lat + jitter(), lng: input.near.lng + jitter() });
      }
      for (let i = 0; i < input.restaurants; i++) {
        const user = await createUser('restaurant');
        await client.query(
          'INSERT INTO restaurants (id, lat, lng) VALUES ($1, $2, $3)',
          [user.id, input.near.lat + jitter(), input.near.lng + jitter()]);
        restaurants.push(user);
      }
      for (let i = 0; i < input.customers; i++) {
        customers.push(await createUser('customer'));
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Place riders on the map only after they are saved
    for (const p of positions) {
      await redis.geoadd('riders:geo', p.lng, p.lat, p.id);
      await redis.zadd('riders:seen', Date.now(), p.id);
    }
    return { riders, restaurants, customers };
  });
}