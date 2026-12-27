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

const near = { lat: 10 + Math.random() * 10, lng: 77.59 };
const far = { lat: near.lat + 0.01, lng: near.lng }; // about 1 km away
const actors = await call('/api/eval/actors', undefined,
  { riders: 2, restaurants: 1, customers: 1, near, rider_capacity: 2 });
const shop = actors.restaurants[0];
const [a, b] = actors.riders;
const ping = (rider: any, p: object) =>
  call(`/api/riders/${rider.id}/location`, rider.token, p);

async function readyOrder() {
  const order = await call('/api/orders', actors.customers[0].token, {
    restaurant_id: shop.id, drop: far,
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
}

async function takeOffer(rider: any) {
  for (let i = 0; i < 10; i++) {
    const { offers } = await call(`/api/riders/${rider.id}/offers`, rider.token);
    if (offers[0]) {
      await call(`/api/riders/${rider.id}/offers/${offers[0].offer_id}/accept`,
        rider.token, {});
      return true;
    }
    await sleep(1000);
  }
  return false;
}

await ping(a, near);
await ping(b, far);
await readyOrder();
console.log('first order to rider A:', await takeOffer(a));

// Swap places: B is now the closer rider
await ping(a, far);
await ping(b, near);
await readyOrder();
console.log('second order batched to A, although B is closer:', await takeOffer(a));

const { stops } = await call(`/api/riders/${a.id}/route`, a.token);
console.log('route:', stops.map((s: any) => s.type).join(' -> '));