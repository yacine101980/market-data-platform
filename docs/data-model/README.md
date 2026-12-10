# Donnees Market : fiche de conception

- PostgreSQL `market_db` : schemas `orders`, `inventory`, `payments` ; `auth` (extension).
- MongoDB `market_catalog` : collection `catalog`.
- Les liens entre schemas/services ne sont PAS des cles etrangeres : par ex. `orders.order_items.product_id` pointe logiquement vers `catalog.product_id`, et `payments.order_id` vers `orders.orders.id`. Les appels aux API Node.js verifieront ces liens.
- `stock` est identifie par le couple `(product_id, warehouse_id)` : le meme produit peut etre dans plusieurs entrepots.
- `stock_reservations` constitue une extension defensive pour la Saga et les requetes repetees.
- Chaque service PostgreSQL a son role et est proprietaire de son schema. Une connexion sous `orders_svc` ne peut pas lire les tables du schema `payments`.
- Les prix sont stockes en centimes entiers, jamais en nombres flottants (79,90 euros => 7990).
- Les utilisateurs `auth.users` sont les collaborateurs Market, DIFFERENTS des clients `orders.customers`.
- Le modele `mongo-product-example.json` est un exemple ; les produits sont flexibles via `attributes`.

## Points pour la soutenance
1. Montrer les tables et leurs cles dans pgAdmin.
2. Montrer les index PostgreSQL et MongoDB.
3. Demonstration d'un `INSERT` invalide rejete par les contraintes.
4. Demonstration d'un role incapable de consulter le schema voisin.
5. Montrer un produit avec des attributs differents dans MongoDB.
6. Montrer les plans `EXPLAIN (ANALYZE, BUFFERS)` avant/apres index et le partitionnement mensuel sur 1 million de commandes : [MESURES.md](MESURES.md).
7. Lancer le test de sauvegarde/restauration et sa contre-epreuve : [SAUVEGARDE.md](SAUVEGARDE.md).
8. Choix et arbitrages : [ADR-001 PostgreSQL](../adr/ADR-001-postgresql.md), [ADR-002 MongoDB](../adr/ADR-002-mongodb.md).

## Choix de conception a justifier
Le modele du professeur presente le minimum `stock` ; la table `stock_reservations` est un ajout justifie par la Saga et l'idempotence. Le professeur autorise l'adaptation argumentee.
