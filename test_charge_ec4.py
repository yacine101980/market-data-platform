
import json
import time
import math
import getpass
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request, urlopen
from urllib.error import HTTPError

BASE = "http://127.0.0.1:4180"

password = getpass.getpass("Mot de passe du compte technique : ")

credentials = {
    "email": "technique@market.local",
    "password": password
}

request = Request(
    BASE + "/v1/auth/login",
    data=json.dumps(credentials).encode(),
    headers={"Content-Type": "application/json"}
)

with urlopen(request, timeout=15) as response:
    token = json.load(response)["access_token"]

print("Authentification : OK")

def measure(_):
    start = time.perf_counter()
    request = Request(
        BASE + "/orders-api/v1/orders",
        headers={"Authorization": "Bearer " + token}
    )

    try:
        with urlopen(request, timeout=15) as response:
            response.read()
            status = response.status
    except HTTPError as error:
        status = error.code
    except Exception:
        status = "ERROR"

    duration = (time.perf_counter() - start) * 1000
    return status, duration

print("\nTEST DE CHARGE MARKET - EC4")
print("=" * 55)

for concurrency in [1, 5, 15, 30]:
    total = 30
    start = time.perf_counter()

    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        results = list(pool.map(measure, range(total)))

    elapsed = time.perf_counter() - start
    statuses = Counter(r[0] for r in results)
    success = statuses[200]

    latencies = sorted(
        r[1] for r in results if r[0] == 200
    )

    print(f"\nConcurrence maximale : {concurrency}")
    print(f"Requetes envoyees : {total}")
    print(f"HTTP 200 : {success}")
    print(f"Codes HTTP : {dict(statuses)}")
    print(f"Taux de succes : {success / total * 100:.2f} %")
    print(f"Debit total : {total / elapsed:.2f} req/s")

    if latencies:
        average = sum(latencies) / len(latencies)
        p95 = latencies[math.ceil(0.95 * len(latencies)) - 1]

        print(f"Latence moyenne HTTP 200 : {average:.2f} ms")
        print(f"Latence P95 HTTP 200 : {p95:.2f} ms")
        print(f"Latence maximale HTTP 200 : {max(latencies):.2f} ms")

    print("-" * 55)

print("\nFIN DU TEST DE CHARGE")
