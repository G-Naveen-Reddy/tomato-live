import { createHmac } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const secret = process.env.PAYMENT_WEBHOOK_SECRET!;

async function post(path: string, body: string, headers: Record<string, string>) {
  const res = await fetch(base + path, {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', ...headers },
  });
  return { code: res.status, data: (await res.json()) as any };
}

const { data: actors } = await post('/api/eval/actors', JSON.stringify({
  riders: 0, restaurants: 1, customers: 1,
  near: { lat: 12.97, lng: 77.59 }, rider_capacity: 2,
}), {});
const restaurant = actors.restaurants[0];

const { data: order } = await post('/api/orders', JSON.stringify({
  restaurant_id: restaurant.id,
  items: [{ name: 'Dosa', qty: 2, price: 120 }],
  drop: { lat: 12.97, lng: 77.59 },
}), {
  authorization: `Bearer ${actors.customers[0].token}`,
  'idempotency-key': `pay-${Date.now()}`,
});

function send(amount: number, id: string, key = secret, age = 0) {
  const body = JSON.stringify({ id, type: 'payment.succeeded',
    data: { order_id: order.id, amount } });
  const t = Math.floor(Date.now() / 1000) - age;
  const v1 = createHmac('sha256', key).update(`${t}.${body}`).digest('hex');
  return post('/api/payments/webhook', body, { 'x-signature': `t=${t},v1=${v1}` });
}

const id = `evt-${Date.now()}`;
console.log('forged (401):', (await send(240, id, 'wrong')).code);
console.log('stale (401):', (await send(240, id, secret, 600)).code);
console.log('wrong amount (400):', (await send(1, id)).code);
console.log('valid (200):', (await send(240, id)).code);
console.log('replay (409):', (await send(240, id)).code);

const accept = await post(`/api/orders/${order.id}/status`,
  JSON.stringify({ status: 'ACCEPTED' }),
  { authorization: `Bearer ${restaurant.token}` });
console.log('accept paid (200):', accept.code, accept.data.status);