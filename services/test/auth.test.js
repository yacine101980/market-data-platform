'use strict';

// Tests unitaires de l'authentification et des rôles : node --test services/test
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { issue, inspect, verify, lifetimeSeconds } = require('../shared/session');
const access = require('../gateway-service/src/access');

const secret = 'test-secret-for-unit-tests-only-0123456789';
const now = 1_900_000_000;

function forge(claims, key = secret) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = `${head}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
}

function status(fn) {
  try { fn(); return 200; } catch (issue) { return issue.status; }
}

test('le jeton d\'accès dure 15 minutes par défaut', () => {
  assert.equal(lifetimeSeconds, 900);
  const claims = JSON.parse(Buffer.from(issue({ id: 7, roles: ['analyst'] }, secret, now).split('.')[1], 'base64url'));
  assert.deepEqual([claims.sub, claims.roles, claims.exp - claims.iat], ['7', ['analyst'], 900]);
});

test('un jeton valide donne l\'utilisateur et ses rôles', () => {
  const token = issue({ id: 7, roles: ['analyst'] }, secret, now);
  assert.deepEqual(inspect(token, secret, now + 60).user, { id: 7, roles: ['analyst'], exp: now + 900 });
});

test('un jeton expiré est refusé avec le motif « expired »', () => {
  const token = issue({ id: 7, roles: ['analyst'] }, secret, now);
  assert.deepEqual(inspect(token, secret, now + 900), { reason: 'expired' });
  assert.equal(verify(token, secret, now + 901), null);
});

test('un jeton modifié, signé avec une autre clé ou sans signature est « invalid »', () => {
  const token = issue({ id: 7, roles: ['analyst'] }, secret, now);
  const [head, , signed] = token.split('.');
  const promoted = Buffer.from(JSON.stringify({ iss: 'market-auth', aud: 'market-gateway', sub: '7', roles: ['admin'], iat: now, exp: now + 900 })).toString('base64url');
  assert.equal(inspect(`${head}.${promoted}.${signed}`, secret, now).reason, 'invalid');
  assert.equal(inspect(token, 'another-secret-another-secret-0123456789', now).reason, 'invalid');
  const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(inspect(`${none}.${promoted}.`, secret, now).reason, 'invalid');
});

test('un jeton signé mais à durée trop longue est refusé', () => {
  const token = forge({ iss: 'market-auth', aud: 'market-gateway', sub: '7', roles: ['admin'], iat: now, exp: now + 86400 });
  assert.equal(inspect(token, secret, now).reason, 'invalid');
});

test('absence de jeton : motif « missing »', () => {
  assert.equal(inspect(undefined, secret).reason, 'missing');
  assert.equal(inspect('', secret).reason, 'missing');
});

test('401 sans jeton ou avec jeton expiré, 403 avec un mauvais rôle, accepté avec le bon rôle', () => {
  assert.equal(status(() => access.authorize({ reason: 'missing' }, access.cashier)), 401);
  assert.equal(status(() => access.authorize({ reason: 'expired' }, access.cashier)), 401);
  const analyst = { user: { id: 3, roles: ['analyst'] } };
  assert.equal(status(() => access.authorize(analyst, access.cashier)), 403);
  assert.equal(status(() => access.authorize(analyst, access.orderReaders)), 200);
});

test('le message 401 distingue jeton absent, invalide et expiré', () => {
  for (const [reason, message] of [['missing', 'Connexion requise.'], ['invalid', 'Jeton invalide.'], ['expired', 'Jeton expiré.']]) {
    assert.throws(() => access.authorize({ reason }, access.admins), { status: 401, message, reason });
  }
});

// Matrice des droits de l'équipe (docs/SECURITE.md). Les écarts avec celle du sujet y sont justifiés.
const matrix = [
  ['GET /v1/orders', access.orderReaders, { admin: 1, catalog_manager: 0, analyst: 1, logistics: 1, service_account: 1 }],
  ['POST /v1/orders', access.cashier, { admin: 1, catalog_manager: 0, analyst: 0, logistics: 0, service_account: 0 }],
  ['GraphQL lecture', access.catalogueReaders, { admin: 1, catalog_manager: 1, analyst: 1, logistics: 1, service_account: 1 }],
  ['GraphQL mutation', access.catalogueManagers, { admin: 1, catalog_manager: 1, analyst: 0, logistics: 0, service_account: 0 }],
  ['POST /v1/admin/*', access.admins, { admin: 1, catalog_manager: 0, analyst: 0, logistics: 0, service_account: 0 }],
];

for (const [action, roles, expected] of matrix) {
  test(`matrice des droits : ${action}`, () => {
    for (const [role, allowed] of Object.entries(expected)) {
      assert.equal(roles.includes(role), Boolean(allowed), `${role} sur ${action}`);
    }
  });
}

test('le compte technique n\'ouvre pas l\'interface', () => {
  assert.equal(access.appRoles.includes('service_account'), false);
});

test('lecture du jeton Bearer et des cookies', () => {
  assert.equal(access.bearer({ headers: { authorization: 'Bearer abc.def.ghi' } }), 'abc.def.ghi');
  assert.equal(access.bearer({ headers: { authorization: 'Basic xyz' } }), '');
  assert.equal(access.bearer({ headers: {} }), undefined);
  assert.equal(access.readCookie({ headers: { cookie: 'a=1; market_session=tok; b=2' } }, 'market_session'), 'tok');
});

test('chaque refus est journalisé avec la date, l\'utilisateur et l\'action', () => {
  const line = JSON.parse(access.denialLog('market-gateway', { status: 403, identity: { user: { id: 3, roles: ['analyst'] } },
    method: 'POST', path: '/orders-api/v1/orders', route: 'commandes.creation', reason: 'role', requestId: 'r1' }));
  assert.equal(line.event, 'access_denied');
  assert.match(line.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual([line.status, line.user_id, line.method, line.path, line.reason], [403, 3, 'POST', '/orders-api/v1/orders', 'role']);
});
