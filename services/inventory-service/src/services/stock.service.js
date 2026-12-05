
'use strict';

const repository = require('../repositories/stock.repository');
const dto = require('../dto/reservation.dto');

const serviceName = 'inventory-service';

// 1. Récupérer les stocks disponibles
async function listStock() {
  const data = await repository.getStock();

  return {
    service: serviceName,
    count: data.length,
    data
  };
}

async function listAvailability() {
  const data = await repository.getAvailability();
  return { service: serviceName, count: data.length, data };
}

// 2. Récupérer les entrepôts et calculer leur taux de remplissage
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
    service: serviceName,
    count: data.length,
    data
  };
}

// 3. Récupérer le résumé du stock
async function getSummary() {
  const data = await repository.getSummary();

  return {
    service: serviceName,
    count: data.length,
    data
  };
}

// 4. Vérifier la connexion PostgreSQL
async function health() {
  await repository.checkDatabase();

  return {
    service: serviceName,
    status: 'ok',
    database: process.env.DB_NAME || 'market_db'
  };
}

// 5. Réserver du stock
async function reserve(body) {
  // Valider les données reçues depuis l'API
  const input = dto.validateReserve(body);

  // Le repository gère la transaction PostgreSQL.
  // Il enregistrera aussi l'événement Outbox.
  const reservation = await repository.reserveStock(input);

  return {
    service: serviceName,
    reservation
  };
}

// 6. Libérer du stock
async function release(body) {
  // Valider la clé de réservation
  const key = dto.validateRelease(body);

  // Le repository gère la transaction PostgreSQL.
  // Il enregistrera aussi l'événement Outbox.
  const reservation = await repository.releaseStock(key);

  return {
    service: serviceName,
    reservation
  };
}

async function adjust(body) {
  const adjustment = await repository.adjustStock(dto.validateAdjustment(body));
  return { service: serviceName, adjustment };
}

// 7. Exporter les fonctions du service
module.exports = {
  listStock,
  listAvailability,
  listWarehouses,
  getSummary,
  health,
  reserve,
  release,
  adjust
};
