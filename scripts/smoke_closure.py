#!/usr/bin/env python3
"""Check Catalogue, order alerts and gateway quotas in a local fixture environment."""

import argparse
import json
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from smoke_checkout import Client, wait_for


def stock(client, product):
    return next(row['quantity'] for row in client.request('/api/stock')['data']
                if row['product_id'] == product and row['warehouse_id'] == 1)


def checkout_closure(base, credentials, expiry):
    admin = Client(base)
    admin.request('/session/login', credentials['admin'])
    customers = admin.request('/orders-api/customers')['data']
    owner = customers[0]['id']
    order_path = '/orders-api/v1/orders'
    sales_path = '/analytics-api/v1/dashboard/sales'
    price = 4237

    def graphql(query, variables):
        response = admin.request('/catalog-api/graphql', {'query': query, 'variables': variables})
        assert not response.get('errors'), response.get('errors')
        return response['data']

    def new_order(product):
        return {'idempotency_key': uuid4().hex, 'customer_id': owner, 'warehouse_id': 1,
                'items': [{'product_id': product, 'quantity': 1}]}

    def phase(identifier, key, value, timeout=75):
        def reached():
            order = admin.request(f'{order_path}/{identifier}')
            return order if order[key] == value else None
        return wait_for(reached, f'order {identifier}: {key} {value}', timeout)

    def finalize(identifier, decision, status):
        admin.request(f'{order_path}/{identifier}/payment', {'decision': decision}, 202)
        return phase(identifier, 'status', status)

    def alerts():
        return admin.request('/orders-api/v1/order-alerts')['data']

    def counts():
        return int(admin.request('/orders-api/summary')['data'][0]['orders'])

    baseline = admin.request(sales_path)
    created = graphql('mutation MakeFixture($input: CreateProductInput!) { createProduct(input: $input) { product_id } }',
                      {'input': {'name': f'Recette clôture {uuid4().hex[:8]}', 'category': 'Recette', 'price_cents': price}})
    product = created['createProduct']['product_id']
    admin.request('/api/v1/stock/adjust', {'adjustment_key': uuid4().hex, 'product_id': product,
                                          'warehouse_id': 1, 'quantity_delta': 4})
    accepted_request = new_order(product)
    paid = admin.request(order_path, accepted_request, 202)['id']
    phase(paid, 'stage', 'AWAITING_PAYMENT')
    assert finalize(paid, 'APPROVED', 'PAID')['total_cents'] == price
    result = graphql('mutation ArchiveFixture($id: Int!) { archiveProduct(product_id: $id) { status } }', {'id': product})
    assert result['archiveProduct']['status'] == 'inactive'
    initial_count = counts()
    admin.request(order_path, new_order(product), 409)
    historical = admin.request(order_path, accepted_request, 202)
    assert historical['id'] == paid and historical['items'][0]['unit_price_cents'] == price
    assert counts() == initial_count and stock(admin, product) == 3

    def sales_reconciled():
        result = admin.request(sales_path)
        return result if result['paid_order_count'] == baseline['paid_order_count'] + 1 else None

    sales = wait_for(sales_reconciled, 'one additional sale in Delta', 180)
    assert sales['revenue_cents'] == baseline['revenue_cents'] + price
    assert sales['order_peak']['active'], 'Run with SALES_PEAK_THRESHOLD=1 in a dedicated fixture environment'

    original_stock = stock(admin, 101)
    refused = admin.request(order_path, new_order(101), 202)['id']
    phase(refused, 'stage', 'AWAITING_PAYMENT')
    finalize(refused, 'REJECTED', 'PAYMENT_FAILED')
    finalize(refused, 'REJECTED', 'PAYMENT_FAILED')
    assert stock(admin, 101) == original_stock

    guest, analyst, cashier = (Client(base) for _ in range(3))
    analyst.request('/session/login', credentials['analyst'])
    cashier.request('/session/login', credentials['cashier'])
    cart = str(uuid4())
    converted_cart = str(uuid4())
    heartbeat = f'/orders-api/v1/order-drafts/{cart}/heartbeat'
    guest.request(heartbeat, {}, 401)
    analyst.request(heartbeat, {}, 403)
    count_before_cart = counts()
    admin.request(heartbeat, {})
    cashier.request(heartbeat, {}, 409)
    assert counts() == count_before_cart and stock(admin, 101) == original_stock

    prepared = new_order(101) | {'draft_id': converted_cart}
    admin.request(f'/orders-api/v1/order-drafts/{converted_cart}/heartbeat', {})
    cashier.request(order_path, prepared, 409)
    assert counts() == count_before_cart
    abandoned = admin.request(order_path, prepared, 202)['id']
    phase(abandoned, 'stage', 'AWAITING_PAYMENT')
    assert stock(admin, 101) == original_stock - 1
    assert phase(abandoned, 'status', 'CANCELLED', expiry + 25)['closed_reason'] == 'reservation_expired'
    admin.request(f'{order_path}/{abandoned}/payment', {'decision': 'APPROVED'}, 409)
    admin.request(f'/payments-api/v1/payments/{abandoned}', expected=404)
    assert stock(admin, 101) == original_stock
    wait_for(lambda: any(a.get('cart_ref') == cart for a in alerts()), 'cart abandoned before order', expiry + 25)
    admin.request(heartbeat, {}, 409)
    admin.request(order_path, new_order(101) | {'draft_id': cart}, 409)
    assert admin.request(order_path, prepared, 202)['id'] == abandoned
    assert counts() == count_before_cart + 1 and stock(admin, 101) == original_stock
    alert_rows = alerts()
    assert sum(a.get('order_id') == refused and a['type'] == 'payment_failed' for a in alert_rows) == 1
    assert sum(a.get('order_id') == abandoned and a['type'] == 'reservation_expired' for a in alert_rows) == 1
    assert sum(a.get('cart_ref') == cart and a['type'] == 'cart_abandoned' for a in alert_rows) == 1
    assert not any(a.get('cart_ref') == converted_cart for a in alert_rows)
    assert all(set(a) == {'type', 'occurred_at', 'cart_ref' if a['type'] == 'cart_abandoned' else 'order_id'}
               for a in alert_rows)
    assert admin.request(sales_path)['revenue_cents'] == sales['revenue_cents']
    return {'paid_order': paid, 'archived_product': product, 'historical_price_cents': price,
            'archived_product_rejected_without_order_or_stock_movement': True,
            'refused_order': refused, 'expired_reservation': abandoned, 'stock_restored': True,
            'one_alert_per_outcome': True, 'checkout_alerts_minimal': True, 'peak': sales['order_peak'],
            'abandoned_before_order': cart, 'draft_protected_by_role_and_operator': True,
            'converted_draft_replay_safe': True}


