#!/usr/bin/env bash
set -euo pipefail
# L'image postgres appelle ce script uniquement a la premiere initialisation.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 \
  --set orders_pass="$ORDERS_DB_PASSWORD" \
  --set inventory_pass="$INVENTORY_DB_PASSWORD" \
  --set payments_pass="$PAYMENTS_DB_PASSWORD" \
  --set auth_pass="$AUTH_DB_PASSWORD" \
  --file /docker-entrypoint-initdb.d/01-init-roles.psql
