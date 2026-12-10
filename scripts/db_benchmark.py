#!/usr/bin/env python3
"""Mesurer l'effet des index et du partitionnement (volet 1).

Le script crée des bases jetables (PostgreSQL ``market_bench`` et MongoDB
``market_bench_catalog``), y génère un volume réaliste, exécute les plans
``EXPLAIN`` avant et après index puis supprime ces bases. Les bases de
l'application (``market_db`` et ``market_catalog``) ne sont jamais modifiées.

    python scripts/db_benchmark.py --env-file .env --output docs/data-model/evidence/benchmark.txt
"""

import argparse
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PG_SCRIPT = ROOT / "database" / "postgres" / "perf" / "orders_benchmark.sql"
MONGO_SCRIPT = ROOT / "database" / "mongodb" / "perf" / "catalog_benchmark.js"
PG_DB = "market_bench"
MONGO_SHELL = (
    'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" '
    '--authenticationDatabase admin --eval "$1"'
)


def compose_command(env_file, project):
    if not shutil.which("docker"):
        sys.exit("Docker est requis.")
    command = ["docker", "compose", "--env-file", str(env_file)]
    if project:
        command += ["-p", project]
    return command + ["-f", "docker-compose.yml"]


def run(command, *args, input=None, timeout=900):
    result = subprocess.run(
        [*command, *args], cwd=ROOT, input=input, encoding="utf-8",
        capture_output=True, timeout=timeout, check=False,
    )
    if result.returncode:
        sys.exit(f"Échec de {' '.join(args[:3])} :\n{result.stderr.strip()}")
    return result.stdout


def psql(command, database, *args, input=None):
    return run(command, "exec", "-T", "postgres", "psql", "-X", "-q", "-U", "postgres",
               "-d", database, "-v", "ON_ERROR_STOP=1", *args, input=input)


def mongosh(command, script):
    return run(command, "exec", "-T", "mongo", "sh", "-c", MONGO_SHELL, "mongosh", script)


def bench_postgres(command, rows, keep):
    psql(command, "postgres", "-c", f"DROP DATABASE IF EXISTS {PG_DB}", "-c", f"CREATE DATABASE {PG_DB}")
    try:
        return psql(command, PG_DB, "-v", f"rows={rows}", "-f", "-",
                    input=PG_SCRIPT.read_text(encoding="utf-8"))
    finally:
        if not keep:
            psql(command, "postgres", "-c", f"DROP DATABASE IF EXISTS {PG_DB}")


def bench_mongo(command, docs, keep):
    script = f"const DOCS = {docs};\n" + MONGO_SCRIPT.read_text(encoding="utf-8")
    if not keep:
        script += "\nbench.dropDatabase();\n"
    return mongosh(command, script)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--env-file", default=".env", type=Path)
    parser.add_argument("--project", help="Nom du projet Compose (par défaut celui de docker-compose.yml).")
    parser.add_argument("--rows", type=int, default=1_000_000, help="Commandes PostgreSQL générées.")
    parser.add_argument("--docs", type=int, default=200_000, help="Produits MongoDB générés.")
    parser.add_argument("--only", choices=("postgres", "mongo"))
    parser.add_argument("--keep", action="store_true", help="Conserver les bases de mesure.")
    parser.add_argument("--output", type=Path, help="Fichier où écrire le rapport.")
    options = parser.parse_args()

    command = compose_command(options.env_file, options.project)
    started = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    parts = [f"Mesures volet 1 · {started} · {options.rows} commandes · {options.docs} produits\n"]
    if options.only != "mongo":
        print("PostgreSQL : génération et mesures…", file=sys.stderr)
        parts.append("=" * 72 + "\nPOSTGRESQL · orders\n" + "=" * 72 + "\n")
        parts.append(bench_postgres(command, options.rows, options.keep))
    if options.only != "postgres":
        print("MongoDB : génération et mesures…", file=sys.stderr)
        parts.append("\n" + "=" * 72 + "\nMONGODB · catalog\n" + "=" * 72 + "\n")
        parts.append(bench_mongo(command, options.docs, options.keep))

    report = "".join(parts)
    if options.output:
        options.output.parent.mkdir(parents=True, exist_ok=True)
        options.output.write_text(report, encoding="utf-8")
        print(f"Rapport écrit dans {options.output}", file=sys.stderr)
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        print(report)


if __name__ == "__main__":
    main()
