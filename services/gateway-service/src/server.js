'use strict';

const http = require('node:http');
const { createConnection } = require('node:net');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { parse, Kind } = require('graphql');
const { error, send, json, failure } = require('../shared/http');
const { verify, lifetimeSeconds } = require('../shared/session');
const { traced, traceHeaders, traceId } = require('../shared/telemetry');
const { formatMetrics } = require('./metrics');

const service = 'market-gateway';
const token = process.env.MARKET_INTERNAL_TOKEN;
const secret = process.env.MARKET_SESSION_SECRET;
if (!token || token.length < 32 || !secret || secret.length < 32 || token === secret) {
  throw new Error('MARKET_INTERNAL_TOKEN et MARKET_SESSION_SECRET doivent être distincts et avoir au moins 32 caractères.');
}

const cookie = 'market_session';
const secure = process.env.MARKET_COOKIE_SECURE === 'true';
const orders = 'http://orders-service:3000';
const payments = 'http://payments-service:3000';
const auth = 'http://auth-service:3000';
const inventory = 'http://inventory-service:3000';
const analytics = 'http://analytics-service:3000';
const catalogue = 'http://catalog-service:3000';
const publicDir = path.resolve(__dirname, '../public');
const admin = 'admin';
const cashier = [admin, 'cashier'];
const orderReaders = [...cashier, 'analyst', 'logistics'];
const stockManagers = [admin, 'logistics', 'catalog_manager'];
const observers = [admin, 'analyst', 'logistics'];
const catalogueManagers = [admin, 'catalog_manager'];
const appRoles = [admin, 'cashier', 'analyst', 'logistics', 'catalog_manager'];
const metrics = new Map();
const loginLimits = new Map();
const actorLimits = new Map();

