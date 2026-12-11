'use strict';

const { transaction } = require('../shared/pool');
const { error, positiveInt } = require('../shared/http');

const columns = 'id, order_id, amount_cents, status, operator_id, created_at';

// Plafond d'encaissement (règle de l'énoncé : refus au-dessus de 200 €), réglable par PAYMENT_LIMIT_CENTS.
function paymentLimit() {
  const value = Number(process.env.PAYMENT_LIMIT_CENTS ?? 20000);
  return Number.isSafeInteger(value) && value > 0 ? value : 20000;
}

// Décision appliquée : le caissier confirme, mais Paiement refuse toujours un montant au-dessus du plafond.
// La règle ne dépend que du montant : un rejeu de la même demande donne donc la même décision.
function effectiveDecision(amount, requested, limit = paymentLimit()) {
  if (requested === 'APPROVED' && amount > limit) return { status: 'REJECTED', reason: 'amount_limit' };
  return { status: requested, reason: requested === 'REJECTED' ? 'operator' : null };
}

// Enregistre la décision de paiement d'une commande, une seule fois.
// La clé d'idempotence est dérivée de la commande : un rejeu identique renvoie le même paiement,
// une décision différente pour la même commande est refusée (409).
async function settle(pool, body) {
  const orderId = positiveInt(body.order_id, 'order_id');
  const amount = positiveInt(body.amount_cents, 'amount_cents');
  const operatorId = positiveInt(body.operator_id, 'operator_id');
  if (!['APPROVED', 'REJECTED'].includes(body.decision)) throw error(400, 'Décision inconnue.');
  const limit = paymentLimit();
  const { status, reason } = effectiveDecision(amount, body.decision, limit);
  const key = `checkout-v1:${orderId}`;

  return transaction(pool, async (db) => {
    await db.query(`INSERT INTO payments.payments (order_id, idempotency_key, amount_cents, status, operator_id)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT (idempotency_key) DO NOTHING`,
    [orderId, key, amount, status, operatorId]);
    const result = await db.query(`SELECT ${columns} FROM payments.payments WHERE idempotency_key = $1`, [key]);
    const payment = result.rows[0];
    if (payment.order_id !== orderId || payment.amount_cents !== amount ||
        payment.status !== status || payment.operator_id !== operatorId) {
      throw error(409, 'Une autre décision de paiement a déjà été enregistrée.');
    }
    return { ...payment, reason: payment.status === 'APPROVED' ? null : reason, limit_cents: limit };
  });
}

module.exports = { settle, columns, effectiveDecision, paymentLimit };
