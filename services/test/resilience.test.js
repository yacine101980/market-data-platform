'use strict';

// Tests unitaires : circuit breaker et validation d'une commande (sans base de données).
require('./helpers/layout');
const test = require('node:test');
const assert = require('node:assert/strict');
const { circuit } = require('../orders-service/src/circuit');
const { parseOrder } = require('../orders-service/src/checkout');

function failing(status) {
  return async () => { throw Object.assign(new Error('panne'), { status }); };
}

test('circuit breaker : s\'ouvre après 3 erreurs, coupe les appels, puis se referme après la pause', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const breaker = circuit();
  let calls = 0;
  const down = async () => { calls++; throw Object.assign(new Error('Stock arrêté'), { status: 503 }); };
  for (let i = 0; i < 3; i++) await assert.rejects(breaker.run(down), { status: 503 });
  assert.equal(breaker.status(), 'open');
  await assert.rejects(breaker.run(down), { status: 503, message: 'Dépendance en pause après plusieurs erreurs.' });
  assert.equal(calls, 3, 'le circuit ouvert ne doit plus appeler le service en panne');

  t.mock.timers.tick(15_000);
  assert.equal(breaker.status(), 'half_open');
  assert.equal(await breaker.run(async () => 'ok'), 'ok');
  assert.equal(breaker.status(), 'closed');
});

test('circuit breaker : un essai raté pendant la demi-ouverture rouvre le circuit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
  const breaker = circuit();
  for (let i = 0; i < 3; i++) await assert.rejects(breaker.run(failing(503)));
  t.mock.timers.tick(15_000);
  await assert.rejects(breaker.run(failing(503)));
  assert.equal(breaker.status(), 'open');
});

test('circuit breaker : un refus métier (4xx) ne compte pas comme une panne, un 429 si', async () => {
  const breaker = circuit();
  for (let i = 0; i < 5; i++) await assert.rejects(breaker.run(failing(409)));
  assert.equal(breaker.status(), 'closed');
  for (let i = 0; i < 3; i++) await assert.rejects(breaker.run(failing(429)));
  assert.equal(breaker.status(), 'open');
});

test('circuit breaker : un succès remet le compteur d\'erreurs à zéro', async () => {
  const breaker = circuit();
  await assert.rejects(breaker.run(failing(503)));
  await assert.rejects(breaker.run(failing(503)));
  await breaker.run(async () => 'ok');
  await assert.rejects(breaker.run(failing(503)));
  assert.equal(breaker.status(), 'closed');
});

const valid = { idempotency_key: 'commande-test-0001', customer_id: 1, warehouse_id: 1, items: [{ product_id: 2, quantity: 1 }] };

test('commande valide : les articles sont triés par produit', () => {
  const { key, request } = parseOrder({ ...valid, items: [{ product_id: 9, quantity: 2 }, { product_id: 3, quantity: 1 }] });
  assert.equal(key, 'commande-test-0001');
  assert.deepEqual(request.items.map((item) => item.product_id), [3, 9]);
});

for (const [label, body, message] of [
  ['clé d\'idempotence absente', { ...valid, idempotency_key: undefined }, 'Clé de commande invalide.'],
  ['clé trop courte', { ...valid, idempotency_key: 'court' }, 'Clé de commande invalide.'],
  ['aucun article', { ...valid, items: [] }, 'Une commande contient entre 1 et 10 articles.'],
  ['plus de 10 articles', { ...valid, items: Array.from({ length: 11 }, (_, i) => ({ product_id: i + 1, quantity: 1 })) }, 'Une commande contient entre 1 et 10 articles.'],
  ['quantité nulle', { ...valid, items: [{ product_id: 2, quantity: 0 }] }, 'quantity est invalide.'],
  ['quantité décimale', { ...valid, items: [{ product_id: 2, quantity: 1.5 }] }, 'quantity est invalide.'],
  ['quantité excessive', { ...valid, items: [{ product_id: 2, quantity: 1001 }] }, 'quantity est invalide.'],
  ['même produit sur deux lignes', { ...valid, items: [{ product_id: 2, quantity: 1 }, { product_id: 2, quantity: 3 }] }, 'Regrouper les quantités d’un même article.'],
  ['client absent', { ...valid, customer_id: undefined }, 'customer_id est invalide.'],
  ['panier mal formé', { ...valid, draft_id: 'pas-un-uuid' }, 'Identifiant de panier invalide.'],
]) {
  test(`commande refusée (400) : ${label}`, () => {
    assert.throws(() => parseOrder(body), { status: 400, message });
  });
}
