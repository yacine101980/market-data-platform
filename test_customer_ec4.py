import json
import uuid
import getpass
import subprocess
from urllib.request import Request, urlopen
from urllib.error import HTTPError

BASE = "http://127.0.0.1:4180"

def call(path, body=None, token=None):
    headers = {}

    if token:
        headers["Authorization"] = "Bearer " + token

    if body is not None:
        headers["Content-Type"] = "application/json"

    request = Request(
        BASE + path,
        headers=headers,
        data=None if body is None else json.dumps(body).encode()
    )

    try:
        response = urlopen(request, timeout=20)
    except HTTPError as error:
        response = error

    with response:
        return response.code, json.loads(response.read())

def login(email, password):
    status, data = call("/v1/auth/login", {
        "email": email,
        "password": password
    })

    if status != 200:
        raise RuntimeError(f"Connexion impossible : {email} HTTP {status}")

    return data

admin_password = getpass.getpass("Mot de passe administrateur : ")
admin = login("catalogue@market.local", admin_password)

client_password = getpass.getpass(
    "Choisir un mot de passe client (14 caracteres minimum) : "
)

if len(client_password) < 14:
    raise RuntimeError("Mot de passe trop court")

accounts = []

for letter in ["a", "b"]:
    email = f"client-{letter}@market.local"

    status, data = call(
        "/v1/admin/users",
        {
            "email": email,
            "password": client_password,
            "roles": ["customer"]
        },
        admin["access_token"]
    )

    if status not in [201, 409]:
        raise RuntimeError(f"Creation du client impossible : HTTP {status}")

    grant = login(email, client_password)

    assert grant["user"]["roles"] == ["customer"]

    uid = int(grant["user"]["id"])

    accounts.append({
        "email": email,
        "uid": uid,
        "token": grant["access_token"]
    })

    print(f"OK - Compte {email} : user_id={uid}")

# Association des comptes Auth aux nouveaux clients metier

def sql(query):
    return subprocess.check_output(
        [
            "docker", "exec", "-i",
            "market-checkout-postgres-1",
            "psql", "-U", "postgres", "-d", "market_db",
            "-X", "-qAt", "-v", "ON_ERROR_STOP=1"
        ],
        input=query,
        text=True
    ).strip()

for account in accounts:
    uid = account["uid"]
    email = account["email"]

    sql(f"""
        INSERT INTO orders.customers
            (name, email, auth_user_id)
        VALUES ('Client EC4 {uid}', '{email}', {uid})
        ON CONFLICT DO NOTHING;
    """)

    owner = sql(f"""
        SELECT id FROM orders.customers
        WHERE auth_user_id = {uid}
          AND email = '{email}';
    """)

    account["customer_id"] = int(owner)
    print(f"OK - Client metier : customer_id={owner}")

a, b = accounts

results = []

def check(label, actual, expected):
    ok = actual == expected
    results.append(ok)
    print(f"{'OK' if ok else 'ECHEC'} - {label} : {actual}")

print("\nRECETTE CUSTOMER EC4")
print("=" * 60)

status, data = call("/public/catalog")
check("Catalogue sans connexion", status, 200)
print("Produits :", len(data.get("data", {}).get("products", [])))

status, _ = call("/orders-api/v1/orders")
check("Commandes sans connexion", status, 401)

status, _ = call("/orders-api/v1/orders", {})
check("Creation sans connexion", status, 401)

for account in accounts:
    token = account["token"]

    status, data = call("/v1/auth/me", token=token)
    check(f"JWT {account['email']}", status, 200)

    status, data = call(
        "/orders-api/v1/orders",
        {
            "idempotency_key": str(uuid.uuid4()),
            "warehouse_id": 1,
            "items": [
                {"product_id": 104, "quantity": 1}
            ]
        },
        token
    )

    check(f"Creation commande {account['email']}", status, 202)

    if status != 202:
        print(data)
        raise RuntimeError("Creation non validee")

    account["order_id"] = data["id"]
    print("Commande creee :", data["id"])

for own, other in [(a, b), (b, a)]:
    token = own["token"]
    label = own["email"]

    status, data = call("/orders-api/v1/orders", token=token)

    check(f"Liste personnelle {label}", status, 200)

    check(
        f"Isolation des commandes {label}",
        status == 200 and
        all(row["customer_id"] == own["customer_id"]
            for row in data.get("data", [])) and
        own["order_id"] in
        [row["id"] for row in data.get("data", [])],
        True
    )

    status, _ = call(
        f"/orders-api/v1/orders/{own['order_id']}",
        token=token
    )
    check(f"Lecture propre commande {label}", status, 200)

    status, _ = call(
        f"/orders-api/v1/orders/{other['order_id']}",
        token=token
    )
    check(f"Lecture commande autre client {label}", status, 404)

    status, _ = call(
        "/orders-api/v1/orders",
        {
            "customer_id": other["customer_id"],
            "idempotency_key": str(uuid.uuid4()),
            "warehouse_id": 1,
            "items": [{"product_id": 104, "quantity": 1}]
        },
        token
    )
    check(f"Usurpation client {label}", status, 403)

    status, _ = call("/v1/admin/users", token=token)
    check(f"Administration interdite {label}", status, 403)

    status, _ = call("/api/v1/stock/adjust", {}, token)
    check(f"Ajustement stock interdit {label}", status, 403)

    status, _ = call(
        "/catalog-api/graphql",
        {"query": "mutation { __typename }"},
        token
    )
    check(f"Mutation catalogue interdite {label}", status, 403)

    status, _ = call("/observability-api/status", token=token)
    check(f"Observabilite interdite {label}", status, 403)

    status, _ = call(
        f"/orders-api/v1/orders/{own['order_id']}/payment",
        {"decision": "APPROVED"},
        token
    )
    check(f"Reglement interne interdit {label}", status, 403)

print("=" * 60)
print("RESULTATS :", sum(results), "/", len(results))
print("ECHECS :", len(results) - sum(results))
