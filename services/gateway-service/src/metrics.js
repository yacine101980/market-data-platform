'use strict';

const { Kafka, logLevel } = require('kafkajs');

const topics = ['stock.events', process.env.SALES_EVENTS_TOPIC || 'orders.paid'];
const kafka = new Kafka({
  clientId: 'market-monitoring', brokers: ['kafka:19092'], connectionTimeout: 1500, requestTimeout: 2500,
  logLevel: logLevel.NOTHING, retry: { retries: 0 },
});

async function highWatermarks() {
  const admin = kafka.admin();
  try {
    await admin.connect();
    const offsets = await Promise.all(topics.map(async (topic) => (await admin.fetchTopicOffsets(topic))
      .map((partition) => ({ topic, partition: partition.partition, offset: Number(partition.high) }))));
    return offsets.flat();
  } catch {
    return [];
  } finally {
    await admin.disconnect().catch(() => {});
  }
}

async function formatMetrics(snapshot) {
  const offsets = await highWatermarks();
  const lines = [];
  function sample(name, value, labels = {}) {
    if (!Number.isFinite(value)) return;
    const tag = Object.entries(labels).map(([key, val]) => `${key}=${JSON.stringify(String(val))}`).join(',');
    lines.push(`${name}${tag ? `{${tag}}` : ''} ${value}`);
  }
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
    }
  }
  lines.push('# TYPE market_gateway_requests_total counter', '# TYPE market_gateway_errors_total counter',
    '# TYPE market_gateway_duration_seconds_total counter');
  for (const [route, totals] of Object.entries(snapshot.traffic)) {
    sample('market_gateway_requests_total', totals.requests, { route });
    sample('market_gateway_errors_total', totals.server_errors, { route });
    sample('market_gateway_duration_seconds_total', totals.latency_total_ms / 1000, { route });
  }
  lines.push('# TYPE market_kafka_high_watermark_total counter');
  for (const entry of offsets) {
    sample('market_kafka_high_watermark_total', entry.offset, { topic: entry.topic, partition: entry.partition });
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { formatMetrics };