def quotas(base, credentials):
    admin, guest = Client(base), Client(base)
    admin.request('/session/login', credentials['admin'])
    for _ in range(11):
        guest.request('/session/login', {'email': 'quota-test@example.invalid', 'password': 'fixture'}, 401)
    guest.request('/session/login', {'email': 'quota-test@example.invalid', 'password': 'fixture'}, 429)
    for _ in range(180):
        admin.request('/session')
    admin.request('/session', expected=429)
    time.sleep(61)
    admin.request('/session')
    guest.request('/session/login', credentials['admin'])
    return {'login_attempts_per_minute': 12, 'account_requests_per_minute': 180,
            'over_quota_status': 429, 'both_windows_reopened': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:4180')
    parser.add_argument('--credentials', type=Path, required=True)
    parser.add_argument('--expiry', type=int, default=35)
    parser.add_argument('--only-quotas', action='store_true', help='Requires a freshly started, idle Gateway')
    args = parser.parse_args()
    if urlsplit(args.url).hostname not in {'localhost', '127.0.0.1', '::1'}:
        parser.error('Use a dedicated local fixture environment.')
    with args.credentials.open(encoding='utf-8-sig') as file:
        credentials = json.load(file)
    result = quotas(args.url, credentials) if args.only_quotas else checkout_closure(args.url, credentials, args.expiry)
    print(json.dumps(result, indent=2))
