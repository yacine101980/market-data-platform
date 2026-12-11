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


def serve_progress(spark, port=None):
    """Expose la progression des requêtes de streaming en JSON (réseau Compose uniquement).

    Spark garde ses offsets Kafka dans le checkpoint et ne les publie pas dans un groupe de consommateurs.
    La passerelle lit ici le dernier offset traité par chaque requête et le compare au dernier offset
    de chaque partition Kafka pour mesurer le retard de lecture (lag).
    """
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    import ast
    import time

    port = int(port or os.getenv("SPARK_PROGRESS_PORT") or "9108")

    def offset(value):
        # PySpark 4 renvoie les offsets sous forme de texte (parfois au format Python) : on les remet en objet.
        if not isinstance(value, str):
            return value
        for parse in (json.loads, ast.literal_eval):
            try:
                return parse(value)
            except (ValueError, SyntaxError):
                continue
        return None

    def progress_of(query):
        raw = query.lastProgress
        if raw is None:
            return {}
        text = getattr(raw, "json", None)
        return json.loads(text) if isinstance(text, str) else dict(raw)

    def snapshot():
        queries = []
        for query in spark.streams.active:
            progress = progress_of(query)
            queries.append({
                "id": str(query.id),
                "name": query.name,
                "active": query.isActive,
                "batch_id": progress.get("batchId"),
                "timestamp": progress.get("timestamp"),
                "trigger_ms": (progress.get("durationMs") or {}).get("triggerExecution"),
                "sink": (progress.get("sink") or {}).get("description"),
                "sources": [
                    {
                        "description": source.get("description"),
                        "end_offset": offset(source.get("endOffset")),
                        "latest_offset": offset(source.get("latestOffset")),
                        "input_rows": source.get("numInputRows"),
                        "input_rows_per_second": source.get("inputRowsPerSecond"),
                        "processed_rows_per_second": source.get("processedRowsPerSecond"),
                    }
                    for source in progress.get("sources") or []
                ],
            })
        return {"queries": queries}

    # Chaque lecture interroge la JVM : sur un driver chargé, cela peut prendre plusieurs secondes.
    # Un fil dédié recalcule l'état toutes les 5 s et le serveur HTTP renvoie la dernière copie sans attendre.
    latest = {"body": b'{"queries": []}', "status": 503}

    def refresh():
        while True:
            try:
                latest["body"], latest["status"] = json.dumps(snapshot(), default=str).encode(), 200
            except Exception:  # Spark en cours d'arrêt : on garde la dernière copie sans faire tomber le driver.
                latest["status"] = 503
            time.sleep(5)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/progress":
                self.send_error(404)
                return
            body, status = latest["body"], latest["status"]
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    threading.Thread(target=refresh, name="market-progress-refresh", daemon=True).start()
    threading.Thread(target=server.serve_forever, name="market-progress", daemon=True).start()
    print(f"MARKET: streaming progress on :{port}/progress", flush=True)
    return server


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


def parse_event(raw, schema):
    schema_with_corrupt_record = T.StructType([*schema.fields, T.StructField("_corrupt_record", T.StringType())])
    event = F.from_json("raw_json", schema_with_corrupt_record, {"columnNameOfCorruptRecord": "_corrupt_record"})
    return raw.withColumn("event", event).select(
        "topic", "partition", "offset", "kafka_timestamp", "raw_json", "event.*",
        F.col("event").isNull().alias("_missing_payload"),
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


def stock_event_quality(raw):
    occurred = F.try_to_timestamp("occurred_at")
    known_type = F.col("event_type").isin("stock.reserved", "stock.released", "stock.adjusted")
    reason = (
        F.when(F.col("_missing_payload") | F.col("_corrupt_record").isNotNull(), "invalid_payload")
        .when(F.coalesce(F.length(F.trim("event_id")), F.lit(0)) == 0, "missing_event_id")
        .when(F.coalesce(F.length(F.trim("reservation_key")), F.lit(0)) == 0, "missing_movement_key")
        .when(F.coalesce(F.col("product_id"), F.lit(0)) <= 0, "invalid_product_id")
        .when(F.coalesce(F.col("warehouse_id"), F.lit(0)) <= 0, "invalid_warehouse_id")
        .when(~F.coalesce(known_type, F.lit(False)), "unsupported_event_type")
        .when(F.coalesce(F.col("remaining_quantity"), F.lit(-1)) < 0, "invalid_remaining_quantity")
        .when(~F.coalesce(valid_stock_movement(), F.lit(False)), "invalid_stock_movement")
        .when(occurred.isNull() | F.col("kafka_timestamp").isNull(), "invalid_timestamp")
        .when(occurred > F.col("kafka_timestamp") + F.expr("INTERVAL 5 MINUTES"), "future_timestamp")
    )
    return (
        parse_event(raw, STOCK_SCHEMA)
        .withColumn("occurred_at_utc", occurred)
        .withColumn("rejection_reason", reason)
        .drop("_corrupt_record", "_missing_payload")
    )


def rejected_events(checked):
    return checked.filter(F.col("rejection_reason").isNotNull()).select(
        "topic", "partition", "offset", "kafka_timestamp", "rejection_reason",
    )


def stock_movement_quantity():
    return F.when(F.col("event_type") == "stock.adjusted", F.col("quantity_delta")).otherwise(F.col("quantity"))
