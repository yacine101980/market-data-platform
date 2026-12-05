import os
from datetime import datetime, timezone
from uuid import uuid4

from pyspark.sql import functions as F
from market_common import (
    kafka_stock,
    lakehouse_base,
    raw_stock,
    rejected_stock_events,
    spark_session,
    stock_event_quality,
    stock_movement_quantity,
)

RUN_PREFIX = os.getenv("LAKEHOUSE_PREFIX") or (
    f"runs/{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid4().hex[:8]}"
)

PREFIX = lakehouse_base(RUN_PREFIX)
ZONE_PATHS = {
    "raw": f"{PREFIX}/raw/stock_events",
    "bronze": f"{PREFIX}/bronze/stock_events",
    "silver": f"{PREFIX}/silver/stock_events",
    "gold": f"{PREFIX}/gold/stock_metrics",
    "quarantine": f"{PREFIX}/quarantine/stock_events",
}

spark = spark_session("Market-Kafka-Lakehouse")

try:
    kafka = (
        kafka_stock(spark.read)
        .option("startingOffsets", "earliest")
        .option("endingOffsets", "latest")
        .load()
    )

    raw = raw_stock(kafka).cache()

    count = raw.count()
    print(f"MARKET: {count} Kafka messages received", flush=True)

    if count > 0:
        # RAW : conserver les messages Kafka tels que recus.
        print(f"MARKET: output prefix {PREFIX}", flush=True)
        raw.write.parquet(ZONE_PATHS["raw"])
        print("MARKET: RAW written", flush=True)

        # BRONZE et quarantaine : conserver le décodage et isoler les rejets.
        checked = stock_event_quality(raw)
        bronze = checked.drop("occurred_at_utc", "rejection_reason")

        bronze.write.parquet(ZONE_PATHS["bronze"])
        print("MARKET: BRONZE written", flush=True)
        rejected_stock_events(checked).write.parquet(ZONE_PATHS["quarantine"])
        print("MARKET: QUARANTINE written", flush=True)

        # SILVER : valider et dedupliquer les evenements metier.
        # Un ancien evenement de test sans event_id reste en RAW/BRONZE.
        silver = (
            checked.filter(F.col("rejection_reason").isNull())
            .dropDuplicates(["event_id"])
            .withColumn("quantity", stock_movement_quantity())
            .drop("adjustment_key", "quantity_delta", "rejection_reason")
        )

        silver.write.parquet(ZONE_PATHS["silver"])
        print("MARKET: SILVER written", flush=True)

        # GOLD : calculer les mouvements de stock par produit et entrepot.
        gold = silver.groupBy("product_id", "warehouse_id").agg(
            F.sum(
                F.when(
                    F.col("event_type") == "stock.reserved",
                    F.col("quantity"),
                ).otherwise(0)
            ).alias("total_reserved"),
            F.sum(
                F.when(
                    F.col("event_type") == "stock.released",
                    F.col("quantity"),
                ).otherwise(0)
            ).alias("total_released"),
            F.count("*").alias("event_count"),
        ).withColumn(
            "net_reserved", F.col("total_reserved") - F.col("total_released")
        )

        gold.write.parquet(ZONE_PATHS["gold"])
        print("MARKET: GOLD written", flush=True)

        for zone, path in ZONE_PATHS.items():
            status = "readable with data" if spark.read.parquet(path).take(1) else "readable but empty"
            print(f"MARKET: {zone.upper()} {status}", flush=True)

        gold.show(truncate=False)
        print("MARKET: batch pipeline completed successfully", flush=True)
    else:
        print("MARKET: no messages to process", flush=True)

finally:
    spark.stop()
