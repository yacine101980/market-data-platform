#!/usr/bin/env python3
"""Sauvegarder PostgreSQL et MongoDB puis prouver que la restauration est complète.

1. ``pg_dump`` de ``market_db`` et ``mongodump`` de ``market_catalog`` dans ``backups/``.
2. Restauration dans des bases de contrôle séparées (``market_restore_check`` et
   ``market_catalog_restore_check``) : les bases de l'application ne sont pas touchées.
3. Comparaison table par table (nombre de lignes et empreinte MD5 du contenu),
   des droits SQL par service, et des documents et index MongoDB.
4. Suppression des bases de contrôle (sauf ``--keep``).

    python scripts/db_backup_restore.py --env-file .env

Pour restaurer réellement l'application après un incident, voir
``docs/data-model/SAUVEGARDE.md``. Les fichiers de ``backups/`` contiennent des
données et des empreintes de mots de passe : ils restent hors de Git.
"""

import argparse
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PG_DB, PG_CHECK = "market_db", "market_restore_check"
MONGO_DB, MONGO_CHECK = "market_catalog", "market_catalog_restore_check"
SCHEMAS = ("orders", "inventory", "payments", "auth")
MONGO_AUTH = (
    '-u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin'
)

# Nombre de lignes et empreinte du contenu trié de chaque table des services.
TABLE_FINGERPRINTS = f"""
SELECT format('%I.%I', table_schema, table_name) AS name,
       (xpath('/row/n/text()', x))[1]::text::bigint AS rows,
       (xpath('/row/h/text()', x))[1]::text AS md5
FROM information_schema.tables,
     LATERAL query_to_xml(format(
       'SELECT count(*) AS n, md5(coalesce(string_agg(t::text, %L ORDER BY t::text), %L)) AS h FROM %I.%I t',
       chr(10), '', table_schema, table_name), false, true, '') AS x
WHERE table_schema IN ({", ".join(f"'{s}'" for s in SCHEMAS)}) AND table_type = 'BASE TABLE'
ORDER BY 1
"""

# Propriétaire et droits de chaque objet : l'isolement entre services doit survivre à la restauration.
PRIVILEGES = f"""
SELECT format('%s.%s', n.nspname, c.relname) AS name, c.relkind::text AS kind,
       pg_get_userbyid(c.relowner) AS owner, coalesce(c.relacl::text, '') AS acl
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ({", ".join(f"'{s}'" for s in SCHEMAS)}) AND c.relkind IN ('r', 'p', 'v', 'S')
UNION ALL
SELECT nspname, 'schema', pg_get_userbyid(nspowner), coalesce(nspacl::text, '')
FROM pg_namespace WHERE nspname IN ({", ".join(f"'{s}'" for s in SCHEMAS)})
ORDER BY 1, 2
"""

ISOLATION = """
SELECT has_table_privilege('inventory_svc', 'orders.orders', 'SELECT') AS inventory_reads_orders,
       has_table_privilege('orders_svc', 'inventory.stock', 'SELECT') AS orders_reads_stock,
       has_table_privilege('orders_svc', 'orders.orders', 'SELECT') AS orders_reads_orders
"""

MONGO_FINGERPRINT = """
const target = db.getSiblingDB(DB_NAME);
const result = {};
for (const name of target.getCollectionNames().sort()) {
  const col = target.getCollection(name);
  const docs = col.find({}, { _id: 0 }).sort({ product_id: 1, name: 1 }).toArray();
  result[name] = {
    documents: docs.length,
    md5: require('crypto').createHash('md5').update(EJSON.stringify(docs)).digest('hex'),
    indexes: col.getIndexes().map(i => i.name).sort(),
    validator: JSON.stringify((target.getCollectionInfos({ name })[0].options || {}).validator || null),
  };
}
print(JSON.stringify(result));
"""


class Lab:
    def __init__(self, env_file, project):
        if not shutil.which("docker"):
            sys.exit("Docker est requis.")
        self.command = ["docker", "compose", "--env-file", str(env_file)]
        if project:
            self.command += ["-p", project]
        self.command += ["-f", "docker-compose.yml"]

    def run(self, *args, data=None, text=True, timeout=600):
        result = subprocess.run(
            [*self.command, *args], cwd=ROOT, input=data, capture_output=True,
            timeout=timeout, check=False, **({"encoding": "utf-8"} if text else {}),
        )
        if result.returncode:
            error = result.stderr if text else result.stderr.decode("utf-8", "replace")
            raise RuntimeError(f"Échec de « {' '.join(args[2:5])} » :\n{error.strip()}")
        return result.stdout

    def sql(self, database, query):
        out = self.run("exec", "-T", "postgres", "psql", "-X", "-q", "-At", "-F", "\t", "-U", "postgres",
                       "-d", database, "-v", "ON_ERROR_STOP=1", "-c", query)
        return [line.split("\t") for line in out.splitlines() if line]

    def mongo(self, script):
        shell = f'mongosh --quiet {MONGO_AUTH} --eval "$1"'
        return self.run("exec", "-T", "mongo", "sh", "-c", shell, "mongosh", script)


