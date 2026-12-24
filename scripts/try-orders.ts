const base = process.env.BASE_URL ?? 'http://localhost:3000';

async function call(path: string, token?: string, body?: unknown, key?: string) {
  const headers: Record<string, string> = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET', headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { code: res.status, data: (await res.json()) as any };
}

const { data: actors } = await call('/api/eval/actors', undefined, {
  riders: 1, restaurants: 1, customers: 1,
  near: { lat: 12.97, lng: 77.59 }, rider_capacity: 2,
});
const customer = actors.customers[0].token;
const restaurant = actors.restaurants[0];
const order = {
  restaurant_id: restaurant.id,
  items: [{ name: 'Dosa', qty: 2, price: 120 }],
  drop: { lat: 12.97, lng: 77.59 },
};
const key = `test-${Date.now()}`;

const first = await call('/api/orders', customer, order, key);
const again = await call('/api/orders', customer, order, key);
console.log('create (201):', first.code, first.data.status, first.data.total);
console.log('repeat (200, same id):', again.code, again.data.id === first.data.id);

const path = `/api/orders/${first.data.id}/status`;
const unpaid = await call(path, restaurant.token, { status: 'ACCEPTED' });
console.log('accept unpaid (409):', unpaid.code, unpaid.data.error?.code);
const skip = await call(path, restaurant.token, { status: 'DELIVERED' });
console.log('skip steps (409):', skip.code, skip.data.error?.code);
const cancel = await call(path, customer, { status: 'CANCELLED' });
console.log('cancel (200):', cancel.code, cancel.data.status);