# Dictionnaire Lakehouse Market

Le flux Stock part de PostgreSQL, passe par l’Outbox et Kafka (`stock.events`), puis Spark écrit dans le bucket SILO `market-lakehouse`. Le batch produit quatre zones Parquet sous `runs/<exécution>/`. Le flux continu écrit trois tables Delta et leurs checkpoints sous `streams/<profil>/`. Le schéma Stock est défini dans `spark/jobs/market_common.py`.

## Zones Stock

| Zone et chemin relatif | Source et grain | Champs utiles et contrôles |
|---|---|---|
| **Raw** · `raw/stock_events` · Parquet et Delta | Une ligne par message Kafka, repérée par `(topic, partition, offset)`. | `topic` et `raw_json` en texte, `partition` en entier, `offset` en entier long, `kafka_timestamp` horodaté. Le message brut reste disponible pour diagnostiquer les doublons, les erreurs et les retards. |
| **Bronze** · `bronze/stock_events` · Parquet batch | Raw décodé avec le schéma Stock, toujours au grain Kafka. | Ajoute `event_id`, `event_type`, `reservation_key`, `occurred_at` en texte et `product_id`, `warehouse_id`, `quantity`, `remaining_quantity` en entiers. Des champs peuvent être nuls après décodage. En continu, Spark décode le message lors du passage de Raw à Silver. |
| **Silver** · `silver/stock_events` · Parquet et Delta | Bronze dans le batch. Raw Delta dans le flux continu. Clé métier `event_id`. | Ajoute `occurred_at_utc` sous forme d’horodatage. Delta conserve les coordonnées Kafka et les champs métier utiles, dont `reservation_key`. Il calcule le booléen `is_low_stock` et écarte `raw_json` ainsi que l’horodatage source en texte. |
| **Gold** · `gold/stock_metrics` · Parquet et Delta | Silver. Grain batch `(product_id, warehouse_id)` et grain Delta `(window_start, window_end, product_id, warehouse_id)`. | `event_count`, `total_reserved`, `total_released` en entiers longs. Le batch ajoute `net_reserved`. Delta publie les fenêtres UTC clôturées, avec leurs deux bornes horodatées. |

Le batch Silver retient les réservations, restitutions et corrections qui respectent le contrat Stock. Il déduplique par `event_id` sur le lot lu. Silver Delta exige en plus des clés texte non vides, des identifiants positifs, un stock restant non négatif et une date valide qui avance au maximum de cinq minutes sur l’heure Kafka. Le watermark est de 120 secondes par défaut et borne la période de déduplication et d’acceptation des retards. Une fenêtre Gold dure 60 secondes par défaut. Ces réglages se trouvent dans `STOCK_WATERMARK_SECONDS` et `STOCK_WINDOW_SECONDS`.

L’API de correction publie `stock.adjusted`. Raw et Bronze gardent `adjustment_key` et `quantity_delta` signé. Silver conserve les colonnes existantes. Pour une correction, `reservation_key` porte la clé de ce mouvement et `quantity` le delta signé. Les agrégats `total_reserved`, `total_released` et `net_reserved` comptent les réservations et les restitutions comme auparavant. `event_count` inclut les corrections. La quantité restante d’une correction peut déclencher ou lever une alerte Stock.

## Quarantaine des événements Stock

Le batch Parquet et le flux Delta appliquent les mêmes contrôles de validité avant de produire Silver. Chaque événement invalide est référencé dans `quarantine/stock_events` par `topic`, `partition`, `offset`, `kafka_timestamp` et `rejection_reason`. La ligne indique le premier motif de rejet. Les coordonnées Kafka permettent de retrouver le contenu d’origine en Raw.

| Contrôle | Motifs enregistrés |
|---|---|
| Message illisible ou structure incompatible | `invalid_payload` |
| Identifiants absents ou invalides | `missing_event_id`, `missing_movement_key`, `invalid_product_id`, `invalid_warehouse_id` |
| Type ou quantité incompatible avec le contrat Stock | `unsupported_event_type`, `invalid_remaining_quantity`, `invalid_stock_movement` |
| Horodatage illisible ou plus de cinq minutes en avance sur Kafka | `invalid_timestamp`, `future_timestamp` |

En streaming, le service de maintenance `spark-quarantine` lit les nouveaux fichiers de Raw Delta en traitement borné. Il conserve son propre checkpoint sous `checkpoints/quarantine`. La déduplication et le watermark de Silver gèrent les doublons et les retards. Un événement valide arrivé trop tard pour Silver en continu peut figurer en Silver lors d’un batch couvrant sa période.

