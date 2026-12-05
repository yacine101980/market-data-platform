import unittest
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pyarrow as pa

from sales import daily_sales


class DailySalesTest(unittest.TestCase):
    timezone = ZoneInfo("Europe/Paris")
    day = date(2026, 3, 29)

    def summary(self, rows):
        batches = [pa.RecordBatch.from_pylist([
            {"order_id": order, "paid_at_utc": datetime.fromisoformat(paid_at), "total_cents": total}
            for order, paid_at, total in rows
        ])] if rows else []
        return daily_sales(batches, self.day, self.timezone)

    def test_replays_and_conflicts_across_business_days(self):
        paid = (1, "2026-03-29T21:59:00+00:00", 1200)
        result = self.summary([
            paid, paid, (2, "2026-03-29T19:00:00+00:00", 1800),
            (3, "2026-03-29T22:00:00+00:00", 2000),
            (4, "2026-03-29T20:00:00+00:00", 100), (4, "2026-03-29T22:01:00+00:00", 200),
        ])
        self.assertEqual(result["paid_order_count"], 2)
        self.assertEqual(result["revenue_cents"], 3000)
        self.assertEqual(result["average_order_cents"], 1500)
        self.assertEqual(result["conflicting_order_count"], 1)
        self.assertEqual(result["orders_by_hour"], [
            {"hour_start": "2026-03-29T21:00:00+02:00", "paid_order_count": 1},
            {"hour_start": "2026-03-29T23:00:00+02:00", "paid_order_count": 1},
        ])

    def test_half_cent_rounds_up_and_empty_day_has_no_average(self):
        result = self.summary([
            (1, "2026-03-29T12:00:00+00:00", 100), (2, "2026-03-29T12:00:00+00:00", 101),
        ])
        self.assertEqual(result["average_order_cents"], 101)
        empty = self.summary([])
        self.assertIsNone(empty["average_order_cents"])
        self.assertEqual(empty["orders_by_hour"], [])

    def test_repeated_local_hour_has_distinct_buckets(self):
        rows = [
            {"order_id": 1, "paid_at_utc": datetime.fromisoformat("2026-10-25T00:15:00+00:00"), "total_cents": 100},
            {"order_id": 2, "paid_at_utc": datetime.fromisoformat("2026-10-25T01:15:00+00:00"), "total_cents": 100},
        ]
        result = daily_sales([pa.RecordBatch.from_pylist(rows)], date(2026, 10, 25), self.timezone)
        self.assertEqual(result["orders_by_hour"], [
            {"hour_start": "2026-10-25T02:00:00+02:00", "paid_order_count": 1},
            {"hour_start": "2026-10-25T02:00:00+01:00", "paid_order_count": 1},
        ])


if __name__ == "__main__":
    unittest.main()
