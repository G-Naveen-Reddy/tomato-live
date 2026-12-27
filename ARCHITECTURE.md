# Architecture

```mermaid
flowchart LR
  Clients --> API[Fastify API]
  API --> PG[(Postgres)]
  API --> R[(Redis: locations)]
  API --> Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W --> PG
  W --> R
  API -- SSE --> Customer
  API --> AI[Groq]
```

One deployable with separate modules for each part.

## Data model
- `users`: role and optional login
- `riders`: capacity and current load
- `restaurants`: location
- `orders`: status, total, paid, rider, idempotency key
- `offers`: order, rider, status, expiry
- `payment_events`: processed event IDs

## Dispatch
When an order is READY, a job finds online riders within 5 km, nearest first. In one transaction it locks the order, reserves a slot (`load < capacity`) and creates a 30-second offer. A unique index allows one live offer per order. Expired offers free the slot and the next rider is tried. Accept succeeds only while the offer is pending and unexpired.

## Location scaling
Pings go only to Redis GEO. Riders silent for 60 seconds are removed at the next rider search.

## Trade-offs and limits
- Live events use in-process memory; several servers would need Redis pub/sub.
- Unfinished dispatch is recovered from Postgres at startup, not by constant polling.
- A rider search retries with backoff and stops after 100 attempts- A rider search retries with backoff and stops after 30 minutes.
- Surge (5 or more waiting orders in an area, more than the free slots) widens the search from 5 to 8 km and retries older orders sooner. This favours them but does not guarantee strict order.
- ETA is an estimate: straight-line distance x 1.3 at 20 km/h.
- Replayed payment events get `409`.
- AI answers are checked against order data; otherwise a fixed answer is used.
- Rate limits are kept in memory.
- Eval hooks and demo logins are public, for testing only.
- Free hosting limits CPU, Redis operations and database hours.
- Batching prefers a rider already holding a pending or accepted order from the same restaurant with a nearby drop, even if another rider is closer. The route is a simple nearest-next order, and ETAs do not account for the extra stop.