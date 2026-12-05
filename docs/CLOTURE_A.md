# Clôture de la démonstration du lot A

Référence de recette. Laboratoire Mac ARM64 avec Docker dans Colima. Le scénario utilise des commandes et des paiements fictifs et fait circuler leurs effets dans les services et les données du lot A. Les prix proviennent du Catalogue GraphQL. Les quantités proviennent de PostgreSQL. Kafka, Spark et SILO alimentent les alertes et les ventes de la Vue d’ensemble.

**Recette de démonstration validée le 5 décembre 2026 avec la partie B simulée.** L’utilisatrice a confirmé le bon fonctionnement sur Windows du merge `4fafa1d` de `main`. Le bilan de la version fusionnée situe le lot A à **86 %**. Les critères ci-dessous portent sur la démonstration et la remise du candidat.

## Critères d’acceptation

| Lot | Critère de démonstration | Où le vérifier |
|---|---|---|
| Catalogue | Créer, modifier, rechercher et archiver un produit. Retrouver par identifiant un article archivé après une commande simulée. Afficher la disponibilité lue dans Stock. | Tests 4 et 6, écran Catalogue |
| Stock et Logistique | Réserver puis restituer les unités, refuser un stock insuffisant, rejouer les appels sans doubler le mouvement et afficher les capacités et alertes de stock. | Tests 1, 2 et 6, écran Logistique |
| Commandes et Paiement simulés | Utiliser le prix Catalogue, publier le paiement accepté, rejouer le même événement et restituer la réservation d’un paiement refusé sans augmenter les ventes. | Test 6, scénario `scripts/demo_purchase.py` |
| Kafka, Spark et Lakehouse | Retrouver une réservation et sa restitution par `event_id`, prouver la lecture Delta historique et la reprise Spark, relire les quatre zones du batch. Vérifier la déduplication et la qualité sur les événements d’activité fictifs. | Tests 1, 6 et 7, journal et dictionnaire Lakehouse |
| Vue d’ensemble | Lire les ventes du jour et leur répartition par heure, le taux de rupture parmi les produits actifs suivis en stock et les alertes calculées. | Vue d’ensemble React et API de synthèse |
| Contrats et revue | Disposer des commandes de recette, du contrat Stock et des versions Delta et offsets à montrer. | Guide de tests, dictionnaire et contrat Stock |

## Résultats de la répétition

- **Achat accepté et rejeu.** Le prix GraphQL de 79,90 € et la réservation de deux unités ont donné **159,80 €**. Le paiement a été observé deux fois avec le même `event_id` dans la table Ventes **v2** après rejeu. L’API et React ont compté **une seule commande payée**, avec un seul créneau horaire renseigné.
- **Refus et restauration.** Le Stock est passé de **25 à 23** après l’achat, puis de **23 à 21 à 23** pour la réservation refusée et sa restitution. Deux rejeux Stock ont conservé l’état attendu. La restitution de nettoyage a ramené le laboratoire à **25**. Les deux mouvements du refus figurent en Silver aux offsets **24 et 25**. L’alerte de la réservation acceptée était visible à **23 unités** et a été levée après le nettoyage.
- **Produit archivé.** Le produit **101** a quitté la liste active. La requête GraphQL par identifiant a conservé le produit à l’état `inactive`. Cet identifiant correspond à la ligne du scénario payé.
- **Activité.** Le topic fictif a produit **4 messages** en Raw Delta **v1**. Silver **v2** contient le clic à l’offset **0** et la réception de quatre unités à l’offset **2**. Le doublon et la réception invalide restent en Raw.

La compilation React, les cinq tests Catalogue et les trois tests Ventes passent. La vérification navigateur couvre les trois écrans, dont le stock GraphQL/PostgreSQL du Catalogue, le taux de rupture, le montant de la vente et son graphique horaire. La reprise du flux Stock après arrêt forcé a été validée séparément dans le même laboratoire. Le scénario d’achat alterne les traitements Spark pour tenir dans la mémoire de la VM.

## Ordre de passage au jury

1. Ouvrir Catalogue et retrouver un article par sa description. Montrer le prix, les attributs et la quantité venant du Stock.
2. Ouvrir Logistique et montrer le taux de remplissage calculé depuis PostgreSQL. Suivre une alerte Stock obtenue après un mouvement via l’API.
3. Jouer la commande acceptée et le refus simulés. Montrer la restitution du refus, le mouvement de nettoyage de l’achat de test et la valeur stable des ventes après rejeu.
4. Ouvrir Vue d’ensemble. Lire le chiffre d’affaires, le panier moyen et le graphique des commandes par heure. Dans SILO, montrer la trace Delta et les identifiants issus de l’Outbox.
5. Utiliser le scénario d’arrêt et de reprise de Spark du test 1. Montrer les offsets et les versions avant et après reprise.

## Livraison commune

L’intégration des vrais producteurs, le cycle d’achat et de paiement métier, les écrans Commandes et Observabilité, la sécurité Gateway et le déploiement commun relèvent des essais d’équipe. La recette de démonstration utilise un Catalogue archivable dédié, des événements de clic et de réception fictifs et des préfixes Delta neufs. La preuve Windows est reportée en raison du stockage du poste.

La configuration de rétention et les droits sur des données clients réelles demandent une validation d’exploitation avant activation. La disponibilité Catalogue repose sur les positions suivies dans Stock. L’approvisionnement, les corrections manuelles de quantité et les alertes d’abandon de panier ou de pics de commandes restent des extensions du périmètre démontré.

[Guide de recette](TESTS_MARKET.md) · [Dictionnaire Lakehouse](data-model/LAKEHOUSE.md) · [Contrat OpenAPI Stock](contracts/stock-v1.openapi.yml)
