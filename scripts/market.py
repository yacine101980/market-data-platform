#!/usr/bin/env python3
"""Démarrer toute la plateforme Market en une commande.

    python scripts/market.py            # prépare .env si besoin, démarre tout, crée le premier administrateur
    python scripts/market.py status     # état des conteneurs
    python scripts/market.py admin      # créer un autre compte (admin, cashier, analyst...)
    python scripts/market.py down       # arrêter sans effacer les données

Les secrets du fichier .env sont générés aléatoirement et ne sont jamais affichés.
"""

import argparse
import getpass
import json
import secrets
import shutil
import string
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV = ROOT / ".env"
EXAMPLE = ROOT / ".env.example"
PROJECT = "market-checkout"
FILES = [
    "docker-compose.yml", "compose.microservices.yml", "compose.streaming.yml", "compose.outbox.yml",
    "compose.lakehouse.yml", "compose.spark.yml", "compose.analytics.yml", "compose.checkout.yml",
    "compose.observability.yml",
]
SERVICES = ["gateway", "orders-outbox-worker", "inventory-outbox-worker", "prometheus", "grafana", "otel-collector"]
# Valeurs à générer quand elles sont vides ou encore à « Remplacer… » dans .env.
SECRETS = [
    "POSTGRES_PASSWORD", "ORDERS_DB_PASSWORD", "INVENTORY_DB_PASSWORD", "PAYMENTS_DB_PASSWORD", "AUTH_DB_PASSWORD",
    "PGADMIN_PASSWORD", "MONGO_ROOT_PASSWORD", "CATALOG_DB_PASSWORD", "MONGO_UI_PASSWORD", "MINIO_ROOT_PASSWORD",
    "MARKET_INTERNAL_TOKEN", "MARKET_SESSION_SECRET", "MARKET_STOCK_SAGA_TOKEN", "MARKET_PAYMENT_TOKEN",
    "MARKET_GRAFANA_PASSWORD",
]
DEFAULTS = {"LAKEHOUSE_STREAM_PREFIX": "streams/market-demo", "SALES_EVENTS_TOPIC": "orders.paid"}


def fail(message):
    print(f"Erreur : {message}", file=sys.stderr)
    sys.exit(1)


def secret(length=40):
    # Alphanumérique : les URI MongoDB et PostgreSQL n'ont pas besoin d'encodage.
    alphabet = string.ascii_letters + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(length))


def read_env():
    values = {}
    for line in ENV.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values


def prepare_env():
    """Crée .env depuis .env.example et complète les secrets manquants, sans toucher aux valeurs déjà choisies."""
    created = not ENV.exists()
    if created:
        if not EXAMPLE.exists():
            fail(".env.example introuvable.")
        shutil.copyfile(EXAMPLE, ENV)
    lines = ENV.read_text(encoding="utf-8").splitlines()
    filled = []
    for index, line in enumerate(lines):
        if "=" not in line or line.lstrip().startswith("#"):
            continue
        key, value = (part.strip() for part in line.split("=", 1))
        if key in SECRETS and (not value or value.startswith("Remplacer")):
            lines[index] = f"{key}={secret()}"
            filled.append(key)
        elif key in DEFAULTS and not value:
            lines[index] = f"{key}={DEFAULTS[key]}"
            filled.append(key)
    if filled:
        ENV.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if created:
        print(f".env créé avec {len(filled)} valeurs générées (fichier ignoré par Git).")
    elif filled:
        print(f".env complété : {', '.join(filled)}.")
    return created


def compose(*args, capture=False, stdin=None):
    command = ["docker", "compose", "--env-file", str(ENV), "-p", PROJECT, "--profile", "streaming"]
    for name in FILES:
        command += ["-f", str(ROOT / name)]
    return subprocess.run(command + list(args), cwd=ROOT, text=True, input=stdin,
                          capture_output=capture, encoding="utf-8", errors="replace")


def gateway_url():
    return f"http://127.0.0.1:{read_env().get('MARKET_GATEWAY_PORT') or '4180'}"


def wait_for_gateway(timeout=300):
    url = gateway_url() + "/session"
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=3)
            return True
        except urllib.error.HTTPError:
            return True  # 401 sans session : la passerelle répond.
        except (urllib.error.URLError, OSError):
            time.sleep(3)
    return False


