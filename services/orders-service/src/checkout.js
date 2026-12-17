'use strict';

const { randomUUID } = require('node:crypto');
const { error, positiveInt } = require('../shared/http');
const { transaction } = require('../shared/pool');
const { traceHeaders } = require('../shared/telemetry');
const { circuit } = require('./circuit');
const { bulkhead, limits } = require('../shared/bulkhead');
const { draftId, attachDraft } = require('./drafts');

const inventory = process.env.INVENTORY_URL || 'http://inventory-service:3000';
const payments = process.env.PAYMENTS_URL || 'http://payments-service:3000';
const catalogue = process.env.CATALOG_URL || 'http://catalog-service:3000';
const pendingStages = "('RESERVING','SETTLING','COMPENSATING')";
const stockCircuit = circuit();
const paymentCircuit = circuit();
// Bulkhead : un compartiment d'appels simultanés par dépendance de la Saga.
const bulkheadLimits = limits('ORDERS_BULKHEAD', { limit: 8, queue: 16, waitMs: 1000 });
const bulkheads = {
  [catalogue]: bulkhead('Catalogue', bulkheadLimits),
  [inventory]: bulkhead('Stock', bulkheadLimits),
  [payments]: bulkhead('Paiement', bulkheadLimits),
};
const reservationTtl = positiveInt(Number(process.env.CHECKOUT_RESERVATION_TTL_SECONDS || 1800),
  'CHECKOUT_RESERVATION_TTL_SECONDS', 86400);

async function post(origin, path, body) {
  const headers = { 'Content-Type': 'application/json', ...traceHeaders() };
  if (origin === catalogue && process.env.MARKET_INTERNAL_TOKEN) {
    headers['x-market-internal'] = process.env.MARKET_INTERNAL_TOKEN;
  }
  if (origin === inventory) headers['x-market-stock-saga'] = process.env.MARKET_STOCK_SAGA_TOKEN;
  if (origin === payments) headers['x-market-payment'] = process.env.MARKET_PAYMENT_TOKEN;
  const result = await bulkheads[origin].run(() => fetch(new URL(path, origin), {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(4500), redirect: 'error',
  }));
  if (!result.ok) throw error(result.status, 'Le service a refusé la demande.');
  return result.json();
}

function parseOrder(body) {
  const key = body.idempotency_key;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{16,96}$/.test(key)) throw error(400, 'Clé de commande invalide.');
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 10) {
    throw error(400, 'Une commande contient entre 1 et 10 articles.');
  }
  const items = body.items.map((item) => ({
    product_id: positiveInt(item?.product_id, 'product_id'), quantity: positiveInt(item?.quantity, 'quantity', 1000),
  })).sort((a, b) => a.product_id - b.product_id);
  if (new Set(items.map((item) => item.product_id)).size !== items.length) {
    throw error(400, 'Regrouper les quantités d’un même article.');
  }
  return {
    key,
    request: {
      customer_id: positiveInt(body.customer_id, 'customer_id'),
      warehouse_id: positiveInt(body.warehouse_id, 'warehouse_id'),
      items,
      ...(body.draft_id === undefined ? {} : { draft_id: draftId(body.draft_id) }),
    },
  };
}

async function prices(items) {
  const fields = items.map(({ product_id }, index) => `article${index}: product(product_id: ${product_id}) { status price_cents }`);
  const result = await post(catalogue, '/graphql', { query: `query CheckoutPrice { ${fields.join(' ')} }` });
  if (result.errors || !result.data) throw error(503, 'Catalogue indisponible.');
  return items.map((item, index) => {
    const product = result.data[`article${index}`];
    if (product?.status !== 'active') throw error(409, `L’article ${item.product_id} est indisponible.`);
    if (!Number.isInteger(product.price_cents) || product.price_cents < 0) throw error(503, 'Tarif invalide.');
    return { ...item, unit_price_cents: product.price_cents };
  });
}

async function matchingOrder(db, key, request, operator) {
  const { rows } = await db.query(`SELECT order_id, request = $2::jsonb AND operator_id = $3 AS matches
    FROM orders.checkout WHERE request_key = $1`, [key, request, operator]);
  if (rows.length && !rows[0].matches) throw error(409, 'Cette clé correspond déjà à une autre commande.');
  return rows[0]?.order_id;
}

