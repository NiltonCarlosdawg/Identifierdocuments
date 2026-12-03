-- 0051_integration_connections.sql
-- Ligações prontas a outros sistemas (a primeira: SuaFatura). Cada organização liga o seu
-- faturador com o endereço e uma chave dele (cifrada, como a password SMTP); o faturador avisa
-- o DocID por webhook e o DocID arquiva o documento. integration_events guarda cada aviso, para
-- não processar o mesmo duas vezes e para o administrador ver o que aconteceu.
CREATE TABLE IF NOT EXISTS integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  provider text NOT NULL CHECK (provider IN ('suafatura')),
  base_url text NOT NULL,
  api_key_enc text NOT NULL,
  webhook_secret_enc text,
  -- Parte secreta do URL do webhook: identifica a ligação sem sessão (o pedido vem do faturador).
  webhook_token text NOT NULL UNIQUE,
  category_map jsonb NOT NULL DEFAULT '{}',
  -- Quem arquiva os documentos (o administrador que fez a ligação): sector e auditoria.
  acting_user_id uuid NOT NULL REFERENCES users(id),
  enabled boolean NOT NULL DEFAULT true,
  last_event_at timestamp,
  last_error text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  connection_id uuid NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  event_type text NOT NULL,
  document_code text,
  status text NOT NULL CHECK (status IN ('processing', 'archived', 'duplicate', 'revoked', 'ignored', 'failed')),
  identifier text,
  error text,
  attempts integer NOT NULL DEFAULT 1,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (connection_id, event_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS integration_events_tenant_idx ON integration_events(tenant_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE integration_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration_connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_integration_connections ON integration_connections;
--> statement-breakpoint
CREATE POLICY tenant_isolation_integration_connections ON integration_connections
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
-- O webhook chega sem sessão: encontra a ligação pelo token, como o login encontra o utilizador.
DROP POLICY IF EXISTS auth_lookup ON integration_connections;
--> statement-breakpoint
CREATE POLICY auth_lookup ON integration_connections FOR SELECT USING (current_setting('app.auth_lookup', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON integration_connections;
--> statement-breakpoint
CREATE POLICY backup_read ON integration_connections FOR SELECT USING (current_setting('app.backup', true) = 'on');
--> statement-breakpoint
ALTER TABLE integration_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_integration_events ON integration_events;
--> statement-breakpoint
CREATE POLICY tenant_isolation_integration_events ON integration_events
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON integration_events;
--> statement-breakpoint
CREATE POLICY backup_read ON integration_events FOR SELECT USING (current_setting('app.backup', true) = 'on');
