# Suivi Market Data Platform

## Clôture technique du lot A · 6 décembre 2026

Le candidat de la PR nº 6 couvre la démonstration du lot A avec les services de la recette intégrée. Le règlement est confirmé par un opérateur habilité sur des données fictives. `main` à `a5150a1` reste la référence publiée de la campagne Windows.

| État | Périmètre et preuve |
|---|---|
| **INIT** | Lot A évalué à 12 % au commit `f832780`. |
| **DONE** | Le panier de saisie expiré déclenche **Panier abandonné** dans Vue d’ensemble. Chrome confirme l’absence de création de commande et la stabilité des quantités. Le test d’API vérifie les droits, le rejeu d’une commande issue d’un panier converti et la distinction avec la réservation expirée. |
| **DONE · Lakehouse** | Avec un topic et un préfixe isolés sur SILO compatible MinIO de recette, Spark a lu neuf messages. Delta conserve neuf lignes Raw, deux événements Silver et six rejets. Le rejeu conserve les lignes et les versions Delta. Le contact et les identifiants fictifs de la recette sont absents des trois tables. |
| **PROBLEMS** | Windows a signalé un `404` avec `{"error":"Not found"}` sur le port Stock direct de `a5150a1`. La reconstruction ciblée avec les volumes existants a résolu le même symptôme en laboratoire sur Mac. La répétition du test sur Windows reste à consigner. |
| **TODO** | Recette de la PR sur Windows via la Gateway, décision collective sur les durées et les anciennes données du Lakehouse, puis répétition et validation de livraison. |
| **STATUS** | **100 % des fonctionnalités du périmètre de recette du lot A démontrées en laboratoire.** Le barème formel donne **95,75 %** tant que le dernier quart du jalon Lakehouse reste soumis à la revue de conservation. |
| **ABLE TO END** | Démonstration du lot A prête. La clôture d’équipe attend la recette Windows, l’accord sur la conservation et le relevé de répétition. |

