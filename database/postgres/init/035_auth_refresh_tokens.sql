-- Jetons de renouvellement : seule l'empreinte SHA-256 est stockée, jamais le jeton.
-- Chaque renouvellement remplace le jeton (rotation). Réutiliser un jeton déjà remplacé
-- révoque toute la famille : c'est le signe qu'il a été volé.
-- Rejouable sur une base existante.
BEGIN;

SET ROLE auth_svc;
CREATE TABLE IF NOT EXISTS auth.refresh_tokens (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  family UUID NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT CHECK (revoked_reason IN ('rotated', 'logout', 'reuse_detected', 'roles_changed', 'user_disabled')),
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS refresh_tokens_family_idx ON auth.refresh_tokens(family) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx ON auth.refresh_tokens(user_id) WHERE revoked_at IS NULL;
RESET ROLE;

COMMIT;
