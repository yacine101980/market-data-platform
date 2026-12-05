#!/usr/bin/env python3
"""Vérifier les corrections Stock et leur passage dans Kafka et Delta."""

import argparse
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from smoke_stock_lakehouse import Lab, ROOT, compose_command, require


READ_ADJUSTMENTS = """import json
import sys
from deltalake import DeltaTable
import pyarrow.dataset as ds
from server import StockSummary

product = int(sys.argv[1])
summary = StockSummary()
raw = DeltaTable(f'{summary.root}/raw/stock_events', storage_options=summary.options)
silver = DeltaTable(summary.path, storage_options=summary.options)

source = []
columns = ['topic', 'partition', 'offset', 'raw_json']
for batch in raw.to_pyarrow_dataset().scanner(columns=columns, use_threads=False).to_batches():
    for row in batch.to_pylist():
        try:
            event = json.loads(row.pop('raw_json'))
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(event, dict) and event.get('event_type') == 'stock.adjusted' and event.get('product_id') == product:
            source.append({**row, **event})

predicate = (ds.field('product_id') == product) & (ds.field('event_type') == 'stock.adjusted')
curated = silver.to_pyarrow_dataset().scanner(filter=predicate, use_threads=False).to_table().to_pylist()
print(json.dumps({'raw_version': raw.version(), 'silver_version': silver.version(), 'raw': source, 'silver': curated}, default=str))
"""


def post_adjustment(lab, key, delta, expected=200):
    return lab.api("/v1/stock/adjust", {
        "adjustment_key": key, "product_id": lab.product,
        "warehouse_id": lab.warehouse, "quantity_delta": delta,
    }, expected=expected)


def verify_delta(lab, expected):
    data = json.loads(lab.compose(
        "exec", "-T", "analytics-service", "python", "-", str(lab.product), input=READ_ADJUSTMENTS,
    ))
    if len(data["raw"]) < len(expected) or len(data["silver"]) < len(expected):
        return None

    expected_ids = {row["event_id"] for row in expected}
    for zone in ("raw", "silver"):
        found = [row["event_id"] for row in data[zone]]
        require(len(found) == len(expected_ids) and set(found) == expected_ids, f"{zone} contient des événements absents ou répétés.")
    raw = {row["event_id"]: row for row in data["raw"]}
    silver = {row["event_id"]: row for row in data["silver"]}
    for row in expected:
        source, curated = raw[row["event_id"]], silver[row["event_id"]]
        require(source["adjustment_key"] == curated["reservation_key"] == row["adjustment_key"], "Clé de correction perdue.")
        require(source["quantity_delta"] == curated["quantity"] == row["quantity_delta"], "Signe de correction perdu.")
        require(source["remaining_quantity"] == curated["remaining_quantity"] == row["remaining_quantity"], "Stock projeté incorrect.")
        require(all(source[key] == curated[key] for key in ("topic", "partition", "offset")), "Coordonnées Kafka perdues.")
    return data


def published(lab, expected):
    for adjustment in expected:
        rows = lab.outbox(adjustment["adjustment_key"])
        require(len(rows) == 1 and rows[0]["event_id"] == adjustment["event_id"], "La correction doit produire une seule ligne Outbox.")
        if not rows[0]["published"]:
            return None
    return True


def cleanup(lab, key):
    remaining = lab.sql(
        "SELECT quantity FROM inventory.stock WHERE product_id=:'product' AND warehouse_id=:'warehouse';",
        product=lab.product, warehouse=lab.warehouse,
    )
    if remaining and int(remaining) > 0:
        return post_adjustment(lab, key, -int(remaining))["adjustment"]
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Projet de recette market-smoke-* dédié.")
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    parser.add_argument("--compose-directory", type=Path, default=ROOT)
    parser.add_argument("--compose-override", type=Path)
    parser.add_argument("--warehouse", type=int, default=1)
    parser.add_argument("--timeout", type=int, default=90)
    args = parser.parse_args()
    if not re.fullmatch(r"market-smoke-[a-z0-9][a-z0-9-]*", args.project):
        parser.error("Utiliser un projet dédié market-smoke-*.")
    if min(args.warehouse, args.timeout) < 1:
        parser.error("L’entrepôt et le délai doivent être positifs.")

    token = uuid4()
    key = f"smoke-adjust-{token.hex[:12]}"
    product = 1_800_000_000 + token.int % 100_000_000
    command = compose_command(args.env_file.resolve(), args.project)
    if args.compose_override:
        command.extend(("-f", str(args.compose_override.resolve())))
    lab = Lab(command, product, args.warehouse, args.timeout, args.compose_directory.resolve())
    require(not any(row["product_id"] == product for row in lab.api("/v1/stock/availability")["data"]), "Le produit de test existe déjà.")

    def adjust(suffix, delta, expected=200):
        return post_adjustment(lab, f"{key}-{suffix}", delta, expected)

    try:
        adjust("absent", -1, 409)
        adjust("nul", 0, 400)
        provisioned = adjust("creation", 25)["adjustment"]
        require(lab.stock() == provisioned["remaining_quantity"] == 25, "Le provisionnement ne donne pas 25 unités.")

        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = [pool.submit(adjust, "ajout", 3) for _ in range(2)]
            copies = [future.result()["adjustment"] for future in pending]
        require(sorted(row["already_processed"] for row in copies) == [False, True], "Le rejeu concurrent n’a pas traité exactement une correction.")
        require(copies[0]["event_id"] == copies[1]["event_id"], "Le rejeu concurrent a changé l’événement.")
        require(all(row["remaining_quantity"] == 28 for row in copies) and lab.stock() == 28, "Le rejeu concurrent a modifié le stock.")
        adjust("ajout", 4, 409)

        withdrawn = adjust("retrait", -3)["adjustment"]
        adjust("insuffisant", -26, 409)
        require(lab.stock() == withdrawn["remaining_quantity"] == 25, "Le retrait excessif ou le refus a modifié le stock.")
        replay_after_withdrawal = adjust("ajout", 3)["adjustment"]
        require(replay_after_withdrawal["already_processed"] and replay_after_withdrawal["remaining_quantity"] == 28 and lab.stock() == 25, "Le rejeu tardif doit restituer la réponse initiale et conserver le stock courant.")
        for suffix in ("absent", "nul", "insuffisant"):
            require(not lab.outbox(f"{key}-{suffix}"), "Une correction refusée a produit un événement.")
    finally:
        cleared = cleanup(lab, f"{key}-nettoyage")

    expected = [provisioned, copies[0], withdrawn, cleared]
    require(cleared and lab.stock() == 0, "Le stock du produit fictif n’est pas revenu à zéro.")
    lab.wait_for("Publication Outbox", lambda: published(lab, expected))
    delta = lab.wait_for("Lecture Delta", lambda: verify_delta(lab, expected))
    print(json.dumps({
        "project": args.project, "product_id": product, "warehouse_id": args.warehouse,
        "stock_after_provisioning": 25, "stock_after_concurrent_replay": 28,
        "stock_after_withdrawal": 25, "stock_after_cleanup": 0,
        "insufficient_stock_http_409": True, "corrections": expected, "delta": delta,
    }, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
