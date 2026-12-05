#!/usr/bin/env python3
"""Démonstration locale de la partie A avec un paiement simulé."""

import argparse
import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from uuid import uuid4

from smoke_stock_lakehouse import (
    ComposeError, Lab, READ_DELTA, ROOT, compose_command, require, verify_delta,
)


READ_SALES = """import json
import sys
from urllib.request import urlopen
from deltalake import DeltaTable
from server import StockSummary

summary = StockSummary()
table = DeltaTable(f'{summary.root}/sales/paid_orders', storage_options=summary.options)
columns = ['event_id', 'order_id', 'total_cents']
rows = table.to_pyarrow_dataset().scanner(columns=columns, use_threads=False).to_table().to_pylist()
with urlopen('http://127.0.0.1:3000/v1/dashboard/sales', timeout=5) as response:
    metrics = json.load(response)
print(json.dumps({'version': table.version(), 'rows': rows, 'metrics': metrics}))
"""


class Demo(Lab):
    def __init__(self, args):
        command = compose_command(args.env_file.resolve(), args.project)
        if args.compose_override:
            command.extend(("-f", str(args.compose_override.resolve())))
        super().__init__(command, args.product, args.warehouse, args.timeout, args.compose_directory.resolve())
        self.name = f"market-purchase-{uuid4().hex[:12]}"
        self.topic = f"market-test.orders.paid.{self.name}"
        self.prefix = f"streams/{self.name}"
        self.preview = args.preview_port
        self.environment = (
            "-e", f"SALES_EVENTS_TOPIC={self.topic}", "-e", f"LAKEHOUSE_STREAM_PREFIX={self.prefix}",
        )

    def kafka(self, tool, *args, content=None):
        return self.compose(
            "exec", "-T", "kafka", f"/opt/kafka/bin/kafka-{tool}.sh",
            "--bootstrap-server", "kafka:19092", "--topic", self.topic, *args, input=content,
        )

    def start_analytics(self):
        ports = ("-p", f"127.0.0.1:{self.preview}:3000") if self.preview else ()
        self.compose(
            "run", "--rm", "--no-deps", "-d", "--name", f"{self.name}-analytics", *ports,
            *self.environment, "analytics-service",
        )

    def start_stream(self, threshold):
        self.compose(
            "--profile", "streaming", "run", "--no-deps", "-d", "--entrypoint", "/bin/sh", "--name", f"{self.name}-spark",
            *self.environment, "-e", "STOCK_STREAM_STARTING_OFFSETS=earliest",
            "-e", f"STOCK_ALERT_THRESHOLD={threshold}",
            "-e", "STOCK_WINDOW_METRICS_ENABLED=false", "spark-stream", "-c", "exec sleep infinity",
        )

    def process(self, job, *options):
        packages = ",".join((
            "org.apache.spark:spark-sql-kafka-0-10_2.13:4.1.3",
            "org.apache.hadoop:hadoop-aws:3.4.2",
            "io.delta:delta-spark_2.13:4.1.0",
        ))
        environment = ("-e", "SALES_EVENTS_TOPIC=") if job == "market_stream.py" else ()
        result = subprocess.run([
            "docker", "exec", *environment, f"{self.name}-spark", "/opt/spark/bin/spark-submit",
            "--master", "local[1]", "--driver-memory", "640m", "--packages", packages,
            "--conf", "spark.jars.ivy=/tmp/ivy", f"/opt/spark/jobs/{job}", "--available-now", *options,
        ], capture_output=True, text=True, timeout=self.timeout + 90, check=False)
        detail = (result.stdout + result.stderr)[-2500:]
        require(result.returncode == 0, f"Le traitement Spark {job} a échoué (code {result.returncode}).\n{detail}")

    def process_stock(self):
        self.process("market_stream.py", "--with-insights")

    def process_sales(self):
        self.process("market_sales.py")

    def analytics_exec(self, code, *args):
        result = subprocess.run(
            ["docker", "exec", "-i", f"{self.name}-analytics", "python", "-", *args],
            input=code, encoding="utf-8", capture_output=True, timeout=30, check=False,
        )
        if result.returncode:
            raise ComposeError("Lecture de l’API ou de la table Delta de démonstration indisponible.")
        return json.loads(result.stdout)

    def delta(self, key):
        return self.analytics_exec(READ_DELTA, key)

    def sales(self, expected_rows):
        result = self.analytics_exec(READ_SALES)
        return result if len(result["rows"]) >= expected_rows else None

    def stock_alerts(self):
        return self.analytics_exec("""import json
from urllib.request import urlopen
with urlopen('http://127.0.0.1:3000/v1/dashboard/summary', timeout=5) as response:
    print(json.dumps(json.load(response)))
""")

    def has_alert(self, event_id):
        return any(alert["event_id"] == event_id for alert in self.stock_alerts()["alerts"])

    def publish(self, event):
        self.kafka(
            "console-producer", "--property", "parse.key=true",
            content=f"{event['order_id']}\t{json.dumps(event)}\n",
        )

    def stop(self, role):
        name = f"{self.name}-{role}"
        subprocess.run(["docker", "stop", "-t", "5", name], capture_output=True, timeout=30, check=False)
        if role == "spark":
            subprocess.run(["docker", "rm", name], capture_output=True, timeout=30, check=False)


