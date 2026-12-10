'use strict';

// Rôles applicatifs (RBAC) et contrôle d'accès de la passerelle.
// La matrice des droits documentée dans docs/SECURITE.md est tirée de ces groupes.
// Aucune dépendance : le module se teste tel quel depuis le dépôt (services/test).
function error(status, message) {
  return Object.assign(new Error(message), { status });
}

const admin = 'admin';
const cashier = [admin, 'cashier'];
const orderReaders = [...cashier, 'analyst', 'logistics', 'service_account'];
const stockManagers = [admin, 'logistics', 'catalog_manager'];
const observers = [admin, 'analyst', 'logistics'];
const catalogueManagers = [admin, 'catalog_manager'];
// Rôles autorisés à ouvrir l'interface : le compte technique service_account en est exclu.
const appRoles = [admin, 'cashier', 'analyst', 'logistics', 'catalog_manager'];
const catalogueReaders = [...appRoles, 'service_account'];
const admins = [admin];

const messages = {
  missing: 'Connexion requise.',
  invalid: 'Jeton invalide.',
  expired: 'Jeton expiré.',
  refresh_failed: 'Session expirée : se reconnecter.',
};

// identity = { user } ou { reason } (voir session.inspect).
function authorize(identity, roles) {
  if (!identity?.user) {
    throw Object.assign(error(401, messages[identity?.reason] || messages.missing), { reason: identity?.reason || 'missing' });
  }
  if (!roles.some((role) => identity.user.roles.includes(role))) {
    throw Object.assign(error(403, 'Accès refusé pour ce rôle.'), { reason: 'role' });
  }
}

function bearer(req) {
  const value = req.headers.authorization;
  if (value === undefined) return undefined;
  const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(value);
  return match ? match[1] : '';
}

function readCookie(req, name) {
  const found = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return found?.slice(name.length + 1);
}

// Journal de chaque refus 401/403 : date, utilisateur, rôles, action demandée et motif.
function denialLog(service, { status, identity, method, path, route, reason, requestId }) {
  return JSON.stringify({
    service, level: 'warn', event: 'access_denied', at: new Date().toISOString(), status,
    user_id: identity?.user?.id ?? null, roles: identity?.user?.roles ?? [], method, path, route, reason, request_id: requestId,
  });
}

module.exports = {
  admin, cashier, orderReaders, stockManagers, observers, catalogueManagers, appRoles, catalogueReaders, admins,
  authorize, bearer, readCookie, denialLog,
};
