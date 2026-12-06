'use strict';

const { Kafka, logLevel } = require('kafkajs');
const { setTimeout: sleep } = require('node:timers/promises');
const { poolFor, transaction } = require('../shared/pool');

const service = 'orders-outbox-worker';
const pool = poolFor(service);
const kafka = new Kafka({ clientId: service, brokers: [process.env.KAFKA_BROKER || 'kafka:19092'], logLevel: logLevel.WARN });
const producer = kafka.producer({ allowAutoTopicCreation: false });
const topic = process.env.SALES_EVENTS_TOPIC || 'orders.paid';
let running = true;

async function publishOne() {
  return transaction(pool, async (db) => {
    const { rows } = await db.query(`SELECT order_id, event_id, payload FROM orders.outbox_events
      WHERE published_at IS NULL ORDER BY created_at, order_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!rows.length) return false;
    const item = rows[0];
    await producer.send({ topic, acks: -1, messages: [{
      key: String(item.order_id), value: JSON.stringify(item.payload), headers: { event_id: item.event_id },
    }] });
    await db.query('UPDATE orders.outbox_events SET published_at = now() WHERE order_id = $1', [item.order_id]);
    return true;
  });
}

async function start() {
  await producer.connect();
  try {
    while (running) {
      try {
        if (!await publishOne()) await sleep(900);
      } catch {
        console.error(JSON.stringify({ service, level: 'error', code: 'publication_retry' }));
        await sleep(3500);
      }
    }
  } finally {
    await producer.disconnect();
    await pool.end();
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { running = false; });
start().catch(() => {
  console.error(JSON.stringify({ service, level: 'error', code: 'startup_failed' }));
  process.exitCode = 1;
});
