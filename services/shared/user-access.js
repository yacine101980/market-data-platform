'use strict';

const { inspect } = require('./session');
const { error } = require('./http');

function authorizeUser(req, roles) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  const identity = inspect(match?.[1], process.env.MARKET_SESSION_SECRET);
  if (!identity.user) throw error(401, 'Connexion requise.');
  if (!identity.user.roles.some(role => roles.includes(role))) {
    throw error(403, 'Acces refuse pour ce role.');
  }
  return identity.user;
}

module.exports = { authorizeUser };
