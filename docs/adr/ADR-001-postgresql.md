# ADR-001 · PostgreSQL pour Commandes, Stock, Paiement et Auth

**Statut** · Acceptée. Partitionnement : décidé et mesuré, activation reportée (voir Décision 4).

## Contexte

Commandes, Stock et Paiement manipulent de l'argent et des quantités : une commande ne doit jamais être enregistrée à moitié, un stock ne doit jamais devenir négatif, un paiement ne doit jamais être encaissé deux fois. L'exactitude prime sur la disponibilité : mieux vaut refuser une commande pendant une panne que vendre un produit qui n'existe plus.

Ordres de grandeur retenus pour Market : quelques millions d'événements par jour, mais quelques dizaines de milliers de commandes par jour, soit **de 10 à 20 millions de commandes par an**, avec des pics ×10 pendant les soldes. Les lectures dominent : historique d'un client, liste des commandes récentes, chiffre d'affaires par période. L'analytique lourde part dans le Lakehouse ([ADR-003](ADR-003-lakehouse-delta.md)), pas dans PostgreSQL.

## Options

| Option | Points forts | Points faibles |
|---|---|---|
| **PostgreSQL** | Transactions ACID, clés étrangères, `CHECK`, rôles et droits par schéma, partitionnement natif, outillage de sauvegarde mûr | Montée en charge d'abord verticale ; distribution des écritures plus complexe |
| MongoDB | Schéma souple, réplication intégrée | Transactions multi-documents plus lourdes, pas de clés étrangères ni de `CHECK` relationnels |
| Cassandra | Écritures massives, disponibilité (AP) | Cohérence éventuelle : incompatible avec le décompte exact du stock |
| MySQL | Comparable pour l'OLTP | Pas d'avantage pour l'équipe ; `CHECK` et partitionnement moins souples |

## Décision

1. **PostgreSQL 17, un serveur, un schéma et un rôle par service** : `orders`, `inventory`, `payments`, et `auth` en bonus. Chaque rôle est propriétaire de son schéma ; `REVOKE ALL … FROM PUBLIC` empêche tout service de lire les tables d'un autre (vérifié aussi après restauration, voir [SAUVEGARDE.md](../data-model/SAUVEGARDE.md)). Les liens entre services (`product_id`, `order_id`) sont vérifiés par le code et les API, sans clé étrangère.
2. **Intégrité dans la base** : clés étrangères à l'intérieur d'un schéma, `CHECK` sur les quantités (`> 0`, stock `>= 0`) et les montants (centimes entiers `>= 0`), statuts énumérés, unicité des clés d'idempotence (`reservation_key`, `idempotency_key`). Les lignes de commande et leur total sont écrits dans **une seule transaction**.
3. **Index guidés par les requêtes des écrans**, mesurés sur 1 million de commandes ([MESURES.md](../data-model/MESURES.md)) :
   - `idx_orders_customer_created (customer_id, created_at DESC)` : historique d'un client, **7 936 → 19 pages lues, 68 ms → 0,04 ms** ;
   - `idx_orders_created`, `idx_orders_status` : listes récentes et filtres par statut ;
   - un index sur chaque clé étrangère (`order_items.order_id`, `stock.warehouse_id`…) pour les jointures et les suppressions.
4. **Partitionnement mensuel de `orders.orders` par `created_at`**, activé quand la table dépasse environ 10 millions de lignes (moins d'un an d'activité). Mesuré sur 1 million de lignes : le chiffre d'affaires d'un mois lit **335 pages au lieu de 7 936 (9,7 ms au lieu de 85,7 ms)** et l'archivage d'un mois passe d'un `DELETE` de 3,3 s à un `DETACH PARTITION` de 65 ms.
   Il n'est **pas activé dans le prototype**, pour deux raisons :
   - le volume de démonstration (quelques commandes) ne profite d'aucun partitionnement ;
   - PostgreSQL impose que la clé primaire d'une table partitionnée contienne la clé de partition (`PRIMARY KEY (id, created_at)`). Les trois tables qui référencent la commande (`order_items`, `checkout`, `checkout_drafts`) devraient porter `order_created_at` dans leur clé étrangère, et le service Commandes devrait la transmettre. C'est une migration du schéma et du code à planifier, pas un réglage.
5. **Sauvegarde** : `pg_dump` quotidien au format custom, restauration testée automatiquement dans une base de contrôle (`scripts/db_backup_restore.py`) : 15 tables, 28 objets avec leurs droits, 0 écart. Archivage WAL et restauration à un instant donné (PITR) en production.

## CAP / BASE

PostgreSQL sur un nœud est **CP** : en cas de panne du serveur, les écritures s'arrêtent plutôt que de diverger. C'est le comportement voulu pour le stock et les paiements. La disponibilité des autres fonctions est préservée ailleurs : le Catalogue reste lisible (MongoDB), les tableaux de bord lisent le Lakehouse, et la Saga reprend les commandes en attente au redémarrage.

## Conséquences

- **Apports** : règles métier garanties même en cas de bug applicatif ; isolement des services vérifiable ; plans de requête mesurés et reproductibles.
- **Coûts** : pas de jointure entre services, donc des appels API et une Saga pour les commandes ([ADR-004](ADR-004-checkout-et-passerelle.md)) ; une seule instance à superviser.
- **Risques** : saturation du serveur unique pendant un pic ; table `orders` volumineuse avant l'activation du partitionnement.
- **Plan de montée en charge** : 1) serveur plus puissant ; 2) réplicas en lecture (réplication en continu) pour les historiques et les listes ; 3) partitionnement mensuel des commandes selon la migration ci-dessous ; 4) haute disponibilité avec bascule automatique (Patroni) ; 5) en dernier recours, une base par service.

## Migration vers les commandes partitionnées

1. Créer `orders.orders_v2` partitionnée par mois, avec la fonction `ensure_orders_partition()` et une partition `DEFAULT`, comme dans [`orders_benchmark.sql`](../../database/postgres/perf/orders_benchmark.sql).
2. Ajouter `order_created_at` à `order_items`, `checkout` et `checkout_drafts`, puis des clés étrangères `(order_id, order_created_at)`.
3. Copier les données par lots de mois, basculer avec un renommage dans une transaction, garder l'ancienne table jusqu'à la validation.
4. Planifier chaque mois la création de la partition suivante, et le détachement des mois archivés dans le Lakehouse.
