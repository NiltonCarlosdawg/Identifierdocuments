-- 0070_email_login_code.sql
-- Código por e-mail para entrar e 2.º fator (task 13).
-- Reutiliza password_reset_tokens com a coluna `purpose` ('reset' | 'login' | 'mfa').
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'reset';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_mfa_enabled boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- Um só código activo por utilizador e por propósito.
CREATE UNIQUE INDEX IF NOT EXISTS password_reset_tokens_user_purpose_active_idx
  ON password_reset_tokens (user_id, purpose) WHERE used_at IS NULL;
--> statement-breakpoint
-- A função de procura passa a devolver o propósito.
DROP FUNCTION IF EXISTS auth_find_reset_token_by_hash(text);
CREATE OR REPLACE FUNCTION auth_find_reset_token_by_hash(p_hash text)
RETURNS TABLE(id uuid, user_id uuid, tenant_id uuid, expires_at timestamptz, used_at timestamptz, purpose text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.auth_lookup', 'on', true);
  RETURN QUERY
    SELECT t.id, t.user_id, u.tenant_id, t.expires_at, t.used_at, t.purpose
      FROM password_reset_tokens t
      JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = p_hash
       AND t.used_at IS NULL
       AND t.expires_at > now()
     LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_find_reset_token_by_hash(text) FROM PUBLIC;
