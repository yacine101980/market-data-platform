# ADR-008 - Batch, qualite et gouvernance des donnees

## Statut
Acceptee et testee en environnement local.

## Contexte
La plateforme collecte des evenements de stock,
de vente et d'activite. Les donnees peuvent etre
invalides, incompletes ou dupliquees.

## Alternatives
- Traitement direct dans les bases transactionnelles.
- Traitement exclusivement en streaming.
- Architecture Lakehouse avec batch et streaming.

## Decision
Combiner Apache Spark, MinIO, Parquet et Delta Lake.

Le batch utilise Parquet et le streaming utilise
Delta Lake pour les tables principales.

Organiser les traitements en zones :
- Raw : conservation des evenements sources.
- Bronze : structuration des donnees du batch.
- Silver : validation et dedoublonnage.
- Gold : agregations et indicateurs.
- Quarantaine : isolation des donnees invalides.

Appliquer le principe du moindre privilege
aux acces du stockage analytique.

## Justification
Separer la charge analytique des transactions
et rendre les traitements reproductibles.

## Validation
- Pipeline batch teste sur 51 messages.
- Test activite : 4 evenements recus.
- Deux evenements valides dans Silver.
- Un doublon elimine.
- Un evenement invalide en quarantaine.
- Reprise du traitement avec le meme checkpoint.
- Six controles de permissions MinIO reussis.

## Consequences
Amelioration de la qualite et de la tracabilite.
Augmentation des besoins en stockage et supervision.

## Limites et perspectives
Formaliser les durees de retention, generaliser
les politiques d'acces et automatiser les audits.
La conformite RGPD complete reste a qualifier.

References : ADR-003, ADR-006,
spark/jobs et docs/data-model/LAKEHOUSE.md.