'use strict';

const { createHmac } = require('node:crypto');
const { equalSecret } = require('./http');

const lifetimeSeconds = 1800;
const issuer = 'market-auth';
const audience = 'market-gateway';
const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

function signature(message, secret) {
  return createHmac('sha256', secret).update(message).digest('base64url');
}

function issue(user, secret) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = { iss: issuer, aud: audience, sub: String(user.id), roles: user.roles, iat, exp: iat + lifetimeSeconds };
  const encoded = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${encoded}.${signature(encoded, secret)}`;
}

function verify(token, secret) {
  if (typeof token !== 'string' || token.length > 2200) return null;
  const [encodedHeader, payload, signed, extra] = token.split('.');
  if (extra !== undefined || encodedHeader !== header || !payload ||
      !equalSecret(signed, signature(`${encodedHeader}.${payload}`, secret))) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer || claims.aud !== audience || typeof claims.sub !== 'string' ||
        !/^[1-9][0-9]{0,9}$/.test(claims.sub) || !Array.isArray(claims.roles) ||
        claims.roles.some((role) => typeof role !== 'string') || !Number.isInteger(claims.exp) ||
        !Number.isInteger(claims.iat) || claims.iat > now ||
        claims.exp <= now || claims.exp !== claims.iat + lifetimeSeconds) return null;
    return { id: Number(claims.sub), roles: claims.roles };
  } catch {
    return null;
  }
}

module.exports = { issue, verify, lifetimeSeconds };
