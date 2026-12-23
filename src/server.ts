import Fastify from 'fastify';
import pg from 'pg';
import { Redis } from 'ioredis';

const { DATABASE_URL, REDIS_URL, PORT = '3000' } = process.env;
if (!DATABASE_URL || !REDIS_URL) {
  throw new Error('DATABASE_URL and REDIS_URL are required');
}

const db = new pg.Pool({ connectionString: DATABASE_URL });
const redis = new Redis(REDIS_URL);
const app = Fastify({ logger: true });

// Confirms the API can reach both databases
app.get('/health', async () => {
  await db.query('SELECT 1');
  await redis.ping();
  return { status: 'ok' };
});

await app.listen({ port: Number(PORT), host: '0.0.0.0' });