def graphql(port, query, variables):
    request = Request(
        f"http://127.0.0.1:{port}/graphql",
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=12) as response:
        body = json.load(response)
    require(not body.get("errors"), "La requête GraphQL de démonstration a échoué.")
    return body["data"]


def product(port, product_id):
    return graphql(port, "query($id:Int!) { product(product_id:$id) { product_id name price_cents status } }", {"id": product_id})["product"]


def verify_archive(port, product_id, order):
    archived = graphql(port, "mutation($id:Int!) { archiveProduct(product_id:$id) { status } }", {"id": product_id})["archiveProduct"]
    history = product(port, product_id)
    active = graphql(port, "{ products { product_id } }", {})["products"]
    require(archived["status"] == "inactive", "Statut d’archive inattendu.")
    require(history == dict(order["product"], status="inactive"), "La référence de la commande n’est plus lisible.")
    require(all(row["product_id"] != product_id for row in active), "Un produit archivé apparaît encore dans le catalogue actif.")
    return {"product_id": product_id, "order_id": order["order_id"], "status": history["status"], "historical_reference_readable": True}


def outbox(demo, key, kinds):
    def published():
        rows = demo.outbox(key)
        if len(rows) < len(kinds) or not all(row["published"] for row in rows):
            return None
        require([row["event_type"] for row in rows] == kinds, "Événements Stock inattendus ou multiples.")
        return rows

    return demo.wait_for("Outbox Stock", published)


def replay_ready(demo, expected_rows, order_count, revenue):
    result = demo.wait_for("Ventes Delta", lambda: demo.sales(expected_rows))
    actual = result["metrics"]
    require(actual["paid_order_count"] == order_count and actual["revenue_cents"] == revenue, "KPI Ventes inattendus.")
    return result


