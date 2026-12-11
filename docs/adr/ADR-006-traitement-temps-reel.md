# ADR-006 · Spark Structured Streaming sur Kafka pour le temps réel

**Statut** · Acceptée. Le stockage Delta des flux est décrit dans l'[ADR-003](ADR-003-lakehouse-delta.md).

## Contexte

Deux flux métier arrivent dans Kafka :

- `stock.events` : réservations, restitutions et ajustements, publiés par l'Outbox de Stock ;
- `orders.paid` : ventes, publiées par l'Outbox de Commandes.

L'Outbox livre **au moins une fois** : un même événement peut arriver deux fois. La logistique et le paiement sont les rôles où quelques secondes comptent. Il faut alerter sur un stock bas, calculer des fenêtres de temps, reprendre après une panne sans perdre ni compter deux fois un événement, et mesurer le retard de lecture (lag < 1 000 messages). Contraintes : un seul poste de démonstration avec environ 4 Go pour Docker, et un stockage Delta déjà retenu (ADR-003).

## Options

| Option | Points forts | Points faibles |
|---|---|---|
| **Spark Structured Streaming (retenue)** | Même moteur et même code que le batch et le Lakehouse ; fenêtres, watermark, état et checkpoint intégrés ; écriture transactionnelle dans Delta | Micro-batch, donc quelques secondes de latence ; JVM lourde : un seul processus Spark tient dans la mémoire du poste |
| Apache Flink | Vrai flux événement par événement, latence plus faible, gestion d'état très riche | Un cluster et un langage de plus ; écriture dans Delta moins directe ; aucun gain visible à l'échelle de la démo |
| Kafka Streams | Léger, intégré à Kafka, exactement une fois de Kafka à Kafka | Bibliothèque Java à intégrer dans un service ; n'écrit pas dans le Lakehouse sans connecteur |

## Décision

1. **Un seul processus Spark** (`spark/jobs/market_stream.py`) lit les deux topics et enchaîne les zones Raw → Silver → Gold, avec un déclenchement toutes les 5 s.
2. **Fenêtres et état.** Silver supprime les doublons par `event_id` sur un watermark de 120 s et marque `is_low_stock` quand il reste 5 unités ou moins. Gold calcule des fenêtres de 60 s par produit et par entrepôt : nombre d'événements, quantités réservées et rendues. Ces quatre valeurs se règlent par `STOCK_*`.
3. **Reprise sans perte ni doublon.** Chaque requête a son checkpoint dans MinIO. Les offsets Kafka y sont enregistrés avec chaque micro-batch, et la source refuse un trou dans le flux (`failOnDataLoss`). L'écriture dans Delta est idempotente : un micro-batch rejoué après une panne n'est pas écrit une deuxième fois. Résultat :
   - exactement une fois de Kafka jusqu'à Delta ;
   - les doublons envoyés par l'Outbox sont retirés par `event_id` dans Silver, et par `order_id` pour les ventes, au moment de la lecture par Analytics.
4. **Surveillance du flux.** Spark ne publie pas ses offsets dans un groupe de consommateurs Kafka. Le driver expose donc sa progression (`:9108/progress`), et la passerelle calcule le lag de chaque partition : dernier offset écrit dans Kafka moins position de Spark. Prometheus alerte au-dessus de 0 pendant 1 min, puis au-dessus de 1 000 messages. Le lag, le débit en messages par seconde et les alertes s'affichent dans Grafana et sur la page Observabilité.

**CAP.** Le flux privilégie l'exactitude : en cas de panne, Spark s'arrête et le lag monte, mais à la reprise il repart du checkpoint sans rien perdre ni compter deux fois. Les écrans tolèrent un retard de quelques secondes (cohérence à terme, BASE). Les décisions qui touchent l'argent et le stock restent dans PostgreSQL ([ADR-001](ADR-001-postgresql.md)).

## Conséquences

- **Apports.**
  - Panne volontaire démontrable : on arrête `spark-stream`, le lag monte, l'alerte se déclenche ; au redémarrage, le lag revient à 0 sans doublon.
  - Un seul moteur pour le batch et le flux.
  - Garanties vérifiables dans le journal Delta.
- **Coûts et risques.**
  - Latence de quelques secondes (micro-batch de 5 s), suffisante pour la logistique.
  - Une partition par topic, donc pas de lecture en parallèle.
  - Spark est le service le plus gourmand : sur un poste chargé, son démarrage prend plusieurs minutes.
  - Un événement arrivé plus de 120 s en retard est ignoré par les fenêtres. Il reste conservé dans Raw.
- **Plan B.**
  - Si le lag dépasse 1 000 de façon durable : ajouter des partitions et des cœurs Spark, et borner chaque micro-batch avec `maxOffsetsPerTrigger`.
  - Si l'on vise une latence de l'ordre de la seconde (antifraude) : Flink, en gardant Kafka et Delta.

[Streaming Delta](https://docs.delta.io/delta-streaming/) · [Guide Structured Streaming](https://spark.apache.org/docs/latest/streaming/index.html)
