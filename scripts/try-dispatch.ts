import { createHmac } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const secret = process.env.PAYMENT_WEBHOOK_SECRET!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(path: string, token?: string, body?: unknown,
  extra: Record<string, string> = {}, method = 'POST') {
  const headers: Record<string, string> = { ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method, headers,
    body: typeof body === 'string' ? body : body ? JSON.stringify(body) : undefined,
  });
  return { code: res.status, data: (await res.json()) as any };
}

// A new area each run, so earlier test data does not interfere
const near = { lat: 10 + Math.random() * 10, lng: 77.59 };
const { data: actors } = await call('/api/eval/actors', undefined,
  { riders: 5, restaurants: 1, customers: 1, near, rider_capacity: 2 });
const restaurant = actors.restaurants[0];
const customer = actors.customers[0].token;

const orders: string[] = await Promise.all(Array.from({ length: 15 }, async (_, i) => {
  const { data: order } = await call('/api/orders', customer, {
    restaurant_id: restaurant.id,
    items: [{ name: 'Dosa', qty: 2, price: 120 }], drop: near,
  }, { 'idempotency-key': `race-${Date.now()}-${i}` });
  const body = JSON.stringify({ id: `evt-${order.id}`, type: 'payment.succeeded',
    data: { order_id: order.id, amount: 240 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  await call('/api/payments/webhook', undefined, body, { 'x-signature': `t=${t},v1=${v1}` });
  await call(`/api/orders/${order.id}/status`, restaurant.token, { status: 'ACCEPTED' });
  return order.id;
}));

await Promise.all(actors.riders.map((r: any) =>
  call(`/api/riders/${r.id}/location`, r.token, near)));
await Promise.all(orders.map((id) =>
  call(`/api/orders/${id}/status`, restaurant.token, { status: 'READY' })));
const readyAt = Date.now();
console.log('waiting for offers...');
await sleep(12_000);

const offers: any[] = [];
for (const rider of actors.riders) {
  const { data } = await call(`/api/riders/${rider.id}/offers`,
    rider.token, undefined, {}, 'GET');
  offers.push(...data.offers.map((o: any) => ({ ...o, rider })));
}
console.log('offers made (10):', offers.length);
console.log('most per rider (2):', Math.max(0, ...actors.riders.map(
  (r: any) => offers.filter((o) => o.rider.id === r.id).length)));
console.log('orders offered twice (0):',
  offers.length - new Set(offers.map((o) => o.order_id)).size);

const accept = (o: any) =>
  call(`/api/riders/${o.rider.id}/offers/${o.offer_id}/accept`, o.rider.token, {});
const [late, ...rest] = offers;
const results = await Promise.all(rest.flatMap((o) => [accept(o), accept(o)]));
console.log('accept calls succeeded (18):', results.filter((r) => r.code === 200).length);

let matching = 0;
for (const o of rest) {
  const { data } = await call(`/api/orders/${o.order_id}`, customer, undefined, {}, 'GET');
  if (data.rider_id === o.rider.id) matching++;
}
console.log('orders with the right rider (9):', matching);

console.log('waiting for one offer to time out...');
await sleep(Math.max(0, 36_000 - (Date.now() - readyAt)));
if (late) console.log('late accept (409):', (await accept(late)).code);