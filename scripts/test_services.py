#!/usr/bin/env python3
"""Lance les tests des services Node (Commandes, Paiement, Auth, Gateway).

Démarre une base PostgreSQL 17 jetable avec les scripts d'initialisation du dépôt
(schémas, rôles SQL par service, migrations), exécute `node --test` contre elle, puis la supprime.
Les mots de passe de test sont générés à chaque exécution et ne sont écrits nulle part.

Utilisé tel quel par la CI. En local : python scripts/test_services.py
"""

import argparse
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVICES = ROOT / "services"


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def run(command, **kwargs):
    return subprocess.run(command, check=True, **kwargs)


def wait_ready(container, timeout=120):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        logs = subprocess.run(["docker", "logs", container], capture_output=True, text=True, encoding="utf-8", errors="replace")
        output = logs.stdout + logs.stderr
        if "ERROR" in output and "init process complete" not in output:
            raise RuntimeError("Échec des scripts d'initialisation PostgreSQL :\n" + output[-3000:])
        if "PostgreSQL init process complete" in output:
            ready = subprocess.run(["docker", "exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "market_db"],
                                   capture_output=True)
            if ready.returncode == 0:
                return
        time.sleep(1)
    raise TimeoutError("PostgreSQL de test non prêt à temps.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--unit-only", action="store_true", help="Sans base : tests unitaires seulement")
    parser.add_argument("--keep", action="store_true", help="Garder la base après les tests")
    args = parser.parse_args()

    node = shutil.which("node")
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not node or not npm:
        sys.exit("node et npm sont requis.")
    if not (SERVICES / "node_modules" / "pg").exists():
        run([npm, "ci", "--no-audit", "--no-fund"], cwd=SERVICES)

    env = dict(os.environ)
    container = None
    if not args.unit_only:
        if not shutil.which("docker"):
            sys.exit("Docker est requis pour les tests d'intégration (ou --unit-only).")
        passwords = {role: "t" + secrets.token_hex(16) for role in ("POSTGRES", "ORDERS", "INVENTORY", "PAYMENTS", "AUTH")}
        port = free_port()
        container = f"market-tests-{secrets.token_hex(4)}"
        docker_env = {"POSTGRES_USER": "postgres", "POSTGRES_DB": "market_db", "POSTGRES_PASSWORD": passwords["POSTGRES"],
                      **{f"{role}_DB_PASSWORD": passwords[role] for role in ("ORDERS", "INVENTORY", "PAYMENTS", "AUTH")}}
        command = ["docker", "run", "-d", "--name", container, "-p", f"127.0.0.1:{port}:5432",
                   "-v", f"{ROOT / 'database' / 'postgres' / 'init'}:/docker-entrypoint-initdb.d:ro"]
        for name in docker_env:
            command += ["-e", name]
        run(command + ["postgres:17"], env={**os.environ, **docker_env}, stdout=subprocess.DEVNULL)
        env.update({"MARKET_TEST_PG_PORT": str(port), "MARKET_TEST_ORDERS_PASSWORD": passwords["ORDERS"],
                    "MARKET_TEST_PAYMENTS_PASSWORD": passwords["PAYMENTS"], "MARKET_TEST_AUTH_PASSWORD": passwords["AUTH"]})
    try:
        if container:
            wait_ready(container)
            print(f"Base de test prête ({container}, port {port}).", flush=True)
        test_files = [str(p) for p in sorted((SERVICES / "test").glob("*.test.js"))]
        result = subprocess.run([node, "--test", "--test-concurrency=1", *test_files], cwd=SERVICES, env=env)
        return result.returncode
    finally:
        if container and not args.keep:
            subprocess.run(["docker", "rm", "-f", "-v", container], capture_output=True)


if __name__ == "__main__":
    sys.exit(main())
