# ADR-005 · Passerelle Node et résilience des appels

**Statut** · Acceptée. Complète l'[ADR-004](ADR-004-checkout-et-passerelle.md) (Saga, Outbox).

## Contexte

Les cinq écrans passent par une seule porte d'entrée. L'énoncé demande une API gateway (Kong, Traefik ou NGINX) qui vérifie l'appelant et limite le nombre d'appels. Nos besoins vont plus loin :

- un JWT de 15 min renouvelé sans que l'utilisateur le voie, avec un jeton de renouvellement à usage unique ;
- des droits par rôle sur chaque route ;
- la journalisation de chaque refus 401 ou 403 ;
- la santé agrégée des services pour la page Observabilité.

Côté argent et stock, l'exactitude prime ([ADR-001](ADR-001-postgresql.md)). Une panne de Paiement ne doit pas bloquer le Catalogue ni la Logistique. Contraintes : deux personnes et un poste avec environ 4 Go pour Docker.

## Options

| Option | Points forts | Points faibles |
|---|---|---|
| Kong (OSS) | Plugins JWT, limitation d'appels et Prometheus prêts à l'emploi | Rotation du jeton de renouvellement et révocation de la famille absentes : plugin Lua à écrire. Un conteneur et une configuration de plus |
| Traefik | Routage dynamique, middleware de limitation | Le JWT et les rôles passent par ForwardAuth : il faut quand même écrire le service qui décide |
| NGINX | Léger et éprouvé, `auth_request` | Validation JWT native réservée à NGINX Plus : même service de décision à écrire |
| **Passerelle Node (retenue)** | Session, rôles, journaux de refus, agrégation de santé et métriques dans un seul code, couverts par la suite de tests du dépôt | Code de sécurité à maintenir nous-mêmes. Limitation d'appels en mémoire, donc une seule instance. Pas de TLS (écoute sur 127.0.0.1) |

## Décision

1. **Passerelle Node maison** (`services/gateway-service`). Chaque route d'API est déclarée avec ses rôles ; toute autre route est refusée. Le JWT HS256 dure 15 min. Le jeton de renouvellement dure 8 h et change à chaque usage ; s'il est réutilisé, toute sa famille est révoquée. Limites :
   - 12 connexions par minute et par IP ;
   - 30 renouvellements par minute et par IP ;
   - 180 requêtes par minute et par utilisateur.

   Kong, Traefik ou NGINX n'auraient fait que transmettre la décision à un service écrit par nous. Nous gardons donc une seule couche, testée.
2. **Timeout partout.** 7 s vers chaque service, 15 s par requête entrante. Côté Commandes : 4,5 s par appel et 4,5 s par requête SQL.
3. **Bulkhead par dépendance** (`services/shared/bulkhead.js`). La passerelle accepte 16 appels en parallèle et 32 en attente par service ; Commandes, 8 et 16 vers Catalogue, Stock et Paiement. Au-delà, la réponse est immédiate : 503 `bulkhead_full`.
4. **Circuit breaker dans Commandes** vers Stock et Paiement. Trois erreurs serveur ou délais dépassés ouvrent le circuit pendant 15 s. Ensuite un seul appel d'essai est autorisé. Les erreurs 4xx, qui sont des refus métier, ne comptent pas.
5. **Retry sans perte.** L'état de la Saga est stocké dans PostgreSQL. Une étape en échec est reprise toutes les 5 s, même après un redémarrage. Les clés d'idempotence empêchent toute double réservation et tout double encaissement.
6. **Plafond de paiement.** Paiement refuse tout encaissement au-dessus de 200 € (`PAYMENT_LIMIT_CENTS`). La Saga rend alors le stock.

**CAP.** Pour une commande, nous choisissons la cohérence : pendant une panne, elle attend ou elle est refusée, jamais encaissée deux fois. La disponibilité est gardée pour le reste de la plateforme : le bulkhead et le circuit isolent la dépendance en panne, et le Catalogue et les tableaux de bord restent utilisables.

## Conséquences

- **Apports.** Chaque règle de sécurité et de résilience est lisible dans le dépôt et testée en CI : auth, bulkhead, circuit breaker, Saga avec la base. Elles sont visibles en démonstration : circuit ouvert, refus du bulkhead, lag et alertes sur la page Observabilité et dans Grafana.
- **Coûts et risques.**
  - Nous maintenons le code d'authentification nous-mêmes.
  - La limitation d'appels est en mémoire : elle est perdue au redémarrage et ne se partage pas entre plusieurs instances.
  - Pas de TLS.
  - Le retry n'a pas de nombre maximal d'essais. Une compensation bloquée reste visible (`retry_pending`) au lieu d'être abandonnée.
- **Plan B (production).**
  - Placer Traefik ou NGINX devant la passerelle pour le TLS et une limitation globale.
  - Ou migrer vers Kong : la table des routes se transpose route par route, avec le plugin JWT. Le renouvellement des sessions resterait dans le service Auth.
  - Pour passer à plusieurs instances, déplacer les compteurs de limitation dans Redis.

[Sécurité](../SECURITE.md) · [Contrat Auth](../contracts/auth-v1.openapi.yml) · [Contrat Commandes](../contracts/checkout-v1.openapi.yml)
