BEGIN;

SET ROLE orders_svc;
CREATE TABLE IF NOT EXISTS orders.checkout (
  order_id INTEGER PRIMARY KEY REFERENCES orders.orders(id),
  request_key TEXT NOT NULL UNIQUE,
  request JSONB NOT NULL,
  operator_id INTEGER NOT NULL CHECK (operator_id > 0),
  stage TEXT NOT NULL DEFAULT 'RESERVING'
    CHECK (stage IN ('RESERVING','AWAITING_PAYMENT','SETTLING','COMPENSATING','DONE')),
  decision TEXT CHECK (decision IN ('APPROVED','REJECTED')),
  payment_operator_id INTEGER,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS checkout_retry_idx ON orders.checkout(next_attempt_at, order_id)
  WHERE stage IN ('RESERVING','SETTLING','COMPENSATING');

CREATE TABLE IF NOT EXISTS orders.outbox_events (
  order_id INTEGER PRIMARY KEY REFERENCES orders.orders(id),
  event_id UUID NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_outbox_pending_idx ON orders.outbox_events(created_at)
  WHERE published_at IS NULL;
RESET ROLE;

SET ROLE payments_svc;
ALTER TABLE payments.payments ADD COLUMN IF NOT EXISTS operator_id INTEGER;
RESET ROLE;

SET ROLE auth_svc;
INSERT INTO auth.roles (name) VALUES ('cashier') ON CONFLICT (name) DO NOTHING;
RESET ROLE;

COMMIT;
