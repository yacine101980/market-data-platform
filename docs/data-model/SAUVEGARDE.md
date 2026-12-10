# Volet 1 · Sauvegarde et restauration

## Stratégie

| | PostgreSQL `market_db` | MongoDB `market_catalog` |
|---|---|---|
| Outil | `pg_dump --format=custom` (logique, compressé, restauration sélective possible) | `mongodump --archive --gzip` |
| Contenu | Les 4 schémas, données, index, contraintes, propriétaires et droits par service | Collection `catalog`, validateur JSON Schema, index |
| Fréquence cible | Quotidienne, plus une sauvegarde avant chaque migration | Quotidienne, plus avant un import massif |
| Conservation cible | 7 quotidiennes, 4 hebdomadaires, 3 mensuelles | Idem |
| Perte maximale (RPO) | 24 h avec le seul dump ; quelques minutes avec l'archivage WAL (production) | 24 h ; quelques minutes avec un replica set et l'oplog (production) |
| Remise en service (RTO) | Quelques secondes sur le volume du prototype | Idem |

Règle 3-2-1 visée en production : trois copies, sur deux supports, dont une hors du poste (par exemple un bucket SILO/S3 dédié avec versionnement). Dans le prototype, les fichiers sont écrits dans `backups/`, **exclu de Git** : ils contiennent des données clients fictives et les empreintes de mots de passe de `auth.users`.

Le dump logique suffit au prototype. En production, PostgreSQL ajouterait l'archivage continu des WAL (`archive_mode`, `pgBackRest` ou `wal-g`) pour la restauration à un instant donné (PITR), et MongoDB passerait en replica set. Ces deux points sont des évolutions, pas des fonctions livrées.

## Test automatique de restauration

```powershell
python scripts/db_backup_restore.py --env-file .env
```

Le script :

1. relève l'empreinte de chaque table des schémas `orders`, `inventory`, `payments` et `auth` : nombre de lignes et MD5 du contenu trié ;
2. relève le propriétaire et les droits de chaque schéma, table, vue et séquence ;
3. sauvegarde `market_db` et `market_catalog` dans `backups/` ;
4. restaure dans des **bases de contrôle séparées** (`market_restore_check`, `market_catalog_restore_check`), sans toucher aux bases de l'application ;
5. compare les empreintes, les droits, et vérifie que l'isolement entre services survit à la restauration (`inventory_svc` ne lit pas `orders.orders`) ;
6. compare côté MongoDB le nombre de documents, l'empreinte MD5 des documents, les index et le validateur ;
7. supprime les bases de contrôle et termine avec le code 0 seulement si tout est identique.

### Résultat du 10 décembre 2026

Projet Compose isolé, base initialisée par `database/postgres/init` et `database/mongodb/init` (PostgreSQL 17.10, MongoDB 8.0) :

| | Sauvegardé | Comparé après restauration | Écarts |
|---|---|---|---:|
| PostgreSQL | 15 tables, 13 lignes, dump de 40 Ko | 15 empreintes de tables, 28 objets avec leurs droits | 0 |
| Isolement | — | `inventory_svc → orders.orders` : refusé · `orders_svc → inventory.stock` : refusé · `orders_svc → orders.orders` : autorisé | 0 |
| MongoDB | 1 collection, 3 produits, archive de 1 Ko | documents, index, validateur | 0 |

**Contre-épreuve :** après restauration, une quantité de `inventory.stock` a été modifiée de +1 dans la base de contrôle. La comparaison a signalé `inventory.stock` comme différente. Le contrôle détecte donc bien une restauration incomplète ou altérée.

## Restaurer l'application après un incident

À faire **services applicatifs arrêtés**, pour qu'aucune écriture n'arrive pendant la restauration : utiliser `docker compose stop` avec les mêmes options `-p` et `-f` qu'au démarrage, en laissant `postgres` et `mongo` actifs. Ajouter ces mêmes options `-p` aux commandes ci-dessous, et remplacer `AAAAMMJJTHHMMSSZ` par l'horodatage de la sauvegarde choisie. Les commandes fonctionnent sous PowerShell, Bash et Zsh.

PostgreSQL : copier le fichier dans le conteneur, recréer la base, puis restaurer. Les rôles `*_svc` sont globaux au serveur et existent déjà.

```powershell
docker compose --env-file .env cp backups/market_db-AAAAMMJJTHHMMSSZ.dump postgres:/tmp/restore.dump
```

```powershell
docker compose --env-file .env exec -T postgres psql -U postgres -d postgres -c "DROP DATABASE market_db WITH (FORCE)" -c "CREATE DATABASE market_db"
```

```powershell
docker compose --env-file .env exec -T postgres pg_restore -U postgres -d market_db --exit-on-error /tmp/restore.dump
```

MongoDB : `--drop` remplace la collection par celle de l'archive.

```powershell
docker compose --env-file .env cp backups/market_catalog-AAAAMMJJTHHMMSSZ.archive.gz mongo:/tmp/restore.archive.gz
```

```powershell
docker compose --env-file .env exec -T mongo sh -c 'mongorestore -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive=/tmp/restore.archive.gz --gzip --drop'
```

Relancer ensuite `python scripts/db_backup_restore.py --env-file .env` : une nouvelle sauvegarde de l'état restauré doit se relire sans écart.
