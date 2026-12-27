import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from './db.js';
import { requireRole } from './auth.js';
import { HttpError } from './errors.js';
import { eta, load } from './tracking.js';
import { surgeReport } from './dispatch.js';

const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
const LIMIT_MIN: Record<string, number> =
  { PLACED: 5, ACCEPTED: 15, READY: 5, PICKED_UP: 30 };
const REASONS: Record<string, string> = {
  PLACED: 'RESTAURANT_NOT_ACCEPTED', ACCEPTED: 'FOOD_PREPARING',
  READY: 'NO_RIDER_PICKUP_YET', PICKED_UP: 'SLOW_DELIVERY',
};

function facts(o: any) {
  const minutes = Math.floor((Date.now() - new Date(o.status_at).getTime()) / 60_000);
  const late = minutes > (LIMIT_MIN[o.status] ?? Infinity);
  const seconds = eta(o, null);
  return {
    status: o.status as string,
    paid: o.paid as boolean,
    rider_assigned: Boolean(o.rider_id),
    minutes_in_status: minutes,
    estimated_minutes_left: seconds === null ? null : Math.ceil(seconds / 60),
    late,
    delay_reason: o.status === 'PLACED' && !o.paid ? 'PAYMENT_PENDING'
      : o.status === 'READY' && !o.rider_id && late ? 'NO_RIDER_AVAILABLE'
      : late ? REASONS[o.status]! : 'ON_TIME',
  };
}
type Facts = ReturnType<typeof facts>;

const fallback = (f: Facts) =>
  `Your order status is ${f.status}. ` +
  (f.delay_reason === 'ON_TIME' ? 'No delay is recorded.'
    : `Reason: ${f.delay_reason.toLowerCase().replaceAll('_', ' ')}.`) +
  (f.estimated_minutes_left
    ? ` Estimated time left: ${f.estimated_minutes_left} minutes.` : '');

// The answer must name the real status, claim no other, and invent no numbers
const CLAIMS: [RegExp, string[]][] = [
  [/delivered/i, ['DELIVERED']],
  [/picked[ _]up|on (its|the) way|out for delivery/i, ['PICKED_UP', 'DELIVERED']],
  [/cancell?ed/i, ['CANCELLED']],
];

function grounded(answer: string, f: Facts) {
  const named = STATUSES.filter((s) => new RegExp(`\\b${s}\\b`).test(answer));
  const known: string[] = JSON.stringify(f).match(/\d+/g) ?? [];
  return named.length === 1 && named[0] === f.status &&
    CLAIMS.every(([words, ok]) => !words.test(answer) || ok.includes(f.status)) &&
    (answer.match(/\d+/g) ?? []).every((n) => known.includes(n));
}

const tools = ['get_order_status', 'get_delay_reason'].map((name) => ({
  type: 'function',
  function: {
    name,
    description: name === 'get_order_status'
      ? "Current status of the customer's order"
      : "Why the customer's order is delayed",
    parameters: { type: 'object', properties: {} },
  },
}));

async function groq(messages: object[], toolChoice: string) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'openai/gpt-oss-120b', messages, tools, tool_choice: toolChoice,
      reasoning_effort: 'low', max_completion_tokens: 500,
    }),
  });
  if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);
  return ((await res.json()) as any).choices[0].message;
}

async function askAi(question: string, f: Facts) {
  const messages: object[] = [
    { role: 'system', content:
      'You are food delivery support. Always call a tool first. Use only facts ' +
      'from tools. Name the status exactly as given, in capitals. Do not mention ' +
      'IDs. Answer in at most two short sentences of plain text. Do not predict ' +
      'what happens next, and do not write any number that is not in the facts.' },
    { role: 'user', content: question },
  ];
  const first = await groq(messages, 'required');
  messages.push({ role: 'assistant', content: first.content ?? '',
    tool_calls: first.tool_calls });
  // The server picks the order, so the model cannot read anyone else's
  for (const call of first.tool_calls) {
    messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(f) });
  }
  return String((await groq(messages, 'none')).content ?? '').trim();
}

export async function supportRoutes(app: FastifyInstance) {
  app.post('/api/support/ask',
    { preHandler: requireRole('customer'), config: { rateLimit: {
      max: 10, timeWindow: '1 minute',
      keyGenerator: (req) => req.headers.authorization ?? req.ip,
    } } },
    async (req) => {
      const input = z.object({
        question: z.string().min(1).max(500),
        order_id: z.uuid().optional(),
      }).parse(req.body);

      const { rows } = await db.query(
        `SELECT id FROM orders WHERE customer_id = $1
           AND ($2::uuid IS NULL OR id = $2)
         ORDER BY created_at DESC LIMIT 1`,
        [req.user.sub, input.order_id ?? null]);
      if (!rows[0]) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');

      const f = facts(await load(rows[0].id));
      let answer = fallback(f);
      let source = 'fallback';
      if (process.env.GROQ_API_KEY) {
        try {
          const text = await askAi(input.question, f);
          if (grounded(text, f)) { answer = text; source = 'ai'; }
          else req.log.warn({ text }, 'AI answer rejected');
        } catch (err) {
          req.log.warn(err, 'AI unavailable');
        }
      }
      return { order_id: rows[0].id, status: f.status,
        delay_reason: f.delay_reason, answer, source };
    });

  app.get('/api/ops/surge', { preHandler: requireRole('admin') },
    async () => surgeReport());

  app.get('/api/ops/delays', { preHandler: requireRole('admin') }, async () => {
    const { rows } = await db.query(
      `SELECT id FROM orders WHERE status IN ('PLACED','ACCEPTED','READY','PICKED_UP')
       ORDER BY status_at LIMIT 50`);
    const orders = await Promise.all(rows.map(async (r) =>
      ({ order_id: r.id, ...facts(await load(r.id)) })));
    return { delayed: orders.filter((o) => o.late) };
  });
}