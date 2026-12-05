import os
from pyspark.sql import SparkSession
from pyspark.sql import functions as F
from pyspark.sql import types as T

BUCKET = "market-lakehouse"
TOPIC = "stock.events"
PREFIX = f"s3a://{BUCKET}"

spark = (
    SparkSession.builder
    .appName("Market-Kafka-Lakehouse")
    .config("spark.sql.shuffle.partitions", "2")
    .config("spark.hadoop.fs.s3a.endpoint", "http://minio:9000")
    .config("spark.hadoop.fs.s3a.endpoint.region", "us-east-1")
    .config("spark.hadoop.fs.s3a.path.style.access", "true")
    .config("spark.hadoop.fs.s3a.connection.ssl.enabled", "false")
    .config(
        "spark.hadoop.fs.s3a.aws.credentials.provider",
        "org.apache.hadoop.fs.s3a.SimpleAWSCredentialsProvider",
    )
    .config("spark.hadoop.fs.s3a.access.key", os.environ["MINIO_ROOT_USER"])
    .config("spark.hadoop.fs.s3a.secret.key", os.environ["MINIO_ROOT_PASSWORD"])
    .getOrCreate()
)

spark.sparkContext.setLogLevel("WARN")

schema = T.StructType([
    T.StructField("event_id", T.StringType()),
    T.StructField("event_type", T.StringType()),
    T.StructField("reservation_key", T.StringType()),
    T.StructField("product_id", T.IntegerType()),
    T.StructField("warehouse_id", T.IntegerType()),
    T.StructField("quantity", T.IntegerType()),
    T.StructField("remaining_quantity", T.IntegerType()),
    T.StructField("occurred_at", T.StringType()),
])

try:
    kafka = (
        spark.read.format("kafka")
        .option("kafka.bootstrap.servers", "kafka:19092")
        .option("subscribe", TOPIC)
        .option("startingOffsets", "earliest")
        .option("endingOffsets", "latest")
        .load()
    )

    raw = kafka.select(
        "topic",
        "partition",
        "offset",
        F.col("timestamp").alias("kafka_timestamp"),
        F.col("value").cast("string").alias("raw_json"),
    ).cache()

    count = raw.count()
    print(f"MARKET: {count} Kafka messages received", flush=True)

    if count > 0:
        # RAW : conserver les messages Kafka tels que recus.
        raw.write.mode("overwrite").parquet(f"{PREFIX}/raw/stock_events")
        print("MARKET: RAW written", flush=True)

        # BRONZE : parser les champs JSON.
        bronze = raw.withColumn(
            "event", F.from_json("raw_json", schema)
        ).select(
            "topic",
            "partition",
            "offset",
            "kafka_timestamp",
            "raw_json",
            "event.*",
        )

        bronze.write.mode("overwrite").parquet(
            f"{PREFIX}/bronze/stock_events"
        )
        print("MARKET: BRONZE written", flush=True)

        # SILVER : valider et dedupliquer les evenements metier.
        # Un ancien evenement de test sans event_id reste en RAW/BRONZE.
        silver = (
            bronze
            .filter(
                F.col("event_id").isNotNull()
                & F.col("reservation_key").isNotNull()
                & F.col("product_id").isNotNull()
                & F.col("warehouse_id").isNotNull()
                & F.col("event_type").isin("stock.reserved", "stock.released")
                & (F.col("quantity") > 0)
            )
            .dropDuplicates(["event_id"])
            .withColumn("occurred_at_utc", F.to_timestamp("occurred_at"))
        )

        silver.write.mode("overwrite").parquet(
            f"{PREFIX}/silver/stock_events"
        )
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

        gold.write.mode("overwrite").parquet(
            f"{PREFIX}/gold/stock_metrics"
        )
        print("MARKET: GOLD written", flush=True)

        gold.show(truncate=False)
        print("MARKET: batch pipeline completed successfully", flush=True)
    else:
        print("MARKET: no messages to process", flush=True)

finally:
    spark.stop()
