'use strict';

// Tests d'intégration de la Saga de commande, sur une vraie base PostgreSQL (schémas orders et payments).
// Catalogue et Stock sont simulés par de petits serveurs HTTP ; Paiement utilise son vrai code (settle.js).
require('./helpers/layout');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { connect, skip } = require('./helpers/database');

const operator = 42;
const prices = { 501: 1250, 502: 4990, 503: 300, 504: 899, 505: 15000, 506: 700, 507: 120 };

// Faux Stock : réservations idempotentes par clé, refus sur stock insuffisant, panne simulable.
const stock = { mode: 'ok', insufficient: new Set(), reservations: new Map(), calls: 0 };
// Faux Catalogue : produits actifs avec leur prix, sauf ceux marqués inactifs.
const inactive = new Set([599]);

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const [status, body] = await handler(req, JSON.parse(Buffer.concat(chunks).toString() || '{}'));
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('Saga de commande', { skip }, async (t) => {
  const db = connect();
  const catalogue = await listen(async (req, body) => {
    const data = {};
    for (const [, alias, id] of body.query.matchAll(/(article\d+): product\(product_id: (\d+)\)/g)) {
      data[alias] = prices[id] === undefined && !inactive.has(Number(id)) ? null
        : { status: inactive.has(Number(id)) ? 'inactive' : 'active', price_cents: prices[id] ?? 100 };
    }
    return [200, { data }];
  });
  const inventory = await listen(async (req, body) => {
    if (req.headers['x-market-stock-saga'] !== process.env.MARKET_STOCK_SAGA_TOKEN) return [403, { error: 'clé technique' }];
    stock.calls++;
    if (stock.mode === 'down') return [503, { error: 'Stock arrêté' }];
    if (req.url === '/v1/stock/reserve') {
      if (stock.insufficient.has(body.product_id)) return [409, { error: 'Stock insuffisant.' }];
      const existing = stock.reservations.get(body.reservation_key);
      if (!existing) stock.reservations.set(body.reservation_key, { ...body, status: 'RESERVED' });
      return [200, { reservation: stock.reservations.get(body.reservation_key) }];
    }
    if (req.url !== '/v1/stock/release') return [405, { error: `Route inconnue : ${req.url}` }];
    const reservation = stock.reservations.get(body.reservation_key);
    if (!reservation) return [404, { error: 'Réservation inconnue.' }];
    reservation.status = 'RELEASED';
    return [200, { reservation }];
  });
  const { settle } = require('../payments-service/src/settle');
  const payments = await listen(async (req, body) => {
    if (req.headers['x-market-payment'] !== process.env.MARKET_PAYMENT_TOKEN) return [403, { error: 'clé technique' }];
    try { return [200, await settle(db.payments, body)]; }
    catch (issue) { return [issue.status || 500, { error: issue.message }]; }
  });

  process.env.CATALOG_URL = `http://127.0.0.1:${catalogue.address().port}`;
  process.env.INVENTORY_URL = `http://127.0.0.1:${inventory.address().port}`;
  process.env.PAYMENTS_URL = `http://127.0.0.1:${payments.address().port}`;
  process.env.MARKET_STOCK_SAGA_TOKEN = 'stock-saga-test-key';
  process.env.MARKET_PAYMENT_TOKEN = 'payment-test-key';
  const saga = require('../orders-service/src/checkout');

  t.after(async () => {
    for (const server of [catalogue, inventory, payments]) server.close();
    await db.end();
  });

  // Fait avancer la Saga jusqu'à ce qu'aucune étape ne soit prête.
  async function drain() {
    for (let i = 0; i < 40 && await saga.advanceCheckout(db.orders); i++);
  }
  async function order(items) {
    const id = await saga.createOrder(db.orders, { idempotency_key: `test-${randomUUID()}`, customer_id: 1, warehouse_id: 1, items }, operator);
    await drain();
    return id;
  }
  const view = (id) => saga.ordersView(db.orders, id);
  const released = (id) => [...stock.reservations.values()].filter((r) => r.order_id === id && r.status === 'RELEASED').length;

  await t.test('commande créée : lignes, total en centimes et stock réservé', async () => {
    const id = await order([{ product_id: 501, quantity: 2 }, { product_id: 502, quantity: 1 }]);
    const created = await view(id);
    assert.equal(created.total_cents, 2 * 1250 + 4990);
    assert.equal(created.items.length, 2);
    assert.equal(created.stage, 'AWAITING_PAYMENT');
    assert.equal([...stock.reservations.values()].filter((r) => r.order_id === id).length, 2);
  });

  await t.test('paiement accepté : commande PAID, paiement enregistré et événement order.paid dans l\'Outbox', async () => {
    const id = await order([{ product_id: 503, quantity: 3 }]);
    await saga.choosePayment(db.orders, id, 'APPROVED', operator);
    await drain();
    const paid = await view(id);
    assert.deepEqual([paid.status, paid.stage], ['PAID', 'DONE']);
    const payment = await db.payments.query('SELECT status, amount_cents FROM payments.payments WHERE order_id = $1', [id]);
    assert.deepEqual(payment.rows, [{ status: 'APPROVED', amount_cents: 900 }]);
    const outbox = await db.orders.query('SELECT payload FROM orders.outbox_events WHERE order_id = $1', [id]);
    assert.equal(outbox.rows[0].payload.event_type, 'order.paid');
    assert.equal(outbox.rows[0].payload.total_cents, 900);
    assert.equal(released(id), 0);
  });

  await t.test('paiement refusé : le stock réservé est rendu (compensation) et la commande passe en PAYMENT_FAILED', async () => {
    const id = await order([{ product_id: 504, quantity: 1 }, { product_id: 505, quantity: 2 }]);
    await saga.choosePayment(db.orders, id, 'REJECTED', operator);
    await drain();
    const failed = await view(id);
    assert.deepEqual([failed.status, failed.stage, failed.closed_reason], ['PAYMENT_FAILED', 'DONE', 'payment_failed']);
    assert.equal(released(id), 2, 'les deux réservations doivent être restituées');
    const payment = await db.payments.query('SELECT status FROM payments.payments WHERE order_id = $1', [id]);
    assert.equal(payment.rows[0].status, 'REJECTED');
  });

  await t.test('plafond de 200 € : paiement confirmé mais refusé par Paiement, stock rendu, rejeu identique', async () => {
    const id = await order([{ product_id: 502, quantity: 5 }]);
    assert.equal((await view(id)).total_cents, 24950);
    await saga.choosePayment(db.orders, id, 'APPROVED', operator);
    await drain();
    const failed = await view(id);
    assert.deepEqual([failed.status, failed.stage, failed.closed_reason], ['PAYMENT_FAILED', 'DONE', 'payment_failed']);
    assert.equal(released(id), 1, 'la réservation doit être restituée');
    const body = { order_id: id, amount_cents: 24950, decision: 'APPROVED', operator_id: operator };
    const again = await settle(db.payments, body);
    assert.deepEqual([again.status, again.reason, again.limit_cents], ['REJECTED', 'amount_limit', 20000]);
    const rows = await db.payments.query('SELECT status FROM payments.payments WHERE order_id = $1', [id]);
    assert.deepEqual(rows.rows, [{ status: 'REJECTED' }]);
  });

  await t.test('exactement 200 € : le paiement est accepté', async () => {
    const id = await order([{ product_id: 501, quantity: 16 }]);
    assert.equal((await view(id)).total_cents, 20000);
    await saga.choosePayment(db.orders, id, 'APPROVED', operator);
    await drain();
    assert.equal((await view(id)).status, 'PAID');
  });

  await t.test('stock insuffisant sur une ligne : la ligne déjà réservée est rendue, commande CANCELLED', async () => {
    stock.insufficient.add(507);
    const id = await order([{ product_id: 506, quantity: 1 }, { product_id: 507, quantity: 5 }]);
    stock.insufficient.clear();
    const cancelled = await view(id);
    assert.deepEqual([cancelled.status, cancelled.stage], ['CANCELLED', 'DONE']);
    assert.equal(released(id), 1);
  });

  await t.test('rejeu de la même commande : même identifiant, aucune nouvelle commande ni réservation', async () => {
    const body = { idempotency_key: `test-${randomUUID()}`, customer_id: 1, warehouse_id: 1, items: [{ product_id: 501, quantity: 1 }] };
    const first = await saga.createOrder(db.orders, body, operator);
    const before = stock.reservations.size;
    await drain();
    const replay = await saga.createOrder(db.orders, body, operator);
    await drain();
    assert.equal(replay, first);
    assert.equal(stock.reservations.size, before + 1);
    const count = await db.orders.query('SELECT count(*)::int AS n FROM orders.checkout WHERE request_key = $1', [body.idempotency_key]);
    assert.equal(count.rows[0].n, 1);
    await assert.rejects(saga.createOrder(db.orders, { ...body, items: [{ product_id: 501, quantity: 9 }] }, operator),
      { status: 409, message: 'Cette clé correspond déjà à une autre commande.' });
  });

  await t.test('rejeu du paiement : pas de double encaissement, décision contraire refusée (409)', async () => {
    const id = await order([{ product_id: 502, quantity: 1 }]);
    await saga.choosePayment(db.orders, id, 'APPROVED', operator);
    await saga.choosePayment(db.orders, id, 'APPROVED', operator);
    await drain();
    await assert.rejects(saga.choosePayment(db.orders, id, 'REJECTED', operator), { status: 409 });
    const body = { order_id: id, amount_cents: 4990, decision: 'APPROVED', operator_id: operator };
    const again = await settle(db.payments, body);
    assert.equal(again.status, 'APPROVED');
    await assert.rejects(settle(db.payments, { ...body, decision: 'REJECTED' }), { status: 409 });
    await assert.rejects(settle(db.payments, { ...body, amount_cents: 1 }), { status: 409 });
    const rows = await db.payments.query('SELECT count(*)::int AS n FROM payments.payments WHERE order_id = $1', [id]);
    assert.equal(rows.rows[0].n, 1);
  });

  await t.test('erreurs contrôlées : client inconnu (404), produit archivé (409), commande inconnue (404)', async () => {
    const base = { customer_id: 1, warehouse_id: 1, items: [{ product_id: 501, quantity: 1 }] };
    await assert.rejects(saga.createOrder(db.orders, { ...base, idempotency_key: `test-${randomUUID()}`, customer_id: 999999 }, operator), { status: 404 });
    await assert.rejects(saga.createOrder(db.orders, { ...base, idempotency_key: `test-${randomUUID()}`, items: [{ product_id: 599, quantity: 1 }] }, operator), { status: 409 });
    await assert.rejects(saga.choosePayment(db.orders, 99999999, 'APPROVED', operator), { status: 404 });
    await assert.rejects(saga.ordersView(db.orders, 99999999), { status: 404 });
  });

  await t.test('panne Stock : reprise bornée, circuit breaker ouvert, puis reprise de la commande', async (st) => {
    st.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    stock.mode = 'down';
    const id = await saga.createOrder(db.orders, { idempotency_key: `test-${randomUUID()}`, customer_id: 1, warehouse_id: 1,
      items: [{ product_id: 503, quantity: 1 }] }, operator);
    const retry = () => db.orders.query('UPDATE orders.checkout SET next_attempt_at = now() WHERE order_id = $1', [id]);
    const callsBefore = stock.calls;
    for (let i = 0; i < 4; i++) {
      assert.equal(await saga.advanceCheckout(db.orders), false);
      await retry();
    }
    assert.equal(stock.calls - callsBefore, 3, 'après 3 erreurs, le circuit ne rappelle plus le Stock');
    const health = await saga.health(db.orders);
    assert.equal(health.circuits.stock, 'open');
    assert.ok(health.saga_retries >= 1);
    assert.equal((await view(id)).last_error, 'retry_pending');

    stock.mode = 'ok';
    st.mock.timers.tick(15_000);
    await drain();
    assert.equal((await saga.health(db.orders)).circuits.stock, 'closed');
    const resumed = await view(id);
    assert.deepEqual([resumed.stage, resumed.last_error], ['AWAITING_PAYMENT', null]);
  });
});
