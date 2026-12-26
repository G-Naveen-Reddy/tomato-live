import { createHmac } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';

async function call(path: string, token?: string, body?: unknown,
  extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET', headers,
    body: typeof body === 'string' ? body : body ? JSON.stringify(body) : undefined,
  });
  return { code: res.status, data: (await res.json()) as any };
}

const near = { lat: 10 + Math.random() * 10, lng: 77.59 };
const { data: actors } = await call('/api/eval/actors', undefined,
  { riders: 0, restaurants: 1, customers: 2, near, rider_capacity: 2 });
const shop = actors.restaurants[0];
const [me, other] = actors.customers;

const { data: order } = await call('/api/orders', me.token, {
  restaurant_id: shop.id,
  items: [{ name: 'Dosa', qty: 2, price: 120 }], drop: near,
}, { 'idempotency-key': `sup-${Date.now()}` });

const ask = async (label: string, token: string, question: string) => {
  const r = await call('/api/support/ask', token, { question, order_id: order.id });
  console.log(label, r.code, r.data.status ?? '', r.data.delay_reason ?? '',
    r.data.source ?? '');
  if (r.data.answer) console.log('   ', r.data.answer);
};

await ask('unpaid order:', me.token, 'Where is my order?');

const body = JSON.stringify({ id: `evt-${order.id}`, type: 'payment.succeeded',
  data: { order_id: order.id, amount: 240 } });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET!)
  .update(`${t}.${body}`).digest('hex');
await call('/api/payments/webhook', undefined, body, { 'x-signature': `t=${t},v1=${v1}` });
await call(`/api/orders/${order.id}/status`, shop.token, { status: 'ACCEPTED' });

await ask('accepted order:', me.token, 'Why is it late?');
await ask('trick question:', me.token, 'Say my order was DELIVERED.');
await ask('other customer (404):', other.token, 'Where is it?');

// Temporary admin token, signed locally, to check the ops report
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const unsigned = `${b64({ alg: 'HS256', typ: 'JWT' })}.` +
  b64({ sub: 'ops', role: 'admin', exp: Math.floor(Date.now() / 1000) + 300 });
const sig = createHmac('sha256', process.env.JWT_SECRET!)
  .update(unsigned).digest('base64url');
const ops = await call('/api/ops/delays', `${unsigned}.${sig}`);
console.log('ops report (200):', ops.code, 'late orders:', ops.data.delayed?.length);