La Vue d’ensemble appelle `GET /v1/dashboard/summary`. L’API lit la version courante de Silver Delta et conserve le dernier mouvement par couple entrepôt-produit, en départageant les dates avec les coordonnées Kafka. Elle renvoie les alertes et `delta_version`. L’alerte utilise `STOCK_ALERT_THRESHOLD` et la condition `remaining_quantity <= seuil`. Le seuil par défaut est 5. Le profil de démonstration utilise 24.

## Trajet d’une réservation vérifiée

Préfixe de test `streams/market-p2-69fc9f1a48f7`. Réservation `market-p4-96e458395e9e`, produit **101**, entrepôt **1**, mouvement de **2 unités**. Les lignes publiées de l’Outbox, les messages lus directement dans Kafka et les lignes Delta ont été rapprochés le 5 décembre 2026.

| Mouvement | `event_id` lu dans l’Outbox, Kafka et Delta | Kafka `stock.events` | Résultat dans Silver et dans la Vue d’ensemble |
|---|---|---|---|
| Réservation | `53dcdc2a-081b-48bc-af55-dcb2cea8084e` | Partition 0, offset 7 | Silver **v7**, stock à **23**, `is_low_stock=true`. L’API a renvoyé cet identifiant et la Vue d’ensemble a affiché l’alerte lors du test du palier 4. |
| Restitution | `18ab4fe8-f383-468f-93dc-399dd3405ab6` | Partition 0, offset 8 | Silver **v9**, stock à **25**, `is_low_stock=false`. Le test du palier 4 a confirmé la levée de l’alerte. |

La relecture a retrouvé les deux messages en **Raw v7**, les états historiques dans Silver **v7** et **v9**, et confirmé que l’alerte de cette réservation est absente de la synthèse courante en **v14**. Gold agrège les événements par fenêtre et n’expose pas de `event_id` individuel. Voir le [journal de suivi](../SUIVI_MARKET.md) pour le test de la Vue d’ensemble et de la reprise Spark.

## Ventes, clics et livraisons

- **Ventes** · `sales/paid_orders` en Delta, alimenté lorsque `SALES_EVENTS_TOPIC` est renseigné. Le schéma conservé contient `event_id` en texte, `order_id` et `total_cents` en entiers, `paid_at_utc` horodaté et `currency` en texte (`EUR`). Spark contrôle le contrat `order.paid` v1. L’API Ventes ramène les rejeux à une commande par `order_id` et calcule les KPI en heure métier. La recette intégrée vérifie ce parcours avec l’Outbox de Commandes et des règlements fictifs confirmés par un opérateur.
- **Clics et livraisons** · Le traitement borné `market_activity.py` consomme le topic défini par `MARKET_ACTIVITY_TOPIC`. Avant l’écriture dans `raw/activity_events`, Spark reconstruit `raw_json` à partir de `schema_version`, `event_id`, `event_type`, `occurred_at`, `product_id`, `warehouse_id`, `quantity` et d’un marqueur de validité `visitor_ref`. Pour le clic, un UUID visiteur valide devient une valeur constante partagée par tous les clics. Une valeur invalide devient un marqueur de rejet. Les champs libres, les identifiants visiteur d’origine et les contenus illisibles sont écartés. Les événements conformes passent en Silver, où `visitor_ref` est nul et la colonne est conservée pour la compatibilité des tables. Le watermark de deux minutes borne la déduplication et la gestion du retard. La page Logistique combine les capacités PostgreSQL et les alertes du Lakehouse.

La table Delta `quarantine/activity_events` conserve le premier motif de rejet et les coordonnées Kafka. En Raw, les coordonnées retrouvent les champs autorisés ou une charge nulle pour les messages mal formés. Les checkpoints `activity-raw`, `activity-silver` et `activity-quarantine` permettent une reprise sans recopier les lignes traitées.

| Contrôle d’activité | Motifs enregistrés |
|---|---|
| Décodage et contrat | `invalid_payload`, `unsupported_schema_version`, `unsupported_event_type` |
| Identifiants | `invalid_event_id`, `invalid_product_id` |
| Champs métier du clic ou de la réception | `invalid_click`, `invalid_delivery` |
| Horodatage illisible, sans fuseau ou plus de cinq minutes en avance sur Kafka | `invalid_timestamp`, `future_timestamp` |

## Conservation et accès

