'use strict';

const repository = require('../repositories/stock.repository');
const dto = require('../dto/reservation.dto');

const serviceName = 'inventory-service';

async function listStock() {
  const data = await repository.getStock();
  return { service: serviceName, count: data.length, data };
}

async function listWarehouses() {
  const warehouses = await repository.getWarehouses();

  const data = warehouses.map((warehouse) => {
    const capacity = Number(warehouse.capacity_units);
    const occupied = Number(warehouse.occupied_units);

    const fillRate = capacity > 0
      ? Number(((occupied / capacity) * 100).toFixed(2))
      : null;

    return {
      id: warehouse.id,
      name: warehouse.name,
      capacity_units: capacity,
      occupied_units: occupied,
      available_capacity_units: capacity - occupied,
      fill_rate_pct: fillRate,
      status: fillRate === null
        ? 'UNKNOWN'
        : fillRate > 90
          ? 'SATURATION_PROCHE'
          : 'NORMAL'
    };
  });

  return {
    service: 'inventory-service',
    count: data.length,
    data
  };
}
async function getSummary() {
  const data = await repository.getSummary();
  return { service: serviceName, count: data.length, data };
}

async function health() {
  await repository.checkDatabase();
  return {
    service: serviceName,
    status: 'ok',
    database: process.env.DB_NAME || 'market_db'
  };
}

async function reserve(body) {
  const input = dto.validateReserve(body);
  const reservation = await repository.reserveStock(input);
  return { service: serviceName, reservation };
}

async function release(body) {
  const key = dto.validateRelease(body);
  const reservation = await repository.releaseStock(key);
  return { service: serviceName, reservation };
}

module.exports = {
  listStock,
  listWarehouses,
  getSummary,
  health,
  reserve,
  release
};