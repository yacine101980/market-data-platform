-- Volet 1 · Mesures d'indexation et de partitionnement des commandes.
--
-- A executer dans une base jetable (market_bench), jamais dans market_db :
--   python scripts/db_benchmark.py --env-file .env
-- Variables psql attendues : rows (nombre de commandes generees).
--
-- Les tables reprennent les colonnes de orders.orders. Le volume genere
-- (1 million de commandes sur 24 mois par defaut) rend les plans realistes,
-- ce que les quelques lignes de demonstration de market_db ne permettent pas.

\set ON_ERROR_STOP on
SET client_min_messages = warning;
SET max_parallel_workers_per_gather = 0;  -- plans lisibles et comparables d'un poste a l'autre
-- Chaque requete est executee une fois avant son EXPLAIN : on compare des plans a cache chaud.

DROP SCHEMA IF EXISTS bench CASCADE;
CREATE SCHEMA bench;
SELECT setseed(0.42) \g /dev/null

-- ---------------------------------------------------------------------------
-- 1. Table monolithique, sans index secondaire (point de depart)
-- ---------------------------------------------------------------------------
CREATE TABLE bench.orders_plain (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('PENDING','PAID','PAYMENT_FAILED','PREPARING','SHIPPED','DELIVERED','CANCELLED')
  ),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL
);

INSERT INTO bench.orders_plain (customer_id, status, total_cents, created_at)
SELECT 1 + floor(random() * 50000)::int,
       (ARRAY['PAID','PAID','PAID','DELIVERED','PREPARING','PAYMENT_FAILED','CANCELLED'])[1 + floor(random() * 7)::int],
       500 + floor(random() * 30000)::int,
       timestamptz '2025-01-01 00:00:00+00'
         + random() * (timestamptz '2027-01-01 00:00:00+00' - timestamptz '2025-01-01 00:00:00+00')
FROM generate_series(1, :rows);
ANALYZE bench.orders_plain;

\echo
\echo '#### Volume genere'
SELECT count(*) AS commandes, count(DISTINCT customer_id) AS clients,
       min(created_at)::date AS du, max(created_at)::date AS au,
       pg_size_pretty(pg_total_relation_size('bench.orders_plain')) AS taille
FROM bench.orders_plain;

-- ---------------------------------------------------------------------------
-- 2. Q1 · Historique d'un client (ecran Commandes, GET /v1/orders?customer_id=)
-- ---------------------------------------------------------------------------
\echo
\echo '#### Q1 AVANT index : 20 dernieres commandes du client 4242'
SELECT id, status, total_cents, created_at
FROM bench.orders_plain WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20 \g /dev/null
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT id, status, total_cents, created_at
FROM bench.orders_plain WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20;

-- Meme index que idx_orders_customer_created dans 02-tables.sql
CREATE INDEX idx_bench_customer_created ON bench.orders_plain (customer_id, created_at DESC);
ANALYZE bench.orders_plain;

\echo
\echo '#### Q1 APRES index (customer_id, created_at DESC)'
SELECT id, status, total_cents, created_at
FROM bench.orders_plain WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20 \g /dev/null
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT id, status, total_cents, created_at
FROM bench.orders_plain WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20;

