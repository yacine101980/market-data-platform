'use strict';

const { error } = require('../shared/http');

function circuit() {
  let failures = 0;
  let openUntil = 0;
  let probing = false;
  return {
    status() {
      if (!openUntil) return 'closed';
      return Date.now() >= openUntil ? 'half_open' : 'open';
    },
    async run(operation) {
      if (Date.now() < openUntil || probing) throw error(503, 'Dépendance en pause après plusieurs erreurs.');
      probing = openUntil !== 0;
      try {
        const result = await operation();
        failures = 0;
        openUntil = 0;
        return result;
      } catch (issue) {
        if (issue.status >= 400 && issue.status < 500 && issue.status !== 429) {
          failures = 0;
          openUntil = 0;
        } else if (++failures >= 3) {
          openUntil = Date.now() + 15000;
        }
        throw issue;
      } finally {
        probing = false;
      }
    },
  };
}

module.exports = { circuit };
