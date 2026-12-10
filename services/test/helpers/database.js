'use strict';

// Connexions à la base PostgreSQL de test, une par rôle SQL de service.
// Sans MARKET_TEST_PG_PORT, les tests d'intégration sont ignorés (voir scripts/test_services.py).
const { Pool } = require('pg');

const port = Number(process.env.MARKET_TEST_PG_PORT);
const configured = Number.isInteger(port) && port > 0;

function pool(user, password) {
  return new Pool({
    host: process.env.MARKET_TEST_PG_HOST || '127.0.0.1', port, database: 'market_db', user, password, max: 4,
  });
}

function connect() {
  if (!configured) return null;
  return {
    orders: pool('orders_svc', process.env.MARKET_TEST_ORDERS_PASSWORD),
    payments: pool('payments_svc', process.env.MARKET_TEST_PAYMENTS_PASSWORD),
    auth: pool('auth_svc', process.env.MARKET_TEST_AUTH_PASSWORD),
    async end() { await Promise.all([this.orders.end(), this.payments.end(), this.auth.end()]); },
  };
}

const skip = configured ? false : 'base PostgreSQL de test absente (lancer scripts/test_services.py)';

module.exports = { connect, skip };
