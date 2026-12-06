'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { randomBytes } = require('node:crypto');

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
const context = new AsyncLocalStorage();
const traceablePaths = new Set([
  '/session', '/session/login', '/session/logout', '/internal/login', '/internal/settle',
  '/orders-api/summary', '/orders-api/customers', '/customers', '/summary',
  '/api/stock', '/api/warehouses', '/api/v1/stock/availability', '/api/v1/stock/adjust',
  '/catalog-api/graphql', '/analytics-api/v1/dashboard/summary', '/analytics-api/v1/dashboard/sales',
  '/observability-api/status',
]);
const orderPath = /^\/(?:orders-api\/)?v1\/orders(?:\/[0-9]+(?:\/payment)?)?$/;
const paymentPath = /^\/(?:payments-api\/)?v1\/payments\/[0-9]+$/;
let inFlight = 0;

function attribute(key, value) {
  return { key, value: Number.isInteger(value) ? { intValue: String(value) } : { stringValue: value } };
}

function exportSpan(service, span, status) {
  if (inFlight >= 32) return;
  inFlight++;
  const body = { resourceSpans: [{
    resource: { attributes: [attribute('service.name', service)] },
    scopeSpans: [{ scope: { name: 'market.http' }, spans: [{
      traceId: span.traceId, spanId: span.spanId, parentSpanId: span.parentSpanId, name: span.name, kind: 2,
      startTimeUnixNano: span.started.toString(),
      endTimeUnixNano: (span.started + process.hrtime.bigint() - span.elapsedStart).toString(),
      attributes: [attribute('http.response.status_code', status)], status: { code: status >= 500 ? 2 : 0 },
    }] }],
  }] };
  void fetch(new URL('/v1/traces', endpoint), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(2000),
  }).then((response) => response.body?.cancel()).catch(() => {}).finally(() => { inFlight--; });
}

function traced(service, handler, { trustParent = true } = {}) {
  if (!endpoint) return handler;
  return (req, res) => {
    const path = req.url?.split('?')[0];
    if (!path || (!traceablePaths.has(path) && !orderPath.test(path) && !paymentPath.test(path))) return handler(req, res);
    const parent = trustParent && typeof req.headers.traceparent === 'string'
      ? /^00-([a-f0-9]{32})-([a-f0-9]{16})-01$/.exec(req.headers.traceparent) : null;
    const span = { traceId: parent?.[1] || randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex'),
      parentSpanId: parent?.[2], name: `${req.method} ${path.replace(/\/[0-9]+(?=\/|$)/g, '/:id')}`,
      started: BigInt(Date.now()) * 1000000n, elapsedStart: process.hrtime.bigint(), };
    res.once('finish', () => exportSpan(service, span, res.statusCode));
    return context.run(span, () => handler(req, res));
  };
}

function traceHeaders() {
  const span = context.getStore();
  if (!span) return {};
  return { traceparent: `00-${span.traceId}-${span.spanId}-01` };
}

function traceId() {
  return context.getStore()?.traceId;
}

module.exports = { traced, traceHeaders, traceId };
