import { createHmac } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const secret = process.env.PAYMENT_WEBHOOK_SECRET!;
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
const actors = await call('/api/eval/actors', undefined,
  { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 2 });
const rider = actors.riders[0];
const shop = actors.restaurants[0];
const customer = actors.customers[0].token;

const order = await call('/api/orders', customer, {
  restaurant_id: shop.id,
  items: [{ name: 'Dosa', qty: 2, price: 120 }],
  drop: { lat: near.lat + 0.02, lng: near.lng },
}, { 'idempotency-key': `track-${Date.now()}` });

// Open the live stream and print each event as it arrives
const stream = await fetch(`${base}/api/orders/${order.id}/track`,
  { headers: { authorization: `Bearer ${customer}` } });
console.log('stream opened (200):', stream.status);
const reading = (async () => {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream.body!) {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop()!;
    for (const part of parts) {
      const [first = '', second = ''] = part.split('\n');
      if (!first.startsWith('event:')) continue;
      const d = JSON.parse(second.slice(6));
      console.log(first.slice(7).padEnd(8), d.status, 'eta:', d.eta_seconds);
    }
  }
  console.log('stream closed after delivery');
})();

const body = JSON.stringify({ id: `evt-${order.id}`, type: 'payment.succeeded',
  data: { order_id: order.id, amount: 240 } });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
await call('/api/payments/webhook', undefined, body, { 'x-signature': `t=${t},v1=${v1}` });

const status = async (token: string, next: string) => {
  await call(`/api/orders/${order.id}/status`, token, { status: next });
  await sleep(1500);
};
const ping = async (lat: number) => {
  await call(`/api/riders/${rider.id}/location`, rider.token, { lat, lng: near.lng });
  await sleep(1500);
};

await ping(near.lat);
await status(shop.token, 'ACCEPTED');
await status(shop.token, 'READY');

let offer: any;
for (let i = 0; i < 20 && !offer; i++) {
  offer = (await call(`/api/riders/${rider.id}/offers`, rider.token)).offers[0];
  if (!offer) await sleep(1000);
}
if (!offer) throw new Error('No offer received');
await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token, {});
await sleep(1500);
await status(rider.token, 'PICKED_UP');
await ping(near.lat + 0.01);
await ping(near.lat + 0.019);
await status(rider.token, 'DELIVERED');
await reading;