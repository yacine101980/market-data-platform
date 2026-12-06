"""Archiver et valider les clics Catalogue et les réceptions en entrepôt."""

import os
import re

from pyspark.sql import functions as F
from pyspark.sql import types as T

from market_common import (
    TOPIC,
    kafka_topic,
    lakehouse_base,
    parse_event,
    raw_stock,
    rejected_events,
    spark_session,
)
from market_insights import append_delta


UUID = r"(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\z"
ISO_WITH_OFFSET = r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})\z"
VALID_VISITOR_MARKER = "00000000-0000-0000-0000-000000000000"
SCHEMA = T.StructType([
    T.StructField("schema_version", T.IntegerType()),
    T.StructField("event_id", T.StringType()),
    T.StructField("event_type", T.StringType()),
    T.StructField("occurred_at", T.StringType()),
    T.StructField("product_id", T.IntegerType()),
    T.StructField("visitor_ref", T.StringType()),
    T.StructField("warehouse_id", T.IntegerType()),
    T.StructField("quantity", T.IntegerType()),
])


def minimized_activity_raw(raw):
    parsed = parse_event(raw, SCHEMA)
    visitor = F.col("visitor_ref")
    allowed = F.struct(
        "schema_version",
        F.when(F.col("event_id").rlike(UUID), F.col("event_id")).alias("event_id"),
        F.when(F.col("event_type").isin("catalog.product_viewed", "delivery.received"), F.col("event_type")).alias("event_type"),
        F.when(F.col("occurred_at").rlike(ISO_WITH_OFFSET), F.col("occurred_at")).alias("occurred_at"),
        "product_id",
        F.when(visitor.rlike(UUID), F.lit(VALID_VISITOR_MARKER))
        .when(visitor.isNotNull(), F.lit("invalid")).alias("visitor_ref"),
        "warehouse_id",
        "quantity",
    )
    # Keep a null payload for malformed input and preserve its Kafka coordinates for diagnosis.
    return parsed.select(
        "topic", "partition", "offset", "kafka_timestamp",
        F.when(~F.col("_missing_payload") & F.col("_corrupt_record").isNull(), F.to_json(allowed)).alias("raw_json"),
    )


def activity_event_quality(raw):
    events = parse_event(raw, SCHEMA).withColumn("occurred_at_utc", F.try_to_timestamp("occurred_at"))
    click = F.col("event_type") == "catalog.product_viewed"
    delivery = F.col("event_type") == "delivery.received"
    valid_click = (
        F.col("visitor_ref").rlike(UUID)
        & F.col("warehouse_id").isNull()
        & F.col("quantity").isNull()
    )
    valid_delivery = (
        F.col("visitor_ref").isNull()
        & (F.col("warehouse_id") > 0)
        & (F.col("quantity") > 0)
    )
    timestamp = F.col("occurred_at_utc")
    timestamp_with_offset = F.col("occurred_at").rlike(r"(Z|[+-][0-9]{2}:[0-9]{2})$")
    reason = (
        F.when(F.col("_missing_payload") | F.col("_corrupt_record").isNotNull(), "invalid_payload")
        .when(F.coalesce(F.col("schema_version"), F.lit(0)) != 1, "unsupported_schema_version")
        .when(~F.coalesce(F.col("event_id").rlike(UUID), F.lit(False)), "invalid_event_id")
        .when(F.coalesce(F.col("product_id"), F.lit(0)) <= 0, "invalid_product_id")
        .when(~F.coalesce(click | delivery, F.lit(False)), "unsupported_event_type")
        .when(click & ~F.coalesce(valid_click, F.lit(False)), "invalid_click")
        .when(delivery & ~F.coalesce(valid_delivery, F.lit(False)), "invalid_delivery")
        .when(
            timestamp.isNull() | F.col("kafka_timestamp").isNull() | ~F.coalesce(timestamp_with_offset, F.lit(False)),
            "invalid_timestamp",
        )
        .when(timestamp > F.col("kafka_timestamp") + F.expr("INTERVAL 5 MINUTES"), "future_timestamp")
    )
    return events.withColumn("rejection_reason", reason).drop("_corrupt_record", "_missing_payload")


def curated_activity(raw):
    return (
        activity_event_quality(raw)
        .filter(F.col("rejection_reason").isNull())
        .drop("occurred_at", "raw_json", "rejection_reason")
        # Preserve the Delta/checkpoint schema. Silver holds no visitor identifier.
        .withColumn("visitor_ref", F.lit(None).cast("string"))
        .withWatermark("occurred_at_utc", "2 minutes")
        .dropDuplicatesWithinWatermark(["event_id"])
    )


def write_activity(spark, root, zone, events):
    table_path = f"{root}/{zone}/activity_events"
    spark.createDataFrame([], events.schema).write.format("delta").mode("ignore").save(table_path)
    append_delta(events, table_path, f"{root}/checkpoints/activity-{zone}", available_now=True).awaitTermination()
    return table_path


def main():
    prefix = os.getenv("LAKEHOUSE_STREAM_PREFIX", "")
    topic = os.getenv("MARKET_ACTIVITY_TOPIC", "")
    if not prefix.startswith("streams/"):
        raise ValueError("Utiliser un préfixe dédié sous streams/.")
    if not re.fullmatch(r"[a-zA-Z0-9._-]{1,249}", topic) or topic in {".", "..", TOPIC}:
        raise ValueError("MARKET_ACTIVITY_TOPIC doit désigner un topic distinct du Stock.")

    root = lakehouse_base(prefix)
    spark = spark_session("Market Activity", delta=True)
    try:
        source = (
            kafka_topic(spark.readStream, topic)
            .option("startingOffsets", "earliest")
            .option("failOnDataLoss", "true")
            .load()
        )
        raw_path = write_activity(spark, root, "raw", minimized_activity_raw(raw_stock(source)))
        events = curated_activity(spark.readStream.format("delta").option("withEventTimeOrder", "true").load(raw_path))
        silver_path = write_activity(spark, root, "silver", events)
        rejected = rejected_events(activity_event_quality(spark.readStream.format("delta").load(raw_path)))
        quarantine_path = write_activity(spark, root, "quarantine", rejected)
        print(f"MARKET: activity Delta tables {raw_path} {silver_path} {quarantine_path}", flush=True)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
