# ADR-002 — MongoDB pour le Catalogue

Statut : propose (a valider par l'equipe).

- **Contexte** : produits avec caracteristiques tres differentes (casque, chaussures, sac), recherche sur nom et description.
- **Options** : PostgreSQL JSONB (possible, integration SQL) ; MongoDB (documents flexibles, index texte) ; tables relationnelles detaillees (rigides selon categories).
- **Decision** : MongoDB, collection `catalog`, avec `product_id` genere par l'application, unique et stable.
- **Consequences** : souplesse pour les attributs, mais pas de FK vers PostgreSQL. Le service Node.js controle l'existence des produits et archive ceux deja commandes.
- **A completer** : arbitrages CAP/BASE, plan d'indexation valide par mesure, sauvegarde, controle de coherence inter-services et gouvernance des attributs.
