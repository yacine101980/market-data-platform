#!/usr/bin/env python3
"""Émettre des exemples synthétiques de clic et de réception pour Kafka."""

import json
from datetime import datetime, timezone
from uuid import uuid4


def examples():
    base = {
        "schema_version": 1,
        "product_id": 101,
        "occurred_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
    }
    click = dict(base, event_id=str(uuid4()), event_type="catalog.product_viewed", visitor_ref=str(uuid4()))
    delivery = dict(base, event_id=str(uuid4()), event_type="delivery.received", warehouse_id=1, quantity=4)
    rejected = dict(delivery, event_id=str(uuid4()), quantity=0)
    return click, click, delivery, rejected


if __name__ == "__main__":
    for event in examples():
        print(json.dumps(event))
