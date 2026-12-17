'use strict';

const { timingSafeEqual } = require('node:crypto');

function error(status, message) {
  return Object.assign(new Error(message), { status });
}

function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

async function json(req, limit = 32768) {
  const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw error(415, 'Content-Type application/json requis.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      req.resume();
      throw error(413, 'Requête trop volumineuse.');
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw error(400, 'Un objet JSON valide est requis.');
  }
}

function equalSecret(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const supplied = Buffer.from(actual);
  const known = Buffer.from(expected);
  return supplied.length === known.length && timingSafeEqual(supplied, known);
}

function internal(req) {
  if (!equalSecret(req.headers['x-market-internal'], process.env.MARKET_INTERNAL_TOKEN)) {
    throw error(403, 'Accès interne requis.');
  }
}

function positiveInt(value, field, max = 2147483647) {
  if (!Number.isInteger(value) || value < 1 || value > max) throw error(400, `${field} est invalide.`);
  return value;
}

function failure(res, service, unexpected) {
  const status = unexpected.status || 503;
  if (status >= 500) console.error(JSON.stringify({ service, level: 'error', code: unexpected.code || 'unavailable' }));
  send(res, status, { error: status < 500 ? unexpected.message : 'Service temporairement indisponible.' });
}

module.exports = { error, send, json, equalSecret, internal, positiveInt, failure };