def simulate(demo, args, item, before):
    base_id = 1 + uuid4().int % 2_000_000_000
    keys = [f"{demo.name}-accepte", f"{demo.name}-refuse"]
    order_paid = {"order_id": base_id, "product": item}

    def reserve(order_id, key):
        return demo.api("/v1/stock/reserve", {
            "order_id": order_id, "reservation_key": key, "product_id": demo.product,
            "warehouse_id": demo.warehouse, "quantity": args.units,
        })["reservation"]

    def release(key):
        return demo.api("/v1/stock/release", {"reservation_key": key})["reservation"]

    try:
        original = reserve(base_id, keys[0])
        require(original["status"] == "RESERVED" and demo.stock() == before - args.units, "Réservation acceptée incorrecte.")
        paid = {
            "schema_version": 1, "event_type": "order.paid", "event_id": str(uuid4()),
            "order_id": base_id, "occurred_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "total_cents": item["price_cents"] * args.units, "currency": "EUR",
        }
        demo.publish(paid)
        demo.process_sales()
        first = replay_ready(demo, 1, 1, paid["total_cents"])
        replay = reserve(base_id, keys[0])
        require(replay["id"] == original["id"] and replay["already_processed"] and demo.stock() == before - args.units, "Le rejeu a modifié la réservation.")
        events = outbox(demo, keys[0], ["stock.reserved"])
        demo.process_stock()
        require(demo.has_alert(events[0]["event_id"]), "La réservation n’a pas déclenché l’alerte de stock attendue.")
        demo.publish(paid)
        demo.process_sales()
        replayed = replay_ready(demo, 2, 1, paid["total_cents"])
        expected = {key: paid[key] for key in ("event_id", "order_id", "total_cents")}
        require(first["rows"] == [expected] and replayed["rows"] == [expected, expected], "La table Ventes ne contient pas le paiement et son rejeu exact.")
        require(replayed["version"] > first["version"], "Le rejeu n’a pas atteint un lot Spark distinct.")
        declined = reserve(base_id + 1, keys[1])
        require(declined["status"] == "RESERVED" and demo.stock() == before - 2 * args.units, "La réservation avant refus n’a pas été effectuée.")
        released = release(keys[1])
        repeated_release = release(keys[1])
        require(released["status"] == "RELEASED" and repeated_release["already_processed"] and demo.stock() == before - args.units, "Le refus simulé n’a pas restitué exactement sa réservation.")
        declined_events = outbox(demo, keys[1], ["stock.reserved", "stock.released"])
        demo.process_stock()
        declined_delta = demo.wait_for("Stock Delta après refus", lambda: verify_delta(demo, keys[1], declined_events))
        final = replay_ready(demo, 2, 1, paid["total_cents"])
        require(final == replayed, "Le refus a modifié le calcul Ventes.")
    finally:
        cleanup_errors = []
        for key in keys:
            try:
                if demo.outbox(key):
                    release(key)
            except Exception as error:
                cleanup_errors.append(f"{key} ({error})")
        require(not cleanup_errors, f"Vérifier la restitution des réservations de test {', '.join(cleanup_errors)}.")

    require(demo.stock() == before, "Le stock du laboratoire n’a pas retrouvé sa quantité initiale.")
    paid_events = outbox(demo, keys[0], ["stock.reserved", "stock.released"])
    demo.process_stock()
    paid_delta = demo.wait_for("Stock Delta après nettoyage", lambda: verify_delta(demo, keys[0], paid_events))
    require(not demo.has_alert(paid_events[0]["event_id"]), "L’alerte de stock n’a pas été levée.")
    archive = verify_archive(args.catalog_port, demo.product, order_paid) if args.archive_fixture else None
    return {
        "simulation_b": True, "topic": demo.topic, "prefix": demo.prefix,
        "product": item, "stock_initial": before, "stock_after_paid": before - args.units,
        "stock_after_declined_reservation": before - 2 * args.units,
        "stock_after_declined_release": before - args.units, "stock_after_cleanup": demo.stock(),
        "paid": {"event": paid, "reservation_key": keys[0], "stock_delta": paid_delta, "sales": replayed},
        "declined": {"order_id": base_id + 1, "reservation_key": keys[1], "stock_delta": declined_delta, "sales_unchanged": True},
        "catalog_archive": archive,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    parser.add_argument("--compose-directory", type=Path, default=ROOT)
    parser.add_argument("--compose-override", type=Path)
    parser.add_argument("--project", default="market-p0")
    parser.add_argument("--catalog-port", type=int, default=3001)
    parser.add_argument("--preview-port", type=int, help="Conserver l’API de démonstration sur ce port local après le scénario.")
    parser.add_argument("--archive-fixture", action="store_true", help="Archiver le produit du Catalogue dédié fourni par --catalog-port.")
    parser.add_argument("--pause-stock-stream", action="store_true", help="Suspendre temporairement le flux habituel du laboratoire pour libérer de la mémoire.")
    parser.add_argument("--product", type=int, default=101)
    parser.add_argument("--warehouse", type=int, default=1)
    parser.add_argument("--units", type=int, default=2)
    parser.add_argument("--timeout", type=int, default=180)
    args = parser.parse_args()
    if not re.fullmatch(r"market-p0|market-smoke-[a-z0-9][a-z0-9-]*", args.project):
        parser.error("Utiliser un projet Market dédié aux tests.")
    if min(args.product, args.warehouse, args.units, args.timeout) < 1:
        parser.error("Le produit, l’entrepôt, la quantité et le délai doivent être positifs.")
    if args.archive_fixture and args.catalog_port == 3001:
        parser.error("L’archivage exige le port d’un Catalogue de test dédié.")
    if any(not 1 <= port <= 65535 for port in (args.catalog_port, args.preview_port or 1)):
        parser.error("Port local invalide.")

    demo = Demo(args)
    before = demo.stock()
    item = product(args.catalog_port, args.product)
    require(item and item["status"] == "active" and 0 < item["price_cents"] * args.units <= 2147483647, "Produit actif et montant de paiement valides requis.")
    require(before >= 2 * args.units, "Le stock doit couvrir deux réservations de démonstration.")
    demo.kafka("topics", "--create", "--partitions", "1", "--replication-factor", "1")

    normal_running = demo.compose("--profile", "streaming", "ps", "--status", "running", "--services").splitlines()
    paused = args.pause_stock_stream and "spark-stream" in normal_running
    stream_started = analytics_started = success = False
    try:
        if paused:
            demo.compose("--profile", "streaming", "stop", "spark-stream")
        demo.start_analytics()
        analytics_started = True
        demo.start_stream(before - 1)
        stream_started = True
        demo.process_sales()
        empty = replay_ready(demo, 0, 0, 0)
        result = simulate(demo, args, item, before)
        result["sales_at_start"] = empty["metrics"]
        if demo.preview:
            result["preview"] = {"port": demo.preview, "container": f"{demo.name}-analytics"}
        print(json.dumps(result, indent=2, ensure_ascii=False))
        success = True
    finally:
        try:
            if stream_started:
                demo.stop("spark")
            if analytics_started and (not demo.preview or not success):
                demo.stop("analytics")
        finally:
            if paused:
                demo.compose("--profile", "streaming", "start", "spark-stream")


if __name__ == "__main__":
    main()
