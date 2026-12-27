const str = { type: 'string' };
const int = { type: 'integer' };
const obj = (properties: Record<string, object>) =>
  ({ type: 'object', properties, required: Object.keys(properties) });
const point = obj({ lat: { type: 'number' }, lng: { type: 'number' } });

function op(summary: string, path: string, body?: object, auth = true) {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(
    (m) => ({ name: m[1], in: 'path', required: true, schema: str }));
  return {
    summary, parameters,
    ...(auth ? { security: [{ bearer: [] }] } : {}),
    ...(body ? { requestBody: {
      required: true, content: { 'application/json': { schema: body } } } } : {}),
    responses: {
      '200': { description: 'Success' },
      default: { description: 'Error: { "error": { "code", "message" } }' },
    },
  };
}

const list: [string, string, string, object?, boolean?][] = [
  ['post', '/api/auth/login', 'Log in and get a token',
    obj({ email: str, password: str }), false],
  ['post', '/api/eval/actors', 'Create test users (eval hook)',
    obj({ riders: int, restaurants: int, customers: int, near: point,
      rider_capacity: int }), false],
  ['post', '/api/orders', 'Customer: create an order',
    obj({ restaurant_id: str, drop: point, items: { type: 'array',
      items: obj({ name: str, qty: int, price: int }) } })],
  ['get', '/api/orders/{id}', 'Get an order'],
  ['post', '/api/orders/{id}/status', 'Move an order to its next state',
    obj({ status: { type: 'string', enum:
      ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] } })],
  ['get', '/api/orders/{id}/track', 'Live status, location and ETA (SSE)'],
  ['get', '/api/riders/{id}/route', 'Rider: ordered stops for batched orders'],
  ['post', '/api/riders/{id}/location', 'Rider: send location', point],
  ['get', '/api/riders/{id}/offers', 'Rider: list open offers'],
  ['post', '/api/riders/{id}/offers/{offerId}/accept', 'Rider: accept an offer'],
  ['post', '/api/payments/webhook', 'Signed payment event (X-Signature)',
    obj({ id: str, type: str, data: obj({ order_id: str, amount: int }) }), false],
  ['post', '/api/support/ask', 'Customer: ask about an order (order_id optional)',
    { type: 'object', required: ['question'],
      properties: { question: str, order_id: str } }],
  ['get', '/api/ops/delays', 'Admin: late orders and delay reasons'],
  ['get', '/health', 'Database and Redis check', undefined, false],
  ['get', '/ping', 'Keep-alive', undefined, false],
  ['get', '/api/ops/surge', 'Admin: waiting orders, free slots and surge flag'],
];

const paths: Record<string, any> = {};
for (const [method, path, summary, body, auth] of list) {
  paths[path] ??= {};
  paths[path][method] = op(summary, path, body, auth ?? true);
}
paths['/api/orders'].post.parameters.push(
  { name: 'Idempotency-Key', in: 'header', required: true, schema: str });
paths['/api/payments/webhook'].post.parameters.push(
  { name: 'X-Signature', in: 'header', required: true, schema: str });

export const spec: any = {
  openapi: '3.0.3',
  info: { title: 'Tomato Live API', version: '1.0.0' },
  components: { securitySchemes: {
    bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  paths,
};