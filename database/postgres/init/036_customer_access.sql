BEGIN;

SET ROLE auth_svc;

INSERT INTO auth.roles (name)
VALUES ('customer')
ON CONFLICT (name) DO NOTHING;

RESET ROLE;

SET ROLE orders_svc;

ALTER TABLE orders.customers
ADD COLUMN IF NOT EXISTS auth_user_id INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_auth_user_id
ON orders.customers(auth_user_id);

RESET ROLE;

COMMIT;
