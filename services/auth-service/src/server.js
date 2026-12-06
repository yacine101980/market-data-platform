'use strict';

const http = require('node:http');
const { poolFor } = require('../shared/pool');
const { error, send, json, internal, failure } = require('../shared/http');
const { issue } = require('../shared/session');
const { emailAddress, verifyPassword } = require('./accounts');
const { traced } = require('../shared/telemetry');

const service = 'auth-service';
const pool = poolFor(service);
const secret = process.env.MARKET_SESSION_SECRET;
const routes = {
  '/roles': 'SELECT id, name FROM auth.roles ORDER BY id LIMIT 30',
  '/summary': 'SELECT (SELECT COUNT(*) FROM auth.roles) AS roles, (SELECT COUNT(*) FROM auth.users) AS users',
};

let activeLogins = 0;
async function login(req, res) {
  internal(req);
  if (!secret || secret.length < 32) throw error(503, 'Session non configurée.');
  const { email, password } = await json(req);
  if (typeof password !== 'string' || password.length > 128) throw error(401, 'Identifiants invalides.');
  if (activeLogins >= 4) throw error(429, 'Réessayer dans un instant.');
  activeLogins++;
  try {
    const result = await pool.query(`SELECT u.id, u.password_hash,
      array(SELECT r.name FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id
            WHERE ur.user_id = u.id ORDER BY r.name) AS roles
      FROM auth.users u WHERE u.email = $1 AND u.is_active`, [emailAddress(email)]);
    const user = result.rows[0];
    if (!await verifyPassword(password, user?.password_hash) || !user.roles.length) {
      throw error(401, 'Identifiants invalides.');
    }
    return send(res, 200, { token: issue(user, secret) });
  } finally {
    activeLogins--;
  }
}

const server = http.createServer(traced(service, async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && path === '/internal/login') return await login(req, res);
    if (req.method !== 'GET') throw error(405, 'Méthode indisponible.');
    if (path === '/health') {
      await pool.query('SELECT 1');
      return send(res, 200, { service, status: 'ok', database: 'market_db' });
    }
    if (process.env.MARKET_INTERNAL_TOKEN) internal(req);
    if (path === '/') return send(res, 200, { service, routes: ['/health', ...Object.keys(routes)] });
    if (!Object.hasOwn(routes, path)) throw error(404, 'Route inconnue.');
    const result = await pool.query(routes[path]);
    return send(res, 200, { service, count: result.rowCount, data: result.rows });
  } catch (issue) {
    failure(res, service, issue);
  }
}));

server.listen(3000, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => pool.end()));