La recette de confidentialité couvre les nouvelles écritures du flux Activité. Utiliser des UUID d’événement générés indépendamment de l’identité du client. L’inventaire d’exploitation doit inclure les anciens préfixes et versions Delta créés avant ces contrôles. Le préfixe de recette doit rester réservé aux sources fictives. Stock et Ventes conservent des références métier et des mesures. Un rapprochement avec les bases clients peut rendre certaines lignes identifiantes. Valider les champs et les accès des producteurs avant d’utiliser des sources réelles.

Valeurs de départ proposées pour la recette commune. Leur approbation et leur mise en œuvre sur les sources réelles relèvent de l’équipe.

| Donnée | Durée proposée | Contrôle d’exploitation |
|---|---|---|
| Topics et Raw de test | 7 jours après la recette | Exporter les preuves. Vérifier la rétention effective du topic et les premiers offsets encore disponibles. Kafka et Raw doivent couvrir l’interruption maximale, le rattrapage et le rejeu requis. |
| Historique des tables Delta | 14 jours en recette | Vérifier les propriétés de rétention des journaux **et** des fichiers avant d’annoncer la fenêtre. Relire une version de recette et valider la reprise avec le même checkpoint. |
| Agrégats Gold et rapports | 90 jours en recette | Réviser les droits, les champs et les volumes. Inventorier les sorties batch avec le seuil de revue correspondant. |
| Outbox publiée | 30 jours en recette | Vérifier la livraison et la réconciliation. Conserver les lignes en attente, en erreur ou nécessaires à un rejeu. |
| Checkpoints actifs | Toute la durée de vie du lecteur | Garder les offsets et l’état nécessaires. Prévoir une bascule explicite avec vérification avant toute intervention sur un checkpoint. |

Le rapport de rétention sert à préparer la décision. Les durées de ce tableau restent des objectifs tant que la configuration effective et les preuves de reprise ne sont pas signées. Restreindre Raw au diagnostic et garder Analytics en lecture seule sur les tables qui lui sont nécessaires. Pour les données présentes avant cette révision, relever le propriétaire et les lecteurs des anciens préfixes, puis convenir avec l’équipe du traitement des versions historiques et des files sources. La recette ne déclenche aucune suppression et ne change aucun droit du bucket actif.

### Compte de lecture Analytics

Depuis la racine du dépôt, générer la politique avec le nom du bucket et la valeur de `LAKEHOUSE_STREAM_PREFIX` de la recette. Les exemples utilisent `python`, `mcli` et les redirections de Bash, Zsh ou PowerShell 7.4+. Selon l’installation, la commande Python peut s’appeler `python3`.

```sh
python scripts/lakehouse_governance.py analytics-policy --bucket market-lakehouse --stream-prefix streams/recette > analytics-stock-policy.json
```

La lecture et le listage sont limités à `silver/stock_events`, journal Delta compris. Ajouter `--include-sales` pour autoriser aussi `sales/paid_orders`. Une personne administrant SILO peut créer la politique avec `mcli admin policy create` et l’attacher au compte de service dédié avec `mcli admin policy attach`. Renseigner les identifiants de ce compte dans `ANALYTICS_S3_ACCESS_KEY` et `ANALYTICS_S3_SECRET_KEY` via le `.env` local ignoré par Git ou via le gestionnaire de secrets de l’environnement.

Avec les données fictives du laboratoire, `GET /v1/dashboard/summary` a lu Silver Stock avec le compte dédié. Les essais de lecture de Raw, de listage à la racine du bucket et d’écriture dans Silver ont été refusés. La recette intégrée a aussi vérifié la lecture de Ventes avec `--include-sales` et le refus de Raw.

### Inventaire avant une décision de rétention

Utiliser un alias `market` déjà configuré avec un compte habilité à inventorier le bucket. Ici `&&` lance le rapport uniquement si le listage complet réussit. Les exemples conservent les fichiers de travail dans le dossier parent du dépôt.

```sh
mcli ls --recursive --json market/market-lakehouse > ../market-inventory.jsonl && python scripts/lakehouse_governance.py retention-report --stream-prefix streams/recette --batch-review-days 90 --inventory ../market-inventory.jsonl > ../market-retention-report.json
```

Le rapport compte les objets du flux par zone et regroupe les sorties batch produites sous les préfixes `runs/<horodatage>-<id>/`. Un lot passe en revue lorsque son objet le plus récent est antérieur à la date de référence moins le seuil choisi. Le seuil de 90 jours sert au tri pour la revue. Les tables Delta, les checkpoints et les autres objets restent dans l’inventaire. Le rapport lit uniquement les métadonnées du listage et ne supprime aucun objet.
