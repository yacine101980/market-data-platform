-- Les tables sont creees sous le role proprietaire de leur service.
-- Aucun service ne peut lire directement les tables d'un autre service.

SET ROLE orders_svc;
CREATE TABLE orders.customers (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  email TEXT NOT NULL CHECK (position('@' IN email) > 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customers_email_unique_ci ON orders.customers (lower(email));

CREATE TABLE orders.orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES orders.customers(id),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING','PAID','PAYMENT_FAILED','PREPARING','SHIPPED','DELIVERED','CANCELLED')
  ),
  total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_customer_created ON orders.orders(customer_id, created_at DESC);
CREATE INDEX idx_orders_created ON orders.orders(created_at DESC);
CREATE INDEX idx_orders_status ON orders.orders(status);

CREATE TABLE orders.order_items (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders.orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL CHECK (product_id > 0), -- ID MongoDB, PAS de FK SQL
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  UNIQUE (order_id, product_id)
);
CREATE INDEX idx_order_items_order ON orders.order_items(order_id);
RESET ROLE;

SET ROLE inventory_svc;
CREATE TABLE inventory.warehouses (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  capacity_units INTEGER NOT NULL CHECK (capacity_units > 0)
);
CREATE TABLE inventory.stock (
  product_id INTEGER NOT NULL CHECK (product_id > 0), -- lien par API avec MongoDB
  warehouse_id INTEGER NOT NULL REFERENCES inventory.warehouses(id),
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  PRIMARY KEY (product_id, warehouse_id)
);
CREATE INDEX idx_stock_warehouse ON inventory.stock(warehouse_id);

-- Extension pratique pour la Saga et l'idempotence, a programmer ensuite en Node.js.
CREATE TABLE inventory.stock_reservations (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reservation_key TEXT NOT NULL UNIQUE,
  order_id INTEGER, -- lien applicatif vers Orders, sans FK entre services
  product_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','RELEASED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (product_id, warehouse_id) REFERENCES inventory.stock(product_id, warehouse_id)
);
CREATE INDEX idx_stock_reservations_order ON inventory.stock_reservations(order_id);
RESET ROLE;

SET ROLE payments_svc;
CREATE TABLE payments.payments (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id INTEGER NOT NULL CHECK (order_id > 0), -- lien applicatif, sans FK vers orders
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_order_created ON payments.payments(order_id, created_at DESC);
RESET ROLE;

-- BONUS : authentification, distincte des clients du commerce.
SET ROLE auth_svc;
CREATE TABLE auth.users (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL CHECK (length(password_hash) >= 20),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE auth.roles (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE auth.user_roles (
  user_id INTEGER NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES auth.roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);
RESET ROLE;
