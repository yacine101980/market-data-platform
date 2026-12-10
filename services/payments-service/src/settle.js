'use strict';

const { transaction } = require('../shared/pool');
const { error, positiveInt } = require('../shared/http');

const columns = 'id, order_id, amount_cents, status, operator_id, created_at';

// Enregistre la décision de paiement d'une commande, une seule fois.
// La clé d'idempotence est dérivée de la commande : un rejeu identique renvoie le même paiement,
// une décision différente pour la même commande est refusée (409).
async function settle(pool, body) {
  const orderId = positiveInt(body.order_id, 'order_id');
  const amount = positiveInt(body.amount_cents, 'amount_cents');
  const operatorId = positiveInt(body.operator_id, 'operator_id');
  const status = body.decision;
  if (!['APPROVED', 'REJECTED'].includes(status)) throw error(400, 'Décision inconnue.');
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
    return payment;
  });
}

module.exports = { settle, columns };
