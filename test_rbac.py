import json
import getpass
import urllib.request
import urllib.error

BASE = 'http://127.0.0.1:4180'
ACCOUNTS = {'catalog_manager': 'gestionnaire', 'analyst': 'analyste',
            'logistics': 'logisticien', 'cashier': 'caissier',
            'service_account': 'technique'}

def request(path, token=None, body=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(BASE + path, headers=headers,
        data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw, status = r.read(), r.status
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    except (OSError, urllib.error.URLError):
        return 0, {}
    try:
        return status, json.loads(raw)
    except (ValueError, UnicodeError):
        return status, {}

passed = failed = skipped = 0

def check(label, expected, path, token=None, body=None):
    global passed, failed
    status, data = request(path, token, body)
    ok = status == expected and not (expected == 200 and isinstance(data, dict) and data.get('errors'))
    passed += int(ok)
    failed += int(not ok)
    print(f"[{'OK' if ok else 'ECHEC'}] {label}: HTTP {status} (attendu {expected})")
    return status, data

password = getpass.getpass('Mot de passe des comptes de test : ')
check('Sans authentification', 401, '/orders-api/v1/orders')
for role, name in ACCOUNTS.items():
    print('\n=== ' + role.upper() + ' ===')
    email = name + '@market.local'
    credentials = {'email': email, 'password': password}
    tests = [
        ('Catalogue lecture', 200, '/catalog-api/graphql', {'query': 'query { products { name } }'}),
        ('Commandes lecture', 403 if role == 'catalog_manager' else 200, '/orders-api/v1/orders', None),
        ('Stocks lecture', 403 if role == 'service_account' else 200, '/api/stock', None),
        ('Observabilite', 200 if role in ('analyst', 'logistics') else 403, '/observability-api/status', None),
        ('Administration interdite', 403, '/v1/admin/users', None),
    ]
    if role != 'cashier':
        tests.append(('Creation commande interdite', 403, '/orders-api/v1/orders', {}))
    if role not in ('logistics', 'catalog_manager'):
        tests.append(('Ajustement stock interdit', 403, '/api/v1/stock/adjust', {}))
    if role != 'catalog_manager':
        tests.append(('Mutation catalogue interdite', 403, '/catalog-api/graphql', {'query': 'mutation { __typename }'}))
    status, data = request('/v1/auth/login', body=credentials)
    token = data.get('access_token') if isinstance(data, dict) else None
    if status != 200 or not token:
        failed += 1
        skipped += len(tests) + int(role == 'service_account')
        print(f'[ECHEC] Authentification API : HTTP {status}')
        continue
    passed += 1
    print('[OK] Authentification API : HTTP 200')
    for label, expected, path, body in tests:
        check(label, expected, path, token, body)
    if role == 'service_account':
        check('Interface interdite', 403, '/session/login', body=credentials)

print('\n=== BILAN RBAC ===')
print(f'Tests conformes : {passed}/{passed + failed + skipped}')
print(f'Echecs : {failed} | Non executes : {skipped}')
raise SystemExit(1 if failed or skipped else 0)
