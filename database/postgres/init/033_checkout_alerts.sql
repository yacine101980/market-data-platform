BEGIN;

SET ROLE orders_svc;
ALTER TABLE orders.checkout ADD COLUMN IF NOT EXISTS reservation_expires_at TIMESTAMPTZ;
ALTER TABLE orders.checkout ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE orders.checkout ADD COLUMN IF NOT EXISTS closed_reason TEXT
  CHECK (closed_reason IN ('payment_failed', 'reservation_expired'));

UPDATE orders.checkout SET reservation_expires_at = now() + interval '30 minutes'
  WHERE stage = 'AWAITING_PAYMENT' AND reservation_expires_at IS NULL;

CREATE INDEX IF NOT EXISTS checkout_expiry_idx ON orders.checkout(reservation_expires_at, order_id)
  WHERE stage = 'AWAITING_PAYMENT';
CREATE INDEX IF NOT EXISTS checkout_alert_idx ON orders.checkout(closed_at DESC, order_id DESC)
  WHERE closed_reason IS NOT NULL AND stage = 'DONE';
RESET ROLE;

COMMIT;
