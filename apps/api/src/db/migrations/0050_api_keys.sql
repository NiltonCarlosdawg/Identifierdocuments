-- 0050_api_keys.sql
-- API de integração: chaves de API por organização (faturadores, ERP, Primavera, n8n...) e a
-- referência externa de cada identificador, para que o mesmo documento enviado duas vezes
-- fique arquivado uma só vez. Só acrescenta (compatível com o código anterior).
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  -- Início da chave ("did_ab12cd34"), para a reconhecer na lista; a chave só se guarda em hash.
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT '{}',
  -- A chave actua em nome de quem a criou (permissões e sector desse utilizador).
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  last_used_at timestamp,
  revoked_at timestamp,
  revoked_by uuid REFERENCES users(id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS api_keys_tenant_idx ON api_keys(tenant_id);
--> statement-breakpoint
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_api_keys ON api_keys;
--> statement-breakpoint
CREATE POLICY tenant_isolation_api_keys ON api_keys
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
-- Autenticar um pedido com chave: ainda não se sabe a organização (como o login por e-mail).
DROP POLICY IF EXISTS auth_lookup ON api_keys;
--> statement-breakpoint
CREATE POLICY auth_lookup ON api_keys FOR SELECT USING (current_setting('app.auth_lookup', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON api_keys;
--> statement-breakpoint
CREATE POLICY backup_read ON api_keys FOR SELECT USING (current_setting('app.backup', true) = 'on');
--> statement-breakpoint
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS external_system text;
--> statement-breakpoint
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS external_ref text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS identifiers_external_ref_idx
  ON identifiers(tenant_id, external_system, external_ref) WHERE external_ref IS NOT NULL;
