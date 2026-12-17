# ADR-009 - Optimisation et performances

## Statut
Indexation adoptee. Optimisations supplementaires
mesurees experimentalement en environnement local.

## Contexte
L'augmentation du volume de commandes et de
produits exige des requetes efficaces et une
architecture capable de supporter davantage de trafic.

## Alternatives
- Conserver les recherches sans index.
- Ajouter des index adaptes aux usages.
- Partitionner les grandes tables.
- Augmenter uniquement les ressources materielles.

## Decision
Utiliser des index adaptes aux requetes metier.
Evaluer le partitionnement temporel de PostgreSQL.
Mesurer les performances avant et apres optimisation.
Evaluer la concurrence HTTP et surveiller les latences.

## Validation PostgreSQL
Benchmark sur 1 000 000 commandes synthetiques.

Historique client :
- Avant : 89,112 ms.
- Apres indexation : 0,048 ms.
- Reduction : 99,95 %.

Requete mensuelle :
- Sans index : 115,179 ms.
- Avec index : 22,758 ms.
- Avec partitionnement : 8,368 ms.

## Validation MongoDB
Benchmark sur 200 000 documents synthetiques.

- Recherche par identifiant : 92 ms vers 4 ms.
- Categorie et prix : 123 ms vers 4 ms.
- Recherche textuelle : 294 ms vers 3 ms.

## Test de charge HTTP
- 120 requetes reussies sur 120.
- Debit maximal : 175,29 requetes par seconde.
- Concurrence maximale testee : 30.

## Consequences
Reduction des temps de lecture.
Cout supplementaire des index lors des ecritures.
Le partitionnement ne beneficie pas a toutes
les requetes.

## Limites et perspectives
Le partitionnement et certains index experimentaux
ne sont pas deployes dans la base de demonstration.
Le test HTTP precede l'ajout du parcours client.
Les mesures locales ne garantissent pas la capacite
de production ni la haute disponibilite multi-hote.

References : ADR-001, ADR-002,
scripts/db_benchmark.py, test_charge_ec4.py
et docs/data-model/MESURES.md.