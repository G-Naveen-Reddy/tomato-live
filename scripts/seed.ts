import { randomBytes, scryptSync } from 'node:crypto';
import { db, redis } from '../src/db.js';

for (const role of ['customer', 'restaurant', 'rider', 'admin']) {
  const salt = randomBytes(16).toString('hex');
  const hash = `${salt}:${scryptSync('demo1234', salt, 32).toString('hex')}`;
  const { rows } = await db.query(
    `INSERT INTO users (role, email, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET password_hash = $3 RETURNING id`,
    [role, `${role}@demo.test`, hash]);
  const id = rows[0].id;
  if (role === 'rider') {
    await db.query(
      'INSERT INTO riders (id, capacity) VALUES ($1, 2) ON CONFLICT DO NOTHING', [id]);
  }
  if (role === 'restaurant') {
    await db.query(
      `INSERT INTO restaurants (id, lat, lng) VALUES ($1, 12.97, 77.59)
       ON CONFLICT DO NOTHING`, [id]);
  }
  console.log(role.padEnd(10), `${role}@demo.test`, id);
}
await db.end();
redis.disconnect();