async function createOrder(pool, body, operator) {
  const { key, request } = parseOrder(body);
  const existing = await matchingOrder(pool, key, request, operator);
  if (existing) return existing;
  const customer = await pool.query('SELECT id FROM orders.customers WHERE id = $1', [request.customer_id]);
  if (!customer.rowCount) throw error(404, 'Client inconnu.');
  const items = await prices(request.items);
  const total = positiveInt(items.reduce((sum, item) => sum + item.unit_price_cents * item.quantity, 0), 'total_cents');
  try {
    return await transaction(pool, async (db) => {
      const { rows } = await db.query('INSERT INTO orders.orders (customer_id, total_cents) VALUES ($1, $2) RETURNING id',
        [request.customer_id, total]);
      const id = rows[0].id;
      await db.query('INSERT INTO orders.checkout (order_id, request_key, request, operator_id) VALUES ($1, $2, $3, $4)',
        [id, key, request, operator]);
      if (request.draft_id) await attachDraft(db, request.draft_id, operator, id);
      for (const item of items) {
        await db.query('INSERT INTO orders.order_items (order_id, product_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4)',
          [id, item.product_id, item.quantity, item.unit_price_cents]);
      }
      return id;
    });
  } catch (issue) {
    if (issue.constraint !== 'checkout_request_key_key') throw issue;
    return matchingOrder(pool, key, request, operator);
  }
}

async function choosePayment(pool, id, decision, operator) {
  if (!['APPROVED', 'REJECTED'].includes(decision)) throw error(400, 'Décision inconnue.');
  const changed = await pool.query(`UPDATE orders.checkout SET decision = $2, payment_operator_id = $3,
    stage = 'SETTLING', next_attempt_at = now() WHERE order_id = $1 AND stage = 'AWAITING_PAYMENT'
    AND reservation_expires_at > statement_timestamp()`, [id, decision, operator]);
  if (changed.rowCount) return;
  const { rows } = await pool.query('SELECT decision FROM orders.checkout WHERE order_id = $1', [id]);
  if (!rows.length) throw error(404, 'Commande inconnue.');
  if (rows[0].decision !== decision) throw error(409, 'La commande ne peut pas recevoir cette décision de paiement.');
}

function reservationKey(orderId, productId) {
  return `checkout-v1:${orderId}:${productId}`;
}

async function reserve(db, task) {
  const { order_id, request } = task;
  let next = 'AWAITING_PAYMENT';
  try {
    for (const item of request.items) {
      const result = await stockCircuit.run(() => post(inventory, '/v1/stock/reserve', {
        reservation_key: reservationKey(order_id, item.product_id),
        order_id, warehouse_id: request.warehouse_id, ...item,
      }));
      if (result.reservation?.status !== 'RESERVED') throw error(409, 'Réservation déjà relâchée.');
    }
  } catch (issue) {
    if (issue.status !== 409) throw issue;
    next = 'COMPENSATING';
  }
  await db.query(`UPDATE orders.checkout SET stage = $2, last_error = NULL,
    reservation_expires_at = CASE WHEN $2 = 'AWAITING_PAYMENT' THEN clock_timestamp() + $3::integer * interval '1 second' END
    WHERE order_id = $1`, [order_id, next, reservationTtl]);
}

async function expireReservation(db, task) {
  await db.query(`UPDATE orders.checkout SET stage = 'COMPENSATING', closed_reason = 'reservation_expired',
    next_attempt_at = now() WHERE order_id = $1`, [task.order_id]);
}

async function compensate(db, task) {
  for (const { product_id } of task.request.items) {
    try {
      await stockCircuit.run(() => post(inventory, '/v1/stock/release', { reservation_key: reservationKey(task.order_id, product_id) }));
    } catch (issue) {
      if (issue.status !== 404) throw issue;
    }
  }
  const status = task.decision === 'REJECTED' ? 'PAYMENT_FAILED' : 'CANCELLED';
  await db.query('UPDATE orders.orders SET status = $2 WHERE id = $1', [task.order_id, status]);
  await db.query(`UPDATE orders.checkout SET stage = 'DONE', last_error = NULL, closed_at = clock_timestamp(),
    closed_reason = CASE WHEN decision = 'REJECTED' THEN 'payment_failed' ELSE closed_reason END
    WHERE order_id = $1`, [task.order_id]);
}

async function settle(db, task) {
  const { order_id, total_cents, decision, payment_operator_id } = task;
  const result = await paymentCircuit.run(() => post(payments, '/internal/settle', {
    order_id, amount_cents: total_cents, decision, operator_id: payment_operator_id,
  }));
  // Paiement peut refuser une commande confirmée par le caissier (plafond de 200 €) ; l'inverse est incohérent.
  const refusedByLimit = decision === 'APPROVED' && result.status === 'REJECTED' && result.reason === 'amount_limit';
  if ((result.status !== decision && !refusedByLimit) || result.order_id !== order_id || result.amount_cents !== total_cents) {
    throw error(503, 'Réponse de paiement incohérente.');
  }
  if (result.status === 'REJECTED') {
    // La décision enregistrée devient celle de Paiement : la compensation rend le stock et marque l'échec.
    await db.query("UPDATE orders.checkout SET stage = 'COMPENSATING', decision = 'REJECTED', last_error = NULL WHERE order_id = $1", [order_id]);
    return;
  }
  const event = {
    schema_version: 1, event_type: 'order.paid', event_id: randomUUID(),
    order_id, total_cents, currency: 'EUR', occurred_at: new Date(result.created_at).toISOString(),
  };
  await db.query("UPDATE orders.orders SET status = 'PAID' WHERE id = $1", [order_id]);
  await db.query('INSERT INTO orders.outbox_events (order_id, event_id, payload) VALUES ($1, $2, $3)', [order_id, event.event_id, event]);
  await db.query("UPDATE orders.checkout SET stage = 'DONE', last_error = NULL WHERE order_id = $1", [order_id]);
}

