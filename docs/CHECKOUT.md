# Recette intégrée de Market Data Platform

La passerelle sert React et ses API sur le même port. Avec un compte administrateur, les cinq écrans sont accessibles depuis le menu. Le parcours de commande enregistre des données dans PostgreSQL, réserve le stock, enregistre la décision dans Paiement et publie `order.paid` par une Outbox. Spark alimente la table Delta des ventes et Analytics la relit pour la Vue d’ensemble.

Un opérateur habilité confirme l’encaissement ; le service Paiement refuse tout montant supérieur au plafond de 200 € (`PAYMENT_LIMIT_CENTS`) et la Saga restitue alors le stock. La recette utilise des clients et des règlements fictifs. L’interface ne collecte aucune coordonnée bancaire.

## Démarrer l’environnement

Utiliser un projet Compose dédié, par exemple `market-checkout`. Choisir un préfixe `LAKEHOUSE_STREAM_PREFIX` dédié et stable lors des reprises. Préparer `.env` à partir de `.env.example`, renseigner les mots de passe et les secrets `MARKET_INTERNAL_TOKEN`, `MARKET_SESSION_SECRET`, `MARKET_STOCK_SAGA_TOKEN` et `MARKET_PAYMENT_TOKEN`. Chaque secret doit être aléatoire, distinct et contenir au moins 32 caractères. Garder `.env` en local ou injecter les valeurs via le système de secrets. Le topic des ventes vaut `orders.paid` par défaut. Utiliser Compose 2.24.4 ou plus récent.

La commande tient sur une ligne sous PowerShell, Bash et Zsh.

```text
docker compose --env-file .env -p market-checkout --profile streaming -f docker-compose.yml -f compose.microservices.yml -f compose.streaming.yml -f compose.outbox.yml -f compose.lakehouse.yml -f compose.spark.yml -f compose.analytics.yml -f compose.checkout.yml up -d --build gateway spark-stream orders-outbox-worker inventory-outbox-worker
```

Une base neuve exécute les migrations `032_market_checkout.sql`, `033_checkout_alerts.sql` et `034_checkout_drafts.sql` automatiquement. Pour une base existante déjà migrée pour le Lot A, démarrer `postgres` avec le même projet et les mêmes fichiers Compose, puis exécuter ces migrations dans cet ordre. Elles sont rejouables et conservent les données existantes.

PowerShell

```powershell
Get-Content -Raw database/postgres/init/032_market_checkout.sql | docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1
if ($LASTEXITCODE -ne 0) { throw 'Échec de la migration 032.' }
Get-Content -Raw database/postgres/init/033_checkout_alerts.sql | docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1
if ($LASTEXITCODE -ne 0) { throw 'Échec de la migration 033.' }
Get-Content -Raw database/postgres/init/034_checkout_drafts.sql | docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1
if ($LASTEXITCODE -ne 0) { throw 'Échec de la migration 034.' }
```

Bash ou Zsh

```sh
docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1 < database/postgres/init/032_market_checkout.sql &&
  docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1 < database/postgres/init/033_checkout_alerts.sql &&
  docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1 < database/postgres/init/034_checkout_drafts.sql
```

Sur un hôte à mémoire limitée, les variables `SPARK_STREAM_DRIVER_MEMORY=512m` et `SPARK_STREAM_THREADS=1` permettent de réduire les ressources du pilote. Lorsque le calcul Gold n’est pas requis pour une répétition ciblée, `STOCK_WINDOW_METRICS_ENABLED=false` laisse les flux Raw Stock, Silver Stock et Ventes actifs. `MARKET_KAFKA_HEAP_OPTS` et `MARKET_GRAFANA_MEMORY` règlent aussi la consommation de leurs conteneurs. Prévoir davantage de mémoire pour faire tourner également Gold et les autres projets Docker.

