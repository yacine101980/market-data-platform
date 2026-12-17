'use strict';

const { createHmac } = require('node:crypto');
const { equalSecret } = require('./http');

// Jeton d'accès court (15 min par défaut, comme demandé par le sujet).
// MARKET_ACCESS_TTL_SECONDS permet de raccourcir la durée pour démontrer un jeton expiré.
function boundedSeconds(name, fallback, min, max) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} doit être un entier entre ${min} et ${max}.`);
  return value;
}

const lifetimeSeconds = boundedSeconds('MARKET_ACCESS_TTL_SECONDS', 900, 30, 3600);
const refreshLifetimeSeconds = boundedSeconds('MARKET_REFRESH_TTL_SECONDS', 28800, 300, 604800);
const issuer = 'market-auth';
const audience = 'market-gateway';
const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

function signature(message, secret) {
  return createHmac('sha256', secret).update(message).digest('base64url');
}

function issue(user, secret, now = Math.floor(Date.now() / 1000)) {
  const claims = { iss: issuer, aud: audience, sub: String(user.id), roles: user.roles, iat: now, exp: now + lifetimeSeconds };
  const encoded = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${encoded}.${signature(encoded, secret)}`;
}

// Renvoie { user } si le jeton est valide, sinon { reason: 'missing' | 'invalid' | 'expired' }.
// La signature est vérifiée avant toute lecture des champs : un jeton expiré mais non signé reste « invalid ».
function inspect(token, secret, now = Math.floor(Date.now() / 1000)) {
  if (token === undefined || token === null || token === '') return { reason: 'missing' };
  if (typeof token !== 'string' || token.length > 2200) return { reason: 'invalid' };
  const [encodedHeader, payload, signed, extra] = token.split('.');
  if (extra !== undefined || encodedHeader !== header || !payload ||
      !equalSecret(signed, signature(`${encodedHeader}.${payload}`, secret))) return { reason: 'invalid' };
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (claims.iss !== issuer || claims.aud !== audience || typeof claims.sub !== 'string' ||
        !/^[1-9][0-9]{0,9}$/.test(claims.sub) || !Array.isArray(claims.roles) ||
        claims.roles.some((role) => typeof role !== 'string') || !Number.isInteger(claims.exp) ||
        !Number.isInteger(claims.iat) || claims.iat > now + 5 ||
        claims.exp <= claims.iat || claims.exp - claims.iat > lifetimeSeconds) return { reason: 'invalid' };
    if (claims.exp <= now) return { reason: 'expired' };
    return { user: { id: Number(claims.sub), roles: claims.roles, exp: claims.exp } };
  } catch {
    return { reason: 'invalid' };
  }
}

function verify(token, secret, now) {
  return inspect(token, secret, now).user || null;
}

module.exports = { issue, inspect, verify, lifetimeSeconds, refreshLifetimeSeconds };
