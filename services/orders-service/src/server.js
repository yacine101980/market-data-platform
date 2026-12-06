'use strict';

const http = require('node:http');
const { poolFor } = require('../shared/pool');
const { error, send, json, internal, positiveInt, failure } = require('../shared/http');
const { createOrder, choosePayment, advanceCheckout, ordersView, health, recentAlerts } = require('./checkout');
const { draftId, touchDraft, expireDrafts, refreshAfter } = require('./drafts');
const { traced } = require('../shared/telemetry');

const service = 'orders-service';
const pool = poolFor(service);
const enabled = Boolean(process.env.MARKET_INTERNAL_TOKEN);
const routes = {
  '/customers': 'SELECT id, name, email FROM orders.customers ORDER BY id LIMIT 30',
  '/orders': 'SELECT * FROM orders.orders ORDER BY id DESC LIMIT 30',
  '/summary': 'SELECT (SELECT COUNT(*) FROM orders.customers) AS customers, (SELECT COUNT(*) FROM orders.orders) AS orders',
};

function actor(req) {
  return positiveInt(Number(req.headers['x-market-actor']), 'operator_id');
}

const server = http.createServer(traced(service, async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/health' && req.method === 'GET') {
      await pool.query('SELECT 1');
      return send(res, 200, { service, status: 'ok', database: 'market_db' });
    }
    if (enabled || path.startsWith('/v1/') || path.startsWith('/internal/')) internal(req);
    if (req.method === 'GET' && path === '/') return send(res, 200, { service, routes: ['/health', ...Object.keys(routes)] });
    if (req.method === 'GET' && Object.hasOwn(routes, path)) {
      const { rows } = await pool.query(routes[path]);
      return send(res, 200, { service, count: rows.length, data: rows });
    }
    if (req.method === 'GET' && path === '/internal/health') return send(res, 200, await health(pool));
    if (req.method === 'GET' && path === '/v1/order-alerts') return send(res, 200, { data: await recentAlerts(pool) });
    if (req.method === 'GET' && path === '/v1/orders') return send(res, 200, { data: await ordersView(pool) });
    if (req.method === 'POST' && path === '/v1/orders') {
      const id = await createOrder(pool, await json(req), actor(req));
      return send(res, 202, await ordersView(pool, id));
    }
    const heartbeat = /^\/v1\/order-drafts\/([^/]+)\/heartbeat$/.exec(path);
    if (req.method === 'POST' && heartbeat) {
      if (Object.keys(await json(req, 128)).length) throw error(400, 'Le panier attend un objet JSON vide.');
      await touchDraft(pool, draftId(heartbeat[1]), actor(req));
      return send(res, 200, { refresh_after_seconds: refreshAfter });
    }
    const match = /^\/v1\/orders\/([1-9][0-9]{0,9})(\/payment)?$/.exec(path);
    if (match) {
      const id = positiveInt(Number(match[1]), 'order_id');
      if (req.method === 'GET' && !match[2]) return send(res, 200, await ordersView(pool, id));
      if (req.method === 'POST' && match[2]) {
        const { decision } = await json(req);
        await choosePayment(pool, id, decision, actor(req));
        return send(res, 202, await ordersView(pool, id));
      }
      throw error(405, 'Méthode indisponible.');
    }
    throw error(404, 'Route inconnue.');
  } catch (issue) {
    failure(res, service, issue);
  }
}));

let stop = false;
let timer;
let transition = Promise.resolve();
function work() {
  transition = advanceCheckout(pool)
    .then(async (advanced) => {
      await expireDrafts(pool);
      return advanced;
    })
    .catch((issue) => {
      console.error(JSON.stringify({ service, level: 'error', code: 'checkout_worker_unavailable', database_code: issue.code }));
      return false;
    })
    .then((advanced) => {
      if (!stop) timer = setTimeout(work, advanced ? 20 : 1000);
    });
}

server.listen(3000, '0.0.0.0', () => { if (enabled) work(); });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stop = true;
    clearTimeout(timer);
    server.close(async () => { await transition; await pool.end(); });
  });
}
