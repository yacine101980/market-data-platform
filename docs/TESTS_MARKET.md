# Tester Market Data Platform

Utiliser l’environnement de démonstration `market-p0` avec des volumes dédiés. Docker doit exécuter des conteneurs Linux. Depuis Windows, démarrer Docker Desktop. Depuis macOS, démarrer Docker Desktop ou Colima. Sur Linux, démarrer Docker Engine. Les tests utilisent Docker Compose et Python 3.9 ou supérieur. La Vue d’ensemble utilise une version de Node compatible avec le verrouillage de l’interface, par exemple Node 24.

Les preuves détaillées de la démo proviennent du laboratoire Mac ARM64 avec Colima. L’utilisatrice a confirmé le bon fonctionnement sur Windows du merge `4fafa1d` de `main`. Les tests 1 à 8 s’appuient sur cette version. Les tests 9 et 10 demandent le candidat `work/market-stock-quarantine`.

## Préparer la branche et le projet

```text
git clone --branch main --single-branch https://github.com/yacine101980/market-data-platform.git market-data-platform
cd market-data-platform
git switch --detach 4fafa1d
git log -1 --oneline
docker context show
docker version
```

Créer le fichier d’environnement uniquement s’il est absent.

**Windows PowerShell**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

**macOS et Linux**

```sh
test -e .env || cp .env.example .env
```

Dans `.env`, remplacer les mots de passe d’exemple, notamment `MINIO_ROOT_PASSWORD`. Garder les mots de passe dans le fichier local.

```dotenv
LAKEHOUSE_STREAM_PREFIX=streams/market-demo
STOCK_STREAM_STARTING_OFFSETS=earliest
STOCK_ALERT_THRESHOLD=24
SALES_EVENTS_TOPIC=
```

Le seuil de 24 sert au scénario de démonstration sur le stock initial de 25 unités. Pour rejouer avec les mêmes données et offsets, conserver le préfixe lors des redémarrages.

## Démarrer les services

```text
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml up -d --wait minio
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml run --rm lakehouse-init
docker compose --env-file .env -p market-p0 --profile streaming -f docker-compose.yml -f compose.microservices.yml -f compose.streaming.yml -f compose.outbox.yml -f compose.lakehouse.yml -f compose.spark.yml -f compose.analytics.yml up -d postgres mongo catalog-service orders-service inventory-service inventory-outbox-worker kafka minio spark-stream analytics-service
```

Avec une installation autonome de Compose, utiliser `docker-compose` à la place de `docker compose`. Sur le Mac déjà préparé, sélectionner le contexte `colima-market-p0` et utiliser `.env.p0`. Sur un poste avec des données Market historiques, vérifier le contexte et les ports utilisés avant de lancer ce projet de test.

## Test 1 · Réserver, restituer et reprendre après l’arrêt de Spark

Attendre que Stock et Spark soient démarrés, puis lancer depuis la racine.

```text
python scripts/smoke_stock_lakehouse.py --env-file .env --project market-p0
python scripts/smoke_stock_lakehouse.py --env-file .env --project market-p0 --pause-stream
```

Sur macOS ou Linux, utiliser `python3` si la commande `python` est absente.

Résultat attendu sur les données initiales

- Produit `101`, entrepôt `1`. Le stock fait **25 → 23 → 25**.
- Une demande supérieure au stock retourne HTTP 409. Les rejeux de la réservation et de la restitution gardent les quantités attendues.
- Les deux identifiants de l’Outbox sont retrouvés une fois chacun dans Raw et Silver. Le rapport JSON contient les offsets Kafka.
- Avec `--pause-stream`, deux événements sont publiés pendant l’arrêt, leur nombre dans Delta est alors zéro et ils apparaissent après la relance de Spark.

## Test 2 · Afficher et lever l’alerte dans React

Dans un second terminal ouvert à la racine.

```text
cd ui
npm ci
npm run dev -- --host 127.0.0.1 --port 4177 --strictPort
```

Ouvrir `http://127.0.0.1:4177`, cliquer sur **Vue d’ensemble** et garder la page ouverte. Réserver deux unités via l’API Stock dans un autre terminal. Attendre l’alerte avant de libérer la réservation.

**Windows PowerShell**

```powershell
$cle = "vue-stock-" + [guid]::NewGuid().ToString("N")
$reservation = @{reservation_key=$cle; product_id=101; warehouse_id=1; quantity=2} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3102/v1/stock/reserve -ContentType application/json -Body $reservation
# Après avoir observé l’alerte
$restitution = @{reservation_key=$cle} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3102/v1/stock/release -ContentType application/json -Body $restitution
```

**macOS et Linux**

