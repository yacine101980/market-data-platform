// Execute une seule fois a l'initialisation du volume MongoDB.
// Le service Node.js se connectera comme catalog_svc, pas comme administrateur.
const catalogDb = db.getSiblingDB('market_catalog');

catalogDb.createUser({
  user: 'catalog_svc',
  pwd: process.env.CATALOG_DB_PASSWORD,
  roles: [{ role: 'readWrite', db: 'market_catalog' }]
});

catalogDb.createCollection('catalog', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['product_id', 'name', 'category', 'price_cents', 'status', 'attributes'],
      properties: {
        product_id: { bsonType: ['int', 'long', 'double'], minimum: 1 },
        name: { bsonType: 'string', minLength: 1 },
        category: { bsonType: 'string', minLength: 1 },
        price_cents: { bsonType: ['int', 'long', 'double'], minimum: 0 },
        description: { bsonType: 'string' },
        status: { enum: ['active', 'inactive'] },
        tags: { bsonType: 'array', items: { bsonType: 'string' } },
        attributes: { bsonType: 'object' }
      }
    }
  }
});

catalogDb.catalog.createIndex({ product_id: 1 }, { unique: true, name: 'ux_product_id' });
catalogDb.catalog.createIndex({ name: 'text', description: 'text' }, { name: 'search_text' });
catalogDb.catalog.createIndex({ category: 1, status: 1 }, { name: 'category_status' });

catalogDb.catalog.insertMany([
  { product_id: NumberInt(101), name: 'Casque Bluetooth', category: 'Electronique', price_cents: NumberInt(7990), description: 'Casque sans fil', status: 'active', tags: ['audio'], attributes: { color: 'Noir', autonomy: '30 h' }, indexed_at: new Date() },
  { product_id: NumberInt(102), name: 'Chaussures de sport', category: 'Mode', price_cents: NumberInt(5490), description: 'Chaussures legeres', status: 'active', tags: ['sport'], attributes: { size: 39, color: 'Blanc' }, indexed_at: new Date() },
  { product_id: NumberInt(103), name: 'Sac en perles', category: 'Accessoires', price_cents: NumberInt(6900), description: 'Sac artisanal', status: 'active', tags: ['sac'], attributes: { material: 'Perles', color: 'Bleu' }, indexed_at: new Date() }
]);
