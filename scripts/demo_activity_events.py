#!/usr/bin/env python3
"""Émettre des exemples synthétiques de clic et de réception pour Kafka."""

import argparse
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


def privacy_examples():
    click, _, delivery, rejected = examples()
    marker = "synthetic-contact@example.invalid"
    supplied = {"email": marker, "customer_id": "synthetic-client-secret-572"}
    click = dict(click, **supplied)
    return (
        click, click, dict(delivery, **supplied), dict(click, event_type=marker),
        dict(click, event_id=marker), dict(click, occurred_at=marker + "Z"),
        dict(click, visitor_ref=marker), rejected, '{"email":"' + marker + '",',
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--privacy-fixtures", action="store_true", help="Include synthetic identifiers and malformed input.")
    args = parser.parse_args()
    for event in privacy_examples() if args.privacy_fixtures else examples():
        print(event if isinstance(event, str) else json.dumps(event))
