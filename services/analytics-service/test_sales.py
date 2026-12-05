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

    def test_half_cent_rounds_up_and_empty_day_has_no_average(self):
        result = self.summary([
            (1, "2026-03-29T12:00:00+00:00", 100), (2, "2026-03-29T12:00:00+00:00", 101),
        ])
        self.assertEqual(result["average_order_cents"], 101)
        self.assertIsNone(self.summary([])["average_order_cents"])


if __name__ == "__main__":
    unittest.main()
