'use strict';

const http = require('node:http');
const { poolFor, transaction } = require('../shared/pool');
const { error, send, json, internal, positiveInt, failure, equalSecret } = require('../shared/http');
const { traced } = require('../shared/telemetry');

const service = 'payments-service';
const pool = poolFor(service);
const columns = 'id, order_id, amount_cents, status, operator_id, created_at';

async function settle(body) {
  const orderId = positiveInt(body.order_id, 'order_id');
  const amount = positiveInt(body.amount_cents, 'amount_cents');
  const operatorId = positiveInt(body.operator_id, 'operator_id');
  const status = body.decision;
  if (!['APPROVED', 'REJECTED'].includes(status)) throw error(400, 'Décision inconnue.');
  const key = `checkout-v1:${orderId}`;

  return transaction(pool, async (db) => {
    await db.query(`INSERT INTO payments.payments (order_id, idempotency_key, amount_cents, status, operator_id)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT (idempotency_key) DO NOTHING`,
    [orderId, key, amount, status, operatorId]);
    const result = await db.query(`SELECT ${columns} FROM payments.payments WHERE idempotency_key = $1`, [key]);
    const payment = result.rows[0];
    if (payment.order_id !== orderId || payment.amount_cents !== amount ||
        payment.status !== status || payment.operator_id !== operatorId) {
      throw error(409, 'Une autre décision de paiement a déjà été enregistrée.');
    }
    return payment;
  });
}

const server = http.createServer(traced(service, async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && path === '/internal/settle') {
      if (!equalSecret(req.headers['x-market-payment'], process.env.MARKET_PAYMENT_TOKEN)) {
        throw error(403, 'Compte technique Paiement requis.');
      }
      return send(res, 200, await settle(await json(req)));
    }
    if (req.method !== 'GET') throw error(405, 'Méthode indisponible.');
    if (path === '/health') {
      await pool.query('SELECT 1');
      return send(res, 200, { service, status: 'ok', database: 'market_db' });
    }
    if (process.env.MARKET_INTERNAL_TOKEN) internal(req);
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
    return send(res, 200, rows[0]);
  } catch (issue) {
    failure(res, service, issue);
  }
}));

server.listen(3000, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => pool.end()));
