'use strict';

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
}

function positiveInteger(value, field, optional = false) {
  if (optional && (value === undefined || value === null)) {
    return null;
  }

  if (!Number.isInteger(value) ||
      value < 1 ||
      value > 2147483647) {
    badRequest(`${field} doit etre un entier positif`);
  }

  return value;
}

function operationKey(value, field) {
  if (typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.trim().length > 128) {
    badRequest(`${field} invalide`);
  }

  return value.trim();
}

function validateReserve(body) {
  return {
    reservation_key: operationKey(body.reservation_key, 'reservation_key'),
    order_id: positiveInteger(body.order_id, 'order_id', true),
    product_id: positiveInteger(body.product_id, 'product_id'),
    warehouse_id: positiveInteger(body.warehouse_id, 'warehouse_id'),
    quantity: positiveInteger(body.quantity, 'quantity')
  };
}

function validateRelease(body) {
  return operationKey(body.reservation_key, 'reservation_key');
}

function validateAdjustment(body) {
  const delta = body.quantity_delta;
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 2147483647) {
    badRequest('quantity_delta doit etre un entier non nul compris entre -2147483647 et 2147483647');
  }

  return {
    adjustment_key: operationKey(body.adjustment_key, 'adjustment_key'),
    product_id: positiveInteger(body.product_id, 'product_id'),
    warehouse_id: positiveInteger(body.warehouse_id, 'warehouse_id'),
    quantity_delta: delta
  };
}

module.exports = { validateReserve, validateRelease, validateAdjustment };
