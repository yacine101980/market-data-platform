'use strict';

// Tests unitaires du plafond d'encaissement (refus au-dessus de 200 €).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/layout');
const { effectiveDecision, paymentLimit } = require('../payments-service/src/settle');

test('au-dessus du plafond, une confirmation devient un refus', () => {
  assert.deepEqual(effectiveDecision(20001, 'APPROVED', 20000), { status: 'REJECTED', reason: 'amount_limit' });
  assert.deepEqual(effectiveDecision(20000, 'APPROVED', 20000), { status: 'APPROVED', reason: null });
  assert.deepEqual(effectiveDecision(99999, 'REJECTED', 20000), { status: 'REJECTED', reason: 'operator' });
});

test('le plafond vaut 200 € par défaut et se règle par PAYMENT_LIMIT_CENTS', (t) => {
  const saved = process.env.PAYMENT_LIMIT_CENTS;
  t.after(() => { if (saved === undefined) delete process.env.PAYMENT_LIMIT_CENTS; else process.env.PAYMENT_LIMIT_CENTS = saved; });
  delete process.env.PAYMENT_LIMIT_CENTS;
  assert.equal(paymentLimit(), 20000);
  process.env.PAYMENT_LIMIT_CENTS = '50000';
  assert.equal(paymentLimit(), 50000);
  process.env.PAYMENT_LIMIT_CENTS = 'abc';
  assert.equal(paymentLimit(), 20000);
});
