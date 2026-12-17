'use strict';

const { randomBytes, scrypt: derive } = require('node:crypto');
const { promisify } = require('node:util');
const { poolFor, transaction } = require('../shared/pool');
const { equalSecret } = require('../shared/http');

const scrypt = promisify(derive);
const derivation = { N: 32768, r: 8, p: 2, maxmem: 64 * 1024 * 1024 };

function emailAddress(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 32, derivation);
  return `scrypt-v1:${salt}:${hash.toString('hex')}`;
}

async function verifyPassword(password, hash) {
  const parts = typeof hash === 'string' ? /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(hash) : null;
  const salt = parts?.[1] || '00000000000000000000000000000000';
  const result = await scrypt(password, salt, 32, derivation);
  return !!parts && equalSecret(result.toString('hex'), parts[2]);
}

const knownRoles = ['admin', 'catalog_manager', 'analyst', 'logistics', 'service_account', 'cashier', 'customer'];

function roleList(value) {
  const roles = [...new Set(Array.isArray(value) ? value : [value])];
  if (!roles.length || roles.length > knownRoles.length || roles.some((role) => !knownRoles.includes(role))) {
    throw Object.assign(new Error(`Rôles attendus parmi : ${knownRoles.join(', ')}.`), { status: 400 });
  }
  if (roles.includes('customer') && roles.length !== 1) {
    throw Object.assign(new Error('Le role customer doit etre exclusif.'), { status: 400 });
  }
  return roles;
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 14 || password.length > 128) {
    throw Object.assign(new Error('Le mot de passe doit faire de 14 à 128 caractères.'), { status: 400 });
  }
}

async function setRoles(db, userId, roles) {
  const result = await db.query('SELECT id FROM auth.roles WHERE name = ANY($1::text[])', [roles]);
  if (result.rowCount !== roles.length) throw Object.assign(new Error('Rôle inconnu.'), { status: 400 });
  await db.query('DELETE FROM auth.user_roles WHERE user_id = $1', [userId]);
  await db.query('INSERT INTO auth.user_roles (user_id, role_id) SELECT $1, unnest($2::int[])', [userId, result.rows.map((row) => row.id)]);
}

async function createAccount(pool, email, password, role) {
  if (!email) throw Object.assign(new Error('Une adresse e-mail valide est requise.'), { status: 400 });
  checkPassword(password);
  const roles = roleList(role);
  const hash = await passwordHash(password);
  return transaction(pool, async (db) => {
    const user = await db.query('INSERT INTO auth.users (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash]);
    await setRoles(db, user.rows[0].id, roles);
    return { id: user.rows[0].id, email, roles };
  });
}

if (require.main === module) {
  const pool = poolFor('auth-accounts');
  (async () => {
    try {
      process.stdin.setEncoding('utf8');
      let input = '';
      for await (const chunk of process.stdin) input += chunk;
      const { email, password, role } = JSON.parse(input);
      await createAccount(pool, emailAddress(email), password, role);
      console.log('Compte créé.');
    } catch (issue) {
      console.error(issue.code === '23505' ? 'Un compte utilise déjà cette adresse.' : 'Création du compte impossible.');
      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  })();
}

module.exports = { emailAddress, verifyPassword, createAccount, setRoles, roleList, knownRoles };
