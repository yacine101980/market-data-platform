'use strict';

const http = require('node:http');
const { createConnection } = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { parse, Kind } = require('graphql');
const { error, send, json, failure } = require('../shared/http');
const { bulkhead, limits } = require('../shared/bulkhead');
const { inspect, lifetimeSeconds, refreshLifetimeSeconds } = require('../shared/session');
const {
  cashier, orderReaders, stockManagers, observers, catalogueManagers, appRoles, catalogueReaders, admins,
  authorize, bearer, readCookie, denialLog,
} = require('./access');
const { traced, traceHeaders, traceId } = require('../shared/telemetry');
const { formatMetrics, monitoringState } = require('./metrics');

const service = 'market-gateway';
const token = process.env.MARKET_INTERNAL_TOKEN;
const secret = process.env.MARKET_SESSION_SECRET;
if (!token || token.length < 32 || !secret || secret.length < 32 || token === secret) {
  throw new Error('MARKET_INTERNAL_TOKEN et MARKET_SESSION_SECRET doivent être distincts et avoir au moins 32 caractères.');
}

const cookie = 'market_session';
const refreshCookie = 'market_refresh';
const secure = process.env.MARKET_COOKIE_SECURE === 'true';
const orders = 'http://orders-service:3000';
const payments = 'http://payments-service:3000';
const auth = 'http://auth-service:3000';
const inventory = 'http://inventory-service:3000';
const analytics = 'http://analytics-service:3000';
const catalogue = 'http://catalog-service:3000';
const publicDir = path.resolve(__dirname, '../public');
const metrics = new Map();
const loginLimits = new Map();
const refreshLimits = new Map();
const actorLimits = new Map();
const publicLimits = new Map();
const sessionRoles = [...appRoles, 'customer'];

