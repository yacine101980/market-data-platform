// Demonstration locale. Endpoints en lecture seule, sans authentification HTTP.
'use strict';
const http = require('node:http');
const { Pool } = require('pg');

const service = "orders-service";
const routes = {
  "/customers": "SELECT id, name, email FROM orders.customers ORDER BY id LIMIT 30",
  "/orders": "SELECT * FROM orders.orders LIMIT 30",
  "/summary": "SELECT (SELECT COUNT(*) FROM orders.customers) AS customers, (SELECT COUNT(*) FROM orders.orders) AS orders"
};
const pool = new Pool({
  host: process.env.DB_HOST || 'postgres',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'market_db',
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  max: 3,
  connectionTimeoutMillis: 3500,
  query_timeout: 4500,
});
pool.on('error', (err) => console.error(`[${service}] pool error:`, err.message));
function respond(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(body);
}
const server = http.createServer(async (req, res) => {
  let path;
  try { path = new URL(req.url, 'http://localhost').pathname; }
  catch { return respond(res, 400, { error: 'Invalid URL' }); }
  if (req.method !== 'GET') return respond(res, 405, { error: 'Only GET is allowed' });
  if (path === '/') return respond(res, 200, { service, message: 'Market MVP Node.js', routes: ['/health', ...Object.keys(routes)] });
  if (path !== '/health' && !Object.hasOwn(routes, path)) {
    return respond(res, 404, { error: 'Not found' });
  }
  try {
    const result = await pool.query(path === '/health' ? 'SELECT 1 AS ok' : routes[path]);
    if (path === '/health') return respond(res, 200, { service, status: 'ok', database: 'market_db' });
    return respond(res, 200, { service, count: result.rowCount, data: result.rows });
  } catch (err) {
    console.error(`[${service}] SQL error:`, err.message);
    respond(res, 503, { service, status: 'error', message: 'Database request failed; check docker compose logs' });
  }
});
server.listen(3000, '0.0.0.0', () => console.log(`${service} listening on 3000`));
const shutdown = () => server.close(() => pool.end().then(() => process.exit(0)).catch(() => process.exit(1)));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
