# Market — Phase 1 : bases de donnees & Docker

## Demarrage de la plateforme Market

Prerequis : Docker Desktop et Python 3.

```powershell
py -3 scripts/market.py
```

Projet Docker : `market-checkout`.

Application : http://127.0.0.1:4180

Grafana : http://127.0.0.1:4190

Les redemarrages conservent les volumes existants.


## Démarrer en une commande

Prérequis : Docker Desktop démarré (au moins 6 Go de mémoire pour Docker avec Spark) et Python 3.

```powershell
python scripts/market.py

Sous Windows, le démarrage peut également être effectué avec la commande `py -3 scripts/market.py`.

Le script utilise le projet Docker `market-checkout`. Les redémarrages conservent les volumes existants, les produits, les commandes et les comptes utilisateurs.
```

Le script :

1. crée `.env` à partir de `.env.example` et y génère tous les mots de passe et secrets (jamais affichés, `.env` reste hors de Git) ;
2. démarre les bases, Kafka, MinIO, Spark Streaming, les microservices, la passerelle, Prometheus, Grafana et OpenTelemetry ;
3. demande l'e-mail et le mot de passe du premier administrateur ;
4. affiche les adresses : application sur http://127.0.0.1:4180, Grafana sur http://127.0.0.1:4190.

| Commande | Effet |
|---|---|
| `python scripts/market.py status` | État des conteneurs |
| `python scripts/market.py admin --role cashier` | Créer un autre compte (`admin`, `cashier`, `analyst`, `logistics`, `catalog_manager`) |
| `python scripts/market.py up --without-spark` | Démarrer sans Spark sur une machine avec peu de mémoire |
| `python scripts/market.py down` | Arrêter sans effacer les données |

Le premier lancement télécharge et construit les images : compter plusieurs minutes. Spark Streaming démarre en dernier ; la page Observabilité indique quand il est actif.

Le [guide de recette intégrée](docs/CHECKOUT.md) démarre les cinq écrans derrière la passerelle et décrit le parcours de commande, du règlement à la Vue d’ensemble.

Le [guide de test Market](docs/TESTS_MARKET.md) contient les commandes de démarrage pour Windows, macOS et Linux et les résultats attendus. Le [journal de suivi](docs/SUIVI_MARKET.md) conserve les preuves de validation.

Starter pack d'etude conforme au sujet « Projet final Market » : trois schemas SQL independants par service (`orders`, `inventory`, `payments`), schema `auth` bonus, collection catalogue MongoDB. Le service Commandes orchestre par API les autres domaines, sans jointures SQL entre services.

> Environnement **local de developpement**, non securise pour une exposition a Internet. Ne jamais publier les mots de passe du fichier `.env`.

## Etape 1 — Prerequis (Windows)

Installer Docker Desktop et demarrer le moteur (WSL2 sous Windows). Installer VS Code. Dans PowerShell :

```powershell
docker --version
docker compose version
```

Node.js sera utile a la phase 2 (NestJS), **mais n'est pas necessaire** pour demarrer les bases Docker de la phase 1.

## Etape 2 — Dossiers / mot de passe

1. Dezipper l'archive afin d'obtenir le dossier `market-phase1`.
2. Ouvrir ce dossier dans VS Code (`File > Open Folder`).
3. Dans le terminal PowerShell a la racine du dossier :

```powershell
Copy-Item .env.example .env
```

4. Ouvrir `.env`, **remplacer tous les mots de passe** (garder des caracteres alphanumeriques pour le premier test : les URL MongoDB ne gerent pas directement certains caracteres sans encodage). Ne pas ajouter `.env` dans Git. Ne pas changer les noms de variables.

## Etape 3 — Comprendre le diagramme

