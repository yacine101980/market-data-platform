
CREATE TABLE IF NOT EXISTS inventory.outbox_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    event_id UUID NOT NULL UNIQUE,

    event_type TEXT NOT NULL
        CHECK (event_type IN (
            'stock.reserved',
            'stock.released'
        )),

    reservation_key TEXT NOT NULL,

    product_id INTEGER NOT NULL,
    warehouse_id INTEGER NOT NULL,

    quantity INTEGER NOT NULL
        CHECK (quantity > 0),

    payload JSONB NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    published_at TIMESTAMPTZ,

    attempts INTEGER NOT NULL DEFAULT 0,

    last_error TEXT,

    CONSTRAINT uq_outbox_reservation_event
        UNIQUE (reservation_key, event_type)
);

CREATE INDEX IF NOT EXISTS idx_outbox_pending
ON inventory.outbox_events (id)
WHERE published_at IS NULL;

GRANT SELECT, INSERT, UPDATE
ON inventory.outbox_events
TO inventory_svc;

GRANT USAGE, SELECT
ON SEQUENCE inventory.outbox_events_id_seq
TO inventory_svc;