```sh
market_key="vue-stock-$(date +%s)-$$"
curl -fsS -H 'Content-Type: application/json' --data "{\"reservation_key\":\"$market_key\",\"product_id\":101,\"warehouse_id\":1,\"quantity\":2}" http://127.0.0.1:3102/v1/stock/reserve
# Après avoir observé l’alerte
curl -fsS -H 'Content-Type: application/json' --data "{\"reservation_key\":\"$market_key\"}" http://127.0.0.1:3102/v1/stock/release
```

Résultat attendu — l’écran affiche une alerte pour le produit 101 à **23 unités restantes**. Elle se lève après restitution. Le panneau Ventes affiche **En attente du flux Commandes** tant que le producteur de paiement réel reste à intégrer.

## Test 3 · UI et ventes

Dans `ui/`, `npm run build` puis `npm run lint` vérifient l’interface. Le contrat proposé au producteur est dans [order-paid-v1.schema.json](contracts/order-paid-v1.schema.json). Le parcours de vente a été vérifié séparément sur dix messages de test. L’API et React ont donné **2 commandes payées, 30 € de chiffre d’affaires et 15 € de panier moyen**. L’intégration réelle sera validée dès que le membre B fournira le producteur et le scénario de paiement refusé avec restitution.

## Test 4 · Vérifier le Catalogue de la branche candidate

Depuis une copie locale du candidat Catalogue, utiliser le projet Docker de test. L’essai crée un article fictif et l’archive en fin de parcours. Il vérifie la recherche indexée sur le nom et la description, l’absence de résultat, les attributs après modification et la disparition de l’article des résultats après archivage.

```text
docker compose --env-file .env -p market-p0 up -d --wait --build mongo catalog-service
docker compose --env-file .env -p market-p0 exec -T catalog-service npm test
docker compose --env-file .env -p market-p0 exec -T catalog-service npm run test:e2e
```

## Test 5 · Raccorder le producteur Commandes et Paiement

Relever le commit du producteur, le topic de paiement, le format de la clé Kafka, les routes et les comptes de test pour créer une commande et simuler chaque résultat de paiement. Le [contrat v1 proposé](contracts/order-paid-v1.schema.json) attend `order.paid` après confirmation, un `event_id` stable au rejeu, la clé Kafka `order_id` et un montant en centimes d’euro. Si le producteur fournit un contrat différent, comparer les champs et convenir du raccordement avant l’essai.

Dans un projet de test avec un préfixe Delta dédié, renseigner `SALES_EVENTS_TOPIC` avec le topic convenu. Garder `LAKEHOUSE_STREAM_PREFIX` commun à Spark et à l’API, et stable lors de la reprise. Démarrer les services du guide et ceux requis par la branche Commandes/Paiement. Sur un préfixe neuf, attendre `status=ready` sur `GET /v1/dashboard/sales` avant la première commande et relever les valeurs initiales. Exécuter les scénarios le même jour métier, déterminé par `SALES_BUSINESS_TIMEZONE`.

| Essai | Preuve attendue |
|---|---|
| **Paiement accepté** | Créer et régler une commande via l’API du producteur. Relever son `order_id`, la clé Kafka, la partition, l’offset et l’`event_id`. Retrouver la commande dans `sales/paid_orders`. L’API et la Vue d’ensemble affichent une commande payée de plus et un chiffre d’affaires augmenté du montant convenu. |
| **Rejeu** | Utiliser le rejeu prévu par le producteur, puis contrôler le même identifiant et le même montant. Les KPI restent à la valeur de l’essai accepté. |
| **Paiement refusé** | Relever la quantité initiale et la clé de réservation. Vérifier la réservation et sa restitution dans l’Outbox Stock, Kafka et Silver. La quantité finale est identique à la quantité initiale et les KPI Ventes restent à la valeur précédente. |

Joindre les réponses expurgées et les coordonnées Kafka au rapport. Utiliser uniquement des commandes fictives dans le laboratoire. Le scénario de messages synthétiques du test 3 couvre le calcul Ventes. Le scénario de refus ci-dessus nécessite la Saga réelle pour prouver la restitution automatique.

## Test 6 · Démontrer le lot A avec Commandes et Paiement simulés

Démarrer le laboratoire Stock, Kafka, SILO et Catalogue. Depuis la racine du candidat, lancer le scénario avec son fichier d’environnement de test.

```text
python3 scripts/demo_purchase.py --env-file .env --project market-p0
```

Le scénario prend le prix dans GraphQL, effectue les réservations sur l’API Stock et publie le paiement accepté sur un topic Kafka de test. Il vérifie le chiffre d’affaires, le rejeu dans un lot Spark distinct, le refus avec restitution, l’alerte et sa levée. Une dernière restitution rend les unités de la commande payée au laboratoire. Le script rend les preuves en JSON. Le préfixe et le topic sont neufs à chaque exécution. Le scénario s’appuie sur Raw et Silver Stock et la table Ventes. Le test Stock de base et l’historique Gold sont démontrés séparément.

