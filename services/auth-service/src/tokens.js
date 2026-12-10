'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { transaction } = require('../shared/pool');
const { issue, lifetimeSeconds, refreshLifetimeSeconds } = require('../shared/session');

const rolesOf = `array(SELECT r.name FROM auth.user_roles ur JOIN auth.roles r ON r.id = ur.role_id
  WHERE ur.user_id = u.id ORDER BY r.name)`;

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function unauthorized(message) {
  return Object.assign(new Error(message), { status: 401 });
}

// Émet un couple jeton d'accès (JWT 15 min) + jeton de renouvellement (opaque, stocké haché).
async function grant(db, user, secret, family = randomUUID()) {
  const refresh = randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO auth.refresh_tokens (user_id, family, token_hash, expires_at)
    VALUES ($1, $2, $3, now() + make_interval(secs => $4))`, [user.id, family, digest(refresh), refreshLifetimeSeconds]);
  return {
    access_token: issue(user, secret),
    token_type: 'Bearer',
    expires_in: lifetimeSeconds,
    refresh_token: refresh,
    refresh_expires_in: refreshLifetimeSeconds,
    user: { id: user.id, roles: user.roles },
  };
}

async function rotate(pool, refresh, secret) {
  if (typeof refresh !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(refresh)) throw unauthorized('Jeton de renouvellement invalide.');
  const outcome = await transaction(pool, async (db) => {
    const found = await db.query(`SELECT t.id, t.family, t.revoked_reason, t.expires_at <= now() AS expired,
        u.id AS user_id, u.is_active, ${rolesOf} AS roles
      FROM auth.refresh_tokens t JOIN auth.users u ON u.id = t.user_id
      WHERE t.token_hash = $1 FOR UPDATE OF t`, [digest(refresh)]);
    const row = found.rows[0];
    if (!row) return { error: 'Jeton de renouvellement invalide.' };
    if (row.revoked_reason === 'rotated') {
      // Un jeton déjà échangé revient : on coupe toute la session, par précaution.
      await revokeWhere(db, 'family = $1', [row.family], 'reuse_detected');
      return { error: 'Jeton de renouvellement déjà utilisé : session révoquée.', reuse: row.user_id };
    }
    if (row.revoked_reason) return { error: 'Session révoquée.' };
    if (row.expired) return { error: 'Jeton de renouvellement expiré.' };
    if (!row.is_active || !row.roles.length) {
      await revokeWhere(db, 'user_id = $1', [row.user_id], 'user_disabled');
      return { error: 'Compte désactivé.' };
    }
    await db.query(`UPDATE auth.refresh_tokens SET revoked_at = now(), revoked_reason = 'rotated' WHERE id = $1`, [row.id]);
    return { grant: await grant(db, { id: row.user_id, roles: row.roles }, secret, row.family) };
  });
  if (outcome.reuse) console.warn(JSON.stringify({ service: 'auth-service', event: 'refresh_reuse_detected', at: new Date().toISOString(), user_id: outcome.reuse }));
  if (outcome.error) throw unauthorized(outcome.error);
  return outcome.grant;
}

async function revokeWhere(db, condition, values, reason) {
  await db.query(`UPDATE auth.refresh_tokens SET revoked_at = now(), revoked_reason = $${values.length + 1}
    WHERE revoked_at IS NULL AND ${condition}`, [...values, reason]);
}

async function logout(pool, refresh) {
  if (typeof refresh !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(refresh)) return;
  await pool.query(`UPDATE auth.refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
    WHERE revoked_at IS NULL AND family = (SELECT family FROM auth.refresh_tokens WHERE token_hash = $1)`, [digest(refresh)]);
}

module.exports = { grant, rotate, logout, revokeWhere, rolesOf };
