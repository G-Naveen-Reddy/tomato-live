import { createHmac, randomUUID } from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const ORDERS = Number(process.argv[2] ?? 200);
const RIDERS = Number(process.argv[3] ?? 100);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errors: Record<string, number> = {};

async function call(path: string, token?: string, body?: unknown,
  extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  try {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET', headers,
      body: typeof body === 'string' ? body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json()) as any;
    if (!res.ok) {
      const key = `${res.status} ${data.error?.code}`;
      errors[key] = (errors[key] ?? 0) + 1;
    }
    return { ok: res.ok, data };
  } catch {
    errors.network = (errors.network ?? 0) + 1;
    return { ok: false, data: {} as any };
  }
}

const near = { lat: 10 + Math.random() * 10, lng: 77.59 };
const spot = () => ({ lat: near.lat + (Math.random() - 0.5) * 0.02,
  lng: near.lng + (Math.random() - 0.5) * 0.02 });

const setup = await call('/api/eval/actors', undefined,
  { riders: RIDERS, restaurants: 10, customers: 20, near, rider_capacity: 2 });
if (!setup.ok) throw new Error('Could not create test users');
const { riders, restaurants, customers } = setup.data;

const readyAt = new Map<string, number>();
const shopOf = new Map<string, string>();
const acceptedBy = new Map<string, Set<string>>();
const waits: number[] = [];
let delivered = 0, mostActive = 0, stop = false;

async function deliver(rider: any, orderId: string, done: () => void) {
  await sleep(10_000);
  await call(`/api/orders/${orderId}/status`, rider.token, { status: 'PICKED_UP' });
  await sleep(5_000);
  done(); // count the slot as free before the server frees it
  const r = await call(`/api/orders/${orderId}/status`, rider.token,
    { status: 'DELIVERED' });
  if (r.ok) delivered++;
}

async function drive(rider: any) {
  let active = 0;
  await sleep(Math.random() * 5000);
  while (!stop) {
    await call(`/api/riders/${rider.id}/location`, rider.token, spot());
    const { data } = await call(`/api/riders/${rider.id}/offers`, rider.token);
    for (const offer of data.offers ?? []) {
      const r = await call(
        `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token, {});
      if (!r.ok) continue;
      mostActive = Math.max(mostActive, ++active);
      const who = acceptedBy.get(offer.order_id) ?? new Set<string>();
      acceptedBy.set(offer.order_id, who.add(rider.id));
      const since = readyAt.get(offer.order_id);
      if (since) waits.push((Date.now() - since) / 1000);
      void deliver(rider, offer.order_id, () => active--);
    }
    await sleep(5000);
  }
}

async function placeOrder(i: number) {
  const shop = restaurants[i % restaurants.length];
  const created = await call('/api/orders', customers[i % customers.length].token, {
    restaurant_id: shop.id,
    items: [{ name: 'Dosa', qty: 2, price: 120 }], drop: spot(),
  }, { 'idempotency-key': randomUUID() });
  if (!created.ok) return;
  const id = created.data.id;
  shopOf.set(id, shop.id);
  const body = JSON.stringify({ id: `evt-${id}`, type: 'payment.succeeded',
    data: { order_id: id, amount: 240 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET!)
    .update(`${t}.${body}`).digest('hex');
  await call('/api/payments/webhook', undefined, body,
    { 'x-signature': `t=${t},v1=${v1}` });
  await call(`/api/orders/${id}/status`, shop.token, { status: 'ACCEPTED' });
  readyAt.set(id, Date.now());
  await call(`/api/orders/${id}/status`, shop.token, { status: 'READY' });
}

console.log(`${ORDERS} orders, ${RIDERS} riders against ${base}`);
const start = Date.now();
const driving = riders.map(drive);
const placing: Promise<void>[] = [];
for (let i = 0; i < ORDERS; i++) {
  placing.push(placeOrder(i));
  await sleep(120_000 / ORDERS);
}
await Promise.all(placing);

while (delivered < ORDERS && Date.now() - start < 420_000) {
  await sleep(10_000);
  console.log(`delivered ${delivered}/${ORDERS}`);
}
stop = true;
await Promise.all(driving);

console.log('orders created:', shopOf.size);
console.log('delivered:', delivered);
console.log('double assignments (0):',
  [...acceptedBy.values()].filter((s) => s.size > 1).length);
console.log('most orders on one rider (max 2):', mostActive);
console.log('seconds to assign, average and worst:',
  (waits.reduce((a, b) => a + b, 0) / (waits.length || 1)).toFixed(1),
  Math.max(0, ...waits).toFixed(1));
console.log('errors:', errors);
process.exit();