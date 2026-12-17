# ADR-007 - Securite et isolation des clients

## Statut
Acceptee et testee en environnement local.

## Contexte
La plateforme distingue les clients externes et
les utilisateurs internes. Un client doit pouvoir
consulter le catalogue sans connexion, mais doit
etre authentifie pour commander.

## Alternatives
- Controle des droits uniquement dans React.
- Controle centralise uniquement dans la Gateway.
- Controle a plusieurs niveaux.

## Decision
Retenir une securite a plusieurs niveaux :
- Authentification par JWT.
- Autorisation RBAC dans la Gateway.
- Verification des droits dans les microservices.
- Sept roles, dont le role customer.
- Association du client avec son identite Auth.
- Filtrage SQL des commandes par proprietaire.
- Catalogue accessible sans authentification.

## Justification
Un utilisateur ne doit pas pouvoir contourner
les restrictions en appelant directement une API.

## Validation
- Tests clients : 27/27, executes deux fois.
- Tests RBAC : 43/43.
- Tests directs des microservices : 18/18.
- Lecture de sa commande : HTTP 200.
- Lecture de la commande d'autrui : HTTP 404.
- Usurpation du client : HTTP 403.

## Consequences
Meilleure isolation des donnees et defense en
profondeur, mais davantage de controles a maintenir.

## Limites et perspectives
TLS, rotation des secrets et audit de securite
complet necessaires avant une mise en production.

References : test_customer_ec4.py, test_rbac.py,
test_microservices_rbac_ec4.py et docs/SECURITE.md.