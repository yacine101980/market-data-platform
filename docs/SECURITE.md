# Authentification, rôles et matrice des droits

Ce document décrit le modèle d'accès de Market tel qu'il est codé et testé. Le contrat est [auth-v1.openapi.yml](contracts/auth-v1.openapi.yml). La recette automatique est `scripts/smoke_auth.py`.

## Le parcours d'un appel

| # | Qui | Ce qui se passe |
|---|---|---|
| 1 | Utilisateur | Envoie son adresse et son mot de passe à `POST /v1/auth/login` (API) ou `POST /session/login` (interface). |
| 2 | Service Auth | Vérifie le mot de passe haché. Émet un **JWT de 15 min** (`sub`, `roles`, `iat`, `exp`, `iss`, `aud`, signé HS256) et un **jeton de renouvellement de 8 h**. |
| 3 | Utilisateur | Envoie le JWT à chaque appel : `Authorization: Bearer <jeton>` pour un client d'API, cookie `market_session` pour l'interface. |
| 4 | Passerelle | Vérifie la signature, l'émetteur, l'audience et l'expiration, puis limite les appels (180 par minute et par utilisateur, 12 connexions par minute et par adresse). Jeton absent, invalide ou expiré : **401**. |
| 5 | Passerelle | Compare les rôles du jeton aux rôles de la route. Rôle insuffisant : **403**. Sinon, transmet au service. |

Les services métier ne sont pas joignables directement : leurs ports ne sont pas publiés et leurs routes exigent la clé interne de la passerelle.

### Jeton de renouvellement

- C'est une valeur aléatoire de 256 bits. **Seule son empreinte SHA-256 est stockée** dans `auth.refresh_tokens` (migration `035_auth_refresh_tokens.sql`).
- **Rotation.** Chaque usage remplace le jeton.
- **Détection de vol.** Si un jeton déjà échangé est présenté à nouveau, toute la session est révoquée : quelqu'un d'autre l'a utilisé.
- **Révocation.** Une déconnexion, un changement de rôle ou un compte désactivé révoque les jetons de l'utilisateur. Les nouveaux droits s'appliquent au plus tard à l'expiration du jeton d'accès, soit 15 min.
- **Interface.** Le renouvellement est transparent : quand le jeton d'accès a expiré, la passerelle utilise le cookie `market_refresh` et pose de nouveaux cookies. Les requêtes simultanées partagent un seul échange, sans quoi la deuxième serait vue comme un vol.
- **Cookies.** Ils sont `HttpOnly`, `SameSite=Strict`, et `Secure` en HTTPS. Les requêtes POST venant d'une autre origine sont refusées.

### Mots de passe et secrets

- Les mots de passe sont hachés avec **scrypt** (N=32768, r=8, p=2, sel aléatoire de 128 bits) et comparés en temps constant.
- Le sujet cite bcrypt ou argon2. scrypt est, comme argon2, une fonction coûteuse en mémoire, que l'OWASP recommande. Elle est fournie par la bibliothèque standard de Node, donc sans dépendance native à compiler dans les images.
- Les mots de passe font de 14 à 128 caractères.
- Clé de signature, clé interne et clés techniques sont dans `.env`, jamais dans le dépôt. La passerelle refuse de démarrer si une clé fait moins de 32 caractères ou si deux clés sont identiques.
- Le JWT ne contient ni e-mail ni donnée personnelle.

## Rôles

| Rôle | Qui | Résumé |
|---|---|---|
| `admin` | Responsable plateforme | Tout. Seul à gérer les utilisateurs et les rôles. Chaque action d'administration est journalisée. |
| `catalog_manager` | Équipe catalogue | Crée et modifie les produits, lit et ajuste les stocks des produits. |
| `analyst` | BI, marketing | Lecture seule : commandes, catalogue, stocks, chiffres du jour, observabilité. |
| `logistics` | Entrepôts | Lit les commandes, lit et ajuste les stocks, observabilité. |
| `cashier` | Opérateur de vente | Rôle ajouté par l'équipe : crée les commandes depuis l'interface et confirme ou refuse leur règlement. |
| `service_account` | Compte technique | Appels d'API uniquement : lecture des commandes et du catalogue. **Ne peut pas ouvrir l'interface.** |

## Matrice des droits

Elle est tirée des routes de la passerelle (`services/gateway-service/src/access.js` et `server.js`) et vérifiée par `services/test/auth.test.js`. L = lire, E = écrire, — = 403.

| Action (passerelle) | admin | catalog_manager | analyst | logistics | cashier | service_account |
|---|---|---|---|---|---|---|
| `GET /orders-api/v1/orders[/{id}]` | L | — | L | L | L | L |
| `POST /orders-api/v1/orders`, règlement, panier | E | — | — | — | E | — |
| `GET /orders-api/customers`, `GET /payments-api/v1/payments/{id}` | L | — | — | — | L | — |
| Alertes et synthèse des commandes | L | L | L | L | L | — |
| GraphQL catalogue : requête | L | L | L | L | L | L |
| GraphQL catalogue : mutation | E | E | — | — | — | — |
| `GET /api/warehouses`, `/api/stock`, disponibilité | L | L | L | L | L | — |
| `POST /api/v1/stock/adjust` | E | E | — | E | — | — |
| `GET /analytics-api/v1/dashboard/*` | L | L | L | L | L | — |
| `GET /observability-api/status` | L | — | L | L | — | — |
| `GET/POST /v1/admin/users`, `POST /v1/admin/roles` | E | — | — | — | — | — |

