'use strict';

const pool = require('../config/database');

async function getStock() {
  const result = await pool.query(
    'SELECT * FROM inventory.stock LIMIT 30'
  );
  return result.rows;
}

async function getWarehouses() {
  const result = await pool.query(`
    SELECT
      w.id,
      w.name,
      w.capacity_units,
      COALESCE(SUM(s.quantity), 0) AS occupied_units
    FROM inventory.warehouses w
    LEFT JOIN inventory.stock s
      ON w.id = s.warehouse_id
    GROUP BY w.id, w.name, w.capacity_units
    ORDER BY w.id
  `);

  return result.rows;
}

async function getSummary() {
  const result = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM inventory.warehouses) AS warehouses,
      (SELECT COUNT(*) FROM inventory.stock) AS stock_rows
  `);
  return result.rows;
}

async function checkDatabase() {
  await pool.query('SELECT 1');
  return true;
}

// Réserver du stock avec une transaction PostgreSQL
async function reserveStock(input) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const inserted = await client.query(`
      INSERT INTO inventory.stock_reservations
        (reservation_key, order_id, product_id,
         warehouse_id, quantity)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (reservation_key) DO NOTHING
      RETURNING *
    `, [
      input.reservation_key,
      input.order_id,
      input.product_id,
      input.warehouse_id,
      input.quantity
    ]);

    // Une réservation avec cette clé existe déjà
    if (inserted.rowCount === 0) {
      const existingResult = await client.query(`
        SELECT *
        FROM inventory.stock_reservations
        WHERE reservation_key = $1
        FOR UPDATE
      `, [input.reservation_key]);

      const existing = existingResult.rows[0];

      if (!existing) {
        throw new Error('Reservation introuvable apres conflit');
      }

      const sameRequest =
        existing.order_id === input.order_id &&
        existing.product_id === input.product_id &&
        existing.warehouse_id === input.warehouse_id &&
        existing.quantity === input.quantity;

      if (!sameRequest || existing.status !== 'RESERVED') {
        const err = new Error(
          'Cle de reservation deja utilisee'
        );
        err.statusCode = 409;
        throw err;
      }

      await client.query('COMMIT');

      return {
        ...existing,
        already_processed: true
      };
    }

    // Déduire uniquement si le stock est suffisant
    const updated = await client.query(`
      UPDATE inventory.stock
      SET quantity = quantity - $1
      WHERE product_id = $2
        AND warehouse_id = $3
        AND quantity >= $1
      RETURNING quantity
    `, [
      input.quantity,
      input.product_id,
      input.warehouse_id
    ]);

    if (updated.rowCount === 0) {
      const err = new Error(
        'Stock insuffisant ou inexistant'
      );
      err.statusCode = 409;
      throw err;
    }

    await client.query('COMMIT');

    return {
      ...inserted.rows[0],
      remaining_quantity: updated.rows[0].quantity,
      already_processed: false
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Restituer le stock sans le créditer deux fois
async function releaseStock(reservationKey) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const found = await client.query(`
      SELECT *
      FROM inventory.stock_reservations
      WHERE reservation_key = $1
      FOR UPDATE
    `, [reservationKey]);

    if (found.rowCount === 0) {
      const err = new Error('Reservation introuvable');
      err.statusCode = 404;
      throw err;
    }

    const reservation = found.rows[0];

    if (reservation.status === 'RELEASED') {
      await client.query('COMMIT');

      return {
        ...reservation,
        already_processed: true
      };
    }

    const updated = await client.query(`
      UPDATE inventory.stock
      SET quantity = quantity + $1
      WHERE product_id = $2
        AND warehouse_id = $3
      RETURNING quantity
    `, [
      reservation.quantity,
      reservation.product_id,
      reservation.warehouse_id
    ]);

    if (updated.rowCount === 0) {
      throw new Error('Ligne de stock introuvable');
    }

    const released = await client.query(`
      UPDATE inventory.stock_reservations
      SET status = 'RELEASED'
      WHERE id = $1
      RETURNING *
    `, [reservation.id]);

    await client.query('COMMIT');

    return {
      ...released.rows[0],
      remaining_quantity: updated.rows[0].quantity,
      already_processed: false
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  getStock,
  getWarehouses,
  getSummary,
  checkDatabase,
  reserveStock,
  releaseStock
};