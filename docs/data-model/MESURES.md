# Volet 1 · Mesures d'indexation et de partitionnement

Les quelques lignes de démonstration de `market_db` ne permettent pas d'observer un plan réaliste : à cette taille, PostgreSQL lit toujours la table entière. Les mesures sont donc faites dans des **bases jetables** remplies avec un volume représentatif. Les tables et les index reprennent ceux de `database/postgres/init/02-tables.sql` et `database/mongodb/init/01-catalog.js`.

| Base | Volume généré | Script |
|---|---|---|
| PostgreSQL `market_bench` | 1 000 000 commandes, 50 000 clients, 24 mois (2025-2026) | [`database/postgres/perf/orders_benchmark.sql`](../../database/postgres/perf/orders_benchmark.sql) |
| MongoDB `market_bench_catalog` | 200 000 produits, 8 catégories, attributs variables | [`database/mongodb/perf/catalog_benchmark.js`](../../database/mongodb/perf/catalog_benchmark.js) |

Sortie brute complète : [`evidence/benchmark-2026-12-10.txt`](evidence/benchmark-2026-12-10.txt) (PostgreSQL 17.10, MongoDB 8.0, Docker Desktop sur Windows 11). Chaque requête est exécutée une fois avant son `EXPLAIN (ANALYZE, BUFFERS)` pour comparer des plans à cache chaud. Le nombre de **pages lues** (`Buffers`) est l'indicateur stable ; les durées varient selon le poste.

## Rejouer les mesures

```powershell
python scripts/db_benchmark.py --env-file .env --output docs/data-model/evidence/benchmark.txt
```

Le script ne lit ni ne modifie `market_db` ou `market_catalog`. Il supprime les bases de mesure à la fin (option `--keep` pour les garder et les explorer dans pgAdmin). Durée : moins d'une minute.

## PostgreSQL · commandes

### Q1 · Historique d'un client (écran Commandes)

```sql
SELECT id, status, total_cents, created_at FROM orders WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20;
```

| | Plan | Pages lues | Durée |
|---|---|---:|---:|
| Avant index | `Seq Scan` + `Sort` : 999 984 lignes écartées | 7 936 | 68,1 ms |
| Après `idx_orders_customer_created (customer_id, created_at DESC)` | `Index Scan`, sans tri | 19 | 0,04 ms |

L'index composé sert à la fois le filtre et l'ordre : PostgreSQL lit les 16 commandes du client déjà triées et s'arrête. **418 fois moins de pages lues.**

### Q2 · Chiffre d'affaires payé d'un mois (reporting)

```sql
SELECT count(*), sum(total_cents) FROM orders
WHERE status = 'PAID' AND created_at >= '2026-03-01' AND created_at < '2026-04-01';
```

| | Plan | Pages lues | Durée |
|---|---|---:|---:|
| Table unique, sans index de date | `Seq Scan` sur 1 M de lignes | 7 936 | 85,7 ms |
| Table unique, `idx_orders_created` | `Bitmap Index Scan` puis `Bitmap Heap Scan` | 8 006 | 51,9 ms |
| **Table partitionnée par mois** | `Seq Scan` sur la seule partition `orders_part_2026_03` | **335** | **9,7 ms** |

Un mois représente 4 % des lignes, mais ces lignes sont dispersées dans presque toutes les pages de la table unique : l'index de date évite d'évaluer chaque ligne, sans réduire les lectures. Le partitionnement range physiquement chaque mois dans sa propre table : le planificateur écarte les 24 autres partitions (*partition pruning*) et lit **24 fois moins de pages**.

### Coût du partitionnement

- Une requête **sans filtre sur `created_at`** visite toutes les partitions : Q1 sur la table partitionnée parcourt 25 index (66 pages, 0,45 ms au lieu de 0,04 ms) et son temps de planification monte à 8,6 ms. Les requêtes fréquentes doivent donc porter une borne de date, ou le nombre de partitions rester limité (mensuel plutôt que quotidien).
- La clé primaire doit contenir la clé de partition : `PRIMARY KEY (id, created_at)`. Toute clé étrangère vers la commande doit alors porter aussi `created_at` (voir [ADR-001](../adr/ADR-001-postgresql.md)).
- Une partition `DEFAULT` reçoit les lignes hors des mois prévus, et la fonction `ensure_orders_partition()` crée le mois suivant à l'avance.

### Archivage d'un mois ancien

| Opération | Durée |
|---|---:|
| `DELETE` des quelque 42 000 commandes de janvier 2025 dans la table unique | 3 266 ms |
| `ALTER TABLE … DETACH PARTITION` puis `DROP TABLE` | 65 ms + 446 ms |

Le `DELETE` écrit chaque ligne supprimée dans le journal (WAL) et laisse des lignes mortes à nettoyer par `VACUUM`. Le détachement ne touche que les métadonnées : la partition détachée peut être exportée vers le Lakehouse avant suppression.

## MongoDB · catalogue

| Requête | Avant index | Après index de `01-catalog.js` |
|---|---|---|
| M2 · `findOne({product_id})` (appel de Commandes) | `COLLSCAN` · 200 000 documents · 140 ms | `EXPRESS_IXSCAN(ux_product_id)` · **1 document** · 3 ms |
| M3 · recherche « artisanal » | regex : `COLLSCAN` · 200 000 documents · 281 ms | `$text` + `search_text` · **400 documents** · 4 ms |
| M1 · catégorie active triée par prix | `SORT ← COLLSCAN` · 200 000 documents · 184 ms | `SORT ← IXSCAN(category_status)` · 22 600 documents · 50 ms |
| M0 · `findAllActive()` | `COLLSCAN` · 200 000 documents · 162 ms | `COLLSCAN` · 112 ms |

- `ux_product_id` garantit l'unicité de l'identifiant partagé avec PostgreSQL et rend la lecture par identifiant immédiate.
- `search_text` remplace un parcours complet par une lecture d'index : c'est l'index qui justifie la recherche du Catalogue.
- `findAllActive()` renvoie 90 % de la collection : un index n'aiderait pas, c'est la **pagination** qui réduira le coût quand le catalogue grandira.
- `category_status` filtre mais ne trie pas : MongoDB trie 22 600 documents en mémoire. Un index `(category, status, price_cents)` lit exactement les 20 documents demandés (3 ms). Il n'est pas créé tant que l'API ne propose pas de filtre par catégorie côté serveur : un index inutilisé ralentit les écritures.
