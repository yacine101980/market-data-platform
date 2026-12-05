#!/usr/bin/env python3
"""Prepare read access and summarize a Lakehouse object inventory."""

import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path


STREAM_PREFIX = re.compile(r"streams(?:/[A-Za-z0-9_-]+)+")
BUCKET = re.compile(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]")
BATCH_KEY = re.compile(r"runs/(\d{8}T\d{6}Z-[a-f0-9]{8})/.+")
STREAM_ZONES = ("raw", "silver", "gold", "sales", "quarantine", "checkpoints")


def analytics_policy(bucket, stream_prefix, include_sales=False):
    if not BUCKET.fullmatch(bucket):
        raise ValueError("Invalid S3 bucket name")
    if not STREAM_PREFIX.fullmatch(stream_prefix):
        raise ValueError("Expected a concrete prefix under streams/")

    tables = [f"{stream_prefix}/silver/stock_events"]
    if include_sales:
        tables.append(f"{stream_prefix}/sales/paid_orders")
    bucket_arn = f"arn:aws:s3:::{bucket}"
    return {
        "Version": "2012-10-17",
        "Statement": [
            {"Effect": "Allow", "Action": ["s3:GetBucketLocation"], "Resource": [bucket_arn]},
            {
                "Effect": "Allow",
                "Action": ["s3:ListBucket"],
                "Resource": [bucket_arn],
                "Condition": {"StringLike": {"s3:prefix": [
                    f"{table}/*" for table in tables
                ]}},
            },
            {
                "Effect": "Allow",
                "Action": ["s3:GetObject"],
                "Resource": [f"{bucket_arn}/{table}/*" for table in tables],
            },
        ],
    }


def utc_timestamp(value):
    if not isinstance(value, str):
        raise ValueError("Expected a timestamp")
    # mcli prints fractional seconds of varying lengths. Python 3.9 expects three or six digits.
    normalized = re.sub(r"\.(\d+)(?=Z|[+-]\d{2}:\d{2}$)",
                        lambda match: "." + match.group(1).ljust(6, "0")[:6], value)
    parsed = datetime.fromisoformat(normalized.replace("Z", "+00:00"))
    if parsed.utcoffset() is None:
        raise ValueError("Timestamp must include a time zone")
    return parsed.astimezone(timezone.utc)


def retention_report(lines, stream_prefix, as_of, review_days):
    if not STREAM_PREFIX.fullmatch(stream_prefix):
        raise ValueError("Expected a concrete prefix under streams/")
    if review_days < 1:
        raise ValueError("Batch review age must be positive")

    cutoff = as_of - timedelta(days=review_days)
    zone_counts = {zone: 0 for zone in STREAM_ZONES}
    batches = {}
    other_objects = 0
    stream_root = f"{stream_prefix}/"

    for line_number, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
            if not isinstance(record, dict) or record.get("status") != "success":
                raise ValueError("Expected a successful listing entry")
            if record.get("type") == "folder":
                continue
            key = record["key"]
            size = record["size"]
            if (record.get("type") != "file" or not isinstance(key, str) or not key
                    or type(size) is not int or size < 0):
                raise ValueError("Invalid object metadata")
            modified = utc_timestamp(record["lastModified"])
        except (KeyError, ValueError):
            raise ValueError(f"Invalid or unsuccessful listing entry at line {line_number}") from None

        zone, _, relative_key = key[len(stream_root):].partition("/")
        if key.startswith(stream_root) and zone in zone_counts and relative_key:
            zone_counts[zone] += 1
            continue
        batch_key = BATCH_KEY.fullmatch(key)
        if batch_key is None:
            other_objects += 1
            continue

        run_id = batch_key.group(1)
        batch = batches.setdefault(run_id, {"objects": 0, "bytes": 0, "latest": modified})
        batch["objects"] += 1
        batch["bytes"] += size
        batch["latest"] = max(batch["latest"], modified)

    return {
        "as_of": as_of.isoformat(),
        "batch_review_before": cutoff.isoformat(),
        "stream_prefix": stream_prefix,
        "stream_objects_by_zone": zone_counts,
        "batch_runs_seen": len(batches),
        "batch_runs_for_review": [
            {"run": run_id, "objects": batch["objects"], "bytes": batch["bytes"],
             "latest_object": batch["latest"].isoformat()}
            for run_id, batch in sorted(batches.items()) if batch["latest"] < cutoff
        ],
        "other_objects": other_objects,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    policy = commands.add_parser("analytics-policy", help="Generate a scoped S3 policy")
    policy.add_argument("--bucket", default="market-lakehouse")
    policy.add_argument("--stream-prefix", required=True)
    policy.add_argument("--include-sales", action="store_true")
    report = commands.add_parser("retention-report", help="Summarize mcli bucket-wide JSON lines")
    report.add_argument("--stream-prefix", required=True)
    report.add_argument("--inventory", type=Path, help="Path to the complete mcli listing. Defaults to stdin.")
    report.add_argument("--as-of", help="Reference timestamp including its time zone. Defaults to now.")
    report.add_argument("--batch-review-days", type=int, default=90)
    args = parser.parse_args()

    try:
        if args.command == "analytics-policy":
            result = analytics_policy(args.bucket, args.stream_prefix, args.include_sales)
        else:
            as_of = utc_timestamp(args.as_of) if args.as_of else datetime.now(timezone.utc)
            if args.inventory is None:
                result = retention_report(sys.stdin, args.stream_prefix, as_of, args.batch_review_days)
            else:
                with args.inventory.open(encoding="utf-8-sig") as inventory:
                    result = retention_report(inventory, args.stream_prefix, as_of, args.batch_review_days)
    except (ValueError, OverflowError, OSError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
