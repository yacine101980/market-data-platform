#!/usr/bin/env python3
"""Rejouer Stock → Outbox → Kafka → Delta sur un projet Compose de test."""

import argparse
import json
import platform
import re
import shutil
import subprocess
import time
from pathlib import Path
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
FILES = (
    "docker-compose.yml",
    "compose.microservices.yml",
    "compose.streaming.yml",
    "compose.outbox.yml",
    "compose.lakehouse.yml",
    "compose.spark.yml",
    "compose.analytics.yml",
)

REQUEST = """const [route, encoded] = process.argv.slice(1);
const body = JSON.parse(encoded);
const options = body === null ? {} : {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
};
fetch('http://127.0.0.1:3000' + route, {...options, signal: AbortSignal.timeout(8000)})
  .then(async response => console.log(JSON.stringify({status: response.status, data: await response.json()})))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
"""

READ_DELTA = """import json
import sys
from deltalake import DeltaTable
import pyarrow.dataset as ds
from server import StockSummary

key = sys.argv[1]
summary = StockSummary()
fields = ("event_id", "event_type", "remaining_quantity")
raw = DeltaTable(f"{summary.root}/raw/stock_events", storage_options=summary.options)
silver = DeltaTable(summary.path, storage_options=summary.options)

archived = []
for batch in raw.to_pyarrow_dataset().scanner(columns=["raw_json"], use_threads=False).to_batches():
    for row in batch.to_pylist():
        try:
            event = json.loads(row["raw_json"])
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(event, dict) and event.get("reservation_key") == key:
            archived.append({field: event[field] for field in fields})

curated = silver.to_pyarrow_dataset().scanner(
    columns=[*fields, "partition", "offset"], filter=ds.field("reservation_key") == key, use_threads=False,
).to_table().to_pylist()
print(json.dumps({
    "raw_version": raw.version(),
    "silver_version": silver.version(),
    "raw": archived,
    "silver": curated,
}))
"""


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class ComposeError(RuntimeError):
    pass


def compose_command(env_file, project):
    require(shutil.which("docker"), "Docker est requis.")
    command = ["docker", "compose"]
    probe = subprocess.run([*command, "version"], cwd=ROOT, capture_output=True, check=False)
    if probe.returncode:
        require(shutil.which("docker-compose"), "Docker Compose est requis.")
        command = ["docker-compose"]
    command.extend(("--env-file", str(env_file), "-p", project))
    for file in FILES:
        command.extend(("-f", file))
    return command


class Lab:
    def __init__(self, command, product, warehouse, timeout, root=ROOT):
        self.command = command
        self.product = product
        self.warehouse = warehouse
        self.timeout = timeout
        self.root = root

    def compose(self, *args, input=None):
        result = subprocess.run(
            [*self.command, *args], cwd=self.root, input=input, encoding="utf-8",
            capture_output=True, timeout=30, check=False,
        )
        if result.returncode:
            reason = result.stderr.strip().splitlines()
            detail = reason[-1] if reason else f"code {result.returncode}"
            raise ComposeError(f"Compose {args[0]} : {detail}")
        return result.stdout.strip()

    def api(self, path, body=None, expected=200):
        response = json.loads(self.compose(
            "exec", "-T", "inventory-service", "node", "-e", REQUEST, path, json.dumps(body),
        ))
        require(response["status"] == expected, f"{path} : HTTP {response['status']}, attendu {expected}.")
        return response["data"]

    def sql(self, query, **variables):
        arguments = [f"--set={name}={value}" for name, value in variables.items()]
        return self.compose(
            "exec", "-T", "postgres", "psql", "-XAt", "--set=ON_ERROR_STOP=1",
            "-U", "postgres", "-d", "market_db", *arguments, input=query,
        )

    def stock(self):
        value = self.sql(
            "SELECT quantity FROM inventory.stock WHERE product_id=:'product' AND warehouse_id=:'warehouse';",
            product=self.product, warehouse=self.warehouse,
        )
        require(value.isdecimal(), "Produit ou entrepôt de test inconnu dans le stock.")
        return int(value)

    def outbox(self, key):
        return json.loads(self.sql(
            """SELECT COALESCE(json_agg(json_build_object(
                'event_id', event_id, 'event_type', event_type,
                'remaining_quantity', (payload->>'remaining_quantity')::integer,
                'published', published_at IS NOT NULL
            ) ORDER BY id), '[]'::json)
            FROM inventory.outbox_events WHERE reservation_key=:'key';""", key=key,
        ))

    def delta(self, key):
        return json.loads(self.compose(
            "exec", "-T", "analytics-service", "python", "-", key, input=READ_DELTA,
        ))

    def wait_for(self, label, check):
        deadline = time.monotonic() + self.timeout
        detail = "données encore incomplètes"
        while time.monotonic() < deadline:
            try:
                result = check()
                if result is not None:
                    return result
            except (ComposeError, subprocess.TimeoutExpired) as error:
                detail = str(error)
            time.sleep(2)
        raise RuntimeError(f"{label} indisponible après {self.timeout}s : {detail}.")


