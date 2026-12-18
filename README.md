# Market Data Platform

Plateforme de données de l'entreprise fictive Market : boutique en ligne et back-office, microservices derrière une passerelle sécurisée, traitement temps réel des événements Kafka par Spark vers un Lakehouse Delta sur MinIO, et supervision Prometheus / Grafana.

> Environnement **local de développement**, non sécurisé pour une exposition à Internet. Ne jamais publier le fichier `.env`.

## Démarrer en une commande

Prérequis : Docker Desktop démarré (au moins 6 Go de mémoire pour Docker avec Spark) et Python 3.

```powershell
python scripts/market.py
```

Sous Windows, la commande `py -3 scripts/market.py` fonctionne aussi.

Le script utilise le projet Docker `market-checkout`. Les redémarrages conservent les volumes existants : produits, commandes et comptes utilisateurs.

Le script :

1. crée `.env` à partir de `.env.example` et y génère tous les mots de passe et secrets (jamais affichés, `.env` reste hors de Git) ;
2. démarre les bases, Kafka, MinIO, Spark Streaming, les microservices, la passerelle, Prometheus, Grafana et OpenTelemetry ;
3. demande l'e-mail et le mot de passe du premier administrateur ;
4. affiche les adresses : application sur http://127.0.0.1:4180, Grafana sur http://127.0.0.1:4190 (utilisateur `admin`, mot de passe `MARKET_GRAFANA_PASSWORD` du `.env`).

| Commande | Effet |
|---|---|
| `python scripts/market.py status` | État des conteneurs |
| `python scripts/market.py admin --role cashier` | Créer un autre compte (`admin`, `cashier`, `analyst`, `logistics`, `catalog_manager`) |
| `python scripts/market.py up --without-spark` | Démarrer sans Spark sur une machine avec peu de mémoire |
| `python scripts/market.py down` | Arrêter sans effacer les données |

Le premier lancement télécharge et construit les images : compter plusieurs minutes. Spark Streaming démarre en dernier ; la page Observabilité indique quand il est actif.

⚠️ `docker compose -p market-checkout down -v` **supprime les volumes et toutes les données**. Les scripts d'initialisation de `database/` ne sont joués qu'à la création des volumes.

## Architecture

Seules la passerelle (4180) et Grafana (4190) sont publiées sur la machine, et uniquement sur `127.0.0.1`. Tous les autres conteneurs communiquent sur le réseau Docker interne.

| Couche | Composants | Dossier |
|---|---|---|
| Interface | React : boutique sur `/`, back-office sur `/admin` | `ui/` |
| Passerelle | Authentification JWT, contrôle des rôles, quotas, bulkhead, `/metrics` | `services/gateway-service/` |
| Microservices | Commandes (Saga, Outbox), Stock, Paiement, Auth, Analytics | `services/` |
| Catalogue | NestJS + GraphQL sur MongoDB | `catalog-service/` |
| Stockage opérationnel | PostgreSQL 17 (un schéma et un rôle par service : `orders`, `inventory`, `payments`, `auth`), MongoDB 8 | `database/` |
| Événements | Kafka : `stock.events`, `orders.paid` ; workers Outbox | `compose.streaming.yml`, `compose.outbox.yml` |
| Temps réel | Spark Structured Streaming, micro-lots de 5 s, checkpoint | `spark/jobs/` |
| Lakehouse | Delta Lake sur MinIO : Raw, Bronze, Silver, Gold, Sales, quarantaine | `compose.lakehouse.yml` |
| Supervision | Prometheus (7 alertes), Grafana (10 panneaux), OpenTelemetry | `observability/` |

Parcours d'une commande : le client commande via la passerelle ; Commandes réserve le stock, puis un caissier règle (refus au-delà de 200 €, compensation par la Saga) ; la commande payée est publiée dans Kafka par l'Outbox ; Spark l'écrit dans le Lakehouse ; Analytics alimente la Vue d'ensemble et l'alerte de stock bas.

