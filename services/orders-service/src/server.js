'use strict';

const http = require('node:http');
const { poolFor } = require('../shared/pool');
const { error, send, json, internal, positiveInt, failure } = require('../shared/http');
const { createOrder, choosePayment, advanceCheckout, ordersView, health, recentAlerts } = require('./checkout');
const { draftId, touchDraft, expireDrafts, refreshAfter } = require('./drafts');
const { traced } = require('../shared/telemetry');

const { inspect } = require('../shared/session');
const service = 'orders-service';

const staff = ['admin', 'cashier', 'analyst', 'logistics', 'catalog_manager'];
const readers = ['admin', 'cashier', 'analyst', 'logistics', 'service_account', 'customer'];
const writers = ['admin', 'cashier', 'customer'];

function authorizeUser(req, roles) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  const identity = inspect(match?.[1], process.env.MARKET_SESSION_SECRET);
  if (!identity.user) throw error(401, 'Connexion requise.');
  if (!identity.user.roles.some(role => roles.includes(role))) {
    throw error(403, 'Acces refuse pour ce role.');
  }
  return identity.user;
}

async function customerIdentity(user) {
  const result = await pool.query(
    'SELECT id FROM orders.customers WHERE auth_user_id = $1',
    [user.id]
  );
  if (!result.rowCount) throw error(403, 'Compte client non associe.');
  return result.rows[0].id;
}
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
      if (enabled) authorizeUser(req,
        path === '/customers' ? ['admin', 'cashier'] :
        path === '/orders' ? readers.filter(r => r !== 'customer') : staff);
      const { rows } = await pool.query(routes[path]);
      return send(res, 200, { service, count: rows.length, data: rows });
    }
    if (req.method === 'GET' && path === '/internal/health') return send(res, 200, await health(pool));
    if (req.method === 'GET' && path === '/v1/order-alerts') {
      authorizeUser(req, staff);
      return send(res, 200, { data: await recentAlerts(pool) });
    }
    if (req.method === 'GET' && path === '/v1/orders') {
      const user = authorizeUser(req, readers);
      const owner = user.roles.includes('customer') ? await customerIdentity(user) : null;
      return send(res, 200, { data: await ordersView(pool, null, owner) });
    }
    if (req.method === 'POST' && path === '/v1/orders') {
      const user = authorizeUser(req, writers);
      const body = await json(req);
      if (user.roles.includes('customer')) {
        const owner = await customerIdentity(user);
        if (body.customer_id !== undefined && body.customer_id !== owner) {
          throw error(403, 'Impossible de commander pour un autre client.');
        }
        if (body.draft_id !== undefined) throw error(403, 'Panier interne interdit.');
        body.customer_id = owner;
      }
      const id = await createOrder(pool, body, user.id);
      return send(res, 202, await ordersView(pool, id));
    }
    const heartbeat = /^\/v1\/order-drafts\/([^/]+)\/heartbeat$/.exec(path);
    if (req.method === 'POST' && heartbeat) {
      if (Object.keys(await json(req, 128)).length) throw error(400, 'Le panier attend un objet JSON vide.');
      const user = authorizeUser(req, ['admin', 'cashier']);
      await touchDraft(pool, draftId(heartbeat[1]), user.id);
      return send(res, 200, { refresh_after_seconds: refreshAfter });
    }
    const match = /^\/v1\/orders\/([1-9][0-9]{0,9})(\/payment)?$/.exec(path);
    if (match) {
      const id = positiveInt(Number(match[1]), 'order_id');
      if (req.method === 'GET' && !match[2]) {
        const user = authorizeUser(req, readers);
        const owner = user.roles.includes('customer') ? await customerIdentity(user) : null;
        return send(res, 200, await ordersView(pool, id, owner));
      }
      if (req.method === 'POST' && match[2]) {
        const { decision } = await json(req);
        const user = authorizeUser(req, ['admin', 'cashier']);
        await choosePayment(pool, id, decision, user.id);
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
