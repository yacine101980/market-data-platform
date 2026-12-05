
'use strict';

const { Kafka, logLevel } = require('kafkajs');
const pool = require('../config/database');

const kafka = new Kafka({
  clientId: 'inventory-outbox-worker',
  brokers: [process.env.KAFKA_BROKER || 'kafka:19092'],
  logLevel: logLevel.WARN,
  retry: {
    retries: 8
  }
});

const producer = kafka.producer({
  allowAutoTopicCreation: false
});

let running = true;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Publier un événement non encore envoyé
async function publishOneEvent() {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verrouiller un événement pour éviter
    // que deux workers publient simultanément la même ligne.
    const result = await client.query(`
      SELECT
        id,
        event_id,
        event_type,
        reservation_key,
        payload
      FROM inventory.outbox_events
      WHERE published_at IS NULL
      ORDER BY id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `);

    if (result.rows.length === 0) {
      await client.query('COMMIT');
      return false;
    }

    const event = result.rows[0];

    // Envoyer l'événement vers Kafka.
    // La clé de réservation garantit que les événements
    // d'une même réservation vont dans la même partition.
    await producer.send({
      topic: 'stock.events',
      acks: -1,
      messages: [
        {
          key: event.reservation_key,
          value: JSON.stringify(event.payload),
          headers: {
            event_id: String(event.event_id)
          }
        }
      ]
    });

    // Marquer comme publié uniquement après
    // la confirmation de Kafka.
    await client.query(`
      UPDATE inventory.outbox_events
      SET
        published_at = NOW(),
        attempts = attempts + 1,
        last_error = NULL
      WHERE id = $1
    `, [event.id]);

    await client.query('COMMIT');

    console.log(
      `Event ${event.id} published: ${event.event_type}`
    );

    return true;

  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;

  } finally {
    client.release();
  }
}

async function start() {
  await producer.connect();

  console.log('Outbox worker connected to Kafka');

  try {
    while (running) {
      try {
        const published = await publishOneEvent();

        if (!published) {
          await sleep(1500);
        }

      } catch (error) {
        console.error(
          'Outbox publication error:',
          error.message
        );

        await sleep(4000);
      }
    }

  } finally {
    await producer.disconnect();
    await pool.end();
  }
}

process.on('SIGTERM', () => {
  running = false;
});

process.on('SIGINT', () => {
  running = false;
});

start().catch((error) => {
  console.error('Worker startup failed:', error);
  process.exitCode = 1;
});