### Écarts avec la matrice du sujet, et pourquoi

1. **`cashier` crée les commandes, pas `service_account`.**
   - Dans le prototype, une commande est saisie par un opérateur depuis l'écran Commandes : panier réservé, puis confirmation du règlement.
   - Le compte technique n'a donc pas de raison de créer des commandes : en cas de doute, on refuse (moindre droit).
2. **Les appels entre services utilisent des clés techniques dédiées plutôt qu'un JWT `service_account`.**
   - Commandes appelle Stock avec `MARKET_STOCK_SAGA_TOKEN`, limité à la réservation et à la restitution, et Paiement avec `MARKET_PAYMENT_TOKEN`.
   - Le sujet demande « un compte technique avec sa propre clé d'API, et un rôle limité » : chaque clé ne sert qu'à un appelant et à un usage.
   - Le rôle `service_account` existe pour les clients d'API externes à la plateforme.
3. **`catalog_manager` ajuste les stocks.**
   - Un produit créé dans le Catalogue reçoit sa ligne de stock, comme dans la maquette (« Produit créé avec sa ligne de stock »).
   - Il ne gère ni les entrepôts ni leur capacité.
4. **La lecture des stocks et des entrepôts est ouverte aux rôles de l'interface.**
   - Les écrans Catalogue et Commandes affichent la disponibilité.
   - Pour la resserrer, il suffit de séparer `/api/warehouses` de `/api/stock` dans les routes de la passerelle.
5. **L'observabilité est lisible par `analyst` et `logistics`, en plus d'`admin`.** C'est de la lecture seule, utile pour diagnostiquer un retard de flux.
6. **Le rôle est contrôlé à la passerelle, pas dans chaque service.**
   - Le sujet place le contrôle du rôle dans chaque service.
   - Ici, les services ne sont joignables qu'à travers la passerelle, qui contrôle chaque route et, en GraphQL, le type de chaque opération : une mutation exige `catalog_manager` ou `admin`.
   - Défense en profondeur à ajouter ensuite : revérifier le JWT dans les services.

## Journal des refus et des actions d'administration

Chaque 401 et 403 produit une ligne JSON dans les logs de la passerelle (`docker compose logs gateway | Select-String access_denied`) :

```json
{"service":"market-gateway","level":"warn","event":"access_denied","at":"2026-12-10T20:53:22.060Z","status":403,"user_id":2,"roles":["analyst"],"method":"POST","path":"/orders-api/v1/orders","route":"commandes.creation","reason":"role","request_id":"883722bd-…"}
```

`reason` vaut :

| Valeur | Signification |
|---|---|
| `missing` | Pas de jeton |
| `invalid` | Jeton falsifié |
| `expired` | Jeton expiré |
| `refresh_failed` | Session de l'interface expirée |
| `bad_credentials` | Mauvais identifiants |
| `role` | Rôle insuffisant |

Lors d'un échec de connexion, l'adresse saisie n'est pas journalisée, car c'est une donnée personnelle. La ligne garde la date, l'action et l'identifiant de requête.

Le service Auth journalise :
- `admin_action` (`user_created`, `roles_assigned`), avec l'administrateur et la cible ;
- `refresh_reuse_detected`.

## Démonstration devant le jury

1. Pour montrer un jeton expiré sans attendre 15 minutes, ajouter `MARKET_ACCESS_TTL_SECONDS=40` dans `.env` avant de démarrer.
2. Créer le premier administrateur, comme indiqué dans [CHECKOUT.md](CHECKOUT.md).
3. Écrire son adresse et son mot de passe dans un fichier JSON local hors du dépôt : `{"admin": {"email": "...", "password": "..."}}`.
4. Lancer la recette :

```powershell
python scripts/smoke_auth.py --credentials C:\chemin\prive\admin.json --expiry 40
```

Résultat obtenu le 10/12/2026 sur une pile Docker de test : **23 contrôles conformes**.

| Thème | Contrôles |
|---|---|
| Réponses 401 | Sans jeton ; jeton falsifié ; mauvais mot de passe ; jeton expiré |
| Rôles | `analyst` lit les commandes (200), mais ne crée ni commande, ni produit, ni utilisateur (403) ; `logistics` lit les entrepôts (200) |
| Compte technique | `service_account` lit par l'API (200) mais n'ouvre pas l'interface (403) |
| Administration | Création de comptes (201), doublon (409), rôle inconnu (400), un admin ne peut pas se retirer le rôle admin (409) |
| Renouvellement | Rotation ; réutilisation détectée, qui révoque la session ; révocation au changement de rôle |
| Interface | Renouvellement transparent sur 6 requêtes simultanées ; déconnexion |

Démonstration manuelle avec `curl.exe`, sous Windows :

```powershell
curl.exe -i http://127.0.0.1:4180/orders-api/v1/orders
```

Résultat : `401 {"error":"Connexion requise."}`. Avec `-H "Authorization: Bearer <jeton analyst>"`, la lecture répond 200. Un `POST` de création répond `403 {"error":"Accès refusé pour ce rôle."}`.

## Base existante

Les scripts d'initialisation ne se rejouent pas sur un volume déjà créé. Appliquer la migration une fois, avec le même projet Compose :

```powershell
Get-Content -Raw database/postgres/init/035_auth_refresh_tokens.sql | docker compose --env-file .env -p market-checkout -f docker-compose.yml exec -T postgres psql -U postgres -d market_db -v ON_ERROR_STOP=1
```
