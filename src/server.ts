import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { ZodError } from 'zod';
import { db, redis } from './db.js';
import { evalRoutes } from './eval.js';
import { orderRoutes } from './orders.js';
import { paymentRoutes } from './payments.js';
import { riderRoutes } from './riders.js';
import { trackingRoutes } from './tracking.js';
import { startDispatchWorker } from './dispatch.js';
import { supportRoutes } from './support.js';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { spec } from './docs.js';
import { loginRoutes } from './login.js';
import rateLimit from '@fastify/rate-limit';

const { JWT_SECRET, ENABLE_EVAL_HOOKS, PORT = '3000' } = process.env;
if (!JWT_SECRET) throw new Error('JWT_SECRET is required');

const app = Fastify({ logger: true });
await app.register(jwt, { secret: JWT_SECRET });
await app.register(rateLimit, {
  global: false, // only the routes that ask for it
  errorResponseBuilder: () => ({
    statusCode: 429, code: 'RATE_LIMITED',
    message: 'Too many requests, try again in a minute',
  }),
});
await app.register(swagger, { mode: 'static', specification: { document: spec } });
await app.register(swaggerUi, { routePrefix: '/docs' });

// One error format for the whole API
app.setErrorHandler((err: any, req, reply) => {
  if (err instanceof ZodError) {
    return reply.code(400).send({ error: {
      code: 'VALIDATION_ERROR',
      message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    } });
  }
  const status = err.statusCode ?? 500;
  if (status >= 500) req.log.error(err);
  return reply.code(status).send({ error: {
    code: status >= 500 ? 'INTERNAL_ERROR' : err.code ?? 'ERROR',
    message: status >= 500 ? 'Something went wrong' : err.message,
  } });
});
app.setNotFoundHandler((_req, reply) =>
  reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

app.get('/', async (_req, reply) => reply.redirect('/docs'));
// For the uptime monitor: no database calls
app.get('/ping', async () => ({ status: 'ok' }));

app.get('/health', async () => {
  await db.query('SELECT 1');
  await redis.ping();
  return { status: 'ok' };
});

if (ENABLE_EVAL_HOOKS === 'true') await app.register(evalRoutes);
await app.register(orderRoutes);
await app.register(loginRoutes);
await app.register(paymentRoutes);
await app.register(riderRoutes);
await app.register(trackingRoutes);
await app.register(supportRoutes);
await startDispatchWorker(app.log);

await app.listen({ port: Number(PORT), host: '0.0.0.0' });