Le modèle de données PostgreSQL est décrit dans `docs/data-model/market-postgres.mmd` (aperçu sur https://mermaid.live) et `docs/data-model/README.md`. Les liens entre schémas de services différents sont **logiques** : il n'y a pas de clé étrangère SQL entre services.

## Vérifier les bases de données

Les bases ne sont pas exposées sur la machine. On les interroge dans leur conteneur, la plateforme étant démarrée.

**PostgreSQL** :

```powershell
docker exec -it market-checkout-postgres-1 psql -U postgres -d market_db
```

```sql
-- Schémas et tables
SELECT table_schema, table_name FROM information_schema.tables
WHERE table_schema IN ('orders', 'inventory', 'payments', 'auth')
ORDER BY table_schema, table_name;

-- Une quantité négative doit être refusée : CHECK (quantity >= 0)
INSERT INTO inventory.stock(product_id, warehouse_id, quantity) VALUES (999, 1, -5);

-- Isolation : le rôle de Commandes ne doit pas lire les paiements
SET ROLE orders_svc;
SELECT * FROM payments.payments;
RESET ROLE;
```

**MongoDB** (le mot de passe demandé est `MONGO_ROOT_PASSWORD` du `.env`) :

```powershell
docker exec -it market-checkout-mongo-1 mongosh -u marketroot -p --authenticationDatabase admin market_catalog
```

```javascript
db.catalog.find({ status: 'active' })
db.catalog.getIndexes()
```

**Interfaces graphiques (optionnel)** : pgAdmin et Mongo Express ne sont pas lancés par défaut. Pour les démarrer :

```powershell
docker compose --env-file .env -p market-checkout -f docker-compose.yml -f compose.microservices.yml -f compose.streaming.yml -f compose.outbox.yml -f compose.lakehouse.yml -f compose.spark.yml -f compose.analytics.yml -f compose.checkout.yml -f compose.observability.yml --profile streaming --profile dev-admin up -d pgadmin mongo-express
```

- pgAdmin : http://localhost:5050, identifiants `PGADMIN_EMAIL` / `PGADMIN_PASSWORD` du `.env`. Enregistrer un serveur avec l'hôte `postgres`, le port `5432`, la base `market_db` et l'utilisateur `postgres` (mot de passe `POSTGRES_PASSWORD`).
- Mongo Express : http://localhost:8081, identifiants `MONGO_UI_USER` / `MONGO_UI_PASSWORD`.

## Tests et intégration continue

| Commande | Contenu |
|---|---|
| `python scripts/test_services.py` | Tests unitaires et d'intégration de Commandes, Paiement, Saga, Auth et Gateway sur une base PostgreSQL jetable (`services/test/`) |
| `python scripts/test_services.py --unit-only` | Les mêmes tests sans Docker |
| `python scripts/smoke_auth.py --credentials <admin.json>` | Recette de l'authentification sur la plateforme démarrée |
| `python scripts/db_benchmark.py --env-file .env` | Mesures d'indexation et de partitionnement |
| `python scripts/db_backup_restore.py --env-file .env` | Sauvegarde puis restauration vérifiée |

La CI GitHub Actions (`.github/workflows/verification.yml`) compile l'interface React, teste les outils Lakehouse, les services, le Catalogue et Analytics, et valide les configurations Compose à chaque push.

## Documentation

| Sujet | Document |
|---|---|
| Recette intégrée et parcours de commande | [docs/CHECKOUT.md](docs/CHECKOUT.md) |
| Commandes de test (Windows, macOS, Linux) et résultats attendus | [docs/TESTS_MARKET.md](docs/TESTS_MARKET.md) |
| Journal de suivi et preuves de validation | [docs/SUIVI_MARKET.md](docs/SUIVI_MARKET.md) |
| Clôture de la démonstration du lot A | [docs/CLOTURE_A.md](docs/CLOTURE_A.md) |
| Sécurité : JWT, rôles, matrice des droits, journal des refus | [docs/SECURITE.md](docs/SECURITE.md) |
| Lakehouse : zones, quarantaine, dictionnaire | [docs/data-model/LAKEHOUSE.md](docs/data-model/LAKEHOUSE.md) |
| Mesures SQL : index et partitionnement | [docs/data-model/MESURES.md](docs/data-model/MESURES.md) |
| Sauvegarde et restauration | [docs/data-model/SAUVEGARDE.md](docs/data-model/SAUVEGARDE.md) |
| Contrats d'API : auth, checkout, stock (OpenAPI), événement `order.paid` (JSON Schema) | [docs/contracts/](docs/contracts/) |
| Schéma GraphQL du Catalogue | [catalog-service/src/catalog/catalog.graphql](catalog-service/src/catalog/catalog.graphql) |

Décisions d'architecture (ADR) :

| ADR | Décision |
|---|---|
| [001](docs/adr/ADR-001-postgresql.md) | PostgreSQL pour Commandes, Stock, Paiement et Auth |
| [002](docs/adr/ADR-002-mongodb.md) | MongoDB pour le Catalogue |
| [003](docs/adr/ADR-003-lakehouse-delta.md) | Delta Lake sur MinIO pour le flux Stock |
| [004](docs/adr/ADR-004-checkout-et-passerelle.md) | Commandes, Saga et passerelle |
| [005](docs/adr/ADR-005-passerelle-et-resilience.md) | Passerelle Node et résilience des appels |
| [006](docs/adr/ADR-006-traitement-temps-reel.md) | Spark Structured Streaming sur Kafka pour le temps réel |
| [007](docs/adr/ADR-007-securite-et-isolation-clients.md) | Sécurité et isolation des clients |
| [008](docs/adr/ADR-008-batch-qualite-gouvernance.md) | Batch, qualité et gouvernance des données |
| [009](docs/adr/ADR-009-optimisation-performances.md) | Optimisation et performances |
