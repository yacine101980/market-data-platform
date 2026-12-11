'use strict';

// Retard de lecture (lag) des consommateurs Spark Structured Streaming.
// Spark garde ses offsets dans le checkpoint : le driver les expose (/progress, voir spark/jobs/market_common.py)
// et le lag d'une partition = dernier offset écrit dans Kafka − prochain offset que Spark doit lire.
// Le dernier état connu est conservé : si Spark s'arrête, le lag continue de monter à chaque nouveau message.

function consumerName(query) {
  if (query.name) return query.name;
  const path = /\[(.*)\]$/.exec(query.sink || '')?.[1] || '';
  return path.split('/').filter(Boolean).slice(-2).join('/') || query.id;
}

// Extrait, pour chaque requête lisant Kafka, la position par topic et partition.
function kafkaPositions(progress) {
  const rows = [];
  for (const query of progress?.queries || []) {
    for (const source of query.sources || []) {
      if (!/^Kafka/.test(source.description || '') || !source.end_offset || typeof source.end_offset !== 'object') continue;
      for (const [topic, partitions] of Object.entries(source.end_offset)) {
        for (const [partition, offset] of Object.entries(partitions)) {
          if (!Number.isInteger(offset) || offset < 0) continue;
          rows.push({ consumer: consumerName(query), topic, partition: Number(partition), offset,
            input_rows_per_second: source.input_rows_per_second ?? 0,
            processed_rows_per_second: source.processed_rows_per_second ?? 0,
            trigger_seconds: (query.trigger_ms ?? 0) / 1000 });
        }
      }
    }
  }
  return rows;
}

function tracker() {
  const positions = new Map();
  return {
    update(rows) {
      for (const row of rows) positions.set(`${row.consumer}|${row.topic}|${row.partition}`, row);
    },
    positions() {
      return [...positions.values()];
    },
    // highWatermarks : [{ topic, partition, offset }] (offset = prochain offset qui sera écrit).
    lag(highWatermarks) {
      const high = new Map(highWatermarks.map((entry) => [`${entry.topic}|${entry.partition}`, entry.offset]));
      return this.positions().filter((row) => high.has(`${row.topic}|${row.partition}`)).map((row) => {
        const latest = high.get(`${row.topic}|${row.partition}`);
        return { ...row, high: latest, lag: Math.max(0, latest - row.offset) };
      });
    },
  };
}

module.exports = { consumerName, kafkaPositions, tracker };
