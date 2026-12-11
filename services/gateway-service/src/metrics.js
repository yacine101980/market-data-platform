'use strict';

const { Kafka, logLevel } = require('kafkajs');
const { kafkaPositions, tracker } = require('./lag');

const defaultTopics = ['stock.events', process.env.SALES_EVENTS_TOPIC || 'orders.paid'];
const progressUrl = process.env.SPARK_PROGRESS_URL || 'http://spark-stream:9108/progress';
const kafka = new Kafka({
  clientId: 'market-monitoring', brokers: ['kafka:19092'], connectionTimeout: 1500, requestTimeout: 2500,
  logLevel: logLevel.NOTHING, retry: { retries: 0 },
});
const consumers = tracker();

async function highWatermarks(topics) {
  const admin = kafka.admin();
  try {
    await admin.connect();
    const offsets = await Promise.all(topics.map(async (topic) => (await admin.fetchTopicOffsets(topic).catch(() => []))
      .map((partition) => ({ topic, partition: partition.partition, offset: Number(partition.high) }))));
    return offsets.flat();
  } catch {
    return [];
  } finally {
    await admin.disconnect().catch(() => {});
  }
}

// Position de lecture des requêtes Spark ; null si le driver ne répond pas.
async function sparkProgress() {
  try {
    const response = await fetch(progressUrl, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (!response.ok) { await response.body?.cancel(); return null; }
    return kafkaPositions(await response.json());
  } catch {
    return null;
  }
}

async function streamState() {
  const positions = await sparkProgress();
  if (positions) consumers.update(positions);
  const topics = [...new Set([...defaultTopics, ...consumers.positions().map((row) => row.topic)])];
  const offsets = await highWatermarks(topics);
  return { up: positions !== null, offsets, lag: consumers.lag(offsets), live: positions || [] };
}

// pending : promesse de l'état des services ; la lecture Kafka/Spark se fait en parallèle.
async function formatMetrics(pending) {
  const [snapshot, stream] = await Promise.all([pending, streamState()]);
  const lines = [];
  function sample(name, value, labels = {}) {
    if (!Number.isFinite(value)) return;
    const tag = Object.entries(labels).map(([key, val]) => `${key}=${JSON.stringify(String(val))}`).join(',');
    lines.push(`${name}${tag ? `{${tag}}` : ''} ${value}`);
  }
  const compartments = [];
  for (const service of snapshot.services) {
    const tags = { service: service.name };
    sample('market_service_healthy', Number(['ok', 'reachable'].includes(service.status)), tags);
    sample('market_service_probe_duration_seconds', service.duration_ms / 1000, tags);
    if (service.details) {
      sample('market_checkout_retries', service.details.saga_retries);
      sample('market_checkout_outbox_pending', service.details.outbox_pending);
      sample('market_checkout_outbox_oldest_pending_seconds', service.details.oldest_pending_seconds ?? 0);
      for (const [dependency, status] of Object.entries(service.details.circuits)) {
        sample('market_checkout_circuit_closed', Number(status === 'closed'), { dependency });
      }
      for (const entry of service.details.bulkheads || []) compartments.push({ service: 'Commandes', ...entry });
    }
  }
  // Bulkhead : places occupées, file d'attente et refus par compartiment (un par service appelé).
  for (const entry of snapshot.bulkheads || []) compartments.push({ service: 'Passerelle', ...entry });
  lines.push('# TYPE market_bulkhead_rejected_total counter');
  for (const [metric, field] of [['market_bulkhead_rejected_total', 'rejected'], ['market_bulkhead_active', 'active'],
    ['market_bulkhead_queued', 'queued'], ['market_bulkhead_limit', 'limit']]) {
    for (const entry of compartments) sample(metric, entry[field], { service: entry.service, dependency: entry.name });
  }
  lines.push('# TYPE market_gateway_requests_total counter', '# TYPE market_gateway_errors_total counter',
    '# TYPE market_gateway_duration_seconds_total counter');
  for (const [route, totals] of Object.entries(snapshot.traffic)) {
    sample('market_gateway_requests_total', totals.requests, { route });
    sample('market_gateway_errors_total', totals.server_errors, { route });
    sample('market_gateway_duration_seconds_total', totals.latency_total_ms / 1000, { route });
  }
  lines.push('# TYPE market_kafka_high_watermark_total counter');
  for (const entry of stream.offsets) {
    sample('market_kafka_high_watermark_total', entry.offset, { topic: entry.topic, partition: entry.partition });
  }
  // Retard de lecture (lag) : messages écrits dans Kafka mais pas encore traités par Spark.
  sample('market_stream_progress_up', Number(stream.up));
  for (const row of stream.lag) {
    const tags = { consumer: row.consumer, topic: row.topic, partition: row.partition };
    sample('market_kafka_consumer_lag', row.lag, tags);
    sample('market_kafka_consumer_offset', row.offset, tags);
  }
  const seen = new Set();
  for (const row of stream.live) {
    if (seen.has(row.consumer)) continue;
    seen.add(row.consumer);
    sample('market_stream_input_rows_per_second', row.input_rows_per_second, { consumer: row.consumer });
    sample('market_stream_processed_rows_per_second', row.processed_rows_per_second, { consumer: row.consumer });
    sample('market_stream_trigger_seconds', row.trigger_seconds, { consumer: row.consumer });
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { formatMetrics, streamState };
