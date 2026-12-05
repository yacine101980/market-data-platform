"""Archiver et valider les clics Catalogue et les réceptions en entrepôt."""

import os
import re

from pyspark.sql import functions as F
from pyspark.sql import types as T

from market_common import TOPIC, kafka_topic, lakehouse_base, raw_stock, spark_session
from market_insights import append_delta


UUID = r"(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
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


def curated_activity(raw):
    events = raw.withColumn("event", F.from_json("raw_json", SCHEMA)).select(
        "topic", "partition", "offset", "kafka_timestamp", "event.*",
    ).withColumn("occurred_at_utc", F.try_to_timestamp("occurred_at"))
    click = (
        (F.col("event_type") == "catalog.product_viewed")
        & F.col("visitor_ref").rlike(UUID)
        & F.col("warehouse_id").isNull()
        & F.col("quantity").isNull()
    )
    delivery = (
        (F.col("event_type") == "delivery.received")
        & F.col("visitor_ref").isNull()
        & (F.col("warehouse_id") > 0)
        & (F.col("quantity") > 0)
    )
    return (
        events.filter(
            (F.col("schema_version") == 1) & F.col("event_id").rlike(UUID)
            & (F.col("product_id") > 0)
            & F.col("occurred_at").rlike(r"(Z|[+-][0-9]{2}:[0-9]{2})$")
            & (F.col("occurred_at_utc") <= F.col("kafka_timestamp") + F.expr("INTERVAL 5 MINUTES"))
            & (click | delivery)
        )
        .drop("occurred_at")
        .withWatermark("occurred_at_utc", "2 minutes")
        .dropDuplicatesWithinWatermark(["event_id"])
    )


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
        raw_path = f"{root}/raw/activity_events"
        raw = raw_stock(source)
        spark.createDataFrame([], raw.schema).write.format("delta").mode("ignore").save(raw_path)
        append_delta(raw, raw_path, f"{root}/checkpoints/activity-raw", available_now=True).awaitTermination()

        silver_path = f"{root}/silver/activity_events"
        events = curated_activity(spark.readStream.format("delta").option("withEventTimeOrder", "true").load(raw_path))
        spark.createDataFrame([], events.schema).write.format("delta").mode("ignore").save(silver_path)
        append_delta(events, silver_path, f"{root}/checkpoints/activity-silver", available_now=True).awaitTermination()
        print(f"MARKET: activity Delta tables {raw_path} {silver_path}", flush=True)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
