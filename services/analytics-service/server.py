import json
import base64
import hashlib
import hmac
import time
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

from deltalake import DeltaTable

from sales import SalesSummary


class StockSummary:
    def __init__(self):
        prefix = os.environ.get("LAKEHOUSE_STREAM_PREFIX", "")
        bucket = os.getenv("LAKEHOUSE_BUCKET") or "market-lakehouse"
        if not re.fullmatch(r"streams/[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*", prefix):
            raise ValueError("LAKEHOUSE_STREAM_PREFIX doit commencer par streams/.")
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket):
            raise ValueError("LAKEHOUSE_BUCKET invalide.")
        endpoint = os.getenv("LAKEHOUSE_S3_ENDPOINT") or "http://minio:9000"
        url = urlsplit(endpoint)
        if (
            url.scheme not in {"http", "https"} or not url.hostname
            or "@" in url.netloc or url.query or url.fragment or url.path not in {"", "/"}
        ):
            raise ValueError("LAKEHOUSE_S3_ENDPOINT doit être une URL HTTP(S) sans identifiants.")
        self.root = f"s3://{bucket}/{prefix}"
        self.path = f"{self.root}/silver/stock_events"
        self.options = {
            "AWS_ENDPOINT_URL": endpoint,
            "AWS_REGION": os.getenv("LAKEHOUSE_S3_REGION") or "us-east-1",
            "AWS_ALLOW_HTTP": str(url.scheme == "http").lower(),
            "AWS_VIRTUAL_HOSTED_STYLE_REQUEST": "false",
            "AWS_ACCESS_KEY_ID": os.environ["ANALYTICS_S3_ACCESS_KEY"],
            "AWS_SECRET_ACCESS_KEY": os.environ["ANALYTICS_S3_SECRET_KEY"],
        }
        self.table = None
        self.version = None
        self.result = None

    def read(self):
        if self.table is None:
            self.table = DeltaTable(self.path, storage_options=self.options)
        else:
            self.table.update_incremental()
        version = self.table.version()
        if self.version == version:
            return self.result

        columns = (
            "event_id", "product_id", "warehouse_id", "remaining_quantity",
            "occurred_at_utc", "is_low_stock", "kafka_timestamp", "partition", "offset",
        )
        history = self.table.to_pyarrow_dataset().scanner(columns=list(columns)).to_batches()
        latest = {}
        for batch in history:
            for row in batch.to_pylist():
                key = (row["warehouse_id"], row["product_id"])
                order = (row["occurred_at_utc"], row["kafka_timestamp"], row["partition"], row["offset"])
                if key not in latest or order > latest[key][0]:
                    latest[key] = (order, row)

        alerts = [
            {
                "event_id": row["event_id"],
                "product_id": row["product_id"],
                "warehouse_id": row["warehouse_id"],
                "remaining_quantity": row["remaining_quantity"],
                "occurred_at": row["occurred_at_utc"].isoformat(),
            }
            for _, (_, row) in sorted(latest.items())
            if row["is_low_stock"]
        ]
        self.result = {"alerts": alerts, "delta_version": version}
        self.version = version
        return self.result


def authorize(headers):
    secret = os.getenv("MARKET_SESSION_SECRET")
    if not secret:
        return 200

    internal = os.getenv("MARKET_INTERNAL_TOKEN", "")
    supplied = headers.get("x-market-internal", "")
    if internal and headers.get("x-market-monitor") == "1":
        if hmac.compare_digest(supplied.encode(), internal.encode()):
            return 200

    try:
        value = headers.get("Authorization", "")
        if not value.startswith("Bearer "):
            return 401

        head, payload, signature = value[7:].split(".")
        expected = base64.urlsafe_b64encode(
            hmac.new(secret.encode(), f"{head}.{payload}".encode(),
                     hashlib.sha256).digest()
        ).decode().rstrip("=")

        if not hmac.compare_digest(signature, expected):
            return 401

        def decode(part):
            return json.loads(base64.urlsafe_b64decode(
                part + "=" * (-len(part) % 4)))

        header = decode(head)
        claims = decode(payload)
        now = int(time.time())
        ttl = int(os.getenv("MARKET_ACCESS_TTL_SECONDS", "900"))

        if header.get("alg") != "HS256" or header.get("typ") != "JWT":
            return 401
        if claims.get("iss") != "market-auth" or claims.get("aud") != "market-gateway":
            return 401
        if not re.fullmatch(r"[1-9][0-9]{0,9}", claims.get("sub", "")):
            return 401
        if type(claims.get("iat")) is not int or type(claims.get("exp")) is not int:
            return 401
        if claims["exp"] <= now or claims["iat"] > now + 5:
            return 401
        if not 0 < claims["exp"] - claims["iat"] <= ttl:
            return 401

        roles = claims.get("roles")
        if not isinstance(roles, list) or not all(isinstance(r, str) for r in roles):
            return 401

        allowed = {"admin", "cashier", "analyst", "logistics", "catalog_manager"}
        return 200 if allowed.intersection(roles) else 403
    except Exception:
        return 401


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        status = authorize(self.headers)
        if status != 200:
            self.respond(status, {"error": "Acces refuse."})
            return
        path = urlsplit(self.path).path
        if path == "/v1/dashboard/sales" and self.server.sales is None:
            self.respond(200, {"status": "disabled"})
            return
        readers = {
            "/v1/dashboard/summary": self.server.summary,
            "/v1/dashboard/sales": self.server.sales,
        }
        reader = readers.get(path)
        if reader is None:
            self.respond(404, {"error": "Route inconnue."})
            return
        try:
            data = reader.read()
        except Exception as error:
            print(f"Lecture Delta indisponible ({type(error).__name__}).", file=sys.stderr)
            self.respond(503, {"error": "La synthèse est temporairement indisponible."})
            return
        self.respond(200, data)


if __name__ == "__main__":
    with HTTPServer(("0.0.0.0", 3000), Handler) as server:
        server.summary = StockSummary()
        server.sales = None
        if os.getenv("SALES_EVENTS_TOPIC"):
            server.sales = SalesSummary(
                f"{server.summary.root}/sales/paid_orders",
                server.summary.options,
                os.getenv("SALES_BUSINESS_TIMEZONE") or "Europe/Paris",
            )
        server.serve_forever()