def admin_count():
    query = ("SELECT count(*) FROM auth.users u JOIN auth.user_roles ur ON ur.user_id = u.id "
             "JOIN auth.roles r ON r.id = ur.role_id WHERE r.name = 'admin'")
    result = compose("exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "market_db", "-tAc", query, capture=True)
    return int(result.stdout.strip()) if result.returncode == 0 and result.stdout.strip().isdigit() else None


def create_account(role="admin"):
    if not sys.stdin.isatty():
        print("Terminal non interactif : lancer « python scripts/market.py admin » pour créer le compte.")
        return
    email = input(f"Adresse e-mail du compte {role} : ").strip()
    while True:
        password = getpass.getpass("Mot de passe (14 caractères minimum, non affiché) : ")
        if len(password) >= 14 and getpass.getpass("Confirmer le mot de passe : ") == password:
            break
        print("Mots de passe trop courts ou différents, recommencer.")
    payload = json.dumps({"email": email, "role": role, "password": password})
    result = compose("exec", "-T", "auth-service", "node", "src/accounts.js", stdin=payload, capture=True)
    if result.returncode != 0:
        fail(f"création du compte refusée : {(result.stderr or result.stdout).strip().splitlines()[-1:]}")
    print(f"Compte {role} créé : {email}")


def up(args):
    if shutil.which("docker") is None:
        fail("Docker n'est pas installé ou pas dans le PATH.")
    if subprocess.run(["docker", "info"], capture_output=True).returncode != 0:
        fail("le moteur Docker ne répond pas : démarrer Docker Desktop puis relancer.")
    prepare_env()
    memory = subprocess.run(["docker", "info", "--format", "{{.MemTotal}}"], capture_output=True, text=True).stdout.strip()
    if memory.isdigit() and int(memory) < 6 * 1024 ** 3 and not args.without_spark:
        print(f"Attention : Docker dispose de {int(memory) / 1024 ** 3:.1f} Go. La plateforme complète en demande au moins 6 ; "
              "sinon les contrôles de santé expirent. Sur cette machine, préférer « python scripts/market.py up --without-spark ».")
    services = SERVICES + ([] if args.without_spark else ["spark-stream"])
    print("Démarrage de Market (premier lancement : téléchargement et construction des images, plusieurs minutes)…")
    if compose("up", "-d", "--build", *services).returncode != 0:
        fail("docker compose up a échoué (voir les messages ci-dessus).")
    print("Attente de la passerelle…")
    if not wait_for_gateway():
        fail("la passerelle ne répond pas. Voir « python scripts/market.py status ».")
    if admin_count() == 0:
        print("Aucun administrateur : création du premier compte.")
        create_account("admin")
    env = read_env()
    print()
    print(f"Application  {gateway_url()}")
    print(f"Grafana      http://127.0.0.1:{env.get('MARKET_GRAFANA_PORT') or '4190'}  (utilisateur admin, mot de passe MARKET_GRAFANA_PASSWORD du .env)")
    if not args.without_spark:
        print("Spark Streaming peut mettre quelques minutes à démarrer : la page Observabilité indique quand il est actif.")


def main():
    parser = argparse.ArgumentParser(description="Démarrer, arrêter ou inspecter la plateforme Market.")
    sub = parser.add_subparsers(dest="command")
    start = sub.add_parser("up", help="démarrer toute la plateforme (par défaut)")
    start.add_argument("--without-spark", action="store_true", help="ne pas lancer Spark (machine avec peu de mémoire)")
    sub.add_parser("status", help="afficher l'état des conteneurs")
    account = sub.add_parser("admin", help="créer un compte")
    account.add_argument("--role", default="admin", choices=["admin", "cashier", "analyst", "logistics", "catalog_manager"])
    sub.add_parser("down", help="arrêter sans effacer les données")
    args = parser.parse_args()

    if args.command in (None, "up"):
        if args.command is None:
            args.without_spark = False
        up(args)
    elif args.command == "status":
        if not ENV.exists():
            fail("pas de .env : lancer d'abord « python scripts/market.py ».")
        compose("ps")
    elif args.command == "admin":
        if not ENV.exists():
            fail("pas de .env : lancer d'abord « python scripts/market.py ».")
        create_account(args.role)
    elif args.command == "down":
        if not ENV.exists():
            fail("pas de .env : rien à arrêter.")
        compose("down")


if __name__ == "__main__":
    main()