-- ---------------------------------------------------------------------------
-- 3. Q2 · Chiffre d'affaires paye d'un mois (reporting, Vue d'ensemble)
-- ---------------------------------------------------------------------------
\echo
\echo '#### Q2 table monolithique SANS index sur created_at'
SELECT count(*), sum(total_cents)
FROM bench.orders_plain
WHERE status = 'PAID'
  AND created_at >= '2026-03-01 00:00:00+00' AND created_at < '2026-04-01 00:00:00+00' \g /dev/null
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT count(*), sum(total_cents)
FROM bench.orders_plain
WHERE status = 'PAID'
  AND created_at >= '2026-03-01 00:00:00+00' AND created_at < '2026-04-01 00:00:00+00';

-- Meme index que idx_orders_created dans 02-tables.sql
CREATE INDEX idx_bench_created ON bench.orders_plain (created_at DESC);
ANALYZE bench.orders_plain;

\echo
\echo '#### Q2 table monolithique AVEC index sur created_at'
SELECT count(*), sum(total_cents)
FROM bench.orders_plain
WHERE status = 'PAID'
  AND created_at >= '2026-03-01 00:00:00+00' AND created_at < '2026-04-01 00:00:00+00' \g /dev/null
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT count(*), sum(total_cents)
FROM bench.orders_plain
WHERE status = 'PAID'
  AND created_at >= '2026-03-01 00:00:00+00' AND created_at < '2026-04-01 00:00:00+00';

-- ---------------------------------------------------------------------------
-- 4. Meme table partitionnee par mois (RANGE sur created_at)
-- ---------------------------------------------------------------------------
-- La cle de partition doit faire partie de la cle primaire : (id, created_at).
CREATE TABLE bench.orders_part (
  id BIGINT NOT NULL,
  customer_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('PENDING','PAID','PAYMENT_FAILED','PREPARING','SHIPPED','DELIVERED','CANCELLED')
  ),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- Cree la partition mensuelle si elle manque. A appeler chaque mois
-- (pg_cron ou tache planifiee) pour preparer le mois suivant.
CREATE FUNCTION bench.ensure_orders_partition(p_month DATE) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  first_day DATE := date_trunc('month', p_month)::date;
  part_name TEXT := format('orders_part_%s', to_char(first_day, 'YYYY_MM'));
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS bench.%I PARTITION OF bench.orders_part
       FOR VALUES FROM (%L) TO (%L)',
    part_name, first_day::timestamp AT TIME ZONE 'UTC',
    (first_day + interval '1 month')::timestamp AT TIME ZONE 'UTC');
  RETURN part_name;
END $$;

SELECT count(bench.ensure_orders_partition(m::date)) AS partitions_mensuelles
FROM generate_series(date '2025-01-01', date '2026-12-01', interval '1 month') AS m;
-- Filet de securite : une ligne hors des mois prevus ne fait pas echouer l'insertion.
CREATE TABLE bench.orders_part_default PARTITION OF bench.orders_part DEFAULT;

INSERT INTO bench.orders_part SELECT id, customer_id, status, total_cents, created_at FROM bench.orders_plain;
-- Un index declare sur la table mere est cree sur chaque partition.
CREATE INDEX idx_bench_part_customer_created ON bench.orders_part (customer_id, created_at DESC);
ANALYZE bench.orders_part;

\echo
\echo '#### Controle : meme contenu dans les deux tables'
SELECT (SELECT count(*) FROM bench.orders_plain) AS plain,
       (SELECT count(*) FROM bench.orders_part) AS partitionnee,
       (SELECT count(*) FROM bench.orders_part_default) AS hors_partition;

\echo
\echo '#### Q2 table PARTITIONNEE : une seule partition lue (partition pruning)'
SELECT count(*), sum(total_cents)
FROM bench.orders_part
WHERE status = 'PAID'
  AND created_at >= '2026-03-01 00:00:00+00' AND created_at < '2026-04-01 00:00:00+00' \g /dev/null
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT count(*), sum(total_cents)
FROM bench.orders_part
WHERE status = 'PAID'
  AND created_at >= '2026-03-01 00:00:00+00' AND created_at < '2026-04-01 00:00:00+00';

\echo
\echo '#### Q1 table PARTITIONNEE sans filtre de date : toutes les partitions sont visitees'
SELECT id, status, total_cents, created_at
FROM bench.orders_part WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20 \g /dev/null
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT id, status, total_cents, created_at
FROM bench.orders_part WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 20;

-- ---------------------------------------------------------------------------
-- 5. Archivage d'un mois ancien : DELETE contre DETACH + DROP
-- ---------------------------------------------------------------------------
\echo
\echo '#### Archivage de janvier 2025'
\timing on
DELETE FROM bench.orders_plain
WHERE created_at >= '2025-01-01 00:00:00+00' AND created_at < '2025-02-01 00:00:00+00';
ALTER TABLE bench.orders_part DETACH PARTITION bench.orders_part_2025_01;
DROP TABLE bench.orders_part_2025_01;
\timing off

\echo
\echo '#### Taille des structures'
SELECT 'orders_plain (table + 3 index)' AS objet, pg_size_pretty(pg_total_relation_size('bench.orders_plain')) AS taille
UNION ALL
SELECT 'orders_part (partitions + index)',
       pg_size_pretty(sum(pg_total_relation_size(inhrelid)))
FROM pg_inherits WHERE inhparent = 'bench.orders_part'::regclass;
