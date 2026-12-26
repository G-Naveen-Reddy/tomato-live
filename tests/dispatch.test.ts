import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';

const base = process.env.API_URL ?? 'http://localhost:3000';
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
  return { code: res.status, data: (await res.json()) as any };
}

async function world(riders: number) {
  const near = { lat: 10 + Math.random() * 10, lng: 77.59 };
  const { data } = await call('/api/eval/actors', undefined,
    { riders, restaurants: 1, customers: 1, near, rider_capacity: 2 });
  const shop = data.restaurants[0];
  const customer = data.customers[0].token;
  const body = { restaurant_id: shop.id, drop: near,
    items: [{ name: 'Dosa', qty: 2, price: 120 }] };
  const create = (key: string = randomUUID()) =>
    call('/api/orders', customer, body, { 'idempotency-key': key });
  const move = (id: string, status: string) =>
    call(`/api/orders/${id}/status`, shop.token, { status });

  const readyOrder = async () => {
    const id: string = (await create()).data.id;
    const event = JSON.stringify({ id: `evt-${id}`, type: 'payment.succeeded',
      data: { order_id: id, amount: 240 } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET!)
      .update(`${t}.${event}`).digest('hex');
    await call('/api/payments/webhook', undefined, event,
      { 'x-signature': `t=${t},v1=${v1}` });
    await move(id, 'ACCEPTED');
    await move(id, 'READY');
    return id;
  };

  const offers = async () => (await Promise.all(data.riders.map(async (r: any) =>
    (await call(`/api/riders/${r.id}/offers`, r.token)).data.offers
      .map((o: any) => ({ ...o, rider: r }))))).flat() as any[];
  const accept = (o: any) =>
    call(`/api/riders/${o.rider.id}/offers/${o.offer_id}/accept`, o.rider.token, {});
  const ping = () => Promise.all(data.riders.map((r: any) =>
    call(`/api/riders/${r.id}/location`, r.token, near)));

  return { create, move, readyOrder, offers, accept, ping };
}

describe('orders', () => {
  test('parallel requests with one key create one order', async () => {
    const w = await world(0);
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 10 }, () => w.create(key)));
    expect(new Set(results.map((r) => r.data.id)).size).toBe(1);
  }, 60_000);

  test('illegal transition is rejected', async () => {
    const w = await world(0);
    const id = (await w.create()).data.id;
    expect((await w.move(id, 'DELIVERED')).code).toBe(409);
  }, 60_000);
});

describe('dispatch', () => {
  test('no double assignment and no over-capacity', async () => {
    const w = await world(3);
    await Promise.all(Array.from({ length: 8 }, () => w.readyOrder()));
    await sleep(15_000);
    const offers = await w.offers();
    expect(offers.length).toBe(6);
    expect(new Set(offers.map((o) => o.order_id)).size).toBe(6);
    for (const o of offers) {
      expect(offers.filter((x) => x.rider.id === o.rider.id).length).toBe(2);
    }
    // Every offer accepted twice at the same moment
    const results = await Promise.all(
      offers.flatMap((o) => [w.accept(o), w.accept(o)]));
    expect(results.every((r) => r.code === 200)).toBe(true);
  }, 90_000);

  test('silent riders are skipped, and late accepts fail', async () => {
    const w = await world(1);
    await sleep(62_000); // no pings, so the rider goes offline
    await w.readyOrder();
    await sleep(8_000);
    expect((await w.offers()).length).toBe(0);

    let offers: any[] = [];
    for (let i = 0; i < 15 && !offers.length; i++) {
      await w.ping(); // the rider is back
      await sleep(2_000);
      offers = await w.offers();
    }
    expect(offers.length).toBe(1);
    await sleep(31_000);
    expect((await w.accept(offers[0])).code).toBe(409);
  }, 180_000);
});