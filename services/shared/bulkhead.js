'use strict';

// Bulkhead (cloisonnement) : chaque dépendance a son propre compartiment d'appels simultanés.
// Si un service ralentit, seuls ses appels attendent puis sont refusés rapidement (503) :
// les appels vers les autres services gardent leurs places et continuent de répondre.
const { error } = require('./http');

function bulkhead(name, { limit = 16, queue = 32, waitMs = 1000 } = {}) {
  let active = 0;
  const waiting = [];
  const totals = { rejected: 0, completed: 0 };

  function reject(reason) {
    totals.rejected++;
    return Object.assign(error(503, `Service ${name} saturé, réessayer dans un instant.`), { code: 'bulkhead_full', reason });
  }

  function acquire() {
    if (active < limit) {
      active++;
      return Promise.resolve();
    }
    if (waiting.length >= queue) return Promise.reject(reject('queue_full'));
    return new Promise((resolve, fail) => {
      const entry = { resolve };
      entry.timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(entry), 1);
        fail(reject('wait_timeout'));
      }, waitMs);
      waiting.push(entry);
    });
  }

  function release() {
    const next = waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve();
    } else {
      active--;
    }
  }

  return {
    name,
    async run(operation) {
      await acquire();
      try {
        return await operation();
      } finally {
        totals.completed++;
        release();
      }
    },
    stats() {
      return { name, limit, queue_limit: queue, active, queued: waiting.length, ...totals };
    },
  };
}

function limits(prefix, defaults) {
  const read = (key, fallback) => {
    const value = Number(process.env[`${prefix}_${key}`] || fallback);
    if (!Number.isInteger(value) || value < 1 || value > 10000) throw new Error(`${prefix}_${key} doit être un entier positif.`);
    return value;
  };
  return { limit: read('CONCURRENCY', defaults.limit), queue: read('QUEUE', defaults.queue), waitMs: read('WAIT_MS', defaults.waitMs) };
}

module.exports = { bulkhead, limits };
