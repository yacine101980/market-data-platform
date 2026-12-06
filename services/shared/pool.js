'use strict';

const { Pool } = require('pg');

function poolFor(service) {
  const pool = new Pool({
    host: process.env.DB_HOST || 'postgres',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'market_db',
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    max: 5,
    connectionTimeoutMillis: 3500,
    statement_timeout: 4500,
    query_timeout: 6500,
  });
  pool.on('error', () => console.error(JSON.stringify({ service, level: 'error', code: 'pool_error' })));
  return pool;
}

async function transaction(pool, operation) {
  const connection = await pool.connect();
  let rollbackFailure;
  try {
    await connection.query('BEGIN');
    const result = await operation(connection);
    await connection.query('COMMIT');
    return result;
  } catch (error) {
    try { await connection.query('ROLLBACK'); }
    catch (issue) { rollbackFailure = issue; }
    throw error;
  } finally {
    connection.release(rollbackFailure);
  }
}

module.exports = { poolFor, transaction };