Sur un Mac disposant de peu de mémoire, ajouter `--pause-stock-stream` pour suspendre puis reprendre avec son checkpoint le processus Spark habituel. Dans un profil Colima dont les montages sont limités, utiliser `--compose-directory` et `--compose-override` pour faire pointer le service Spark de démo sur les sources candidates accessibles à la VM.

Pour l’archivage, démarrer un projet Catalogue dédié avec ses données de démonstration. La base conserve la trace de l’archivage. Pour rejouer cette preuve, utiliser un nouveau nom de projet de test et un port local disponible.

```text
docker compose --env-file .env -p market-smoke-catalogue-a -f docker-compose.yml -f compose.catalog-demo.yml up -d --wait --build mongo catalog-service
python3 scripts/demo_purchase.py --env-file .env --catalog-port 3003 --archive-fixture --pause-stock-stream --preview-port 13106
```

Le scénario vérifie après la commande simulée que le produit est `inactive`, reste accessible par identifiant et quitte la liste active. Pour une répétition navigateur, `--preview-port <port>` conserve l’API de synthèse en lecture seule sur le port local choisi. Lancer React avec `ANALYTICS_HOST_PORT` réglé sur ce port, `CATALOG_HOST_PORT` pour le Catalogue dédié et `INVENTORY_HOST_PORT` si le Stock utilise un port personnalisé. Le rapport indique le nom du conteneur de lecture à arrêter après la revue.

## Test 7 · Contrôler les événements de clic et de réception

Renseigner `activity_topic` et `activity_prefix` avec un topic et un préfixe de démonstration dédiés. `market_activity.py` effectue une ingestion bornée avec Spark Structured Streaming et garde ses checkpoints dans le même préfixe. Le scénario émet un clic, son doublon, une réception valide et une réception invalide. Les fichiers proviennent de Kafka. Exécuter depuis la racine du dépôt avec Compose et le bucket de test démarrés.

```sh
activity_topic="market-test.activity.$(date +%s)"
activity_prefix="streams/market-activity-$(date +%s)"
docker compose --env-file .env -p market-p0 -f compose.streaming.yml exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:19092 --create \
  --topic "$activity_topic" --partitions 1 --replication-factor 1
python3 scripts/demo_activity_events.py | docker compose --env-file .env -p market-p0 -f compose.streaming.yml exec -T kafka \
  /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server kafka:19092 --topic "$activity_topic"
docker compose --env-file .env -p market-p0 --profile streaming \
  -f compose.streaming.yml -f compose.lakehouse.yml -f compose.spark.yml run --rm --no-deps \
  -e "MARKET_ACTIVITY_TOPIC=$activity_topic" -e "LAKEHOUSE_STREAM_PREFIX=$activity_prefix" spark-stream \
  --master 'local[2]' --packages 'org.apache.spark:spark-sql-kafka-0-10_2.13:4.1.3,org.apache.hadoop:hadoop-aws:3.4.2,io.delta:delta-spark_4.1_2.13:4.4.0' \
  --conf spark.jars.ivy=/tmp/ivy /opt/spark/jobs/market_activity.py
```

Résultat attendu dans SILO sous le préfixe indiqué. Raw contient **4 messages**. Silver contient **1 clic et 1 réception valide**, avec les identifiants d’événement et les coordonnées Kafka pour les retrouver. `quarantine/activity_events` référence la réception à quantité nulle avec le motif `invalid_delivery`. Le doublon du clic reste visible en Raw et Silver le compte une seule fois. Relancer le traitement avec le même préfixe et le même topic pour vérifier qu’il reste une seule ligne en quarantaine.

### Variante · Protection des données d’activité

Dans un topic et un préfixe neufs, produire le jeu avec `python scripts/demo_activity_events.py --privacy-fixtures`. Exécuter deux fois le même traitement borné avec les mêmes valeurs. Observer **9 lignes Raw, 2 lignes Silver et 6 rejets**, avec des versions Delta stables après la seconde exécution. Relire les trois tables avec un compte habilité sur ce préfixe de test. Vérifier l’absence du contact `synthetic-contact@example.invalid`, de `synthetic-client-secret-572` et de la valeur `visitor_ref` d’origine. Silver a une colonne `visitor_ref` nulle. Raw conserve un marqueur partagé pour le clic valide et la charge est nulle pour le message illisible. La quarantaine ne contient que les cinq champs de diagnostic.

## Test 8 · Approvisionner et corriger le stock

