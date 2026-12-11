'use strict';

// Tests unitaires du calcul du retard de lecture (lag) des consommateurs Spark.
const test = require('node:test');
const assert = require('node:assert/strict');
const { consumerName, kafkaPositions, tracker, throughput, activeAlerts } = require('../gateway-service/src/lag');

const progress = (offset, rate = 2) => ({
  queries: [
    { id: 'q1', name: null, trigger_ms: 1200, sink: 'DeltaSink[s3a://market-lakehouse/streams/demo/raw/stock_events]',
      sources: [{ description: 'KafkaV2[Subscribe[stock.events]]', end_offset: { 'stock.events': { 0: offset } },
        input_rows_per_second: rate, processed_rows_per_second: rate * 2 }] },
    { id: 'q2', name: null, sink: 'DeltaSink[s3a://market-lakehouse/streams/demo/silver/stock_events]',
      sources: [{ description: 'DeltaSource[s3a://market-lakehouse/streams/demo/raw/stock_events]', end_offset: { reservoirVersion: 3 } }] },
  ],
});

test('le consommateur est nommé d\'après sa table de destination', () => {
  assert.equal(consumerName({ sink: 'DeltaSink[s3a://b/streams/x/raw/paid_orders]' }), 'raw/paid_orders');
  assert.equal(consumerName({ name: 'ventes', sink: 'DeltaSink[s3a://b/x]' }), 'ventes');
  assert.equal(consumerName({ id: 'abc' }), 'abc');
});

test('seules les sources Kafka donnent une position de lecture', () => {
  const rows = kafkaPositions(progress(7));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].consumer, rows[0].topic, rows[0].partition, rows[0].offset, rows[0].trigger_seconds],
    ['raw/stock_events', 'stock.events', 0, 7, 1.2]);
  assert.deepEqual(kafkaPositions({ queries: [{ sources: [{ description: 'KafkaV2', end_offset: null }] }] }), []);
  assert.deepEqual(kafkaPositions(null), []);
});

test('lag = dernier offset Kafka − prochain offset lu par Spark', () => {
  const consumers = tracker();
  consumers.update(kafkaPositions(progress(7)));
  const [row] = consumers.lag([{ topic: 'stock.events', partition: 0, offset: 12 }, { topic: 'orders.paid', partition: 0, offset: 3 }]);
  assert.deepEqual([row.consumer, row.high, row.lag], ['raw/stock_events', 12, 5]);
});

test('à jour : lag nul ; jamais négatif', () => {
  const consumers = tracker();
  consumers.update(kafkaPositions(progress(12)));
  assert.equal(consumers.lag([{ topic: 'stock.events', partition: 0, offset: 12 }])[0].lag, 0);
  assert.equal(consumers.lag([{ topic: 'stock.events', partition: 0, offset: 10 }])[0].lag, 0);
});

test('Spark arrêté : la dernière position connue est gardée et le lag monte avec les nouveaux messages', () => {
  const consumers = tracker();
  consumers.update(kafkaPositions(progress(12)));
  consumers.update(kafkaPositions(null));
  assert.equal(consumers.lag([{ topic: 'stock.events', partition: 0, offset: 40 }])[0].lag, 28);
  consumers.update(kafkaPositions(progress(40)));
  assert.equal(consumers.lag([{ topic: 'stock.events', partition: 0, offset: 40 }])[0].lag, 0);
});

test('le débit Kafka se calcule entre deux lectures espacées', () => {
  const rates = throughput(1000);
  const at = (offset) => [{ topic: 'stock.events', partition: 0, offset }];
  assert.equal(rates.update(at(10), 0)[0].messages_per_second, null);
  assert.equal(rates.update(at(30), 4000)[0].messages_per_second, 5);
  // Lecture trop rapprochée : on garde le dernier débit sans recalculer.
  assert.equal(rates.update(at(31), 4200)[0].messages_per_second, 5);
  assert.equal(rates.update(at(31), 6000)[0].messages_per_second, 0.5);
  // Topic recréé (offset en baisse) : jamais de débit négatif.
  assert.equal(rates.update(at(0), 8000)[0].messages_per_second, 0);
});

test('les alertes Prometheus sont triées, critiques et déclenchées en premier', () => {
  const alerts = activeAlerts({ data: { alerts: [
    { labels: { alertname: 'MarketStreamLagging', severity: 'warning', consumer: 'raw/stock_events' }, state: 'pending',
      annotations: { summary: 'retard' }, activeAt: '2026-12-11T10:00:00Z' },
    { labels: { alertname: 'MarketBulkheadRejecting', severity: 'warning' }, state: 'firing', annotations: {} },
    { labels: { alertname: 'MarketStreamLagCritical', severity: 'critical' }, state: 'firing', annotations: { summary: 'grave' } },
  ] } });
  assert.deepEqual(alerts.map((a) => a.name), ['MarketStreamLagCritical', 'MarketBulkheadRejecting', 'MarketStreamLagging']);
  assert.deepEqual(alerts[2].labels, { consumer: 'raw/stock_events' });
  assert.equal(alerts[2].summary, 'retard');
  assert.deepEqual(activeAlerts({}), []);
  assert.deepEqual(activeAlerts(null), []);
});
