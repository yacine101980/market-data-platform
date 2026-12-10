# ADR-002 · MongoDB pour le Catalogue

**Statut** · Acceptée.

## Contexte

Les produits n'ont pas les mêmes caractéristiques : autonomie et Bluetooth pour un casque, pointure et matière pour une chaussure, taille d'écran pour une montre. De nouvelles catégories arrivent sans prévenir. L'écran Catalogue lit beaucoup plus qu'il n'écrit, cherche par mots dans le nom et la description, et le service Commandes lit un produit par son identifiant à chaque commande. Un catalogue légèrement en retard est acceptable ; un catalogue indisponible bloque la vente.

## Options

| Option | Points forts | Points faibles |
|---|---|---|
| **MongoDB** | Un document par produit avec des `attributes` libres ; index texte ; validation JSON Schema ; réplication et sharding natifs | Pas de clé étrangère vers PostgreSQL ; cohérence entre services à la charge du code |
| PostgreSQL `JSONB` | Une seule technologie ; transactions avec le stock | Le catalogue partagerait le serveur transactionnel ; recherche et index JSON moins directs |
| Tables par catégorie ou modèle EAV | Typage strict | Migration à chaque nouvelle catégorie, ou requêtes EAV complexes et lentes |

## Décision

1. **MongoDB 8, base `market_catalog`, collection `catalog`**, un document par produit. Un **validateur JSON Schema** impose les champs communs (`product_id`, `name`, `category`, `price_cents`, `status`, `attributes`) et leurs types ; seuls les `attributes` restent libres.
2. **`product_id` entier attribué par l'application**, unique et jamais réutilisé, même pour un produit archivé. C'est la clé partagée avec PostgreSQL (`order_items`, `stock`). Prix en centimes entiers, comme dans PostgreSQL.
3. **Index validés par mesure** sur 200 000 produits ([MESURES.md](../data-model/MESURES.md)) :
   - `ux_product_id` (unique) : lecture d'un produit par Commandes, **200 000 → 1 document lu, 140 → 3 ms** ;
   - `search_text` sur `name` et `description` : recherche du Catalogue, **200 000 → 400 documents lus, 281 → 4 ms** ;
   - `category_status` : filtre par catégorie ; la mesure montre qu'il ne sert pas le tri par prix (22 600 documents triés en mémoire). L'index `(category, status, price_cents)` lit 20 documents au lieu de 22 600 ; il sera créé quand l'API exposera ce filtre côté serveur.
   - `findAllActive()` renvoie 90 % de la collection : aucun index ne l'accélère, la pagination est prévue quand le catalogue grandira.
4. **Archivage plutôt que suppression** : l'API GraphQL expose `archiveProduct` (`status: inactive`) et aucune suppression physique. Les commandes passées gardent ainsi une référence valide, et un produit archivé reste lisible par son identifiant.
5. **Sauvegarde** : `mongodump` quotidien, restauration testée dans une base de contrôle (documents, index et validateur identiques, voir [SAUVEGARDE.md](../data-model/SAUVEGARDE.md)).

## CAP / BASE

Le prototype tourne sur un nœud. En production : **replica set de 3 nœuds** avec `writeConcern: majority` pour les écritures (un prix validé n'est jamais perdu en cas de bascule) et lectures `secondaryPreferred` pour l'écran Catalogue, qui accepte quelques secondes de retard. On choisit la disponibilité en lecture (BASE) pour la vitrine, et la cohérence au moment où elle compte : le prix utilisé par une commande sera lu sur le primaire par Commandes, puis il est figé dans `order_items.unit_price_cents`.

## Cohérence entre services

- Pas de clé étrangère possible entre MongoDB et PostgreSQL : Commandes lit le prix et le statut par GraphQL et refuse (HTTP 409) un article absent ou archivé avant de réserver le stock. Côté PostgreSQL, la clé étrangère `stock_reservations → stock` empêche une réservation sur une position inexistante.
- Le prix d'une commande est copié dans `order_items` : un changement de prix ultérieur ne modifie pas les commandes passées.
- La position de stock d'un nouveau produit est créée par l'API Stock (`POST /v1/stock/adjust`) ; tant qu'elle n'existe pas, le produit est affiché sans stock. Un produit archivé garde son identifiant réservé.

## Gouvernance des attributs

Les noms d'attributs suivent des conventions par catégorie (`autonomie_h`, `pointure`, `ecran_pouces`), en minuscules avec l'unité en suffixe. Le validateur garantit la structure commune sans figer les caractéristiques. Toute nouvelle convention est ajoutée à l'exemple `docs/data-model/mongo-product-example.json`.

## Conséquences

- **Apports** : nouvelle catégorie sans migration ; recherche indexée ; lecture rapide par identifiant pour Commandes ; catalogue séparé de la charge transactionnelle.
- **Coûts** : deux moteurs à exploiter et à sauvegarder ; liens `product_id` vérifiés par le code ; pas de transaction commune entre la création du produit et celle de son stock (deux appels distincts).
- **Plan B** : si la seconde technologie coûte trop à l'équipe, migrer le catalogue vers une table PostgreSQL `JSONB` avec index GIN ; le contrat GraphQL ne change pas.
