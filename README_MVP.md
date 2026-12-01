# Market – extension de démonstration rapide

**Ne remplace pas** le `docker-compose.yml` existant. Cette extension ajoute 4 conteneurs Node.js/HTTP avec `pg`, chacun avec **un compte PostgreSQL différent**. Le Catalogue NestJS/GraphQL existant n'est pas touché.

## Installation (PowerShell depuis `market-platform`)

Décompresser l'archive dans le dossier `market-platform` : les nouveaux fichiers seront `services/*` et `compose.microservices.yml`.

```powershell
docker compose -f docker-compose.yml -f compose.microservices.yml config --quiet
docker compose -f docker-compose.yml -f compose.microservices.yml up -d --build orders-service inventory-service payments-service auth-service
docker compose -f docker-compose.yml -f compose.microservices.yml ps
.\test-microservices.ps1
```

## Tests

- Commandes : http://localhost:3101/health ; http://localhost:3101/customers ; http://localhost:3101/orders
- Stock : http://localhost:3102/health ; http://localhost:3102/stock ; http://localhost:3102/warehouses
- Paiements : http://localhost:3103/health ; http://localhost:3103/summary
- Auth : http://localhost:3104/health ; http://localhost:3104/roles
- Catalogue NestJS existant : http://localhost:3001/graphql

Si un endpoint répond avec `503`, regarde les logs du service, notamment les identifiants PostgreSQL des comptes `*_svc`. Les valeurs de `.env` doivent correspondre aux mots de passe configurés **dans PostgreSQL Docker**, pas forcément dans PostgreSQL Windows.

## Limites à expliquer au professeur

C'est un **MVP de démonstration**, et non un produit terminé : les 4 nouveaux services utilisent l'API HTTP native de Node.js (pas NestJS), avec endpoints **en lecture seule**. Aucun login JWT, paiement réel, réservation transactionnelle de stock, création de commandes, ni orchestration asynchrone n'est implémenté. Ces points restent à développer selon l'énoncé exact. Les ports restent accessibles uniquement depuis `127.0.0.1` pour la démonstration locale. Ne pas exposer ces endpoints sur Internet.
