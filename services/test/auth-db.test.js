'use strict';

// Tests d'intégration du service Auth sur une vraie base (schéma auth) : comptes, mots de passe, jetons de renouvellement.
require('./helpers/layout');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { connect, skip } = require('./helpers/database');

const secret = 'auth-integration-test-secret-0123456789';

test('Service Auth', { skip }, async (t) => {
  const db = connect();
  const { createAccount, verifyPassword, emailAddress, setRoles } = require('../auth-service/src/accounts');
  const { grant, rotate, logout, revokeWhere } = require('../auth-service/src/tokens');
  const { transaction } = require('../shared/pool');
  const { inspect } = require('../shared/session');
  t.after(() => db.end());

  const password = `mot-de-passe-${randomUUID()}`;
  const user = await createAccount(db.auth, emailAddress(`Test-${randomUUID()}@Example.invalid`), password, ['analyst']);
  const issue = () => transaction(db.auth, (conn) => grant(conn, { id: user.id, roles: user.roles }, secret));

  await t.test('le mot de passe est stocké haché (scrypt), jamais en clair', async () => {
    const { rows } = await db.auth.query('SELECT email, password_hash FROM auth.users WHERE id = $1', [user.id]);
    assert.match(rows[0].password_hash, /^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/);
    assert.ok(!rows[0].password_hash.includes(password));
    assert.equal(rows[0].email, rows[0].email.toLowerCase());
    assert.equal(await verifyPassword(password, rows[0].password_hash), true);
    assert.equal(await verifyPassword('mauvais-mot-de-passe', rows[0].password_hash), false);
  });

  await t.test('comptes refusés : mot de passe trop court, rôle inconnu, adresse en double', async () => {
    await assert.rejects(createAccount(db.auth, `a-${randomUUID()}@example.invalid`, 'court', ['analyst']), { status: 400 });
    await assert.rejects(createAccount(db.auth, `b-${randomUUID()}@example.invalid`, password, ['superuser']), { status: 400 });
    const { rows } = await db.auth.query('SELECT email FROM auth.users WHERE id = $1', [user.id]);
    await assert.rejects(createAccount(db.auth, rows[0].email, password, ['analyst']), { code: '23505' });
  });

  await t.test('connexion : JWT de 15 min avec les rôles, jeton de renouvellement stocké sous forme d\'empreinte', async () => {
    const granted = await issue();
    assert.equal(granted.expires_in, 900);
    assert.deepEqual(inspect(granted.access_token, secret).user.roles, ['analyst']);
    const stored = await db.auth.query('SELECT token_hash FROM auth.refresh_tokens WHERE user_id = $1', [user.id]);
    assert.ok(stored.rows.every((row) => row.token_hash !== granted.refresh_token && /^[a-f0-9]{64}$/.test(row.token_hash)));
  });

  await t.test('renouvellement : rotation, puis réutilisation détectée qui révoque toute la session', async () => {
    const first = await issue();
    const second = await rotate(db.auth, first.refresh_token, secret);
    assert.notEqual(second.refresh_token, first.refresh_token);
    await assert.rejects(rotate(db.auth, first.refresh_token, secret), { status: 401, message: /déjà utilisé/ });
    await assert.rejects(rotate(db.auth, second.refresh_token, secret), { status: 401, message: 'Session révoquée.' });
  });

  await t.test('déconnexion et changement de rôle révoquent les jetons de renouvellement', async () => {
    const session = await issue();
    await logout(db.auth, session.refresh_token);
    await assert.rejects(rotate(db.auth, session.refresh_token, secret), { status: 401 });

    const other = await issue();
    await transaction(db.auth, async (conn) => {
      await setRoles(conn, user.id, ['logistics']);
      await revokeWhere(conn, 'user_id = $1', [user.id], 'roles_changed');
    });
    await assert.rejects(rotate(db.auth, other.refresh_token, secret), { status: 401 });
    const fresh = await transaction(db.auth, (conn) => grant(conn, { id: user.id, roles: ['logistics'] }, secret));
    assert.deepEqual((await rotate(db.auth, fresh.refresh_token, secret)).user.roles, ['logistics']);
  });

  await t.test('compte désactivé : le renouvellement est refusé', async () => {
    const session = await issue();
    await db.auth.query('UPDATE auth.users SET is_active = false WHERE id = $1', [user.id]);
    await assert.rejects(rotate(db.auth, session.refresh_token, secret), { status: 401, message: 'Compte désactivé.' });
  });

  await t.test('jeton de renouvellement mal formé ou inconnu : 401', async () => {
    await assert.rejects(rotate(db.auth, 'x', secret), { status: 401 });
    await assert.rejects(rotate(db.auth, 'A'.repeat(43), secret), { status: 401 });
  });
});
