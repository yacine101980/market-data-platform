#!/usr/bin/env python3
"""Exercise the multi-service checkout in a dedicated fixture environment."""

import argparse
import json
import time
from concurrent.futures import ThreadPoolExecutor
from http.cookiejar import CookieJar
from pathlib import Path
from socket import timeout as SocketTimeout
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4


class Client:
    def __init__(self, base):
        self.base = base.rstrip("/")
        self.opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def request(self, path, body=None, expected=200):
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(),
                          headers={} if body is None else {"Content-Type": "application/json"})
        try:
            response = self.opener.open(request, timeout=9)
        except HTTPError as error:
            response = error
        with response:
            assert response.code == expected, f"{path} returned {response.code}, expected {expected}"
            result = json.load(response)
            assert response.headers.get("X-Request-Id"), f"Missing request ID for {path}"
            return result


def wait_for(check, description, timeout=75):
    expires = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < expires:
        try:
            result = check()
            if result:
                return result
        except (AssertionError, ConnectionError, SocketTimeout, URLError) as error:
            last_error = error
        time.sleep(1)
    raise AssertionError(f"Timed out: {description}") from last_error


def run(base, credentials, analytics_timeout):
    guest, cashier, analyst = (Client(base) for _ in range(3))
    order_path = "/orders-api/v1/orders"
    sales_path = "/analytics-api/v1/dashboard/sales"
    guest.request(order_path, expected=401)
    cashier.request("/session/login", credentials["cashier"])
    analyst.request("/session/login", credentials["analyst"])
    analyst.request(order_path)
    analyst.request(order_path, {}, expected=403)
    analyst.request('/orders-api/customers', expected=403)
    analyst.request("/catalog-api/graphql", {"query": "mutation { __typename }"}, expected=403)
    cashier.request("/api/v1/stock/reserve", {}, expected=404)
    cashier.request("/observability-api/status", expected=403)
    monitoring = analyst.request("/observability-api/status")
    assert any(item["name"] == "Paiement" and item["status"] == "ok" for item in monitoring["services"])

    customer = cashier.request("/orders-api/customers")["data"][0]["id"]
    catalogue = cashier.request("/catalog-api/graphql", {"query": "{ products { product_id name price_cents } }"})
    prices = {product["product_id"]: product["price_cents"] for product in catalogue["data"]["products"]}
    assert prices[101] > 0 and 102 in prices

    def quantities():
        stock = cashier.request("/api/stock")["data"]
        return {position["product_id"]: position["quantity"] for position in stock if position["warehouse_id"] == 1}

    def stage(order_id, key, expected):
        def reached():
            order = cashier.request(f"{order_path}/{order_id}")
            return order if order[key] == expected else None
        return wait_for(reached, f"order {order_id} {key} {expected}")

    def body(items):
        return {"idempotency_key": uuid4().hex, "customer_id": customer, "warehouse_id": 1,
                "items": [{"product_id": product, "quantity": quantity} for product, quantity in items]}

    def decide(order_id, decision, expected=202):
        return cashier.request(f"{order_path}/{order_id}/payment", {"decision": decision}, expected)

    stock_before = quantities()
    assert stock_before[101] >= 3 and 0 <= stock_before[102] < 1000, "Checkout fixtures unavailable"
    try:
        sales_before = cashier.request(sales_path)
        assert sales_before["status"] == "ready", "Sales stream is disabled"
    except AssertionError as issue:
        if "returned 503" not in str(issue):
            raise
        sales_before = {"paid_order_count": 0, "revenue_cents": 0}

    request = body([(101, 1)])
    with ThreadPoolExecutor(max_workers=2) as parallel:
        attempts = list(parallel.map(lambda _: cashier.request(order_path, request, 202), range(2)))
    paid_id = attempts[0]["id"]
    assert attempts[1]["id"] == paid_id
    cashier.request(order_path, {**request, "items": [{"product_id": 101, "quantity": 2}]}, expected=409)
    stage(paid_id, "stage", "AWAITING_PAYMENT")
    assert quantities()[101] == stock_before[101] - 1
    decide(paid_id, "APPROVED")
    decide(paid_id, "APPROVED")
    approved = stage(paid_id, "status", "PAID")
    assert approved["total_cents"] == prices[101]
    decide(paid_id, "REJECTED", expected=409)
    payment = cashier.request(f"/payments-api/v1/payments/{paid_id}")
    assert payment["status"] == "APPROVED" and payment["amount_cents"] == approved["total_cents"]

    failed_id = cashier.request(order_path, body([(101, 2)]), 202)["id"]
    stage(failed_id, "stage", "AWAITING_PAYMENT")
    assert quantities()[101] == stock_before[101] - 3
    decide(failed_id, "REJECTED")
    decide(failed_id, "REJECTED")
    stage(failed_id, "status", "PAYMENT_FAILED")
    assert cashier.request(f"/payments-api/v1/payments/{failed_id}")["status"] == "REJECTED"
    assert quantities()[101] == stock_before[101] - 1

    insufficient = body([(101, 1), (102, stock_before[102] + 1)])
    cancelled_id = cashier.request(order_path, insufficient, 202)["id"]
    stage(cancelled_id, "status", "CANCELLED")
    after = quantities()
    assert after[101] == stock_before[101] - 1 and after[102] == stock_before[102]

    def sales_reconciled():
        sales = cashier.request(sales_path)
        if sales["paid_order_count"] == sales_before["paid_order_count"] + 1:
            assert sales["revenue_cents"] == sales_before["revenue_cents"] + approved["total_cents"]
            return sales
        return None

    sales = wait_for(sales_reconciled, "Kafka → Spark → Delta → Analytics sales", analytics_timeout)
    assert cashier.request("/analytics-api/v1/dashboard/summary")["delta_version"] >= 0
    cashier.request("/session/logout", {})
    cashier.request(order_path, expected=401)
    analyst.request("/session/logout", {})
    return {"paid_order": paid_id, "declined_order": failed_id, "cancelled_order": cancelled_id,
            "accepted_cents": approved["total_cents"], "stock_101_before": stock_before[101],
            "stock_101_after": after[101], "sale_count_before": sales_before["paid_order_count"],
            "sale_count_after": sales["paid_order_count"], "revenue_cents_after": sales["revenue_cents"],
            "creation_and_payment_idempotency": True, "role_restrictions": True, "request_ids": True}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:4180")
    parser.add_argument("--credentials", type=Path, required=True, help="Local JSON with cashier and analyst logins")
    parser.add_argument("--sales-timeout", type=int, default=180)
    args = parser.parse_args()
    with args.credentials.open(encoding="utf-8-sig") as stream:
        credentials = json.load(stream)
    print(json.dumps(run(args.url, credentials, args.sales_timeout), indent=2))
