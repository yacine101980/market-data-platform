from collections import Counter
from datetime import datetime, timedelta, timezone
import os
from zoneinfo import ZoneInfo

from deltalake import DeltaTable


def daily_sales(batches, day, timezone, peak_window=None):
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

    payments = [
        (paid_at, cents)
        for order_id, (paid_at, cents) in orders.items()
        if order_id not in conflicting
    ]
    daily_payments = [
        (paid_at.astimezone(timezone), cents) for paid_at, cents in payments
        if paid_at.astimezone(timezone).date() == day
    ]
    count = len(daily_payments)
    total = sum(cents for _, cents in daily_payments)
    hourly_counts = Counter(
        paid_at.replace(minute=0, second=0, microsecond=0).isoformat()
        for paid_at, _ in daily_payments
    )
    summary = {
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
    if peak_window is not None:
        start, end, threshold = peak_window
        window_count = sum(start <= paid_at < end for paid_at, _ in payments)
        summary["order_peak"] = {
            "window_start": start.isoformat(), "window_end": end.isoformat(),
            "paid_order_count": window_count, "threshold": threshold, "active": window_count >= threshold,
        }
    return summary


class SalesSummary:
    def __init__(self, path, options, timezone):
        self.path = path
        self.options = options
        self.timezone = ZoneInfo(timezone)
        self.peak_threshold = int(os.getenv("SALES_PEAK_THRESHOLD", "10"))
        self.peak_minutes = int(os.getenv("SALES_PEAK_WINDOW_MINUTES", "5"))
        if self.peak_threshold < 1 or not 1 <= self.peak_minutes <= 60:
            raise ValueError("Le seuil de ventes doit être positif et la fenêtre doit faire 1 à 60 minutes.")
        self.table = None
        self.cache_key = None
        self.result = None

    def read(self):
        if self.table is None:
            self.table = DeltaTable(self.path, storage_options=self.options)
        else:
            self.table.update_incremental()
        now = datetime.now(timezone.utc)
        day = now.astimezone(self.timezone).date()
        window_seconds = self.peak_minutes * 60
        window_start = datetime.fromtimestamp(int(now.timestamp()) // window_seconds * window_seconds, timezone.utc)
        window_end = window_start + timedelta(minutes=self.peak_minutes)
        key = (self.table.version(), day, window_start)
        if key != self.cache_key:
            batches = self.table.to_pyarrow_dataset().scanner(
                columns=["order_id", "paid_at_utc", "total_cents"]
            ).to_batches()
            self.result = daily_sales(batches, day, self.timezone, (window_start, window_end, self.peak_threshold))
            self.cache_key = key
        return self.result
