CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role TEXT NOT NULL CHECK (role IN ('customer','restaurant','rider','admin'))
);
CREATE TABLE riders (
  id UUID PRIMARY KEY REFERENCES users(id),
  capacity INT NOT NULL,
  load INT NOT NULL DEFAULT 0 CHECK (load >= 0 AND load <= capacity)
);
CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES users(id),
  restaurant_id UUID NOT NULL REFERENCES users(id),
  rider_id UUID REFERENCES riders(id),
  status TEXT NOT NULL DEFAULT 'PLACED' CHECK (status IN
    ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  total INT NOT NULL,  -- paise
  paid BOOLEAN NOT NULL DEFAULT false,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key)
);
CREATE TABLE offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  rider_id UUID NOT NULL REFERENCES riders(id),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN
    ('PENDING','ACCEPTED','EXPIRED','CANCELLED')),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX one_live_offer ON offers(order_id)
  WHERE status IN ('PENDING','ACCEPTED');
CREATE TABLE payment_events (
  id TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS restaurants (
  id UUID PRIMARY KEY REFERENCES users(id),
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL
);
ALTER TABLE orders
  ADD COLUMN items JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN drop_lat DOUBLE PRECISION,
  ADD COLUMN drop_lng DOUBLE PRECISION,
  ADD COLUMN request_hash TEXT;
ALTER TABLE orders ADD COLUMN status_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN email TEXT UNIQUE, ADD COLUMN password_hash TEXT;