const handlers = { RESERVING: reserve, COMPENSATING: compensate, SETTLING: settle, AWAITING_PAYMENT: expireReservation };

async function advanceCheckout(pool) {
  let task;
  try {
    return await transaction(pool, async (db) => {
      const result = await db.query(`SELECT c.*, o.total_cents FROM orders.checkout c JOIN orders.orders o ON o.id = c.order_id
        WHERE (c.stage IN ${pendingStages} AND next_attempt_at <= now())
           OR (c.stage = 'AWAITING_PAYMENT' AND reservation_expires_at <= now() AND next_attempt_at <= now())
        ORDER BY CASE WHEN c.stage = 'AWAITING_PAYMENT' THEN reservation_expires_at ELSE next_attempt_at END,
          order_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED`);
      task = result.rows[0];
      if (!task) return false;
      await handlers[task.stage](db, task);
      console.log(JSON.stringify({ service: 'orders-service', event: 'checkout_transition', order_id: task.order_id, stage: task.stage }));
      return true;
    });
  } catch (issue) {
    if (!task) throw issue;
    await pool.query(`UPDATE orders.checkout SET next_attempt_at = now() + interval '5 seconds', last_error = 'retry_pending'
      WHERE order_id = $1 AND stage = $2`, [task.order_id, task.stage]);
    console.error(JSON.stringify({ service: 'orders-service', event: 'checkout_retry', order_id: task.order_id, stage: task.stage }));
    return false;
  }
}

async function ordersView(pool, id = null, customerId = null) {
  const result = await pool.query(`SELECT o.id, o.customer_id, o.status, o.total_cents, o.created_at,
    c.stage, c.decision, c.last_error, c.reservation_expires_at, c.closed_reason, c.request->'warehouse_id' AS warehouse_id,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity,
      'unit_price_cents', i.unit_price_cents) ORDER BY i.product_id) FROM orders.order_items i WHERE i.order_id = o.id), '[]') AS items
    FROM orders.orders o LEFT JOIN orders.checkout c ON c.order_id = o.id
    WHERE ($1::integer IS NULL OR o.id = $1)
      AND ($2::integer IS NULL OR o.customer_id = $2)
    ORDER BY o.id DESC LIMIT 50`, [id, customerId]);
  if (id !== null && !result.rowCount) throw error(404, 'Commande inconnue.');
  return id === null ? result.rows : result.rows[0];
}

async function health(pool) {
  const { rows } = await pool.query(`SELECT
    (SELECT count(*)::int FROM orders.checkout WHERE last_error IS NOT NULL AND stage IN ${pendingStages}) AS saga_retries,
    (SELECT count(*)::int FROM orders.outbox_events WHERE published_at IS NULL) AS outbox_pending,
    (SELECT EXTRACT(epoch FROM now() - min(created_at))::int FROM orders.outbox_events WHERE published_at IS NULL) AS oldest_pending_seconds`);
  return { ...rows[0], circuits: { stock: stockCircuit.status(), payment: paymentCircuit.status() },
    bulkheads: Object.values(bulkheads).map((entry) => entry.stats()) };
}

async function recentAlerts(pool) {
  const { rows } = await pool.query(`SELECT order_id, NULL::uuid AS cart_ref, closed_reason AS type, closed_at AS occurred_at
    FROM orders.checkout WHERE stage = 'DONE' AND closed_reason IS NOT NULL AND closed_at >= now() - interval '1 hour'
    UNION ALL
    SELECT NULL, draft_id, 'cart_abandoned', abandoned_at FROM orders.checkout_drafts
    WHERE abandoned_at >= now() - interval '1 hour'
    ORDER BY occurred_at DESC, order_id DESC NULLS LAST, cart_ref LIMIT 25`);
  return rows.map(({ order_id, cart_ref, type, occurred_at }) => ({
    ...(cart_ref ? { cart_ref } : { order_id }), type, occurred_at,
  }));
}

module.exports = { createOrder, choosePayment, advanceCheckout, ordersView, health, recentAlerts, parseOrder };