def verify_delta(lab, key, events):
    fields = ("event_id", "event_type", "remaining_quantity")
    expected = [{field: row[field] for field in fields} for row in events]
    evidence = lab.delta(key)
    archived = sorted(evidence["raw"], key=lambda row: row["event_type"])
    curated = sorted(evidence["silver"], key=lambda row: row["event_type"])
    if len(archived) < len(expected) or len(curated) < len(expected):
        return None
    expected.sort(key=lambda row: row["event_type"])
    require(archived == expected, "Raw : événements manquants, multiples ou différents de l’Outbox.")
    require(
        [{field: row[field] for field in fields} for row in curated] == expected,
        "Silver : événements manquants, multiples ou différents de l’Outbox.",
    )
    return evidence


def stock_cycle(lab, units, before, key):
    reservation = {
        "reservation_key": key, "product_id": lab.product, "warehouse_id": lab.warehouse, "quantity": units,
    }

    rejected_key = f"{key}-insuffisant"
    lab.api("/v1/stock/reserve", dict(reservation, reservation_key=rejected_key, quantity=before + 1), expected=409)
    require(lab.stock() == before and not lab.outbox(rejected_key), "Un refus a modifié le stock ou l’Outbox.")
    release = {"reservation_key": key}
    try:
        first = lab.api("/v1/stock/reserve", reservation)["reservation"]
        replay = lab.api("/v1/stock/reserve", reservation)["reservation"]
        require(
            first["status"] == "RESERVED" and replay["id"] == first["id"]
            and replay["already_processed"] and lab.stock() == before - units,
            "Le rejeu a modifié la réservation ou le stock.",
        )
        released = lab.api("/v1/stock/release", release)["reservation"]
        replay = lab.api("/v1/stock/release", release)["reservation"]
        require(
            released["status"] == "RELEASED" and replay["already_processed"] and lab.stock() == before,
            "La restitution répétée a modifié le stock.",
        )
    except BaseException:
        try:
            lab.api("/v1/stock/release", release)
        except Exception as cleanup_error:
            print(f"Vérifier la restitution de {key} : {cleanup_error}", flush=True)
        raise

    def published():
        rows = lab.outbox(key)
        if len(rows) == 2 and all(row["published"] for row in rows):
            return rows
        return None

    events = lab.wait_for("Publication Outbox", published)
    require(
        [(row["event_type"], row["remaining_quantity"]) for row in events]
        == [("stock.reserved", before - units), ("stock.released", before)],
        "Les événements Outbox ne correspondent pas aux mouvements de stock.",
    )
    return events


def run(lab, units, pause_stream):
    lab.compose("--profile", "streaming", "config", "--quiet")
    require(lab.api("/health")["status"] == "ok", "L’API Stock n’est pas prête.")
    before = lab.stock()
    require(before >= units, "Stock de test insuffisant pour la réservation.")
    key = f"smoke-stock-{uuid4().hex[:12]}"

    during_pause = None
    if pause_stream:
        running = lab.compose("--profile", "streaming", "ps", "--status", "running", "--services").splitlines()
        require("spark-stream" in running, "Démarrer spark-stream avant l’essai d’interruption.")
        lab.compose("--profile", "streaming", "stop", "spark-stream")
    try:
        events = stock_cycle(lab, units, before, key)
        if pause_stream:
            during_pause = lab.delta(key)
            require(not during_pause["raw"] and not during_pause["silver"], "Spark a traité les données pendant l’arrêt.")
    finally:
        if pause_stream:
            lab.compose("--profile", "streaming", "start", "spark-stream")

    evidence = lab.wait_for("Lecture Delta", lambda: verify_delta(lab, key, events))
    result = {
        "reservation_key": key, "product_id": lab.product, "warehouse_id": lab.warehouse,
        "stock_initial": before, "stock_reserved": before - units, "stock_final": lab.stock(),
        "refus_http_409": True, "rejeux_idempotents": True, "delta": evidence,
    }
    if during_pause is not None:
        require(evidence["raw_version"] > during_pause["raw_version"], "La version Delta Raw n’a pas progressé.")
        result["spark_pause"] = {
            "events_published_during_pause": len(events),
            "delta_events_during_pause": len(during_pause["raw"]),
            "raw_version_during_pause": during_pause["raw_version"],
            "raw_version_after_resume": evidence["raw_version"],
        }
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    parser.add_argument("--project", default="market-p0")
    parser.add_argument("--product", type=int, default=101)
    parser.add_argument("--warehouse", type=int, default=1)
    parser.add_argument("--units", type=int, default=2)
    parser.add_argument("--timeout", type=int, default=75)
    parser.add_argument("--pause-stream", action="store_true", help="Arrêter puis relancer le flux de laboratoire.")
    args = parser.parse_args()
    if not re.fullmatch(r"market-p0|market-smoke-[a-z0-9][a-z0-9-]*", args.project):
        parser.error("Utiliser le projet de test market-p0 ou un projet market-smoke spécialisé.")
    if min(args.product, args.warehouse, args.units, args.timeout) < 1:
        parser.error("Les identifiants, les unités et le délai doivent être positifs.")
    command = compose_command(args.env_file.resolve(), args.project)
    result = run(Lab(command, args.product, args.warehouse, args.timeout), args.units, args.pause_stream)
    result["platform"] = f"{platform.system()} {platform.machine()}"
    result["project"] = args.project
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
