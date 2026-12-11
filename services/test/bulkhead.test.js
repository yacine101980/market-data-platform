'use strict';

// Tests unitaires du bulkhead (cloisonnement des appels par dépendance).
const test = require('node:test');
const assert = require('node:assert/strict');
const { bulkhead } = require('../shared/bulkhead');

function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

test('bulkhead : au-delà de la limite, les appels attendent leur tour', async () => {
  const compartment = bulkhead('Catalogue', { limit: 2, queue: 5, waitMs: 1000 });
  const blocker = gate();
  let running = 0;
  let peak = 0;
  const work = () => compartment.run(async () => {
    peak = Math.max(peak, ++running);
    await blocker.promise;
    running--;
  });
  const calls = [work(), work(), work(), work()];
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([compartment.stats().active, compartment.stats().queued], [2, 2]);
  blocker.open();
  await Promise.all(calls);
  assert.equal(peak, 2);
  assert.deepEqual([compartment.stats().active, compartment.stats().queued, compartment.stats().completed], [0, 0, 4]);
});

test('bulkhead : file pleine, refus immédiat en 503', async () => {
  const compartment = bulkhead('Catalogue', { limit: 1, queue: 1, waitMs: 1000 });
  const blocker = gate();
  const first = compartment.run(() => blocker.promise);
  const second = compartment.run(async () => 'servi');
  await assert.rejects(compartment.run(async () => 'jamais'), { status: 503, code: 'bulkhead_full', reason: 'queue_full' });
  assert.equal(compartment.stats().rejected, 1);
  blocker.open();
  await first;
  assert.equal(await second, 'servi');
});

test('bulkhead : attente trop longue, refus en 503 sans bloquer le compartiment', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const compartment = bulkhead('Paiement', { limit: 1, queue: 3, waitMs: 500 });
  const blocker = gate();
  const first = compartment.run(() => blocker.promise);
  const waiting = compartment.run(async () => 'trop tard');
  t.mock.timers.tick(500);
  await assert.rejects(waiting, { status: 503, reason: 'wait_timeout' });
  assert.equal(compartment.stats().queued, 0);
  blocker.open();
  await first;
  assert.equal(compartment.stats().active, 0);
});

test('bulkhead : une erreur libère la place', async () => {
  const compartment = bulkhead('Stock', { limit: 1, queue: 0, waitMs: 100 });
  await assert.rejects(compartment.run(async () => { throw new Error('panne'); }), { message: 'panne' });
  assert.equal(await compartment.run(async () => 'ok'), 'ok');
});

test('bulkhead : un service saturé ne bloque pas les autres compartiments', async () => {
  const catalogue = bulkhead('Catalogue', { limit: 2, queue: 0, waitMs: 100 });
  const stock = bulkhead('Stock', { limit: 2, queue: 0, waitMs: 100 });
  const hung = gate();
  const slow = [catalogue.run(() => hung.promise), catalogue.run(() => hung.promise)];
  await assert.rejects(catalogue.run(async () => 'catalogue'), { status: 503 });
  assert.equal(await stock.run(async () => 'stock répond'), 'stock répond');
  hung.open();
  await Promise.all(slow);
});
