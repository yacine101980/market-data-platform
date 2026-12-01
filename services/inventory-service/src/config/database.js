'use strict';

const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'postgres',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'market_db',
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  max: 3,
  connectionTimeoutMillis: 3500,
  query_timeout: 4500
});

pool.on('error', (err) => {
  console.error('[inventory-service] PostgreSQL error:', err.message);
});

module.exports = pool;