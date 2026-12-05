import argparse
import os
import re

from pyspark.sql import functions as F
from pyspark.sql import types as T

from market_common import TOPIC, kafka_topic, lakehouse_base, spark_session
from market_insights import append_delta


PAID_ORDER_SCHEMA = T.StructType([
    T.StructField("schema_version", T.IntegerType()),
    T.StructField("event_id", T.StringType()),
    T.StructField("event_type", T.StringType()),
    T.StructField("order_id", T.IntegerType()),
    T.StructField("occurred_at", T.StringType()),
    T.StructField("total_cents", T.IntegerType()),
    T.StructField("currency", T.StringType()),
])


def paid_orders(events):
    invoices = (
        events.withColumn("event", F.from_json(F.col("value").cast("string"), PAID_ORDER_SCHEMA))
        .select(F.col("timestamp").alias("kafka_timestamp"), "event.*")
        .withColumn("paid_at_utc", F.try_to_timestamp("occurred_at"))
    )
    return invoices.filter(
        (F.col("schema_version") == 1)
        & (F.col("event_type") == "order.paid")
        & F.col("event_id").rlike(r"(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
        & (F.col("order_id") > 0)
        & (F.col("total_cents") > 0)
        & (F.col("currency") == "EUR")
        & F.col("occurred_at").rlike(r"(Z|[+-][0-9]{2}:[0-9]{2})$")
        & F.col("paid_at_utc").isNotNull()
        & (F.col("paid_at_utc") <= F.col("kafka_timestamp") + F.expr("INTERVAL 5 MINUTES"))
    ).select("event_id", "order_id", "paid_at_utc", "total_cents", "currency")


def start_sales(spark, root, topic, available_now):
    if not re.fullmatch(r"[a-zA-Z0-9._-]{1,249}", topic) or topic in {".", "..", TOPIC}:
        raise ValueError("SALES_EVENTS_TOPIC doit désigner un topic distinct du Stock.")
    source = (
        kafka_topic(spark.readStream, topic)
        .option("startingOffsets", "earliest")
        .option("failOnDataLoss", "true")
        .load()
    )
    table_path = f"{root}/sales/paid_orders"
    checkpoint = f"{root}/checkpoints/sales"
    query = append_delta(paid_orders(source), table_path, checkpoint, available_now)
    print(f"MARKET: streaming sales table {table_path}", flush=True)
    print(f"MARKET: streaming sales checkpoint {checkpoint}", flush=True)
    return query


def main():
    parser = argparse.ArgumentParser(description="Traiter les événements de commandes payées.")
    parser.add_argument("--available-now", action="store_true", help="Traiter les offsets disponibles puis quitter.")
    args = parser.parse_args()
    prefix = os.getenv("LAKEHOUSE_STREAM_PREFIX", "")
    topic = os.getenv("SALES_EVENTS_TOPIC", "")
    if not prefix.startswith("streams/") or not topic:
        parser.error("Renseigner LAKEHOUSE_STREAM_PREFIX sous streams/ et SALES_EVENTS_TOPIC.")
    root = lakehouse_base(prefix)
    spark = spark_session("Market Paid Orders", delta=True)
    try:
        start_sales(spark, root, topic, args.available_now).awaitTermination()
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
