import type { FastifyInstance } from 'fastify';
import { scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db } from './db.js';
import { HttpError } from './errors.js';

export async function loginRoutes(app: FastifyInstance) {
    app.post('/api/auth/login', { config: { rateLimit: {
    max: 10, timeWindow: '1 minute', hook: 'preHandler',
    keyGenerator: (req) => String((req.body as any)?.email),
  } } }, async (req) => {
    const { email, password } = z.object({
      email: z.email(), password: z.string().min(1).max(100),
    }).parse(req.body);

    const { rows } = await db.query(
      'SELECT id, role, password_hash FROM users WHERE email = $1', [email]);
    const [salt = '', hash = ''] = (rows[0]?.password_hash ?? '').split(':');
    const ok = hash && timingSafeEqual(
      scryptSync(password, salt, 32), Buffer.from(hash, 'hex'));
    if (!ok) {
      throw new HttpError(401, 'INVALID_LOGIN', 'Wrong email or password');
    }
    const user = { id: rows[0].id, role: rows[0].role };
    return { token: app.jwt.sign({ sub: user.id, role: user.role },
      { expiresIn: '7d' }), user };
  });
}