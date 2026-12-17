'use strict';

const http = require('node:http');
const { poolFor, transaction } = require('../shared/pool');
const { error, send, json, internal, failure, positiveInt } = require('../shared/http');
const { emailAddress, verifyPassword, createAccount, setRoles, roleList } = require('./accounts');
const { grant, rotate, logout, revokeWhere, rolesOf } = require('./tokens');
const { traced } = require('../shared/telemetry');

const { authorizeUser } = require('../shared/user-access');
const service = 'auth-service';
const pool = poolFor(service);
const secret = process.env.MARKET_SESSION_SECRET;
const routes = {
  '/roles': 'SELECT id, name FROM auth.roles ORDER BY id LIMIT 30',
  '/summary': 'SELECT (SELECT COUNT(*) FROM auth.roles) AS roles, (SELECT COUNT(*) FROM auth.users) AS users',
};

function configured() {
  if (!secret || secret.length < 32) throw error(503, 'Session non configurée.');
}

let activeLogins = 0;
async function login(req, res) {
  configured();
  const { email, password } = await json(req);
  if (typeof password !== 'string' || password.length > 128) throw error(401, 'Identifiants invalides.');
  if (activeLogins >= 4) throw error(429, 'Réessayer dans un instant.');
  activeLogins++;
  try {
    const result = await pool.query(`SELECT u.id, u.password_hash, ${rolesOf} AS roles
      FROM auth.users u WHERE u.email = $1 AND u.is_active`, [emailAddress(email)]);
    const user = result.rows[0];
    if (!await verifyPassword(password, user?.password_hash) || !user.roles.length) {
      throw error(401, 'Identifiants invalides.');
    }
    return send(res, 200, await transaction(pool, (db) => grant(db, { id: user.id, roles: user.roles }, secret)));
  } finally {
    activeLogins--;
  }
}

function audit(req, action, details) {
  console.log(JSON.stringify({ service, event: 'admin_action', at: new Date().toISOString(),
    actor_id: Number(req.headers['x-market-actor']) || null, action, ...details }));
}

async function listUsers() {
  const { rows } = await pool.query(`SELECT u.id, u.email, u.is_active, u.created_at, ${rolesOf} AS roles
    FROM auth.users u ORDER BY u.id LIMIT 200`);
  return { data: rows };
}

async function createUser(req) {
  const { email, password, roles } = await json(req, 4096);
  try {
    const user = await createAccount(pool, emailAddress(email), password, roles);
    audit(req, 'user_created', { user_id: user.id, roles: user.roles });
    return user;
  } catch (issue) {
    if (issue.code === '23505') throw error(409, 'Un compte utilise déjà cette adresse.');
    throw issue;
  }
}

// Remplace les rôles d'un utilisateur. Ses jetons de renouvellement sont révoqués :
// les nouveaux droits s'appliquent au plus tard à l'expiration du jeton d'accès (15 min).
async function assignRoles(req) {
  const body = await json(req, 2048);
  const userId = positiveInt(body.user_id, 'user_id');
  const roles = roleList(body.roles);
  const actor = Number(req.headers['x-market-actor']);
  if (actor === userId && !roles.includes('admin')) throw error(409, 'Un administrateur ne peut pas retirer son propre rôle admin.');
  await transaction(pool, async (db) => {
    const found = await db.query('SELECT id FROM auth.users WHERE id = $1 FOR UPDATE', [userId]);
    if (!found.rowCount) throw error(404, 'Utilisateur inconnu.');
    await setRoles(db, userId, roles);
    await revokeWhere(db, 'user_id = $1', [userId], 'roles_changed');
  });
  audit(req, 'roles_assigned', { user_id: userId, roles });
  return { user_id: userId, roles };
}

const server = http.createServer(traced(service, async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/health') {
      await pool.query('SELECT 1');
      return send(res, 200, { service, status: 'ok', database: 'market_db' });
    }
    // Les routes /internal ne sont joignables que par la passerelle (clé technique).
    if (path.startsWith('/internal/') || process.env.MARKET_INTERNAL_TOKEN) internal(req);
    if (path.startsWith('/internal/admin/')) {
      authorizeUser(req, ['admin']);
    }
    if (req.method === 'POST') {
      if (path === '/internal/login') return await login(req, res);
      if (path === '/internal/refresh') { configured(); return send(res, 200, await rotate(pool, (await json(req, 2048)).refresh_token, secret)); }
      if (path === '/internal/logout') { await logout(pool, (await json(req, 2048)).refresh_token); return send(res, 200, { status: 'ok' }); }
      if (path === '/internal/admin/users') return send(res, 201, await createUser(req));
      if (path === '/internal/admin/roles') return send(res, 200, await assignRoles(req));
      throw error(404, 'Route inconnue.');
    }
    if (req.method !== 'GET') throw error(405, 'Méthode indisponible.');
    if (path === '/internal/admin/users') return send(res, 200, await listUsers());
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
