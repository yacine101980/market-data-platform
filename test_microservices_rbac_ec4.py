import json
import getpass
import subprocess
from urllib.request import Request, urlopen

def login(email):
    password = getpass.getpass("Mot de passe " + email + " : ")
    req = Request(
        "http://127.0.0.1:4180/v1/auth/login",
        data=json.dumps({
            "email": email,
            "password": password
        }).encode(),
        headers={"Content-Type": "application/json"}
    )
    with urlopen(req, timeout=15) as response:
        return json.load(response)["access_token"]

tokens = {
    "customer": login("client-a@market.local"),
    "admin": login("catalogue@market.local")
}

js = """
const fs = require('node:fs');
const tokens = JSON.parse(fs.readFileSync(0, 'utf8'));
const internal = process.env.MARKET_INTERNAL_TOKEN;

let passed = 0;
let total = 0;

async function check(service, path, role, expected, body) {
  total++;
  try {
    const headers = { 'x-market-internal': internal };

    if (role) headers.Authorization = 'Bearer ' + tokens[role];
    if (body) headers['Content-Type'] = 'application/json';

    const response = await fetch(
      'http://' + service + ':3000' + path,
      {
        headers,
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000)
      }
    );

    const data = await response.json();
    let status = response.status;

    if (data.errors?.length) {
      const ext = data.errors[0].extensions || {};
      status = ext.originalError?.statusCode ||
        ({ FORBIDDEN: 403, UNAUTHENTICATED: 401 }[ext.code]) ||
        'GRAPHQL_ERROR';
    }

    const ok = status === expected;
    if (ok) passed++;

    console.log(
      (ok ? 'OK' : 'ECHEC') + ' - ' +
      service + ' ' + path + ' [' +
      (role || 'sans JWT') + '] : ' + status
    );

  } catch (error) {
    console.log('ECHEC - ' + service + ' : ' + error.message);
  }
}

async function run() {
  console.log('CONTROLES DIRECTS DES MICROSERVICES');
  console.log('===================================');

  await check('orders-service', '/v1/orders', null, 401);
  await check('orders-service', '/v1/orders/7', 'customer', 200);
  await check('orders-service', '/v1/orders/8', 'customer', 404);
  await check('orders-service', '/v1/orders', 'admin', 200);

  await check('inventory-service', '/stock', null, 401);
  await check('inventory-service', '/stock', 'customer', 403);
  await check('inventory-service', '/stock', 'admin', 200);

  await check('payments-service', '/v1/payments/3', null, 401);
  await check('payments-service', '/v1/payments/3', 'customer', 403);
  await check('payments-service', '/v1/payments/3', 'admin', 200);

  await check('auth-service', '/internal/admin/users', null, 401);
  await check('auth-service', '/internal/admin/users', 'customer', 403);
  await check('auth-service', '/internal/admin/users', 'admin', 200);

  await check('analytics-service', '/v1/dashboard/summary', null, 401);
  await check('analytics-service', '/v1/dashboard/summary', 'customer', 403);
  await check('analytics-service', '/v1/dashboard/summary', 'admin', 200);

  await check('catalog-service', '/graphql', 'customer', 403, {
    query: 'mutation { archiveProduct(product_id: 0) { product_id } }'
  });

  await check('catalog-service', '/graphql', 'admin', 200, {
    query: 'query { products { product_id name } }'
  });

  console.log('===================================');
  console.log('RESULTATS : ' + passed + ' / ' + total);
  console.log('ECHECS : ' + (total - passed));
  process.exitCode = passed === total ? 0 : 1;
}

run();
"""

subprocess.run(
    ["docker", "exec", "-i",
     "market-checkout-gateway-1", "node", "-e", js],
    input=json.dumps(tokens),
    text=True,
    check=True
)
