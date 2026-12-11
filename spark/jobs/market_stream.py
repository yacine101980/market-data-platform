import argparse
import os

from market_common import kafka_stock, lakehouse_base, raw_stock, serve_progress, spark_session
from market_insights import insight_settings, run_insights
from market_sales import start_sales


def main():
    parser = argparse.ArgumentParser(description="Archiver le flux Stock dans Delta.")
    parser.add_argument("--available-now", action="store_true", help="Traiter les offsets disponibles puis quitter.")
    parser.add_argument("--with-insights", action="store_true", help="Calculer aussi les alertes et les fenêtres.")
    args = parser.parse_args()

    prefix = os.getenv("LAKEHOUSE_STREAM_PREFIX", "")
    if not prefix.startswith("streams/"):
        parser.error("LAKEHOUSE_STREAM_PREFIX doit commencer par streams/ et rester stable à la reprise.")
    root = lakehouse_base(prefix)
    table_path = f"{root}/raw/stock_events"
    checkpoint = f"{root}/checkpoints/raw"
    offset = os.getenv("STOCK_STREAM_STARTING_OFFSETS", "latest")
    if offset not in {"earliest", "latest"}:
        parser.error("STOCK_STREAM_STARTING_OFFSETS doit valoir earliest ou latest.")
    settings = insight_settings() if args.with_insights else None
    sales_topic = os.getenv("SALES_EVENTS_TOPIC") if settings is not None else None

    spark = spark_session("Market Stock Streaming", delta=True)
    if not args.available_now:
        serve_progress(spark)
    try:
        source = (
            kafka_stock(spark.readStream)
            .option("startingOffsets", offset)
            .option("failOnDataLoss", "true")
            .load()
        )
        raw = raw_stock(source)
        if settings is not None:
            spark.createDataFrame([], raw.schema).write.format("delta").mode("ignore").save(table_path)
        writer = (
            raw.writeStream.format("delta")
            .outputMode("append")
            .option("checkpointLocation", checkpoint)
        )
        if args.available_now:
            writer = writer.trigger(availableNow=True)
        else:
            writer = writer.trigger(processingTime="5 seconds")

        print(f"MARKET: streaming raw table {table_path}", flush=True)
        print(f"MARKET: streaming raw checkpoint {checkpoint}", flush=True)
        query = writer.start(table_path)
        print(f"MARKET: streaming raw query {query.id} run {query.runId}", flush=True)
        if settings is None or args.available_now:
            query.awaitTermination()
        if sales_topic:
            sales_query = start_sales(spark, root, sales_topic, args.available_now)
            if args.available_now:
                sales_query.awaitTermination()
        if settings is not None:
            run_insights(spark, root, available_now=args.available_now, **settings)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
