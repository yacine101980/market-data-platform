import os
import re
from urllib.parse import urlsplit

from pyspark.sql import SparkSession
from pyspark.sql import functions as F
from pyspark.sql import types as T


TOPIC = "stock.events"
STOCK_SCHEMA = T.StructType([
    T.StructField("event_id", T.StringType()),
    T.StructField("event_type", T.StringType()),
    T.StructField("reservation_key", T.StringType()),
    T.StructField("product_id", T.IntegerType()),
    T.StructField("warehouse_id", T.IntegerType()),
    T.StructField("quantity", T.IntegerType()),
    T.StructField("remaining_quantity", T.IntegerType()),
    T.StructField("occurred_at", T.StringType()),
    T.StructField("adjustment_key", T.StringType()),
    T.StructField("quantity_delta", T.IntegerType()),
])


def lakehouse_base(prefix):
    bucket = os.getenv("LAKEHOUSE_BUCKET") or "market-lakehouse"
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket):
        raise ValueError("LAKEHOUSE_BUCKET doit contenir un nom de bucket S3.")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*", prefix):
        raise ValueError("Le préfixe du Lakehouse doit être un chemin relatif dans le bucket.")
    return f"s3a://{bucket}/{prefix}"


def spark_session(name, delta=False):
    endpoint = os.getenv("LAKEHOUSE_S3_ENDPOINT") or "http://minio:9000"
    region = os.getenv("LAKEHOUSE_S3_REGION") or "us-east-1"
    url = urlsplit(endpoint)
    if (
        url.scheme not in {"http", "https"} or not url.hostname
        or "@" in url.netloc or url.query or url.fragment or url.path not in {"", "/"}
    ):
        raise ValueError("LAKEHOUSE_S3_ENDPOINT doit être une URL HTTP(S) sans identifiants.")

    builder = (
        SparkSession.builder.appName(name)
        .config("spark.sql.shuffle.partitions", "2")
        .config("spark.sql.session.timeZone", "UTC")
        .config("spark.hadoop.fs.s3a.endpoint", endpoint)
        .config("spark.hadoop.fs.s3a.endpoint.region", region)
        .config("spark.hadoop.fs.s3a.path.style.access", "true")
        .config("spark.hadoop.fs.s3a.connection.ssl.enabled", str(url.scheme == "https").lower())
        .config(
            "spark.hadoop.fs.s3a.aws.credentials.provider",
            "org.apache.hadoop.fs.s3a.SimpleAWSCredentialsProvider",
        )
        .config("spark.hadoop.fs.s3a.access.key", os.environ["MINIO_ROOT_USER"])
        .config("spark.hadoop.fs.s3a.secret.key", os.environ["MINIO_ROOT_PASSWORD"])
    )
    if delta:
        builder = (
            builder.config("spark.sql.extensions", "io.delta.sql.DeltaSparkSessionExtension")
            .config("spark.sql.catalog.spark_catalog", "org.apache.spark.sql.delta.catalog.DeltaCatalog")
        )
    spark = builder.getOrCreate()
    spark.sparkContext.setLogLevel("WARN")
    return spark


def kafka_topic(reader, topic):
    return (
        reader.format("kafka")
        .option("kafka.bootstrap.servers", os.getenv("SPARK_KAFKA_BOOTSTRAP_SERVERS") or "kafka:19092")
        .option("subscribe", topic)
    )


def kafka_stock(reader):
    return kafka_topic(reader, TOPIC)


def raw_stock(events):
    return events.select(
        "topic",
        "partition",
        "offset",
        F.col("timestamp").alias("kafka_timestamp"),
        F.col("value").cast("string").alias("raw_json"),
    )


def parse_stock(raw):
    return raw.withColumn("event", F.from_json("raw_json", STOCK_SCHEMA)).select(
        "topic", "partition", "offset", "kafka_timestamp", "raw_json", "event.*",
    )


def valid_stock_movement():
    reservation = F.col("event_type").isin("stock.reserved", "stock.released")
    adjustment = (
        (F.col("event_type") == "stock.adjusted")
        & (F.col("adjustment_key") == F.col("reservation_key"))
        & (F.abs(F.col("quantity_delta").cast("long")) == F.col("quantity"))
        & (F.col("remaining_quantity") >= 0)
    )
    return (F.col("quantity") > 0) & (reservation | adjustment)


def stock_movement_quantity():
    return F.when(F.col("event_type") == "stock.adjusted", F.col("quantity_delta")).otherwise(F.col("quantity"))
