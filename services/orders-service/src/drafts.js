'use strict';

const { error, positiveInt } = require('../shared/http');

const ttl = positiveInt(Number(process.env.CHECKOUT_DRAFT_TTL_SECONDS || 900), 'CHECKOUT_DRAFT_TTL_SECONDS', 86400);
const refreshAfter = Math.max(1, Math.min(30, Math.floor(ttl / 3)));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function draftId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw error(400, 'Identifiant de panier invalide.');
  return value.toLowerCase();
}

async function touchDraft(db, id, operator) {
  const { rowCount } = await db.query(`INSERT INTO orders.checkout_drafts (draft_id, operator_id, expires_at)
    VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3))
    ON CONFLICT (draft_id) DO UPDATE SET expires_at = clock_timestamp() + make_interval(secs => $3)
    WHERE checkout_drafts.operator_id = $2 AND checkout_drafts.order_id IS NULL
      AND checkout_drafts.abandoned_at IS NULL AND checkout_drafts.expires_at > clock_timestamp()`, [id, operator, ttl]);
  if (!rowCount) throw error(409, 'Ce panier ne peut plus être actualisé.');
}

async function attachDraft(db, id, operator, orderId) {
  const { rowCount } = await db.query(`UPDATE orders.checkout_drafts SET order_id = $3, operator_id = NULL
    WHERE draft_id = $1 AND operator_id = $2 AND order_id IS NULL
      AND abandoned_at IS NULL AND expires_at > clock_timestamp()`, [id, operator, orderId]);
  if (!rowCount) throw error(409, 'Ce panier a expiré ou a déjà été traité.');
}

async function expireDrafts(db) {
  await db.query(`WITH expired AS (
    SELECT draft_id FROM orders.checkout_drafts
    WHERE order_id IS NULL AND abandoned_at IS NULL AND expires_at <= statement_timestamp()
    ORDER BY expires_at, draft_id LIMIT 50 FOR UPDATE SKIP LOCKED
  ) UPDATE orders.checkout_drafts AS draft SET abandoned_at = statement_timestamp(), operator_id = NULL
    FROM expired WHERE draft.draft_id = expired.draft_id`);
}

module.exports = { draftId, touchDraft, attachDraft, expireDrafts, refreshAfter };
