# Tomato Live
Food order dispatch and live tracking backend.

- Live: https://tomato-live-nxnu.onrender.com
- API docs: https://tomato-live-nxnu.onrender.com/docs

## Stack
Node.js, TypeScript, Fastify, Postgres (Neon), Redis (Redis Cloud), BullMQ, SSE, Groq.

## Setup
1. `npm install`
2. Copy `.env.example` to `.env` and fill it in.
3. Run `schema.sql` on an empty Postgres database.
4. `npx tsx --env-file=.env scripts/seed.ts`
5. `npm run dev`

Set Redis eviction to `noeviction`.

## Test logins
Password for all: `demo1234`
- customer@demo.test
- restaurant@demo.test
- rider@demo.test
- admin@demo.test

## Tests
With the server running:
- `npm test` (dispatch races, offline riders, idempotency)
- `npx tsx --env-file=.env scripts/simulate.ts 200 100`

## API notes
- `POST /api/orders` body: `{ restaurant_id, items: [{ name, qty, price }], drop: { lat, lng } }` with an `Idempotency-Key` header.
- Tracking: `GET /api/orders/:id/track` (SSE, events `status` and `location`).
- Support tools: `get_order_status`, `get_delay_reason`.

## Feature status
| Feature | Status |
|---|---|
| M1 to M7 | Done |
| G1 race tests, G2 simulator | Done |
| Rate limiting (login, support) | Done |
| Surge-aware assignment (`GET /api/ops/surge`, admin) | Done |
| Batching 2 orders on one route (`GET /api/riders/:id/route`) | Done |

## Load test (live, free plans)
300 orders, 100 riders: all delivered, 0 double assignments, 3.0 s average and 6.6 s worst time to assign.

## AI usage log
Claude (AI assistant) wrote most of the code, which I set up, ran, tested and deployed.
- 23 Dec: used Claude for planning, architecture, setup commands and the initial schema.
- 24 Dec: used Claude to write the db, auth, eval hook and server code.
- 24 Dec: used Claude to write the order, state machine, payment webhook code and test scripts.
- 25 Dec: used Claude to write the rider location, dispatch worker and race test code.
- 25 Dec: used Claude to write the live tracking (SSE), ETA code and tracking test.
- 26 Dec: used Claude to write the AI support endpoint and its test. The app uses Groq (gpt-oss-120b) for support answers.
- 26 Dec: used Claude to write the OpenAPI docs.
- 26 Dec: used Claude to write the simulator script.
- 26 Dec: used Claude to write the login endpoint and seed script.
- 26 Dec: used Claude to write the automated tests.
- 26 Dec: used Claude to add rate limiting.
- 26 Dec: used Claude to write the README and architecture document.
- 26 Dec: used Claude to write the surge-aware assignment.
- 27 Dec: used Claude to write batching, the route endpoint and its demo.
- 27 Dec: used Claude to review the code and fix the schema and answer check.