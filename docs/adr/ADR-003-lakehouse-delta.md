# ADR-003 — Delta Lake sur SILO pour le flux Stock

**Statut** — Proposition testée dans le laboratoire Mac ARM64 le 5 décembre 2026.

## Contexte

Le batch publie quatre zones Parquet sur SILO. La démo temps réel exige un traitement continu de `stock.events`, une reprise des offsets après redémarrage, une alerte Stock dans l’application et la lecture d’une version antérieure des données.

## Options

| Option | Effet pour Market |
|---|---|
| Garder Parquet comme format de table principal | Réutilise le batch existant. L’historique des versions, les transactions de table et la publication des résultats restent à organiser. |
| Ajouter Delta Lake avec Spark | Réutilise Spark et l’accès S3A à SILO. Le journal Delta permet de vérifier les transactions et de relire une version antérieure. |
| Ajouter Apache Iceberg | Fournit des snapshots et des possibilités d’intégration avec plusieurs moteurs. Le choix du catalogue et le parcours de reprise seraient à qualifier pour ce projet. |

## Décision proposée

Conserver le batch Parquet. Utiliser Delta pour le flux continu dans un préfixe `streams/…` dédié. Un processus Spark écrit Raw, Silver et Gold. Chaque requête a son checkpoint. Silver conserve les événements Stock valides et le statut d’alerte, Gold les fenêtres clôturées. L’API de synthèse lit la version courante de Silver.

## Conséquences et validation

- La reprise avec le même checkpoint a été vérifiée sur deux événements issus de l’API Stock.
- Les données brutes conservent les doublons et les événements rejetés. Silver déduplique dans la durée définie par le watermark, puis évalue le seuil de stock.
- Dans le profil de test, deux processus Spark ont saturé la mémoire disponible. Le flux complet tient dans un seul processus Spark et a été testé depuis la réservation jusqu’à la levée de l’alerte à la restitution.
- La version Silver 7 a été relue après la publication de la version 9. Elle conserve le stock à 23 unités, tandis que la version 9 contient la restitution à 25 unités.
- La démo est validée sur le laboratoire Mac ARM64 et son client Linux dans Colima. Les tests sur Windows et sur un hôte Linux indépendant restent à effectuer pour qualifier ces installations. La rétention des versions reste à décider avec l’équipe.

[Streaming Delta](https://docs.delta.io/delta-streaming/) · [Stockage Delta](https://docs.delta.io/delta-storage/)
