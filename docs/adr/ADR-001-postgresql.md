# ADR-001 — PostgreSQL pour Commandes, Stock et Paiement

Statut : propose (a valider par l'equipe).

- **Contexte** : achats, reservations et paiements demandent integrite des transactions et contraintes relationnelles.
- **Options** : PostgreSQL (transactions ACID et contraintes) ; MongoDB (documents flexibles, moins naturel pour ces relations) ; autres SGBDR (comparables, plus de complexite pour l'equipe).
- **Decision** : PostgreSQL avec trois schemas distincts `orders`, `inventory`, `payments`, un role par schema. `auth` est une extension facultative.
- **Consequences** : meilleur controle des regles metier SQL, mais necessite des appels API entre services et une Saga pour les transactions distribuees.
- **A completer** : charge attendue, cout, CAP/BASE, index, partitionnement eventuel, backup/restore, risques et tests mesurables.
