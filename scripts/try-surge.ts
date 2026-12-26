import { createHmac, randomUUID } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(path: string, token?: string, body?: unknown,
  extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET', headers,
    body: typeof body === 'string' ? body : body ? JSON.stringify(body) : undefined,
  });
  return (await res.json()) as any;
}

const admin = (await call('/api/auth/login', undefined,
  { email: 'admin@demo.test', password: 'demo1234' })).token;
console.log('before:', await call('/api/ops/surge', admin));

const near = { lat: 10 + Math.random() * 10, lng: 77.59 };
const actors = await call('/api/eval/actors', undefined,
  { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 2 });
const shop = actors.restaurants[0];

await Promise.all(Array.from({ length: 10 }, async () => {
  const order = await call('/api/orders', actors.customers[0].token, {
    restaurant_id: shop.id, drop: near,
    items: [{ name: 'Dosa', qty: 2, price: 120 }],
  }, { 'idempotency-key': randomUUID() });
  const body = JSON.stringify({ id: `evt-${order.id}`, type: 'payment.succeeded',
    data: { order_id: order.id, amount: 240 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET!)
    .update(`${t}.${body}`).digest('hex');
  await call('/api/payments/webhook', undefined, body,
    { 'x-signature': `t=${t},v1=${v1}` });
  for (const status of ['ACCEPTED', 'READY']) {
    await call(`/api/orders/${order.id}/status`, shop.token, { status });
  }
}));

await sleep(5000);
console.log('after:', await call('/api/ops/surge', admin));