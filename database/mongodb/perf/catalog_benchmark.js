// Volet 1 · Mesures d'indexation du catalogue MongoDB.
//
// A executer dans une base jetable (market_bench_catalog), jamais dans market_catalog :
//   python scripts/db_benchmark.py --env-file .env
// La variable globale DOCS (nombre de produits) est definie par le script Python.
// Les index mesures sont ceux de database/mongodb/init/01-catalog.js.

const bench = db.getSiblingDB('market_bench_catalog');
bench.dropDatabase();
const col = bench.catalog;

const total = typeof DOCS === 'number' ? DOCS : 200000;
const categories = ['Audio', 'Chaussures', 'Accessoires', 'Bagagerie', 'Wearable', 'Maison', 'Sport', 'Jeux'];
const words = ['confort', 'sans fil', 'leger', 'robuste', 'compact', 'premium', 'recycle', 'etanche', 'rapide', 'silencieux'];
let seed = 42;
// Generateur de Park-Miller : reproductible et exact en nombres flottants.
const rand = n => { seed = (seed * 48271) % 2147483647; return Math.floor((seed / 2147483647) * n); };

function attributesFor(category, i) {
  if (category === 'Audio') return { autonomie_h: 10 + rand(40), bluetooth: true };
  if (category === 'Chaussures') return { pointure: 36 + rand(12), matiere: 'textile' };
  if (category === 'Wearable') return { ecran_pouces: 1 + rand(3) / 2, gps: rand(2) === 1 };
  return { poids_g: 100 + rand(2000), reference: `REF-${i}` };
}

let batch = [];
for (let i = 1; i <= total; i += 1) {
  const category = categories[rand(categories.length)];
  batch.push({
    product_id: i,
    name: `Produit ${category} ${i}`,
    category,
    price_cents: 500 + rand(30000),
    status: rand(10) === 0 ? 'inactive' : 'active',
    description: `${words[rand(words.length)]} ${words[rand(words.length)]} ${i % 997 === 0 ? 'artisanal' : ''}`.trim(),
    tags: [words[rand(words.length)]],
    attributes: attributesFor(category, i),
  });
  if (batch.length === 5000) { col.insertMany(batch, { ordered: false }); batch = []; }
}
if (batch.length) col.insertMany(batch, { ordered: false });

function measure(label, cursorFactory) {
  const stats = cursorFactory().explain('executionStats');
  const exec = stats.executionStats;
  const stages = [];
  (function walk(stage) {
    if (!stage) return;
    stages.push(stage.indexName ? `${stage.stage}(${stage.indexName})` : stage.stage);
    walk(stage.inputStage);
    (stage.inputStages || []).forEach(walk);
  })(stats.queryPlanner.winningPlan.queryPlan || stats.queryPlanner.winningPlan);
  print(`${label}`);
  print(`  plan              : ${stages.join(' <- ')}`);
  print(`  documents lus     : ${exec.totalDocsExamined}`);
  print(`  cles d'index lues : ${exec.totalKeysExamined}`);
  print(`  resultats         : ${exec.nReturned}`);
  print(`  duree             : ${exec.executionTimeMillis} ms`);
}

print(`#### Volume genere : ${col.countDocuments()} produits, ${categories.length} categories`);
print('');

const byCategory = () => col.find({ category: 'Audio', status: 'active' }).sort({ price_cents: 1 }).limit(20);
const allActive = () => col.find({ status: 'active' });
const byId = () => col.find({ product_id: 123456 % total + 1 });
const byText = () => col.find({ status: 'active', $text: { $search: 'artisanal' } });
const byRegex = () => col.find({ status: 'active', description: /artisanal/i });

print('#### AVANT index (seul _id existe)');
measure('M0 liste des produits actifs (findAllActive)', allActive);
measure('M1 filtre categorie + tri prix (pagination serveur envisagee)', byCategory);
measure('M2 lecture par product_id (appel du service Commandes)', byId);
measure('M3 recherche "artisanal" par expression reguliere', byRegex);
print('');

col.createIndex({ product_id: 1 }, { unique: true, name: 'ux_product_id' });
col.createIndex({ name: 'text', description: 'text' }, { name: 'search_text' });
col.createIndex({ category: 1, status: 1 }, { name: 'category_status' });

print('#### APRES index de 01-catalog.js');
measure('M0 liste des produits actifs (findAllActive)', allActive);
measure('M1 filtre categorie + tri prix (pagination serveur envisagee)', byCategory);
measure('M2 lecture par product_id (appel du service Commandes)', byId);
measure('M3 recherche "artisanal" par index texte ($text)', byText);
print('');

col.createIndex({ category: 1, status: 1, price_cents: 1 }, { name: 'category_status_price' });
print('#### PISTE : index compose incluant le tri (category, status, price_cents)');
measure('M1 filtre categorie + tri prix (pagination serveur envisagee)', byCategory);