- Diagramme PNG : `docs/data-model/market-diagram.png`.
- Diagramme editable Mermaid : `docs/data-model/market-postgres.mmd` (utiliser https://mermaid.live, ou l'apercu Mermaid dans VS Code).
- Exemple de document Mongo : `docs/data-model/mongo-product-example.json`.
- Explications des liens : `docs/data-model/README.md`.

Les liens pointilles entre schemas/services sont des **liens logiques**, pas des cles etrangeres SQL.

## Etape 4 — Verifier puis demarrer

A la racine de `market-phase1` :

```powershell
docker compose config --quiet
docker compose up -d
docker compose ps
```

Le premier lancement telecharge les images. Les conteneurs doivent devenir `running` / `healthy` : `postgres`, `mongo`, `pgadmin`, `mongo-express`.

Les fichiers d'initialisation sont joues automatiquement **une seule fois**, lors de la creation des volumes Docker :

- `database/postgres/init/01-init-roles.sh` -> appels psql pour roles et schemas (`01-init-roles.psql` non execute automatiquement)
- `database/postgres/init/02-tables.sql` -> tables, contraintes, index
- `database/postgres/init/03-seed.sql` -> clients, entrepots, stocks et roles de demonstration
- `database/mongodb/init/01-catalog.js` -> utilisateur `catalog_svc`, collection `catalog`, indexes, produits fictifs

## Etape 5 — Ouvrir pgAdmin

1. Navigateur : `http://localhost:5050`.
2. Connexion avec **PGADMIN_EMAIL** et **PGADMIN_PASSWORD** du fichier `.env`.
3. `Servers` > clic droit > `Register` > `Server...`.
4. Onglet `General` : `Market-PostgreSQL`.
5. Onglet `Connection` :

| Champ | Valeur |
|---|---|
| Host name / address | `postgres` |
| Port | `5432` |
| Maintenance database | `market_db` |
| Username | `postgres` |
| Password | valeur `POSTGRES_PASSWORD` dans `.env` |

6. Arborescence : Servers > Market-PostgreSQL > Databases > market_db > Schemas.
7. Verifier `orders`, `inventory`, `payments` et `auth`.

**Important :** depuis pgAdmin *conteneurise*, le hostname est `postgres` et le port `5432`. Depuis pgAdmin installe sur votre Windows, utiliser `localhost` et `5433`.

## Etape 6 — Verifier les tables, contraintes et index SQL

Dans `pgAdmin > Query Tool`, executer :

```sql
SELECT schema_name FROM information_schema.schemata
WHERE schema_name IN ('orders', 'inventory', 'payments', 'auth')
ORDER BY schema_name;

SELECT table_schema, table_name FROM information_schema.tables
WHERE table_schema IN ('orders','inventory','payments','auth')
ORDER BY table_schema, table_name;

SELECT * FROM orders.customers;
SELECT * FROM inventory.warehouses;
SELECT * FROM inventory.stock;
SELECT * FROM auth.roles;
```

**Verification d'une contrainte** : dans une nouvelle requete, tenter :

```sql
INSERT INTO inventory.stock(product_id, warehouse_id, quantity)
VALUES (999, 1, -5);
```

La requete doit echouer : `CHECK (quantity >= 0)`. Ce refus est normal.

**Verification de l'isolation SQL** :

```sql
SET ROLE orders_svc;
SELECT * FROM payments.payments;
```

La lecture doit etre REFUSEE. Lancer `RESET ROLE;` dans le Query Tool apres le test (ou ouvrir un nouvel onglet de requete). Dans un microservice Node.js, chaque service se connectera directement avec son propre utilisateur, jamais avec `postgres`.

## Etape 7 — Ouvrir MongoDB

Option A — interface Web : `http://localhost:8081`, se connecter avec `MONGO_UI_USER` / `MONGO_UI_PASSWORD`, ouvrir `market_catalog` > `catalog`.

Option B — MongoDB Compass sur Windows : chaine (en remplacant les identifiants par ceux de `.env`) :

```text
mongodb://marketroot:VOTRE_MOT_DE_PASSE@localhost:27017/?authSource=admin
```

Pour votre futur service Node.js, utiliser l'utilisateur applicatif `catalog_svc` et l'URI interne `mongodb://catalog_svc:<mot-de-passe>@mongo:27017/market_catalog?authSource=market_catalog` (encodage URL si caracteres speciaux).

Verifier 3 produits : `101` casque, `102` chaussures, `103` sac en perles.

Dans `mongosh` / Compass, tester :

```javascript
use market_catalog
db.catalog.find({ status: 'active' })
db.catalog.getIndexes()
db.catalog.find({ $text: { $search: 'casque' } })
```

## Etape 8 — Test de bout en bout de cette phase

- [ ] PostgreSQL demarre et schemas visibles.
- [ ] Chaque schema a un proprietaire/role SQL distinct.
- [ ] Une quantite negative est refusee par PostgreSQL.
- [ ] `orders_svc` ne lit pas `payments.payments`.
- [ ] MongoDB contient la collection, 3 produits et les index.
- [ ] pgAdmin et Mongo Express sont accessibles en local.
- [ ] Les scripts, diagrammes et ADR sont dans Git ; `.env` ne l'est pas.

## Etape 9 — Commandes pratiques

```powershell
# Voir l'etat
docker compose ps
# Logs d'un service
docker compose logs postgres --tail=100
docker compose logs mongo --tail=100
# Arreter sans effacer les bases
docker compose down
# Redemarrer
docker compose up -d
```

⚠️ **`docker compose down -v` SUPPRIME les volumes et les donnees.** Ne l'utiliser que si vous voulez intentionnellement reinitialiser les bases et rejouer tous les scripts.

Les scripts dans `/docker-entrypoint-initdb.d/` ne se rejouent pas sur des volumes deja initialises. Pour des changements futurs, utiliser des migrations de base de donnees (ex. Prisma pour Node.js) ou des scripts SQL executes explicitement.

## Pour preparer le 18/20

Volet SQL/NoSQL : les mesures d'indexation et de partitionnement sont dans [docs/data-model/MESURES.md](docs/data-model/MESURES.md) (`python scripts/db_benchmark.py --env-file .env`), la sauvegarde et sa restauration testee dans [docs/data-model/SAUVEGARDE.md](docs/data-model/SAUVEGARDE.md) (`python scripts/db_backup_restore.py --env-file .env`), et les choix dans les ADR [001](docs/adr/ADR-001-postgresql.md) et [002](docs/adr/ADR-002-mongodb.md).

Authentification et roles : JWT 15 min, renouvellement, matrice des droits et journal des refus dans [docs/SECURITE.md](docs/SECURITE.md), contrat [auth-v1](docs/contracts/auth-v1.openapi.yml). Recette : `python scripts/smoke_auth.py --credentials <admin.json>`.

Tests des services Commandes, Paiement, Saga, Auth et Gateway (lances aussi par la CI) : `python scripts/test_services.py`. Le script demarre une base PostgreSQL jetable avec les scripts d'initialisation, execute les tests unitaires et d'integration (`services/test/`), puis la supprime. Sans Docker : `python scripts/test_services.py --unit-only`.

Documents fournis : `Projet_final_Market (2).docx`, `Market.pptx`, `Market_decoupage_microservices.pptx`.