Démarrer la pile de recette dans un projet dédié, par exemple `market-smoke-ajustements`, avec un préfixe Delta et un topic Stock dédiés à ce projet. Le service PostgreSQL applique `database/postgres/init/031_stock_adjustments.sql` à l’initialisation d’un volume neuf. Sur un volume déjà initialisé, appliquer ce même script dans le service PostgreSQL après les migrations Outbox précédentes. Utiliser le même nom de projet et le même fichier d’environnement que pour la pile.

```sh
docker compose --env-file .env -p market-smoke-ajustements -f docker-compose.yml exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d market_db < database/postgres/init/031_stock_adjustments.sql
```

Le script est rejouable et conserve les données. Sous PowerShell, transmettre le fichier via `Get-Content -Raw database/postgres/init/031_stock_adjustments.sql` suivi d’un tube vers la commande Docker. Redémarrer Spark avec les jobs mis à jour et le checkpoint de la recette avant d’envoyer les premières corrections. Rejouer le test lorsque Stock, Outbox, Spark et Analytics sont prêts.

```text
python3 scripts/smoke_stock_adjustments.py --env-file .env --project market-smoke-ajustements
```

Le test crée une position fictive à **25 unités**. Deux requêtes concurrentes avec la même clé ajoutent **une seule fois 3 unités**. Un retrait ramène à **25**, un retrait excessif répond `409` et le nettoyage ramène la position fictive à zéro. Le rapport JSON compare le signe, l’identifiant d’événement et les coordonnées Kafka entre Raw et Silver. Le [contrat OpenAPI Stock](contracts/stock-v1.openapi.yml) décrit `POST /v1/stock/adjust` et les réponses du service.

## Test 9 · Isoler les événements Stock invalides

Dans un projet de recette dédié, démarrer Kafka, SILO et le flux Stock. Publier ce message fictif mal formé dans `stock.events`, puis attendre son arrivée dans Raw Delta. Utiliser le nom du projet employé pour le démarrage.

Avec PowerShell

```powershell
'{"event_id":' | docker compose --env-file .env -p market-smoke-quarantaine -f compose.streaming.yml exec -T kafka /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server kafka:19092 --topic stock.events
```

Avec Bash ou Zsh

```sh
printf '%s\n' '{"event_id":' | docker compose --env-file .env -p market-smoke-quarantaine -f compose.streaming.yml exec -T kafka /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server kafka:19092 --topic stock.events
```

Le traitement de maintenance réutilise le préfixe de ce flux (`LAKEHOUSE_STREAM_PREFIX`). Sur un profil à mémoire limitée, mettre `spark-stream` en pause une fois le message en Raw et le relancer avec le même checkpoint après le traitement.

```text
docker compose --env-file .env -p market-smoke-quarantaine -f compose.streaming.yml -f compose.lakehouse.yml -f compose.spark.yml --profile streaming-maintenance run --rm spark-quarantine
```

Attendu · Un motif `invalid_payload` apparaît dans `quarantine/stock_events`. Relever la partition et l’offset, retrouver le message en Raw et vérifier son absence de Silver. Relancer `spark-quarantine` avec le même préfixe pour vérifier que sa ligne est toujours présente une seule fois. La même quarantaine est disponible en Parquet sous le préfixe d’exécution du batch Stock. Voir le [dictionnaire Lakehouse](data-model/LAKEHOUSE.md#quarantaine-des-événements-stock).

Consigner le système, le commit, le rapport JSON du test Stock et le résultat de l’alerte dans le [journal de suivi](SUIVI_MARKET.md). Le parcours Stock a aussi été rejoué depuis Linux ARM64 dans la VM Colima du Mac.

## Test 10 · Vérifier les droits Analytics et l’inventaire Lakehouse

Sur un bucket de recette avec une table Silver Stock alimentée, appliquer le [compte de lecture Analytics](data-model/LAKEHOUSE.md#compte-de-lecture-analytics) et lancer Analytics avec ses identifiants. `GET /v1/dashboard/summary` doit répondre HTTP `200` avec `delta_version`. Avec le même compte, la lecture d’un objet existant en Raw, le listage à la racine du bucket et une écriture dans Silver doivent être refusés. Vérifier les droits dans la recette fictive avant toute activation dans un environnement partagé.

Exécuter l’[inventaire avant rétention](data-model/LAKEHOUSE.md#inventaire-avant-une-décision-de-rétention) au moyen du compte habilité au listage. Vérifier les comptes par zone et les lots batch à revoir. Les objets des tables Delta et leurs checkpoints figurent dans les comptes. Les métadonnées des objets doivent rester identiques avant et après le test.

Le workflow **Vérification Market Data Platform** exécute la compilation et le lint React, les tests unitaires Lakehouse, Catalogue et Ventes ainsi que la validation Compose sur GitHub Actions. Le test de droits SILO et le parcours Kafka → Spark → SILO se rejouent dans le laboratoire Docker.
