# Tester Market Data Platform

Utiliser l’environnement de démonstration `market-p0` avec des volumes dédiés. Docker doit exécuter des conteneurs Linux. Depuis Windows, démarrer Docker Desktop. Depuis macOS, démarrer Docker Desktop ou Colima. Sur Linux, démarrer Docker Engine. Les tests utilisent Docker Compose et Python 3.9 ou supérieur. La Vue d’ensemble utilise une version de Node compatible avec le verrouillage de l’interface, par exemple Node 24.

La revue et la démo utilisent le laboratoire Mac ARM64 avec Colima. Le test sur le poste Windows est reporté en raison de l’espace disque disponible. Les commandes PowerShell sont conservées pour reprendre cet essai.

## Préparer la branche et le projet

```text
git clone --branch feature/market-stock-streaming https://github.com/yacine101980/market-data-platform.git market-data-platform
cd market-data-platform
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

Consigner le système, le commit, le rapport JSON du test Stock et le résultat de l’alerte dans le [journal de suivi](SUIVI_MARKET.md). Le parcours Stock a aussi été rejoué depuis Linux ARM64 dans la VM Colima du Mac.
