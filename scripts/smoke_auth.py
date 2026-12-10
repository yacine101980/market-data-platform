#!/usr/bin/env python3
"""Recette de l'authentification et des rôles à travers la passerelle.

Vérifie : 401 sans jeton / jeton invalide / jeton expiré, 403 avec un mauvais rôle,
200 avec le bon rôle, API admin, compte technique, renouvellement avec rotation,
détection de réutilisation, révocation au changement de rôle et à la déconnexion.

Le fichier --credentials contient seulement le compte admin : {"admin": {"email": ..., "password": ...}}.
Les autres comptes sont créés par l'API admin avec des mots de passe aléatoires jamais affichés.
Pour tester l'expiration sans attendre 15 min, démarrer la passerelle et Auth avec
MARKET_ACCESS_TTL_SECONDS=40 et passer --expiry 40.
"""

import argparse
import json
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener


class Client:
    """Client HTTP : cookies (interface) ou jeton Bearer (API)."""

    def __init__(self, base, token=None):
        self.base = base.rstrip("/")
        self.token = token
        self.cookies = CookieJar()
        self.opener = build_opener(HTTPCookieProcessor(self.cookies))

    def call(self, path, body=None, expected=200, token=None):
        headers = {} if body is None else {"Content-Type": "application/json"}
        bearer = token or self.token
        if bearer is not None:
            headers["Authorization"] = f"Bearer {bearer}"
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        try:
            response = self.opener.open(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            data = json.load(response)
            assert response.code == expected, f"{path} : {response.code} au lieu de {expected} ({data})"
            return data


def check(label, fn):
    fn()
    print(f"OK  {label}")


def run(base, credentials, expiry):
    stamp = secrets.token_hex(3)
    password = lambda: secrets.token_urlsafe(18)
    anonymous = Client(base)

    check("Appel sans jeton : 401", lambda: anonymous.call("/orders-api/v1/orders", expected=401))
    check("Jeton falsifié : 401", lambda: anonymous.call("/orders-api/v1/orders", expected=401, token="abc.def.ghi"))
    check("Mauvais mot de passe : 401", lambda: anonymous.call(
        "/v1/auth/login", {"email": credentials["admin"]["email"], "password": "mauvais-mot-de-passe"}, expected=401))

    grant = anonymous.call("/v1/auth/login", credentials["admin"])
    assert grant["token_type"] == "Bearer" and grant["refresh_token"] and grant["expires_in"] <= 900
    admin = Client(base, grant["access_token"])
    print(f"OK  Connexion admin : JWT valable {grant['expires_in']} s + jeton de renouvellement")

    accounts = {}
    for role in ("analyst", "cashier", "logistics", "service_account"):
        accounts[role] = {"email": f"{role}-{stamp}@example.invalid", "password": password()}
        created = admin.call("/v1/admin/users", {**accounts[role], "roles": [role]}, expected=201)
        accounts[role]["id"] = created["id"]
    print("OK  Admin : 4 comptes créés via POST /v1/admin/users")
    check("Compte en double : 409", lambda: admin.call("/v1/admin/users", {**accounts["analyst"], "roles": ["analyst"]}, expected=409))
    check("Rôle inconnu : 400", lambda: admin.call("/v1/admin/users", {
        "email": f"x-{stamp}@example.invalid", "password": password(), "roles": ["superuser"]}, expected=400))
    users = admin.call("/v1/admin/users")["data"]
    assert any(u["id"] == accounts["analyst"]["id"] and u["roles"] == ["analyst"] for u in users)

    login = lambda role: anonymous.call("/v1/auth/login", {k: accounts[role][k] for k in ("email", "password")})
    analyst_grant = login("analyst")
    analyst = Client(base, analyst_grant["access_token"])
    check("analyst lit les commandes : 200", lambda: analyst.call("/orders-api/v1/orders"))
    check("analyst crée une commande : 403", lambda: analyst.call("/orders-api/v1/orders", {"lines": []}, expected=403))
    check("analyst modifie le catalogue (mutation GraphQL) : 403", lambda: analyst.call(
        "/catalog-api/graphql", {"query": "mutation { archiveProduct(product_id: 1) { product_id } }"}, expected=403))
    check("analyst crée un utilisateur : 403", lambda: analyst.call("/v1/admin/users", {
        "email": f"y-{stamp}@example.invalid", "password": password(), "roles": ["admin"]}, expected=403))
    check("logistics lit les entrepôts : 200", lambda: Client(base, login("logistics")["access_token"]).call("/api/warehouses"))

    service = Client(base, login("service_account")["access_token"])
    check("service_account lit les commandes par l'API : 200", lambda: service.call("/orders-api/v1/orders"))
    check("service_account ouvre l'interface : 403", lambda: Client(base).call(
        "/session/login", {k: accounts["service_account"][k] for k in ("email", "password")}, expected=403))

    # Renouvellement avec rotation, puis réutilisation de l'ancien jeton : toute la session est révoquée.
    renewed = anonymous.call("/v1/auth/refresh", {"refresh_token": analyst_grant["refresh_token"]})
    assert renewed["refresh_token"] != analyst_grant["refresh_token"]
    print("OK  Renouvellement : nouveau couple de jetons")
    check("Réutilisation d'un jeton déjà échangé : 401", lambda: anonymous.call(
        "/v1/auth/refresh", {"refresh_token": analyst_grant["refresh_token"]}, expected=401))
    check("… et le jeton qui l'avait remplacé est révoqué aussi : 401", lambda: anonymous.call(
        "/v1/auth/refresh", {"refresh_token": renewed["refresh_token"]}, expected=401))

    # Changement de rôle : les sessions de l'utilisateur sont révoquées.
    logistics_grant = login("logistics")
    admin.call("/v1/admin/roles", {"user_id": accounts["logistics"]["id"], "roles": ["analyst"]})
    check("Changement de rôle : ancien jeton de renouvellement refusé (401)", lambda: anonymous.call(
        "/v1/auth/refresh", {"refresh_token": logistics_grant["refresh_token"]}, expected=401))
    check("Un admin ne peut pas se retirer le rôle admin : 409", lambda: admin.call(
        "/v1/admin/roles", {"user_id": int(admin.call("/v1/auth/me")["id"]), "roles": ["analyst"]}, expected=409))

    # Interface : cookies HttpOnly, renouvellement transparent après expiration.
    cashier = Client(base)
    cashier.call("/session/login", {k: accounts["cashier"][k] for k in ("email", "password")})
    names = sorted(c.name for c in cashier.cookies)
    assert names == ["market_refresh", "market_session"], names
    print("OK  Interface : cookies market_session + market_refresh")

    if expiry:
        bearer_only = analyst_grant["access_token"]
        print(f"..  attente de l'expiration du jeton d'accès ({expiry + 2} s)")
        time.sleep(expiry + 2)
        data = anonymous.call("/orders-api/v1/orders", expected=401, token=bearer_only)
        assert data["error"] == "Jeton expiré.", data
        print("OK  Jeton expiré : 401 « Jeton expiré. »")
        with ThreadPoolExecutor(6) as pool:
            results = list(pool.map(lambda _: cashier.call("/session"), range(6)))
        assert all(r["roles"] == ["cashier"] for r in results)
        print("OK  Interface : 6 requêtes simultanées après expiration, session renouvelée sans déconnexion")

    cashier.call("/session/logout", {})
    check("Après déconnexion : 401", lambda: cashier.call("/session", expected=401))
    print("Recette authentification et rôles : tout est conforme.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="http://127.0.0.1:4180")
    parser.add_argument("--credentials", type=Path, required=True, help="JSON local avec le compte admin")
    parser.add_argument("--expiry", type=int, default=0, help="Durée du jeton d'accès configurée (0 = ne pas attendre)")
    args = parser.parse_args()
    run(args.url, json.loads(args.credentials.read_text(encoding="utf-8")), args.expiry)
