import json
import unittest

from lakehouse_governance import analytics_policy, retention_report, utc_timestamp


PREFIX = "streams/recette"


def listed_object(key, modified="2026-03-01T10:00:00.93Z", size=5):
    return json.dumps({"status": "success", "type": "file", "key": key,
                       "lastModified": modified, "size": size})


class AnalyticsPolicyTest(unittest.TestCase):
    def test_only_stock_can_be_listed_and_read_by_default(self):
        statements = analytics_policy("market-lakehouse", PREFIX)["Statement"]
        self.assertEqual([entry["Action"] for entry in statements],
                         [["s3:GetBucketLocation"], ["s3:ListBucket"], ["s3:GetObject"]])
        self.assertEqual(statements[1]["Condition"]["StringLike"]["s3:prefix"],
                         [f"{PREFIX}/silver/stock_events/*"])
        self.assertEqual(statements[2]["Resource"],
                         [f"arn:aws:s3:::market-lakehouse/{PREFIX}/silver/stock_events/*"])

    def test_sales_scope_is_explicit(self):
        statements = analytics_policy("market-lakehouse", PREFIX, include_sales=True)["Statement"]
        self.assertIn(f"{PREFIX}/sales/paid_orders/*",
                      statements[1]["Condition"]["StringLike"]["s3:prefix"])
        self.assertIn(f"arn:aws:s3:::market-lakehouse/{PREFIX}/sales/paid_orders/*",
                      statements[2]["Resource"])

    def test_rejects_wildcards_in_input(self):
        for bucket, prefix in (("*", PREFIX), ("market-lakehouse", "streams/*"),
                               ("market-lakehouse", "streams/../test")):
            with self.subTest(bucket=bucket, prefix=prefix), self.assertRaises(ValueError):
                analytics_policy(bucket, prefix)


class RetentionReportTest(unittest.TestCase):
    def test_groups_entire_batch_by_its_latest_object(self):
        as_of = utc_timestamp("2026-06-02T12:00:00+02:00")
        old = "runs/20260301T100000Z-0000aaaa"
        mixed = "runs/20260301T100000Z-1111bbbb"
        result = retention_report([
            listed_object(f"{old}/raw/part.parquet"),
            listed_object(f"{old}/gold/part.parquet"),
            listed_object(f"{mixed}/raw/part.parquet"),
            listed_object(f"{mixed}/gold/part.parquet", "2026-05-01T10:00:00Z"),
            listed_object(f"{PREFIX}/raw/data.parquet"),
            listed_object(f"{PREFIX}/silver/_delta_log/0000.json"),
            listed_object(f"{PREFIX}/checkpoints/live/state"),
            listed_object(f"{PREFIX}-other/raw/sensitive-name"),
            '{"status":"success","type":"folder"}',
        ], PREFIX, as_of, 90)
        self.assertEqual(result["batch_runs_seen"], 2)
        self.assertEqual(result["batch_runs_for_review"], [{
            "run": old.split("/")[1], "objects": 2, "bytes": 10,
            "latest_object": "2026-03-01T10:00:00.930000+00:00",
        }])
        self.assertEqual(result["stream_objects_by_zone"], {
            "raw": 1, "silver": 1, "gold": 0, "sales": 0, "quarantine": 0, "checkpoints": 1,
        })
        self.assertEqual(result["other_objects"], 1)
        self.assertNotIn("sensitive-name", json.dumps(result))

    def test_boundary_and_malformed_listing(self):
        as_of = utc_timestamp("2026-03-02T10:00:00Z")
        entry = listed_object("runs/20260301T100000Z-0000aaaa/raw/x", "2026-03-01T10:00:00Z")
        self.assertEqual(retention_report([entry], PREFIX, as_of, 1)["batch_runs_for_review"], [])
        with self.assertRaisesRegex(ValueError, "line 2"):
            retention_report([entry, '{"status":"error"}'], PREFIX, as_of, 90)


if __name__ == "__main__":
    unittest.main()