Le profil associe Spark 4.1.3, son connecteur Kafka 4.1.3 et l’artefact Delta Lake 4.4.0 destiné à Spark 4.1. Delta 4.1.0 pouvait échouer lors de la relecture de fichiers Parquet par Gold. Pour vérifier ce chemin, relancer le profil sur un checkpoint de recette existant puis relever les versions Gold et le résultat des ventes. [Correctif Delta Lake](https://github.com/delta-io/delta/issues/6867) · [Delta Lake 4.4.0](https://github.com/delta-io/delta/releases/tag/v4.4.0)

## Créer les comptes de recette

Créer le compte de l’opérateur depuis le terminal d’un administrateur du projet. Les valeurs sont lues en entrée standard. Cette commande locale Python demande un mot de passe sans l’afficher.

```text
python -c "import getpass,json,sys; print(json.dumps({'email':sys.argv[1],'role':sys.argv[2],'password':getpass.getpass('Mot de passe (14 caractères minimum) ')}))" admin@example.invalid admin | docker compose --env-file .env -p market-checkout --profile streaming -f docker-compose.yml -f compose.microservices.yml -f compose.streaming.yml -f compose.outbox.yml -f compose.lakehouse.yml -f compose.spark.yml -f compose.analytics.yml -f compose.checkout.yml exec -T auth-service node src/accounts.js
```

Créer aussi des comptes distincts avec les rôles `cashier` et `analyst` pour la vérification des droits. Ouvrir la passerelle sur `http://127.0.0.1:4180` ou sur le port configuré par `MARKET_GATEWAY_PORT`.

| Rôle | Droits sur la passerelle |
|---|---|
| `admin` | Accès aux cinq écrans et opérations du profil. |
| `cashier` | Lecture des données utiles, création des commandes, confirmation ou refus du règlement. |
| `analyst` | Lecture des commandes, du Catalogue, de la Logistique et des agrégats, accès à l’Observabilité. |
| `logistics` | Lecture des commandes, ajustement Stock et Observabilité. |
| `catalog_manager` | Lecture et modifications du Catalogue, ajustement Stock. |

Le profil publie uniquement le port de la passerelle par défaut. Les écritures Stock de la Saga et le règlement interne restent dans le réseau Compose. La passerelle utilise un cookie de session `HttpOnly`, `SameSite=Strict`, valable 30 minutes. Pour une exposition derrière un mandataire HTTPS, renseigner `MARKET_PUBLIC_ORIGIN` avec l’origine HTTPS exacte et activer `MARKET_COOKIE_SECURE=true`.

Utiliser un [compte SILO dédié à Analytics](data-model/LAKEHOUSE.md#compte-de-lecture-analytics) avec l’option `--include-sales` pour la recette commune. Renseigner ses identifiants dans `ANALYTICS_S3_ACCESS_KEY` et `ANALYTICS_S3_SECRET_KEY`, puis recréer uniquement `analytics-service`. Le compte lit `silver/stock_events` et `sales/paid_orders` sous le préfixe de recette.

Le [contrat OpenAPI de la recette](contracts/checkout-v1.openapi.yml) décrit la connexion, la sécurité, les commandes et la décision de règlement.

## Ajuster le stock depuis Logistique

Les rôles Administrateur, Logisticien et Gestionnaire Catalogue peuvent ouvrir **Ajuster le stock**. Sélectionner un produit actif et un entrepôt, choisir l’ajout ou le retrait, puis vérifier la quantité après enregistrement. Un ajout peut créer la position de stock initiale et le service refuse un retrait supérieur au stock disponible.

Si le résultat d’un envoi reste incertain, utiliser **Réessayer le même mouvement**. Le service reconnaît la demande déjà enregistrée. Le rôle Analyste peut consulter les quantités et les alertes en lecture seule. La session affiche son rôle à côté du bouton de déconnexion.

## Vérifier les alertes métier et les quotas

La Vue d’ensemble liste les refus de paiement compensés et les réservations expirées de la dernière heure, avec l’identifiant de commande et l’heure de compensation. À l’expiration, une commande en attente de règlement passe en compensation et le stock est restitué. La Vue d’ensemble affiche aussi **Panier abandonné** pour les paniers de saisie auxquels un opérateur a ajouté un article puis quitté le formulaire sans envoyer de commande. Le signal est déclenché après l’arrêt des battements du formulaire. Il ne crée ni commande ni réservation. Le brouillon conserve une référence aléatoire et un opérateur interne pendant la saisie. À la conversion ou à l’expiration, il efface le lien avec l’opérateur. Les articles et le client restent dans le formulaire jusqu’à la création de commande.

Le délai d’abandon `CHECKOUT_DRAFT_TTL_SECONDS` est de 900 secondes par défaut. Le délai de réservation est réglé par `CHECKOUT_RESERVATION_TTL_SECONDS`, à 1 800 secondes par défaut. Le pic porte sur les commandes payées uniques de la fenêtre UTC courante, lues dans Delta. Les réglages initiaux sont `SALES_PEAK_WINDOW_MINUTES=5` et `SALES_PEAK_THRESHOLD=10`. Ces valeurs et le libellé de la réservation expirée font partie de la revue métier.

Dans un laboratoire dédié, appliquer `CHECKOUT_RESERVATION_TTL_SECONDS=35`, `CHECKOUT_DRAFT_TTL_SECONDS=12`, `SALES_PEAK_WINDOW_MINUTES=15` et `SALES_PEAK_THRESHOLD=1`. Fournir un compte `admin` de test dans le même JSON local que les comptes `cashier` et `analyst`. Le premier test crée et archive son propre article fictif. Le test de quotas utilise une Gateway de recette fraîchement redémarrée, au repos pendant le contrôle.

```text
python scripts/smoke_closure.py --credentials /chemin/prive/accounts.json --expiry 35
python scripts/smoke_closure.py --credentials /chemin/prive/accounts.json --only-quotas
```

## Démarrer la supervision

Renseigner `MARKET_GRAFANA_PASSWORD` dans `.env`, puis démarrer le même projet avec le fichier de supervision.

```text
docker compose --env-file .env -p market-checkout --profile streaming -f docker-compose.yml -f compose.microservices.yml -f compose.streaming.yml -f compose.outbox.yml -f compose.lakehouse.yml -f compose.spark.yml -f compose.analytics.yml -f compose.checkout.yml -f compose.observability.yml up -d --build gateway spark-stream orders-outbox-worker inventory-outbox-worker prometheus grafana otel-collector
```

Ouvrir `http://127.0.0.1:4190`, ou `MARKET_GRAFANA_PORT`, et se connecter avec `admin` et le mot de passe de Grafana. Ouvrir le tableau **Market · Observabilité plateforme**. Prometheus relève la santé et la latence des services, la latence et les erreurs par route de la passerelle, les offsets Kafka, les reprises de Saga et l’Outbox. Le tableau affiche `MarketServiceDegraded` lorsque la dégradation persiste au moins dix secondes après sa détection. Les ports de collecte Prometheus et OpenTelemetry restent internes au réseau Compose.

Pour une première trace, se connecter via la passerelle et ouvrir une commande. Consulter les logs Compose d’`otel-collector`. Le même identifiant de trace apparaît sur les requêtes de la passerelle et du service cible. Les traces incluent le nom de la route et le statut HTTP. Le collecteur de recette écrit les traces dans ses logs. [Configuration du collecteur](https://opentelemetry.io/docs/collector/configuration/)

## Répéter la démonstration

1. Se connecter avec le compte administrateur. Ouvrir Catalogue et relever le prix du produit 101. Ouvrir Logistique et relever la quantité de départ à l’entrepôt 1.
2. Dans Commandes, créer une commande avec une unité du produit 101. Attendre **En attente de règlement**, puis cliquer sur **Confirmer l’encaissement**. La commande passe à **Payée** et le Stock reste diminué d’une unité.
3. Dans Vue d’ensemble, attendre l’actualisation. Vérifier une commande payée de plus et un chiffre d’affaires augmenté du montant du Catalogue.
4. Créer une seconde commande. Cliquer sur **Refuser le paiement** après la réservation. Attendre **Paiement refusé** et vérifier la restitution dans Logistique. Le chiffre d’affaires conserve la valeur de l’étape 3.
5. Ouvrir Observabilité. Relever les états de Paiement, Spark et Delta, ainsi que l’Outbox de Commandes. Dans un laboratoire isolé, arrêter puis redémarrer Paiement avec les sous-commandes Compose `stop payments-service` et `start payments-service`. Vérifier l’état indisponible, puis le retour à l’état opérationnel. Une décision déjà enregistrée dans la Saga reprend après le redémarrage.
6. Vérifier avec le compte Analyste que Commandes et Catalogue sont consultables et qu’Observabilité répond. La création d’une commande et la modification du Catalogue restent réservées aux rôles autorisés.
7. Dans Commandes, sélectionner un article puis ouvrir Vue d’ensemble sans cliquer sur la création. Attendre **Panier abandonné**. Relever que la quantité en stock et le nombre de commandes sont identiques.
8. Avec la supervision activée, arrêter Stock dans le laboratoire. Créer une commande fictive et attendre plusieurs échecs de réservation. Vérifier l’alerte Grafana et la pause du circuit Stock. Redémarrer Stock, attendre la reprise de la réservation, puis refuser le règlement pour remettre le stock à sa quantité initiale.

Le script `scripts/smoke_checkout.py` vérifie également le rejeu concurrent de la création, le rejeu de la décision, la compensation en cas de stock insuffisant sur un deuxième article et les KPI issus de Delta. Sur un environnement dédié déjà démarré, lui fournir un JSON local avec deux entrées `cashier` et `analyst`, chacune contenant `email` et `password`. Le script laisse une commande fictive payée et une unité en moins en Stock. Réserver son usage aux données de recette.

```text
python scripts/smoke_checkout.py --credentials /chemin/prive/accounts.json --sales-timeout 240
```

Pour la répétition d’équipe, noter le commit testé ainsi que les numéros des commandes payée et refusée, et conserver le relevé des quantités, des KPI et de l’état des services. L’équipe doit confirmer le mode d’encaissement retenu pour la livraison et valider ce relevé ensemble.