[Guide de recette intégrée](CHECKOUT.md) · [Dictionnaire Lakehouse et conditions de conservation](data-model/LAKEHOUSE.md) · [PR nº 6](https://github.com/yacine101980/market-data-platform/pull/6)

## Candidat de recette intégrée du 6 décembre 2026

La branche `work/market-checkout` part de `main` (`a5150a1`). Elle raccorde Commandes, Paiement, Auth et les cinq écrans à la passerelle. La Saga conserve les décisions et reprend après interruption. Les commandes payées publient `order.paid` depuis une Outbox et alimentent les ventes du Lakehouse.

La recette en laboratoire a démontré un paiement accepté, le rejeu, la restitution après refus et la compensation quand la deuxième ligne manque de stock. Une panne de Paiement a été signalée puis compensée après redémarrage. Une panne de Stock a ouvert le circuit et déclenché une alerte Prometheus. Grafana affiche les métriques et le collecteur OpenTelemetry reçoit des traces corrélées. La répétition avec l’équipe se prépare à partir du [guide de recette intégrée](CHECKOUT.md).

Point de départ du 5 décembre 2026. La PR nº 3 est fusionnée dans `main` au commit `768f862`. L’audit de référence estime l’avancement à **37 % pour le projet** et **54 % pour le périmètre A**. Les jalons du tableau permettent de mettre à jour ces estimations avec des preuves d’exécution.

## Audit actualisé du 5 décembre 2026

| Périmètre | Poids projet | INIT | Audit précédent | CURRENT | Statut |
|---|---:|---:|---:|---:|---|
| A · Catalogue, Stock, Data et trois écrans | 45 % | 12 % | 54 % | **90 %** | Démo avec B simulée validée. Quarantaines, accès Stock en lecture seule et inventaire Lakehouse vérifiés sur le candidat local. |
| B · Commandes, Paiement et plateforme | 35 % | 14 % | 14 % | **14 % visibles** | Prototypes de lecture sur les branches publiées. Producteur réel et parcours métier attendus. |
| Commun · Infrastructure, tests et livraison | 20 % | 36 % | 36 % | **61 %** | Recette Windows confirmée. Commandes du workflow vérifiées localement. Exécution GitHub et démo commune à terminer. |
| **Projet complet** | **100 %** | **17 %** | **37 %** | **58 %** | Démo du lot A validée. Parcours métier, plateforme B et livraison commune à terminer. |

Barème conservé depuis l’audit de référence. `0` absent, `25` prototype, `50` implémentation centrale partiellement validée, `75` parcours principal démontré avec des critères restants, `100` critères de fin démontrés. INIT correspond au commit `f832780`. Les notes sont des estimations pondérées à partir des preuves. Les résultats d’un poste ou d’une branche privée restent hors de ce calcul tant qu’ils ne sont pas disponibles.

| Partie A | Poids A | CURRENT | À terminer |
|---|---:|---:|---|
| Catalogue | 12 % | **75 %** | Disponibilité, archivage en simulation et provisionnement du stock via l’API mis en place. Vérifier les règles Catalogue dans le parcours Commandes réel. |
| Stock | 16 % | **100 % en recette A** | Réservation, restitution, refus, provisionnement, correction et rejeu concurrent vérifiés. Saga réelle à intégrer pour la recette commune. |
| Kafka et Outbox | 14 % | **100 % en recette A** | Producteurs de démonstration et traitements Kafka validés pour Stock, ventes et activité. Raccorder les producteurs métier. |
| Spark Streaming | 16 % | **100 % en recette A** | Fenêtres, reprise, alertes et ventes vérifiées sur les scénarios de démo. Raccorder les événements de vente du producteur réel. |
| Lakehouse | 17 % | **75 %** | Qualité, traçabilité, quarantaines, inventaire et droits Analytics Stock vérifiés. Confirmer les accès Ventes et les décisions de conservation avant usage des données clients. |
| Logistique | 8 % | **100 % en recette A** | Capacités PostgreSQL et alertes Lakehouse affichées. Réception fictive vérifiée en Silver. |
| Vue d’ensemble | 10 % | **75 %** | Ventes, heures, taux de rupture et alertes Stock reliés aux API. Alertes d’abandon, d’échec et de pic à couvrir dans le parcours commun. |
| Tests et documentation | 7 % | **100 % en recette A** | Scénarios reproductibles, preuves et contrat OpenAPI Stock. Revue d’équipe et publication du candidat à planifier. |

### DONE et CURRENT

**Recette Windows.** L’utilisatrice confirme le bon fonctionnement sur la version fusionnée `4fafa1d`. Le commit local `01a4ec0` correspond à un essai antérieur. Le nouvel emplacement éventuel de l’image Docker n’a pas été relevé.

**Publication sur `main`.** La branche `work/market-integration` a été poussée. La PR nº 4 a été fusionnée le 5 décembre 2026 à 22 h 00, heure de Paris. `main` pointe sur `4fafa1d`, qui intègre le candidat `485e58a` et les corrections Stock `df8d639`. [PR nº 4](https://github.com/yacine101980/market-data-platform/pull/4)

**Build de `main`.** React et les sept services applicatifs Docker ont été construits sur le commit publié `4fafa1d`. Le lint React présente trois avertissements déjà connus et zéro erreur. Les trois tests unitaires Catalogue et les trois tests Ventes passent sur le candidat de même contenu. Pour utiliser la correction de stock sur une base déjà initialisée, appliquer `database/postgres/init/031_stock_adjustments.sql`. La migration a été vérifiée sur une base neuve et sur le schéma précédent, avec un rejeu qui conserve le Stock et l’Outbox existants.

**Recette des corrections.** Une position fictive a été provisionnée à **25 unités**. Un ajout concurrent rejoué avec la même clé a abouti à **28**, le retrait à **25** et le retrait excessif à HTTP `409`. Quatre corrections ont été retrouvées dans Raw et Silver avec leur signe et leurs informations Kafka. Le batch a relu les quatre zones et écarté la correction mal formée. Les totaux de réservation et de restitution sont conservés. Le scénario Stock d’origine avec arrêt et reprise Spark passe toujours. Un second essai a créé un article dans le Catalogue, constaté l’absence de position, puis lu **7 unités disponibles** après provisionnement par l’API Stock.

**Quarantaine Stock.** Le commit local `6ccb568` sur `work/market-stock-quarantine` part de `main` (`4fafa1d`). Le batch et le flux ont archivé **11 messages fictifs** en Raw. La quarantaine a isolé **6 événements invalides** avec leur motif et leurs coordonnées Kafka. Silver a dédupliqué un message dans les deux traitements. Il reste **3 événements en Silver Delta** et **4 en Silver batch**, l’événement valide tardif étant hors du watermark du flux continu. Le rejeu du traitement borné a conservé exactement six lignes en quarantaine.

**Quarantaine Activité.** Le commit local `9829668` étend le contrôle aux clics et aux réceptions en entrepôt. La recette a retrouvé **12 messages fictifs en Raw**, **3 événements valides en Silver** et **7 rejets en quarantaine**. Silver a écarté un doublon et un événement trop tardif. Le traitement relancé avec le même checkpoint a conservé exactement sept rejets. L’adresse de contact fictive présente en Raw ne se trouve ni en Silver ni en quarantaine.

**Accès Analytics et inventaire Lakehouse.** Sur la branche locale `work/market-stock-quarantine`, Analytics a retourné HTTP `200` sur Silver Stock, version Delta `3`, avec un compte dédié. SILO a refusé la lecture de Raw, le listage à la racine du bucket et une écriture dans Silver. L’inventaire a compté **9 objets Raw**, **13 Silver**, **29 de checkpoint** et **un lot batch récent**. La comparaison du listage complet avant et après est identique.

**Vérifications automatisées.** Le workflow couvre React, Compose et les tests Lakehouse, Catalogue et Ventes. Ses commandes passent sur le Mac avec Colima, dont **11 tests unitaires** et les deux configurations Compose. Le lint signale trois avertissements React déjà connus. Le lancement sur GitHub Actions attend la publication du candidat.

La [clôture de la démonstration du lot A](CLOTURE_A.md) est validée sur Mac avec Commandes et Paiement simulés. La répétition a compté **une commande à 159,80 € après rejeu** et a restitué les unités après un refus. Le retour à **25 unités** est confirmé. La commande simulée conserve la référence du produit archivé. Le scénario d’activité a conservé **quatre messages en Raw** et **deux événements valides en Silver**. Le navigateur a affiché les trois écrans du lot A alimentés par les API candidates. Les pourcentages utilisent le barème initial et gardent les exigences de livraison commune.

La branche de test `feature/market-stock-streaming` au commit `5b37a16` est publiée et accompagnée de `docs/TESTS_MARKET.md`. Elle comprend Docker/SILO, le batch et le flux continu, l’alerte Stock dans React, l’historique Delta, le scénario d’arrêt/reprise et les KPI de vente vérifiés sur messages fictifs.

Le Catalogue intégré par la PR nº 4 expose dans GraphQL et React les attributs variables déjà stockés dans MongoDB. Le formulaire gère le texte, les nombres, les booléens et les structures JSON. La lecture historique, la création, le retrait d’un attribut, la conservation lors d’une modification partielle et l’archivage d’un produit de test ont été vérifiés. L’archivage écrit `inactive`, conformément au schéma MongoDB versionné.

La requête GraphQL `products(search: String)` utilise l’index texte `search_text` sur le nom et la description des produits actifs. React conserve le filtre partiel sur le nom, la catégorie et l’identifiant. Sur MongoDB de test et dans le navigateur, `artisanal` a retrouvé **Sac en perles** via sa description, `Acces` via la catégorie et `102` via l’identifiant. Le champ vidé réaffiche la liste entière. Le cas vide, l’exclusion des archives et le filtre local quand l’API de recherche échoue sont vérifiés.

Le [dictionnaire Lakehouse](data-model/LAKEHOUSE.md) décrit les zones, les règles de qualité et les décisions de conservation encore ouvertes. La réservation du palier 4 et sa restitution ont été relues dans l’Outbox, Kafka et Delta. Un essai Stock sur le laboratoire Mac (`smoke-stock-b4d380f2a6f4`) a confirmé le cycle **25 → 23 → 25**, le rejet du stock insuffisant, le rejeu idempotent et les deux événements en Silver **v15** aux offsets Kafka **13 et 14**.

La compilation React, les **trois tests unitaires** et les **deux tests d’intégration** Catalogue passent sur le candidat. Le nouveau scénario automatisé exécute la recherche, la modification et l’archivage sur une base MongoDB de test. Le lint signale trois avertissements React déjà présents.

Lors de la répétition Mac avec arrêt Spark (`smoke-stock-c468e8416e5c`), l’Outbox a publié deux événements pendant l’arrêt et Delta en contenait zéro pour cette clé à ce moment-là. Au redémarrage, Raw est passé de **v8 à v9**. Silver **v17** contient les deux événements aux offsets Kafka **15 et 16**. Le stock est revenu de **23 à 25 unités** après restitution.

### PROBLEMS et ABLE TO END

Le Mac ARM64 avec Docker dans Colima sert de référence pour les preuves détaillées de la démo, avec un essai complémentaire depuis le client Linux de la VM. La recette Windows est confirmée par l’utilisatrice.

**La démo Stock est reproductible et la revue du lot A peut avancer sur Mac.** La clôture du projet complet demande encore les parcours d’achat accepté et refusé, les cinq écrans branchés et la répétition d’équipe. Le producteur Commandes/Paiement, la Saga, la Gateway et l’Observabilité du membre B restent attendus sur les branches auditées. Les pourcentages conservent le même barème.

## Plan de la suite après les recettes Mac et Windows

La recette du lot A avec Commandes et Paiement simulés sur le merge `4fafa1d` sert de référence de non-régression. Le raccordement métier Commandes/Paiement reste attendu. [Branches GitHub](https://github.com/yacine101980/market-data-platform/branches)

| Palier | Responsable et état | Travail | Critère de fin |
|---|---|---|---|
| **P0.1 · Base de recette commune** | A · Référence confirmée | Utiliser le merge `4fafa1d` comme point de départ des prochaines recettes. | Compilation vérifiée sur Mac. Bon fonctionnement sur Windows confirmé par l’utilisatrice sur cette version. |
| **P0.2 · Mouvements manuels Stock** | A · Validé dans le laboratoire isolé | `POST /v1/stock/adjust`, migration, Outbox et lecture Spark livrés dans `df8d639`. | Provisionnement, corrections signées, rejeu concurrent, refus `409` et trace API → Silver démontrés. Le calcul Gold des réservations et restitutions est vérifié. |
| **P1.1 · Qualité et gouvernance Lakehouse** | A · Quarantaines, droits Stock et inventaire vérifiés en laboratoire | Préparer la lecture de `paid_orders` en recette commune. Faire valider les durées de rétention, les accès partagés et les champs clients avant l’usage des sources réelles. | Les deux quarantaines, les droits Stock et l’inventaire ont des preuves. La lecture Ventes et les décisions d’exploitation restent à valider. |
| **P1.2 · Achat réel et services B** | A + B · Attend la branche de B | Confirmer `order.paid`, le topic, la clé Kafka et les routes de la Saga. Exécuter le test 5 du [guide](TESTS_MARKET.md) avec les vrais services. Vérifier Gateway, JWT, rôles, observabilité et les alertes qui dépendent de ces événements. | Une commande payée incrémente les KPI une seule fois après rejeu. Un refus déclenche la restitution par la Saga. Les routes protégées répondent selon le rôle et la dégradation d’un service est visible. |
| **P2.1 · Vérifications automatiques** | A · Commandes validées en local | Publier le candidat et relever le résultat du workflow GitHub Actions sur le commit publié. | React, Compose et les 11 tests passent sur GitHub Actions. |
| **P2.2 · Livraison et soutenance** | A + B · Après intégration | Relier les cinq écrans aux services de l’équipe, finaliser les contrats, ADR, schémas et dossier technique. Répéter la démo commune sur une révision identifiée. | Une autre personne suit le guide de démarrage, rejoue l’achat et la panne Spark, puis retrouve les preuves et les versions Delta dans le dossier. |

Pour les prochains changements, créer les branches depuis `main`. La branche `work/market-integration` reste la référence de la PR nº 4. Si la branche du membre B devient disponible, commencer sa recette d’intégration et relever les écarts de contrat avant d’adapter le flux Ventes.

| Priorité | Jalon | État au 5 décembre | Preuve de fin |
|---|---|---|---|
| P0 | Docker et SILO sur le Mac | **Validé sur Mac ARM64.** Docker tourne dans `colima-market-p0`. SILO est sain et le bucket est relisible après redémarrage dans `market-p0_minio_data`. | API S3 prête et bucket relisible après redémarrage. |
| P0 | Configuration multiplateforme | Compose vérifié sur Mac et rejoué avec le client Linux ARM64 de la VM Colima. Recette Windows confirmée par l’utilisatrice. | Preuves Mac et Linux ARM64 dans Colima, et retour de recette Windows. L’essai sur un hôte Linux indépendant reste ouvert. |
| P0 | Batch Kafka → Spark → SILO | **Validé sur Mac ARM64 avec un événement Stock synthétique.** | Une ligne relue dans les quatre zones d’un préfixe de test. |
| P1 | Stock → Outbox → Kafka → batch | **P1.1 validé sur Mac ARM64.** Réservation, restitution et rejeux vérifiés. Les deux événements concordent dans l’Outbox, Kafka et Silver. | Une réservation via l’API apparaît avec le même `event_id` dans l’Outbox, Kafka et la zone Silver. Le rejeu de la requête garde la quantité et le nombre d’événements inchangés. |
| P1 | Spark Structured Streaming | **Paliers 2 et 3 validés sur Mac ARM64.** | Fenêtre, watermark, déduplication et reprise avec le même checkpoint. |
| P1 | Vue d’ensemble | **Palier 4 Stock validé sur Mac.** Alerte affichée et levée dans le navigateur à partir de Delta. | Indicateurs Stock et alerte issus des API et du flux réel. |
| P1 | Parcours d’achat et API communes | **Calcul des ventes vérifié sur messages fictifs.** Contrat proposé, producteur Commandes/Paiement et Saga à intégrer avec B. | Paiement accepté, paiement refusé avec restitution et autorisations vérifiées. |
| P2 | Qualité, historique et livraison | À compléter. | Contrôles de qualité, version Delta ou Iceberg, tests, ADR et démo reproductible. |

## Plan par paliers

| Palier | Responsable | Travail | Preuve de fin |
|---|---|---|---|
| **0 · Environnement et batch (P0)** | A | Docker, Kafka, SILO et batch Spark dans le projet de test isolé. **Validé sur Mac.** | Quatre zones Parquet relues et fichiers retrouvés après redémarrage de SILO. |
| **1 · Transaction Stock jusqu’au Lakehouse (P1.1)** | A | Réservation, restitution, Outbox et batch. **Validé sur Mac.** | Stock `25 → 23 → 25`, rejeux idempotents, refus du stock insuffisant et correspondance des événements dans Kafka et Silver. |
| **2 · Flux continu et reprise (P1.2a)** | A | Flux `stock.events`, table Delta sur SILO et checkpoint dédié. **Validé sur Mac.** | Une réservation puis une restitution sont présentes chacune une fois dans Delta après deux exécutions Spark avec le même checkpoint. |
| **3 · Qualité, fenêtres et alerte Stock (P1.2b)** | A | Validation du schéma, déduplication par `event_id`, fenêtre sur `occurred_at` avec watermark et alerte sur la quantité restante. **Validé sur Mac.** | Doublon et message invalide écartés. Retard dans le délai accepté, retard excessif conservé en Raw. Fenêtre clôturée et alerte calculée. |
| **4 · Vue d’ensemble React (P1.3)** | A | Indicateurs Stock et alertes via l’API de synthèse. **Validé sur Mac.** | Une réservation fait apparaître à l’écran le produit, l’entrepôt et les 23 unités restantes. La restitution lève l’alerte. |
| **5 · Parcours d’achat et KPI de vente** | A + B | **Côté Data prêt pour un essai d’intégration.** API et React vérifiés avec des messages fictifs. Contrat et producteur réels à valider avec B. | Une commande payée alimente les KPI. Un paiement refusé restitue le stock. Les contrôles d’accès et la supervision sont démontrés. |
| **6 · Livraison et soutenance (P2)** | A + B | **Engagé.** Historique Delta, ADR et démo Stock reproductible sur Mac et depuis Linux ARM64 dans Colima. Interruption Spark vérifiée. Démo d’équipe à compléter. | Démarrage reproductible, historique d’une table démontré, cinq écrans reliés aux données et démo avec panne simulée. |

Les paliers 2 à 4 utilisent l’API Stock actuelle. Les KPI de vente réels dépendent des événements Commandes et Paiement du palier 5.

### Preuves des paliers 2 et 3

- **Reprise Delta** — Dans `streams/market-p2-69fc9f1a48f7`, deux processus Spark ont utilisé le checkpoint `checkpoints/raw` et le même identifiant de requête `96be0c23-38a8-485a-afff-b6358ef9fc7a`. La réservation `3af437df-5f8e-40a9-84ce-dadb648c42d4` (offset 3) et la restitution `24657c6c-f3cc-4052-894c-648602a107db` (offset 4) ont été relues chacune une fois dans Delta. Les deux exécutions bornées se sont arrêtées en fin de traitement.
- **Qualité et alerte** — Le préfixe isolé `s3a://market-lakehouse/streams/market-p3-500ccc905e00` contient six entrées Raw. Silver contient trois événements valides, dont la réservation à 23 unités, signalée au seuil de test de 24. Le test utilise un watermark de 10 secondes et une fenêtre de cinq secondes. La fenêtre clôturée compte un événement et deux unités réservées. Les réglages par défaut sont un seuil de 5, un watermark de 120 secondes et des fenêtres de 60 secondes.

### Preuves du palier 4 et historique Delta

La Vue d’ensemble a affiché **Produit 101 · Entrepot Paris · 23 unités restantes** après la réservation `market-p4-96e458395e9e` au seuil de test de 24. Le navigateur a lu l’alerte depuis l’API de synthèse, dans la version Silver **7**, avec l’événement `53dcdc2a-081b-48bc-af55-dcb2cea8084e`. La restitution a rétabli le stock à **25** et l’alerte a disparu de l’écran en version **9**.

La lecture explicite de la version **7** après la version **9** a retrouvé l’événement de réservation et le stock à **23**. L’ADR `docs/adr/ADR-003-lakehouse-delta.md` consigne le choix Delta, le chemin des preuves et les limites du test.

Lors du premier essai continu, deux processus Spark ont dépassé la mémoire du profil Mac. Le regroupement des trois requêtes dans un seul processus a permis de reprendre les checkpoints et de valider le cycle complet d’apparition puis de levée de l’alerte.

Le batch Parquet a aussi été rejoué après ces changements. Spark a lu neuf messages Kafka et vérifié les quatre sorties dans le nouveau préfixe `runs/20261205T165845Z-5ef70683`.

### Preuve et raccordement du palier 5

L’essai isolé a publié **dix messages fictifs** sur `market-test.orders.paid.1ea7f2f324cd`. Spark a écrit les commandes payées dans la table Delta `streams/market-p5-1ea7f2f324cd/sales/paid_orders`. L’API puis React ont affiché **2 commandes payées, 30,00 € de chiffre d’affaires et 15,00 € de panier moyen**. Le jeu couvre le rejeu, la répétition d’une commande avec un autre identifiant d’événement, un paiement refusé, un montant invalide, une commande de la veille, une version de schéma inconnue et un conflit de montant. Les tests de calcul couvrent aussi la limite de journée au changement d’heure et l’arrondi du panier au centime.

La répétition sur Mac a confirmé l’intégration depuis un topic fictif vide (`market-test.orders.paid.78a275e6782a`). Au démarrage, l’API Ventes répond HTTP 200 avec **0 commande, 0 €**. Après publication de la commande fictive 541 à 12 € et du refus fictif 542, Delta **v1** contient uniquement le paiement de la commande 541. Un rejeu avec le même `event_id` dans un second lot Spark est visible en Delta **v2**. L’API conserve **1 commande payée, 12,00 € de chiffre d’affaires et 12,00 € de panier moyen**. Les deux tests unitaires Ventes passent. Spark et l’API ont utilisé la copie accessible à Colima, dont le code Ventes est identique à celui du candidat local.

Le contrat proposé figure dans `docs/contracts/order-paid-v1.schema.json`. Le membre B doit confirmer le nom du topic, le type `order.paid`, la clé Kafka `order_id` et le moment de publication après confirmation du paiement. Un rejeu conserve l’identifiant, l’horodatage de paiement et le montant. Le v1 calcule les ventes payées en euros par jour métier, avec `Europe/Paris` comme fuseau initial configurable. Une commande dont les observations de paiement se contredisent est exclue du calcul et signalée dans la réponse.

Après accord et disponibilité du producteur, suivre le test 5 du [guide](TESTS_MARKET.md). L’écran lit les KPI via `GET /v1/dashboard/sales`. Dans l’aperçu principal, `SALES_EVENTS_TOPIC` reste vide et l’écran affiche **En attente du flux Commandes**. Le dernier inventaire GitHub du 5 décembre montre les mêmes branches que lors de la revue. Les services Commandes et Paiement de la branche testée répondent uniquement en lecture. La validation de la restitution automatique attend la Saga et les routes de paiement du producteur réel.

### Contrôles de livraison sur le Mac

L’aperçu principal a été vérifié avec les API Catalogue, Stock et Commandes en fonctionnement. React a affiché **3 produits actifs, 77 unités en stock et 0 commande enregistrée** provenant de la base de démonstration. La synthèse Stock a répondu en HTTP 200 et le flux de ventes est resté désactivé sur cet aperçu. Les deux tests unitaires Ventes et la compilation React passent.

### Démo Stock et interruption Spark depuis Linux

Le script `scripts/smoke_stock_lakehouse.py` a été exécuté depuis **Linux ARM64 dans la VM Colima**, avec Docker Compose Linux v5.0.2. Le test standard a confirmé le refus HTTP 409, le stock **25 → 23 → 25**, les rejeux idempotents et la concordance des deux événements entre l’Outbox, Raw et Silver.

Lors du test d’interruption `smoke-stock-86ca14afd393`, l’Outbox a publié deux événements pendant l’arrêt de Spark. Le préfixe Delta en contenait zéro pour cette clé à ce moment-là. À la reprise, Raw est passé de la version **6 à 7** et Silver a retrouvé chaque événement une fois, aux offsets Kafka **11 et 12**. Le stock final est revenu à **25 unités**.

Cette preuve couvre le client Linux ARM64 et le moteur Linux du laboratoire. La recette Windows a également été confirmée par l’utilisatrice. L’installation sur un hôte Linux indépendant reste à qualifier.

## Preuve P1.1 du 5 décembre 2026

L’essai a utilisé le produit de démonstration `101`, l’entrepôt `1` et la clé `market-p1-feaba987c14f` dans le projet isolé `market-p0`. L’API a refusé une demande supérieure au stock avec un statut HTTP 409, sans mouvement ni événement Outbox. La réservation de deux unités a fait passer le stock de **25 à 23**. Son rejeu l’a laissé à **23**. La restitution l’a ramené à **25** et son rejeu l’a laissé à **25**.

| Événement | Identifiant commun à l’Outbox, Kafka et Silver | Partition et offset Kafka | Stock restant |
|---|---|---|---:|
| `stock.reserved` | `dc962fc5-9143-4a31-a9f4-eb01b326995a` | 0 / 1 | 23 |
| `stock.released` | `72977b3d-6c7c-435f-a849-c8eb84f16206` | 0 / 2 | 25 |

Spark a terminé avec le code 0 et relu une ligne dans chacune des quatre zones. Le contrôle distinct de Silver a retrouvé **exactement ces deux lignes pour la clé testée**, avec les mêmes identifiants, types, quantités, partitions et offsets que Kafka.

Sortie Silver de la validation

```text
s3a://market-lakehouse/runs/market-p1-feaba987c14f-1c9d95/silver/stock_events
```

## P0 sur Windows, macOS et Linux

Installer ou démarrer Docker Desktop en mode conteneurs Linux sur Windows et macOS. Colima convient aussi sur macOS. Sur Linux, utiliser Docker Engine et le module Compose. Les commandes ci-dessous supposent `docker compose`. Avec une installation autonome de Compose, remplacer `docker compose` par `docker-compose`.

Depuis la racine du dépôt, initialiser le fichier local seulement s’il n’existe pas.

**Windows PowerShell**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

**macOS et Linux**

```sh
test -e .env || cp .env.example .env
```

Définir un mot de passe SILO local dans `.env` et conserver ce fichier hors Git. Les nouvelles clés de `.env.example` peuvent être reportées individuellement dans une configuration existante. Sur un moteur qui contient les données Market, identifier d’abord son contexte, son nom de projet et ses volumes. Le projet historique utilise `market-phase1`. Les commandes suivantes utilisent le projet d’essai `market-p0`, qui possède son propre volume.

```text
docker context show
docker version
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml config --quiet
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml up -d --wait minio
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml run --rm lakehouse-init
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml ps
```

SILO doit apparaître `healthy`. Sur le projet standard, ouvrir la console à `http://127.0.0.1:9001` et vérifier la présence du bucket `market-lakehouse`. L’API S3 écoute sur `http://127.0.0.1:9000`. Dans le profil de test Mac, les ports hôte sont respectivement **19001** et **19000**. Le fichier local `.env.p0` contient les réglages de ce profil et est ignoré par Git.

Pour reprendre **le test déjà démarré sur le Mac**, utiliser le fichier `.env.p0` et le contexte dédié.

```sh
DOCKER_CONTEXT=colima-market-p0 docker-compose --env-file .env.p0 -p market-p0 -f compose.lakehouse.yml -f compose.streaming.yml ps
```

| Réglage `.env` | Usage |
|---|---|
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | Accès local à SILO. Saisir les valeurs dans le fichier local. |
| `LAKEHOUSE_BUCKET` | Bucket commun à l’initialisation et au batch. |
| `SILO_API_PORT`, `SILO_CONSOLE_PORT`, `KAFKA_HOST_PORT` | Ports de la machine hôte. Changer les valeurs si un service occupe déjà ces ports. |
| `LAKEHOUSE_S3_ENDPOINT`, `LAKEHOUSE_S3_REGION` | Destination S3 vue par Spark. Sur le réseau Docker commun, garder `http://minio:9000`. |
| `SPARK_KAFKA_BOOTSTRAP_SERVERS` | Adresse Kafka vue par Spark. Sur le réseau Docker commun, garder `kafka:19092`. |
| `LAKEHOUSE_PREFIX` | Laisser vide pour obtenir un nouveau préfixe `runs/…` par exécution. Pour un préfixe explicite, entrer un chemin relatif dans le bucket. |

Pour lancer le batch une fois qu’au moins un événement Stock est disponible sur Kafka, utiliser la même configuration et le même projet Compose.

```text
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml -f compose.streaming.yml -f compose.spark.yml up -d --wait minio kafka
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml -f compose.streaming.yml -f compose.spark.yml run --rm spark-job
```

Le journal Spark indique le préfixe S3 utilisé. Les zones sont `raw/stock_events`, `bronze/stock_events`, `silver/stock_events` et `gold/stock_metrics`. Bronze, Silver et Gold correspondent à Staging, Curated et Consumption dans le cahier des charges. Spark signale une erreur si une sortie existe déjà. Reprendre avec un nouveau préfixe après un essai interrompu.

### Flux continu et Vue d’ensemble

Renseigner une valeur stable pour `LAKEHOUSE_STREAM_PREFIX` dans le fichier d’environnement, par exemple `streams/market-dev`. Conserver cette valeur au redémarrage pour réutiliser les checkpoints. `STOCK_STREAM_STARTING_OFFSETS` s’applique au premier démarrage d’un nouveau checkpoint. Le service `spark-stream` regroupe l’archivage, le calcul des alertes et les agrégats dans un seul processus Spark. Utiliser une seule instance d’écriture par préfixe. L’API de synthèse peut recevoir ses propres identifiants S3 en lecture via `ANALYTICS_S3_ACCESS_KEY` et `ANALYTICS_S3_SECRET_KEY`.

```text
docker compose --env-file .env -p market-p0 --profile streaming -f docker-compose.yml -f compose.microservices.yml -f compose.streaming.yml -f compose.outbox.yml -f compose.lakehouse.yml -f compose.spark.yml -f compose.analytics.yml up -d postgres mongo catalog-service orders-service inventory-service inventory-outbox-worker kafka minio spark-stream analytics-service
```

Le bucket doit exister avant ce démarrage. L’API `GET /v1/dashboard/summary` est disponible par défaut sur le port local `3105`. Depuis `ui/`, lancer `npm ci` puis `npm run dev` et ouvrir **Vue d’ensemble**. Le seuil d’alerte de ce test Mac est fixé à `24` pour faire apparaître l’alerte lors du passage de 25 à 23 unités.

### Rejouer la démo Stock sur un autre système

Une fois le projet de test démarré, exécuter depuis la racine du dépôt avec Python 3.9 ou supérieur. Sur le profil Mac déjà préparé, sélectionner son contexte Docker et remplacer `.env` par `.env.p0`.

```text
python scripts/smoke_stock_lakehouse.py --env-file .env --project market-p0
python scripts/smoke_stock_lakehouse.py --env-file .env --project market-p0 --pause-stream
```

Le second essai interrompt le seul service Spark du projet de test et le relance avec sa configuration et son checkpoint existants. Les preuves sortent en JSON. Les paramètres `--product` et `--warehouse` permettent de choisir un autre stock de démonstration.

Pour mettre en pause l’environnement de test et conserver ses données, utiliser le même contexte Docker et le même fichier d’environnement que pour le démarrage.

```text
docker compose --env-file .env -p market-p0 -f compose.lakehouse.yml -f compose.streaming.yml stop minio kafka
```

## Historique et limites

- **5 décembre** — Le profil Mac dédié a été créé. Docker 29.2.1 tourne sous Linux ARM64 dans Colima. SILO et Kafka sont sains. Les ports hôte, le bucket, le préfixe, l’adresse HTTPS et les noms de volumes existants ont été vérifiés dans la configuration Compose.
- **Preuve P0 du batch** — Spark 4.1.3 a lu un événement synthétique injecté directement dans `stock.events`, puis écrit et relu les quatre sorties sous `s3a://market-lakehouse/runs/20261205T162623Z-87b5c495`. Les fichiers Parquet ont été retrouvés après un redémarrage de SILO.
- **Volumes historiques** — La recette Windows est confirmée. Le chemin de l’image disque Docker n’a pas été relevé. Sur un volume PostgreSQL déjà initialisé, appliquer la migration Outbox prévue dans `database/postgres/migrations/` lorsque ce changement est autorisé.
- **Secrets** — Le ZIP d’origine contient des identifiants locaux et des sauvegardes. Ils restent dans l’archive. La rotation du secret historique se traite séparément des identifiants neufs du profil de test.

[Déployer SILO dans un conteneur](https://silo.pgsty.com/operations/deployments/baremetal-deploy-minio-as-a-container/) · [Profils Colima](https://colima.run/docs/profiles/)
