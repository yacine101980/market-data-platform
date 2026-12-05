import argparse
import os

from pyspark.sql import functions as F

from market_common import (
    lakehouse_base,
    parse_stock,
    spark_session,
    stock_movement_quantity,
    valid_stock_movement,
)


def stock_events(raw, watermark, threshold):
    return (
        parse_stock(raw)
        .withColumn("occurred_at_utc", F.try_to_timestamp("occurred_at"))
        .filter(
            (F.length(F.trim("event_id")) > 0)
            & (F.length(F.trim("reservation_key")) > 0)
            & (F.col("product_id") > 0)
            & (F.col("warehouse_id") > 0)
            & valid_stock_movement()
            & (F.col("remaining_quantity") >= 0)
            & F.col("occurred_at_utc").isNotNull()
            & (F.col("occurred_at_utc") <= F.col("kafka_timestamp") + F.expr("INTERVAL 5 MINUTES"))
        )
        .withWatermark("occurred_at_utc", watermark)
        .dropDuplicatesWithinWatermark(["event_id"])
        .withColumn("is_low_stock", F.col("remaining_quantity") <= threshold)
        .withColumn("quantity", stock_movement_quantity())
        .drop("raw_json", "occurred_at", "adjustment_key", "quantity_delta")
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
    args = parser.parse_args()
    prefix = os.getenv("LAKEHOUSE_STREAM_PREFIX", "")
    if not prefix.startswith("streams/"):
        parser.error("LAKEHOUSE_STREAM_PREFIX doit commencer par streams/.")
    root = lakehouse_base(prefix)
    settings = insight_settings()
    spark = spark_session("Market Stock Insights", delta=True)
    try:
        run_insights(spark, root, available_now=args.available_now, **settings)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