const routes = [
  { method: 'GET', path: /^\/orders-api\/summary$/, target: orders, prefix: '/orders-api', roles: appRoles, name: 'commandes.synthese' },
  { method: 'GET', path: /^\/orders-api\/v1\/order-alerts$/, target: orders, prefix: '/orders-api', roles: appRoles, name: 'commandes.alertes' },
  { method: 'GET', path: /^\/orders-api\/customers$/, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.clients' },
  { method: 'GET', path: /^\/orders-api\/v1\/orders(?:\/[1-9][0-9]{0,9})?$/, target: orders, prefix: '/orders-api', roles: orderReaders, name: 'commandes.lecture' },
  { method: 'POST', path: /^\/orders-api\/v1\/order-drafts\/[0-9a-f-]{36}\/heartbeat$/i, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.panier' },
  { method: 'POST', path: /^\/orders-api\/v1\/orders$/, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.creation' },
  { method: 'POST', path: /^\/orders-api\/v1\/orders\/[1-9][0-9]{0,9}\/payment$/, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.reglement' },
  { method: 'GET', path: /^\/payments-api\/v1\/payments\/[1-9][0-9]{0,9}$/, target: payments, prefix: '/payments-api', roles: cashier, name: 'paiements.lecture' },
  { method: 'GET', path: /^\/api\/(?:warehouses|stock|v1\/stock\/availability)$/, target: inventory, prefix: '/api', roles: appRoles, name: 'logistique.lecture' },
  { method: 'POST', path: /^\/api\/v1\/stock\/adjust$/, target: inventory, prefix: '/api', roles: stockManagers, name: 'logistique.ajustement' },
  { method: 'POST', path: /^\/catalog-api\/graphql$/, target: catalogue, prefix: '/catalog-api', roles: appRoles, name: 'catalogue.graphql' },
  { method: 'GET', path: /^\/analytics-api\/v1\/dashboard\/(?:summary|sales)$/, target: analytics, prefix: '/analytics-api', roles: appRoles, name: 'analytics.lecture' },
];

function authorize(user, roles) {
  if (!user) throw error(401, 'Connexion requise.');
  if (!roles.some((role) => user.roles.includes(role))) throw error(403, 'Accès refusé pour ce rôle.');
}

function userFrom(req) {
  const session = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookie}=`));
  return verify(session?.slice(cookie.length + 1), secret);
}

function sessionCookie(value, duration) {
  return `${cookie}=${value}; Path=/; Max-Age=${duration}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

function checkOrigin(req) {
  if (!req.headers.origin && !req.headers['sec-fetch-site']) return;
  const expected = process.env.MARKET_PUBLIC_ORIGIN || `${secure ? 'https' : 'http'}://${req.headers.host}`;
  if (req.headers.origin !== expected || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
    throw error(403, 'Origine de la requête refusée.');
  }
}

function limitRequest(buckets, key, max) {
  const now = Date.now();
  for (const [id, record] of buckets) if (now >= record.until) buckets.delete(id);
  if (!buckets.has(key)) {
    if (buckets.size >= 1000) throw error(429, 'Trop de requêtes.');
    buckets.set(key, { attempts: 0, until: now + 60000 });
  }
  if (++buckets.get(key).attempts > max) throw error(429, 'Trop de requêtes.');
}

async function upstream(origin, suffix, requestId, options = {}) {
  const headers = { 'x-request-id': requestId, ...traceHeaders() };
  if ([orders, payments, auth].includes(origin)) headers['x-market-internal'] = token;
  if (origin === orders && options.user) headers['x-market-actor'] = String(options.user.id);
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(new URL(suffix, origin), {
    method: options.body === undefined ? 'GET' : 'POST', headers, redirect: 'error',
    body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: AbortSignal.timeout(options.timeout || 7000),
  });
}

function catalogueAccess(body, user) {
  if (typeof body.query !== 'string') throw error(400, 'Requête GraphQL requise.');
  let document;
  try { document = parse(body.query, { maxTokens: 1400 }); }
  catch { throw error(400, 'Requête GraphQL invalide.'); }
  const operations = document.definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  if (operations.length !== 1 || operations[0].operation === 'subscription') throw error(400, 'Une seule opération est attendue.');
  if (operations[0].operation === 'mutation') authorize(user, catalogueManagers);
}

function kafkaHealth() {
  return new Promise((resolve) => {
    const socket = createConnection({ host: 'kafka', port: 19092, timeout: 2000 });
    const finish = (healthy) => { socket.destroy(); resolve(healthy); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

async function observe(requestId) {
  const checks = [
    ['Authentification', auth, '/health'], ['Commandes', orders, '/internal/health'],
    ['Paiement', payments, '/health'], ['Stock', inventory, '/health'],
    ['Catalogue', catalogue, '/graphql', { query: 'query CatalogHealth { product(product_id: 1) { product_id } }' }],
    ['SILO', 'http://minio:9000', '/minio/health/ready'],
    ['Spark', 'http://spark-stream:4040', '/api/v1/applications'],
    ['Spark / Delta Stock', analytics, '/v1/dashboard/summary'],
    ['Spark / Delta Ventes', analytics, '/v1/dashboard/sales'],
    ['Kafka'],
  ];
  const services = await Promise.all(checks.map(async ([name, origin, suffix, body]) => {
    const started = Date.now();
    let status = 'unavailable';
    let details;
    try {
      if (name === 'Kafka') {
        status = await kafkaHealth() ? 'reachable' : 'unavailable';
      } else {
        const result = await upstream(origin, suffix, requestId, { body, timeout: 3500 });
        if (result.ok) status = 'ok';
        if (result.ok && name === 'Commandes') {
          details = await result.json();
          if (details.saga_retries || details.oldest_pending_seconds > 30 ||
              Object.values(details.circuits).some((state) => state !== 'closed')) status = 'degraded';
        } else if (result.ok && name === 'Spark / Delta Ventes') {
          if ((await result.json()).status !== 'ready') status = 'degraded';
        } else if (result.ok && name === 'Catalogue') {
          const graphql = await result.json();
          if (!graphql.data || graphql.errors?.length) status = 'degraded';
        } else if (result.ok && name === 'Spark') {
          if (!(await result.json()).length) status = 'degraded';
        } else {
          await result.body?.cancel();
        }
      }
    } catch { status = 'unavailable'; }
    return { name, status, duration_ms: Date.now() - started, details };
  }));
  return { checked_at: new Date().toISOString(), services, traffic: Object.fromEntries(metrics) };
}

const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
async function staticFile(res, pathname) {
  if (pathname !== '/' && !/^\/(?:assets\/)?[a-zA-Z0-9_.-]+\.(?:js|css|svg|png|ico|woff2)$/.test(pathname)) {
    throw error(404, 'Page inconnue.');
  }
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  try {
    const body = await readFile(path.join(publicDir, file));
    res.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)], 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch (issue) {
    if (issue.code === 'ENOENT') throw error(404, 'Page inconnue.');
    throw issue;
  }
}

const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, traced(service, async (req, res) => {
  const requestId = randomUUID();
  const trace_id = traceId();
  const started = Date.now();
  let label = 'autres';
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.on('finish', () => {
    if (label === 'statique') return;
    const entry = metrics.get(label) || { requests: 0, errors: 0, server_errors: 0, latency_total_ms: 0 };
    const duration = Date.now() - started;
    entry.requests++;
    entry.errors += Number(res.statusCode >= 400);
    entry.server_errors += Number(res.statusCode >= 500);
    entry.latency_total_ms += duration;
    metrics.set(label, entry);
    console.log(JSON.stringify({ service, request_id: requestId, trace_id, route: label, status: res.statusCode, duration_ms: duration }));
  });

  try {
    const pathname = new URL(req.url, 'http://market').pathname;
    if (req.method === 'POST') checkOrigin(req);
    if (req.method === 'GET' && pathname === '/health') return send(res, 200, { service, status: 'ok' });
    if (req.method === 'POST' && pathname === '/session/login') {
      label = 'session.connexion';
      limitRequest(loginLimits, req.socket.remoteAddress, 12);
      const { email, password } = await json(req, 2048);
      const result = await upstream(auth, '/internal/login', requestId, { body: { email, password } });
      if (!result.ok) return send(res, result.status, await result.json());
      const { token: session } = await result.json();
      const user = verify(session, secret);
      authorize(user, appRoles);
      return send(res, 200, user, { 'Set-Cookie': sessionCookie(session, lifetimeSeconds) });
    }
    if (req.method === 'POST' && pathname === '/session/logout') {
      return send(res, 200, { status: 'ok' }, { 'Set-Cookie': sessionCookie('', 0) });
    }
    const user = userFrom(req);
    if (user) limitRequest(actorLimits, user.id, 180);
    if (req.method === 'GET' && pathname === '/session') {
      authorize(user, appRoles);
      return send(res, 200, user);
    }
    if (req.method === 'GET' && pathname === '/observability-api/status') {
      label = 'observabilite';
      authorize(user, observers);
      return send(res, 200, await observe(requestId));
    }
    const route = routes.find((entry) => req.method === entry.method && entry.path.test(pathname));
    if (route) {
      label = route.name;
      authorize(user, route.roles);
      let body = req.method === 'POST' ? await json(req) : undefined;
      if (route.target === catalogue) {
        catalogueAccess(body, user);
        body = { query: body.query, operationName: body.operationName, variables: body.variables };
      }
      const result = await upstream(route.target, pathname.slice(route.prefix.length), requestId, { body, user });
      return send(res, result.status, await result.json());
    }
    if (req.method !== 'GET') throw error(404, 'Route inconnue.');
    label = 'statique';
    await staticFile(res, pathname);
  } catch (issue) {
    failure(res, service, issue);
  }
}, { trustParent: false }));

const metricsServer = http.createServer(async (req, res) => {
  if (req.method !== 'GET' || req.url !== '/metrics') return send(res, 404, { error: 'Route inconnue.' });
  try {
    const body = await formatMetrics(await observe(randomUUID()));
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(body);
  } catch (issue) {
    failure(res, service, issue);
  }
});

server.listen(3000, '0.0.0.0');
if (process.env.MARKET_MONITORING === 'true') metricsServer.listen(9464, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(); metricsServer.close(); });
