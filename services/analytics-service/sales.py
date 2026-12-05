from collections import Counter
from datetime import datetime
from zoneinfo import ZoneInfo

from deltalake import DeltaTable


def daily_sales(batches, day, timezone):
    orders = {}
    conflicting = set()
    for batch in batches:
        for row in batch.to_pylist():
            order_id = row["order_id"]
            payment = (row["paid_at_utc"], row["total_cents"])
            if order_id in orders and orders[order_id] != payment:
                conflicting.add(order_id)
            else:
                orders[order_id] = payment

    daily_payments = [
        (paid_at.astimezone(timezone), cents)
        for order_id, (paid_at, cents) in orders.items()
        if order_id not in conflicting and paid_at.astimezone(timezone).date() == day
    ]
    count = len(daily_payments)
    total = sum(cents for _, cents in daily_payments)
    hourly_counts = Counter(
        paid_at.replace(minute=0, second=0, microsecond=0).isoformat()
        for paid_at, _ in daily_payments
    )
    return {
        "status": "ready",
        "business_date": day.isoformat(),
        "currency": "EUR",
        "paid_order_count": count,
        "revenue_cents": total,
        "average_order_cents": (total + count // 2) // count if count else None,
        "conflicting_order_count": len(conflicting),
        "orders_by_hour": [
            {"hour_start": hour, "paid_order_count": hourly_counts[hour]}
            for hour in sorted(hourly_counts, key=datetime.fromisoformat)
        ],
    }


class SalesSummary:
    def __init__(self, path, options, timezone):
        self.path = path
        self.options = options
        self.timezone = ZoneInfo(timezone)
        self.table = None
        self.cache_key = None
        self.result = None

    def read(self):
        if self.table is None:
            self.table = DeltaTable(self.path, storage_options=self.options)
        else:
            self.table.update_incremental()
        day = datetime.now(self.timezone).date()
        key = (self.table.version(), day)
        if key != self.cache_key:
            batches = self.table.to_pyarrow_dataset().scanner(
                columns=["order_id", "paid_at_utc", "total_cents"]
            ).to_batches()
            self.result = daily_sales(batches, day, self.timezone)
            self.cache_key = key
        return self.result
