import pg from 'pg';
import { Redis } from 'ioredis';

const { DATABASE_URL, REDIS_URL } = process.env;
if (!DATABASE_URL || !REDIS_URL) {
  throw new Error('DATABASE_URL and REDIS_URL are required');
}

export const db = new pg.Pool({ connectionString: DATABASE_URL });
export const redis = new Redis(REDIS_URL);