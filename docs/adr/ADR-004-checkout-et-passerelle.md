# ADR 004 · Commandes, Saga et passerelle

**État** · Candidat pour la recette commune.

## Contexte

Le paiement peut être accepté ou refusé après la réservation du stock. Les applications doivent supporter le rejeu, la panne temporaire d’un service et le rapprochement des ventes depuis Kafka. PostgreSQL reste la source transactionnelle et chaque service garde son schéma. Les cinq écrans utilisent un seul point d’entrée HTTP.

## Décisions

- La passerelle sert React, valide les sessions JWT, applique les droits par rôle et route uniquement les chemins déclarés. Le cookie de session, les clés techniques Stock et Paiement et les accès SQL ont des usages distincts. Le profil de recette conserve les ports métier dans le réseau Compose.
- Commandes conserve les prix lus dans Catalogue, la clé de la requête, l’état de Saga et la décision de règlement. Les lignes et le total sont écrits ensemble. La réservation et la restitution utilisent une clé stable par commande et par produit.
- Paiement enregistre une décision unique par commande. Un refus entraîne une restitution. Une réservation arrivée à échéance passe en compensation tant que le règlement n’a pas été engagé. L’opérateur habilité confirme l’encaissement, mais Paiement refuse tout montant supérieur au plafond de 200 € (`PAYMENT_LIMIT_CENTS`), ce qui déclenche la restitution ([ADR-005](ADR-005-passerelle-et-resilience.md)).
- La transition `PAID` et l’enregistrement de `order.paid` partagent une transaction locale. L’Outbox publie sur Kafka avec `order_id` comme clé et conserve `event_id` pendant le rejeu. Analytics calcule les ventes uniques et le pic depuis les lignes Delta issues du streaming.
- Les alertes de refus et d’expiration proviennent de l’état terminal durable de Commandes. Les alertes d’infrastructure proviennent de Prometheus, indépendamment des décisions de règlement. Grafana affiche les métriques et OpenTelemetry corrèle les requêtes.

## Alternatives examinées

La transaction distribuée a été écartée pour conserver des services autonomes et rendre la reprise visible. Publier directement vers Kafka après l’écriture SQL créait une fenêtre de perte ou de duplication difficile à diagnostiquer. Conserver l’Outbox dans la transaction de Commandes rend la publication rejouable.

## Conséquences et validation

La finalisation est asynchrone. L’interface lit le statut jusqu’à la fin de la Saga. Le modèle traite la livraison Kafka au moins une fois, avec déduplication des ventes à la lecture. Une compensation bloquée est visible dans l’état de traitement. Les contrôles portent sur le paiement accepté, le refus, la réservation partielle, l’expiration, les reprises et les droits des comptes.

Les paramètres de recette, les durées de conservation et l’adoption collective sont relevés dans le dossier. [Guide de recette](../CHECKOUT.md) · [Contrat REST](../contracts/checkout-v1.openapi.yml) · [Événement de vente](../contracts/order-paid-v1.schema.json)
