'use strict';

const stockService = require('../services/stock.service');

const serviceName = 'inventory-service';

// Envoyer une réponse JSON
function respond(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });

  res.end(JSON.stringify(data));
}

// Lire et vérifier les données JSON reçues
async function readJson(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > 16384) {
      const error = new Error('Requete trop volumineuse');
      error.statusCode = 413;
      throw error;
    }

    chunks.push(chunk);
  }

  let body;

  try {
    body = JSON.parse(
      Buffer.concat(chunks).toString('utf8')
    );
  } catch {
    const error = new Error('JSON invalide');
    error.statusCode = 400;
    throw error;
  }

  if (
    body === null ||
    Array.isArray(body) ||
    typeof body !== 'object'
  ) {
    const error = new Error('Un objet JSON est attendu');
    error.statusCode = 400;
    throw error;
  }

  return body;
}

// Routes GET : lecture des données
const getRoutes = {
  '/health': stockService.health,
  '/stock': stockService.listStock,
  '/v1/stock/availability': stockService.listAvailability,
  '/warehouses': stockService.listWarehouses,
  '/summary': stockService.getSummary
};

// Routes POST : opérations métier
const postRoutes = {
  '/v1/stock/reserve': stockService.reserve,
  '/v1/stock/release': stockService.release,
  '/v1/stock/adjust': stockService.adjust
};

async function handleRequest(req, res) {
  try {
    const path = new URL(
      req.url,
      'http://localhost'
    ).pathname;

    // Accueil : afficher les routes
    if (req.method === 'GET' && path === '/') {
      return respond(res, 200, {
        service: serviceName,
        routes: [
          ...Object.keys(getRoutes),
          ...Object.keys(postRoutes)
        ]
      });
    }

    // Gérer les requêtes GET
    if (
      req.method === 'GET' &&
      Object.hasOwn(getRoutes, path)
    ) {
      const result = await getRoutes[path]();
      return respond(res, 200, result);
    }

    // Gérer les requêtes POST
    if (
      req.method === 'POST' &&
      Object.hasOwn(postRoutes, path)
    ) {
      const body = await readJson(req);
      const result = await postRoutes[path](body);
      return respond(res, 200, result);
    }

    const knownRoute =
      Object.hasOwn(getRoutes, path) ||
      Object.hasOwn(postRoutes, path);

    return respond(res, knownRoute ? 405 : 404, {
      error: knownRoute
        ? 'Method not allowed'
        : 'Not found'
    });

  } catch (error) {
    console.error(
      `[${serviceName}]`,
      error.message
    );

    const status =
      error.statusCode ||
      (error.code === '23503' ? 409 : 503);

    return respond(res, status, {
      service: serviceName,
      error: status < 500
        ? error.message
        : 'Erreur interne du service'
    });
  }
}

module.exports = { handleRequest };
