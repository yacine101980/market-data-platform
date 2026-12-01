'use strict';

const http = require('node:http');
const pool = require('./config/database');
const { handleRequest } = require('./controllers/stock.controller');

const PORT = Number(process.env.PORT || 3000);

const server = http.createServer(handleRequest);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`inventory-service listening on ${PORT}`);
});

async function shutdown() {
  server.close(async () => {
    try {
      await pool.end();
      process.exit(0);
    } catch (error) {
      console.error('Shutdown error:', error.message);
      process.exit(1);
    }
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);