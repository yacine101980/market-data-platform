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

async function createAccount(pool, email, password, role) {
  if (!email || typeof password !== 'string' || password.length < 14 || password.length > 128) {
    throw new Error('Une adresse valide et un mot de passe de 14 à 128 caractères sont requis.');
  }
  const hash = await passwordHash(password);
  await transaction(pool, async (db) => {
    const result = await db.query('SELECT id FROM auth.roles WHERE name = $1', [role]);
    if (!result.rowCount) throw new Error('Rôle inconnu.');
    const user = await db.query('INSERT INTO auth.users (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash]);
    await db.query('INSERT INTO auth.user_roles (user_id, role_id) VALUES ($1, $2)', [user.rows[0].id, result.rows[0].id]);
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

module.exports = { emailAddress, verifyPassword };