const routes = [
  { method: 'GET', path: /^\/orders-api\/summary$/, target: orders, prefix: '/orders-api', roles: appRoles, name: 'commandes.synthese' },
  { method: 'GET', path: /^\/orders-api\/v1\/order-alerts$/, target: orders, prefix: '/orders-api', roles: appRoles, name: 'commandes.alertes' },
  { method: 'GET', path: /^\/orders-api\/customers$/, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.clients' },
  { method: 'GET', path: /^\/orders-api\/v1\/orders(?:\/[1-9][0-9]{0,9})?$/, target: orders, prefix: '/orders-api', roles: [...orderReaders, 'customer'], name: 'commandes.lecture' },
  { method: 'POST', path: /^\/orders-api\/v1\/order-drafts\/[0-9a-f-]{36}\/heartbeat$/i, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.panier' },
  { method: 'POST', path: /^\/orders-api\/v1\/orders$/, target: orders, prefix: '/orders-api', roles: [...cashier, 'customer'], name: 'commandes.creation' },
  { method: 'POST', path: /^\/orders-api\/v1\/orders\/[1-9][0-9]{0,9}\/payment$/, target: orders, prefix: '/orders-api', roles: cashier, name: 'commandes.reglement' },
  { method: 'GET', path: /^\/payments-api\/v1\/payments\/[1-9][0-9]{0,9}$/, target: payments, prefix: '/payments-api', roles: cashier, name: 'paiements.lecture' },
  { method: 'GET', path: /^\/api\/(?:warehouses|stock|v1\/stock\/availability)$/, target: inventory, prefix: '/api', roles: appRoles, name: 'logistique.lecture' },
  { method: 'POST', path: /^\/api\/v1\/stock\/adjust$/, target: inventory, prefix: '/api', roles: stockManagers, name: 'logistique.ajustement' },
  { method: 'POST', path: /^\/catalog-api\/graphql$/, target: catalogue, prefix: '/catalog-api', roles: catalogueReaders, name: 'catalogue.graphql' },
  { method: 'GET', path: /^\/analytics-api\/v1\/dashboard\/(?:summary|sales)$/, target: analytics, prefix: '/analytics-api', roles: appRoles, name: 'analytics.lecture' },
  { method: 'GET', path: /^\/v1\/admin\/users$/, target: auth, prefix: '/v1', upstreamPrefix: '/internal', roles: admins, name: 'admin.utilisateurs.lecture' },
  { method: 'POST', path: /^\/v1\/admin\/users$/, target: auth, prefix: '/v1', upstreamPrefix: '/internal', roles: admins, name: 'admin.utilisateurs.creation' },
  { method: 'POST', path: /^\/v1\/admin\/roles$/, target: auth, prefix: '/v1', upstreamPrefix: '/internal', roles: admins, name: 'admin.roles' },
];

function cookieHeader(name, value, duration) {
  return `${name}=${value}; Path=/; Max-Age=${duration}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

function sessionCookies(grant) {
  return [cookieHeader(cookie, grant.access_token, lifetimeSeconds), cookieHeader(refreshCookie, grant.refresh_token, refreshLifetimeSeconds)];
}

const clearedCookies = [cookieHeader(cookie, '', 0), cookieHeader(refreshCookie, '', 0)];

// Plusieurs requêtes de l'interface peuvent arriver ensemble juste après l'expiration du jeton d'accès.
// Un seul échange est fait par jeton de renouvellement ; les requêtes simultanées partagent son résultat,
// sinon la deuxième présenterait un jeton déjà remplacé et la session serait révoquée.
const refreshes = new Map();
function refreshOnce(refresh, requestId) {
  const key = createHash('sha256').update(refresh).digest('hex');
  const now = Date.now();
  for (const [id, entry] of refreshes) if (now >= entry.until) refreshes.delete(id);
  if (!refreshes.has(key)) {
    if (refreshes.size >= 1000) throw error(429, 'Trop de requêtes.');
    const pending = upstream(auth, '/internal/refresh', requestId, { body: { refresh_token: refresh } })
      .then(async (result) => (result.ok ? result.json() : null))
      .catch(() => null);
    refreshes.set(key, { pending, until: now + 30000 });
  }
  return refreshes.get(key).pending;
}

// Identité de l'appelant : jeton Bearer (clients d'API) ou cookie de session (interface React).
// Avec le cookie, un jeton d'accès expiré est renouvelé de façon transparente grâce au cookie de renouvellement.
async function identify(req, res, requestId) {
  const supplied = bearer(req);
  if (supplied !== undefined) return { ...inspect(supplied, secret), source: 'bearer', accessToken: supplied };
  const identity = inspect(readCookie(req, cookie), secret);
  if (identity.user || identity.reason === 'invalid') return { ...identity, source: 'cookie', accessToken: readCookie(req, cookie) };
  const refresh = readCookie(req, refreshCookie);
  if (!refresh) return { ...identity, source: 'cookie', accessToken: readCookie(req, cookie) };
  const grant = await refreshOnce(refresh, requestId);
  const renewed = grant && inspect(grant.access_token, secret);
  if (!renewed?.user) {
    res.setHeader('Set-Cookie', clearedCookies);
    return { reason: identity.reason === 'expired' ? 'refresh_failed' : identity.reason, source: 'cookie' };
  }
  res.setHeader('Set-Cookie', sessionCookies(grant));
  return { user: renewed.user, source: 'cookie', renewed: true, accessToken: grant.access_token };
}

async function forward(res, result) {
  return send(res, result.status, await result.json());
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
  if ([orders, payments, auth, inventory, catalogue, analytics].includes(origin)) headers['x-market-internal'] = token;
  if ([orders, auth].includes(origin) && options.user) headers['x-market-actor'] = String(options.user.id);
  if ([orders, payments, auth, inventory, catalogue, analytics].includes(origin) && options.accessToken) {
    headers.Authorization = 'Bearer ' + options.accessToken;
  }
  if (origin === analytics && options.monitor) {
    headers['x-market-monitor'] = '1';
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return compartment(origin).run(() => fetch(new URL(suffix, origin), {
    method: options.body === undefined ? 'GET' : 'POST', headers, redirect: 'error',
    body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: AbortSignal.timeout(options.timeout || 7000),
  }));
}

// Un compartiment (bulkhead) par service appelé : un Catalogue lent ne prend pas les places de Commandes ou de Stock.
const compartmentLimits = limits('MARKET_BULKHEAD', { limit: 16, queue: 32, waitMs: 1000 });
const compartmentNames = new Map([[orders, 'Commandes'], [payments, 'Paiement'], [auth, 'Authentification'], [inventory, 'Stock'],
  [catalogue, 'Catalogue'], [analytics, 'Analytics'], ['http://minio:9000', 'SILO'], ['http://spark-stream:4040', 'Spark']]);
const compartments = new Map();
function compartment(origin) {
  if (!compartments.has(origin)) compartments.set(origin, bulkhead(compartmentNames.get(origin) || origin, compartmentLimits));
  return compartments.get(origin);
}

function catalogueAccess(body, identity) {
  if (typeof body.query !== 'string') throw error(400, 'Requête GraphQL requise.');
  let document;
  try { document = parse(body.query, { maxTokens: 1400 }); }
  catch { throw error(400, 'Requête GraphQL invalide.'); }
  const operations = document.definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  if (operations.length !== 1 || operations[0].operation === 'subscription') throw error(400, 'Une seule opération est attendue.');
  if (operations[0].operation === 'mutation') authorize(identity, catalogueManagers);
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
        const result = await upstream(origin, suffix, requestId, { body, timeout: 3500, monitor: true });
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
  return { checked_at: new Date().toISOString(), services, traffic: Object.fromEntries(metrics),
    bulkheads: [...compartments.values()].map((entry) => entry.stats()) };
}

const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
async function staticFile(res, pathname) {
  const pages = ['/', '/admin', '/login', '/cart', '/my-orders'];
  if (!pages.includes(pathname) && !/^\/(?:assets\/)?[a-zA-Z0-9_.-]+\.(?:js|css|svg|png|ico|woff2)$/.test(pathname)) {
    throw error(404, 'Page inconnue.');
  }
  const file = pages.includes(pathname) ? 'index.html' : pathname.slice(1);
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
  let identity;
  let denial;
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
    if (res.statusCode === 401 || res.statusCode === 403) {
      console.warn(denialLog(service, { status: res.statusCode, identity, method: req.method, path: new URL(req.url, 'http://market').pathname,
        route: label, reason: denial || 'upstream', requestId }));
    }
  });

  try {
    const pathname = new URL(req.url, 'http://market').pathname;
    if (req.method === 'POST') checkOrigin(req);
    if (req.method === 'GET' && pathname === '/health') return send(res, 200, { service, status: 'ok' });
    if (req.method === 'POST' && (pathname === '/session/login' || pathname === '/v1/auth/login')) {
      label = pathname === '/session/login' ? 'session.connexion' : 'auth.connexion';
      limitRequest(loginLimits, req.socket.remoteAddress, 12);
      const { email, password } = await json(req, 2048);
      const result = await upstream(auth, '/internal/login', requestId, { body: { email, password } });
      if (!result.ok) { denial = 'bad_credentials'; return forward(res, result); }
      const grant = await result.json();
      identity = inspect(grant.access_token, secret);
      // Clients d'API (curl, Postman, autre service) : jetons renvoyés dans le corps, à envoyer en « Authorization: Bearer ».
      if (pathname === '/v1/auth/login') return send(res, 200, grant);
      // Interface React : jetons posés en cookies HttpOnly ; le compte technique n'ouvre pas l'interface.
      if (!identity.user?.roles.some((role) => sessionRoles.includes(role))) {
        await upstream(auth, '/internal/logout', requestId, { body: { refresh_token: grant.refresh_token } }).catch(() => {});
        authorize(identity, sessionRoles);
      }
      return send(res, 200, identity.user, { 'Set-Cookie': sessionCookies(grant) });
    }
    if (req.method === 'POST' && pathname === '/v1/auth/refresh') {
      label = 'auth.renouvellement';
      limitRequest(refreshLimits, req.socket.remoteAddress, 30);
      const { refresh_token: refresh } = await json(req, 2048);
      const result = await upstream(auth, '/internal/refresh', requestId, { body: { refresh_token: refresh } });
      if (!result.ok) denial = 'refresh_rejected';
      return forward(res, result);
    }
    if (req.method === 'POST' && (pathname === '/session/logout' || pathname === '/v1/auth/logout')) {
      label = 'session.deconnexion';
      const refresh = pathname === '/session/logout' ? readCookie(req, refreshCookie) : (await json(req, 2048)).refresh_token;
      if (refresh) await upstream(auth, '/internal/logout', requestId, { body: { refresh_token: refresh } }).catch(() => {});
      return send(res, 200, { status: 'ok' }, pathname === '/session/logout' ? { 'Set-Cookie': clearedCookies } : {});
    }
    if (req.method === 'GET' && pathname === '/public/catalog') {
      label = 'catalogue.public';
      limitRequest(publicLimits, req.socket.remoteAddress, 180);
      const result = await upstream(catalogue, '/graphql', requestId, {
        body: {
          query: 'query { products { product_id name category price_cents description } }'
        }
      });
      return forward(res, result);
    }

    identity = await identify(req, res, requestId);
    const user = identity.user;
    if (user) limitRequest(actorLimits, user.id, 180);
    if (req.method === 'GET' && (pathname === '/session' || pathname === '/v1/auth/me')) {
      label = 'session';
      authorize(identity, pathname === '/session' ? sessionRoles : [...sessionRoles, 'service_account']);
      return send(res, 200, user);
    }
    if (req.method === 'GET' && pathname === '/observability-api/status') {
      label = 'observabilite';
      authorize(identity, observers);
      const [status, monitoring] = await Promise.all([observe(requestId), monitoringState()]);
      return send(res, 200, { ...status, ...monitoring });
    }
    const route = routes.find((entry) => req.method === entry.method && entry.path.test(pathname));
    if (route) {
      label = route.name;
      authorize(identity, route.roles);
      let body = req.method === 'POST' ? await json(req) : undefined;
      if (route.target === catalogue) {
        catalogueAccess(body, identity);
        body = { query: body.query, operationName: body.operationName, variables: body.variables };
      }
      const suffix = (route.upstreamPrefix || '') + pathname.slice(route.prefix.length);
      return forward(res, await upstream(route.target, suffix, requestId, { body, user, accessToken: identity.accessToken }));
    }
    if (req.method !== 'GET') throw error(404, 'Route inconnue.');
    label = 'statique';
    await staticFile(res, pathname);
  } catch (issue) {
    if (issue.status === 401 || issue.status === 403) {
      denial = issue.reason || 'refused';
      if (issue.status === 401) res.setHeader('WWW-Authenticate', `Bearer realm="market", error="${issue.reason === 'missing' ? 'invalid_request' : 'invalid_token'}"`);
    }
    failure(res, service, issue);
  }
}, { trustParent: false }));

const metricsServer = http.createServer(async (req, res) => {
  if (req.method !== 'GET' || req.url !== '/metrics') return send(res, 404, { error: 'Route inconnue.' });
  try {
    const body = await formatMetrics(observe(randomUUID()));
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(body);
  } catch (issue) {
    failure(res, service, issue);
  }
});

server.listen(3000, '0.0.0.0');
if (process.env.MARKET_MONITORING === 'true') metricsServer.listen(9464, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(); metricsServer.close(); });
