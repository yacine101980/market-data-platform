BEGIN;

CREATE TABLE IF NOT EXISTS inventory.stock_adjustments (
    adjustment_key TEXT PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE,
    product_id INTEGER NOT NULL CHECK (product_id > 0),
    warehouse_id INTEGER NOT NULL REFERENCES inventory.warehouses(id),
    quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0 AND quantity_delta >= -2147483647),
    remaining_quantity INTEGER CHECK (remaining_quantity >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_active_reservations_stock
ON inventory.stock_reservations (product_id, warehouse_id)
WHERE status = 'RESERVED';

ALTER TABLE inventory.outbox_events DROP CONSTRAINT IF EXISTS outbox_events_event_type_check;
ALTER TABLE inventory.outbox_events ADD CONSTRAINT outbox_events_event_type_check
    CHECK (event_type IN ('stock.reserved', 'stock.released', 'stock.adjusted'));

GRANT SELECT, INSERT, UPDATE ON inventory.stock_adjustments TO inventory_svc;

COMMIT;
