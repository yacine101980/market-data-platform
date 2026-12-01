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

function reservationKey(value) {
  if (typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.trim().length > 128) {
    badRequest('reservation_key invalide');
  }

  return value.trim();
}

function validateReserve(body) {
  return {
    reservation_key: reservationKey(body.reservation_key),
    order_id: positiveInteger(body.order_id, 'order_id', true),
    product_id: positiveInteger(body.product_id, 'product_id'),
    warehouse_id: positiveInteger(body.warehouse_id, 'warehouse_id'),
    quantity: positiveInteger(body.quantity, 'quantity')
  };
}

function validateRelease(body) {
  return reservationKey(body.reservation_key);
}

module.exports = { validateReserve, validateRelease };