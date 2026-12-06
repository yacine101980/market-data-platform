BEGIN;

SET ROLE orders_svc;
CREATE TABLE IF NOT EXISTS orders.checkout_drafts (
  draft_id UUID PRIMARY KEY,
  operator_id INTEGER,
  expires_at TIMESTAMPTZ NOT NULL,
  order_id INTEGER UNIQUE REFERENCES orders.orders(id),
  abandoned_at TIMESTAMPTZ,
  CHECK (order_id IS NULL OR abandoned_at IS NULL),
  CHECK ((order_id IS NULL AND abandoned_at IS NULL) = (operator_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS checkout_draft_expiry_idx ON orders.checkout_drafts(expires_at, draft_id)
  WHERE order_id IS NULL AND abandoned_at IS NULL;
CREATE INDEX IF NOT EXISTS checkout_draft_alert_idx ON orders.checkout_drafts(abandoned_at DESC, draft_id)
  WHERE abandoned_at IS NOT NULL;
RESET ROLE;

COMMIT;