def backup_postgres(lab, folder, stamp):
    dump = lab.run("exec", "-T", "postgres", "pg_dump", "-U", "postgres", "-d", PG_DB,
                   "--format=custom", "--compress=6", text=False)
    path = folder / f"{PG_DB}-{stamp}.dump"
    path.write_bytes(dump)
    return path


def restore_postgres(lab, path):
    lab.run("exec", "-T", "postgres", "psql", "-X", "-q", "-U", "postgres", "-d", "postgres",
            "-c", f"DROP DATABASE IF EXISTS {PG_CHECK}", "-c", f"CREATE DATABASE {PG_CHECK}")
    lab.run("exec", "-T", "postgres", "pg_restore", "-U", "postgres", "-d", PG_CHECK,
            "--exit-on-error", data=path.read_bytes(), text=False)


def backup_mongo(lab, folder, stamp):
    shell = f'mongodump --quiet {MONGO_AUTH} --db {MONGO_DB} --archive --gzip'
    archive = lab.run("exec", "-T", "mongo", "sh", "-c", shell, text=False)
    path = folder / f"{MONGO_DB}-{stamp}.archive.gz"
    path.write_bytes(archive)
    return path


def restore_mongo(lab, path):
    lab.mongo(f"db.getSiblingDB('{MONGO_CHECK}').dropDatabase()")
    shell = (f"mongorestore --quiet {MONGO_AUTH} --archive --gzip "
             f"--nsFrom '{MONGO_DB}.*' --nsTo '{MONGO_CHECK}.*' --drop")
    lab.run("exec", "-T", "mongo", "sh", "-c", shell, data=path.read_bytes(), text=False)


def mongo_fingerprint(lab, database):
    return json.loads(lab.mongo(f"const DB_NAME = '{database}';\n{MONGO_FINGERPRINT}").strip().splitlines()[-1])


def compare(label, source, restored):
    missing = sorted(set(source) ^ set(restored))
    different = sorted(k for k in set(source) & set(restored) if source[k] != restored[k])
    return {"objets": len(source), "manquants": missing, "differents": different,
            "ok": not missing and not different, "label": label}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--env-file", default=".env", type=Path)
    parser.add_argument("--project", help="Nom du projet Compose (par défaut celui de docker-compose.yml).")
    parser.add_argument("--backup-dir", default=ROOT / "backups", type=Path)
    parser.add_argument("--keep", action="store_true", help="Conserver les bases de contrôle.")
    options = parser.parse_args()

    lab = Lab(options.env_file, options.project)
    options.backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    report = {"horodatage": stamp, "postgresql": {}, "mongodb": {}}

    try:
        pg_before = {r[0]: r[1:] for r in lab.sql(PG_DB, TABLE_FINGERPRINTS)}
        acl_before = {(r[0], r[1]): r[2:] for r in lab.sql(PG_DB, PRIVILEGES)}
        pg_file = backup_postgres(lab, options.backup_dir, stamp)
        restore_postgres(lab, pg_file)
        pg_after = {r[0]: r[1:] for r in lab.sql(PG_CHECK, TABLE_FINGERPRINTS)}
        acl_after = {(r[0], r[1]): r[2:] for r in lab.sql(PG_CHECK, PRIVILEGES)}
        isolation = dict(zip(("inventory_lit_orders", "orders_lit_stock", "orders_lit_orders"),
                             lab.sql(PG_CHECK, ISOLATION)[0]))
        report["postgresql"] = {
            "fichier": str(pg_file.relative_to(ROOT)) if pg_file.is_relative_to(ROOT) else str(pg_file),
            "taille_octets": pg_file.stat().st_size,
            "lignes_sauvegardees": sum(int(v[0]) for v in pg_before.values()),
            "tables": compare("tables", pg_before, pg_after),
            "droits": compare("droits", acl_before, acl_after),
            "isolement_apres_restauration": isolation,
        }
        isolation_ok = isolation == {"inventory_lit_orders": "f", "orders_lit_stock": "f", "orders_lit_orders": "t"}

        mongo_before = mongo_fingerprint(lab, MONGO_DB)
        mongo_file = backup_mongo(lab, options.backup_dir, stamp)
        restore_mongo(lab, mongo_file)
        mongo_after = mongo_fingerprint(lab, MONGO_CHECK)
        report["mongodb"] = {
            "fichier": str(mongo_file.relative_to(ROOT)) if mongo_file.is_relative_to(ROOT) else str(mongo_file),
            "taille_octets": mongo_file.stat().st_size,
            "documents_sauvegardes": sum(c["documents"] for c in mongo_before.values()),
            "collections": compare("collections", mongo_before, mongo_after),
        }
    finally:
        if not options.keep:
            lab.run("exec", "-T", "postgres", "psql", "-X", "-q", "-U", "postgres", "-d", "postgres",
                    "-c", f"DROP DATABASE IF EXISTS {PG_CHECK}")
            lab.mongo(f"db.getSiblingDB('{MONGO_CHECK}').dropDatabase()")

    report["restauration_complete"] = (
        report["postgresql"]["tables"]["ok"] and report["postgresql"]["droits"]["ok"] and isolation_ok
        and report["mongodb"]["collections"]["ok"]
    )
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(0 if report["restauration_complete"] else 1)


if __name__ == "__main__":
    main()
