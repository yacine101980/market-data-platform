
'use strict';

const pool = require('../config/database');
const { randomUUID } = require('node:crypto');

// Enregistrer un événement dans la transaction PostgreSQL
async function saveOutboxEvent(
  client,
  eventType,
  reservation,
  remainingQuantity
) {
  const event = {
    event_id: randomUUID(),
    event_type: eventType,
    reservation_key: reservation.reservation_key,
    product_id: reservation.product_id,
    warehouse_id: reservation.warehouse_id,
    quantity: reservation.quantity,
    remaining_quantity: Number(remainingQuantity),
    occurred_at: new Date().toISOString()
  };

  await client.query(`
    INSERT INTO inventory.outbox_events (
      event_id,
      event_type,
      reservation_key,
      product_id,
      warehouse_id,
      quantity,
      payload
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
  `, [
    event.event_id,
    event.event_type,
    event.reservation_key,
    event.product_id,
    event.warehouse_id,
    event.quantity,
    JSON.stringify(event)
  ]);
}

// Lire les stocks
async function getStock() {
  const result = await pool.query(
    'SELECT * FROM inventory.stock LIMIT 30'
  );

  return result.rows;
}

async function getAvailability() {
  const result = await pool.query(`
    SELECT product_id, SUM(quantity) AS available_units
    FROM inventory.stock
    GROUP BY product_id
    ORDER BY product_id
  `);
  return result.rows.map(({ product_id, available_units }) => ({
    product_id,
    available_units: Number(available_units),
  }));
}

// Lire les entrepôts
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

// Résumé
async function getSummary() {
  const result = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM inventory.warehouses) AS warehouses,
      (SELECT COUNT(*) FROM inventory.stock) AS stock_rows
  `);

  return result.rows;
}

// Vérifier PostgreSQL
async function checkDatabase() {
  await pool.query('SELECT 1');
  return true;
}

// Réserver du stock
async function reserveStock(input) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const inserted = await client.query(`
      INSERT INTO inventory.stock_reservations
        (
          reservation_key,
          order_id,
          product_id,
          warehouse_id,
          quantity
        )
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (reservation_key) DO NOTHING
      RETURNING *
    `, [
      input.reservation_key,
      input.order_id ?? null,
      input.product_id,
      input.warehouse_id,
      input.quantity
    ]);

    // Réservation déjà existante
    if (inserted.rowCount === 0) {
      const existingResult = await client.query(`
        SELECT *
        FROM inventory.stock_reservations
        WHERE reservation_key = $1
        FOR UPDATE
      `, [input.reservation_key]);

      const existing = existingResult.rows[0];

      if (!existing) {
        throw new Error(
          'Réservation introuvable après conflit'
        );
      }

      const sameRequest =
        existing.order_id === (input.order_id ?? null) &&
        existing.product_id === input.product_id &&
        existing.warehouse_id === input.warehouse_id &&
        existing.quantity === input.quantity;

      if (
        !sameRequest ||
        existing.status !== 'RESERVED'
      ) {
        const err = new Error(
          'Clé de réservation déjà utilisée'
        );

        err.statusCode = 409;
        throw err;
      }

      // Aucun nouvel événement pour un doublon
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

    // IMPORTANT : Outbox avant COMMIT
    await saveOutboxEvent(
      client,
      'stock.reserved',
      inserted.rows[0],
      updated.rows[0].quantity
    );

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

// Libérer le stock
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
      const err = new Error(
        'Réservation introuvable'
      );

      err.statusCode = 404;
      throw err;
    }

    const reservation = found.rows[0];

    // Déjà libérée : pas de deuxième crédit
    if (reservation.status === 'RELEASED') {
      await client.query('COMMIT');

      return {
        ...reservation,
        already_processed: true
      };
    }

    // Restituer la quantité réservée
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
      throw new Error(
        'Ligne de stock introuvable'
      );
    }

    // Marquer la réservation comme libérée
    const released = await client.query(`
      UPDATE inventory.stock_reservations
      SET status = 'RELEASED'
      WHERE id = $1
      RETURNING *
    `, [reservation.id]);

    // IMPORTANT : Outbox avant COMMIT
    await saveOutboxEvent(
      client,
      'stock.released',
      released.rows[0],
      updated.rows[0].quantity
    );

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
  getAvailability,
  getWarehouses,
  getSummary,
  checkDatabase,
  reserveStock,
  releaseStock
};
