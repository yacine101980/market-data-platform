'use strict';

const http = require('node:http');
const { poolFor } = require('../shared/pool');
const { error, send, json, internal, positiveInt, failure, equalSecret } = require('../shared/http');
const { traced } = require('../shared/telemetry');
const { settle, columns, paymentLimit } = require('./settle');

const { authorizeUser } = require('../shared/user-access');
const service = 'payments-service';
const pool = poolFor(service);

const server = http.createServer(traced(service, async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && path === '/internal/settle') {
      if (!equalSecret(req.headers['x-market-payment'], process.env.MARKET_PAYMENT_TOKEN)) {
        throw error(403, 'Compte technique Paiement requis.');
      }
      return send(res, 200, await settle(pool, await json(req)));
    }
    if (req.method !== 'GET') throw error(405, 'Méthode indisponible.');
    if (path === '/health') {
      await pool.query('SELECT 1');
      return send(res, 200, { service, status: 'ok', database: 'market_db' });
    }
    if (process.env.MARKET_INTERNAL_TOKEN) {
      internal(req);
      authorizeUser(req, ['admin', 'cashier']);
    }
    if (path === '/') return send(res, 200, { service, routes: ['/health', '/summary'] });
    if (path === '/summary') {
      const { rows } = await pool.query('SELECT COUNT(*) AS payments FROM payments.payments');
      return send(res, 200, { service, count: rows.length, data: rows });
    }
    const orderId = /^\/v1\/payments\/([1-9][0-9]{0,9})$/.exec(path)?.[1];
    if (!orderId) throw error(404, 'Route inconnue.');
    internal(req);
    const { rows } = await pool.query(`SELECT ${columns} FROM payments.payments WHERE idempotency_key = $1`,
      [`checkout-v1:${positiveInt(Number(orderId), 'order_id')}`]);
    if (!rows.length) throw error(404, 'Paiement en attente.');
    return send(res, 200, { ...rows[0], limit_cents: paymentLimit() });
  } catch (issue) {
    failure(res, service, issue);
  }
}));

server.listen(3000, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => pool.end()));
