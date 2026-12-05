import argparse
import os

from pyspark.sql import functions as F

from market_common import (
    lakehouse_base,
    rejected_stock_events,
    spark_session,
    stock_event_quality,
    stock_movement_quantity,
)


def stock_events(raw, watermark, threshold):
    return (
        stock_event_quality(raw)
        .filter(F.col("rejection_reason").isNull())
        .withWatermark("occurred_at_utc", watermark)
        .dropDuplicatesWithinWatermark(["event_id"])
        .withColumn("is_low_stock", F.col("remaining_quantity") <= threshold)
        .withColumn("quantity", stock_movement_quantity())
        .drop("raw_json", "occurred_at", "adjustment_key", "quantity_delta", "rejection_reason")
    )


def stock_metrics(events, watermark, window):
    return (
        events.withWatermark("occurred_at_utc", watermark)
        .groupBy(F.window("occurred_at_utc", window), "product_id", "warehouse_id")
        .agg(
            F.count("*").alias("event_count"),
            F.sum(F.when(F.col("event_type") == "stock.reserved", F.col("quantity")).otherwise(0))
            .alias("total_reserved"),
            F.sum(F.when(F.col("event_type") == "stock.released", F.col("quantity")).otherwise(0))
            .alias("total_released"),
        )
        .select(
            F.col("window.start").alias("window_start"),
            F.col("window.end").alias("window_end"),
            "product_id", "warehouse_id", "event_count", "total_reserved", "total_released",
        )
    )


def append_delta(events, target, checkpoint, available_now):
    writer = (
        events.writeStream.format("delta")
        .outputMode("append")
        .option("checkpointLocation", checkpoint)
    )
    if available_now:
        writer = writer.trigger(availableNow=True)
    else:
        writer = writer.trigger(processingTime="5 seconds")
    return writer.start(target)


def run_insights(spark, root, watermark, window, threshold, available_now):
    raw_path = f"{root}/raw/stock_events"
    silver_path = f"{root}/silver/stock_events"
    gold_path = f"{root}/gold/stock_metrics"
    raw = spark.readStream.format("delta").load(raw_path)
    silver = stock_events(raw, watermark, threshold)
    spark.createDataFrame([], silver.schema).write.format("delta").mode("ignore").save(silver_path)
    silver_query = append_delta(silver, silver_path, f"{root}/checkpoints/silver", available_now)
    print(f"MARKET: streaming silver table {silver_path}", flush=True)
    if available_now:
        silver_query.awaitTermination()

    if window is not None:
        curated = spark.readStream.format("delta").option("withEventTimeOrder", "true").load(silver_path)
        gold = stock_metrics(curated, watermark, window)
        gold_query = append_delta(gold, gold_path, f"{root}/checkpoints/gold", available_now)
        print(f"MARKET: streaming gold table {gold_path}", flush=True)
        if available_now:
            gold_query.awaitTermination()
    if not available_now:
        spark.streams.awaitAnyTermination()


def run_quarantine(spark, root):
    raw = spark.readStream.format("delta").load(f"{root}/raw/stock_events")
    rejected = rejected_stock_events(stock_event_quality(raw))
    table_path = f"{root}/quarantine/stock_events"
    spark.createDataFrame([], rejected.schema).write.format("delta").mode("ignore").save(table_path)
    append_delta(rejected, table_path, f"{root}/checkpoints/quarantine", available_now=True).awaitTermination()
    print(f"MARKET: stock quarantine table {table_path}", flush=True)


def insight_settings():
    threshold = int(os.getenv("STOCK_ALERT_THRESHOLD", "5"))
    watermark_seconds = int(os.getenv("STOCK_WATERMARK_SECONDS", "120"))
    window_seconds = int(os.getenv("STOCK_WINDOW_SECONDS", "60"))
    if threshold < 0 or watermark_seconds <= 0 or window_seconds <= 0:
        raise ValueError("Seuil Stock négatif ou durée de streaming non positive.")
    return {
        "threshold": threshold,
        "watermark": f"{watermark_seconds} seconds",
        "window": f"{window_seconds} seconds" if os.getenv("STOCK_WINDOW_METRICS_ENABLED", "true") != "false" else None,
    }


def main():
    parser = argparse.ArgumentParser(description="Calculer les alertes et les fenêtres de stock.")
    parser.add_argument("--available-now", action="store_true", help="Traiter les données disponibles puis quitter.")
    parser.add_argument("--quarantine", action="store_true", help="Traiter uniquement les rejets Stock disponibles dans Raw.")
    args = parser.parse_args()
    prefix = os.getenv("LAKEHOUSE_STREAM_PREFIX", "")
    if not prefix.startswith("streams/"):
        parser.error("LAKEHOUSE_STREAM_PREFIX doit commencer par streams/.")
    root = lakehouse_base(prefix)
    settings = None if args.quarantine else insight_settings()
    spark = spark_session("Market Stock Insights", delta=True)
    try:
        if args.quarantine:
            run_quarantine(spark, root)
        else:
            run_insights(spark, root, available_now=args.available_now, **settings)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
