-- 0046_web_devices.sql
-- Versão web (Fase 2): cada navegador conta como dispositivo. Um dispositivo web é um perfil de
-- navegador (client_id aleatório guardado nele) + o utilizador que entrou: duas pessoas no mesmo
-- navegador, ou a app e o navegador no mesmo computador, são dispositivos (sessões) diferentes.
-- Os tokens da sessão web levam o id do dispositivo; desativá-lo termina essa sessão
-- (tokens emitidos antes de tokens_valid_after deixam de valer). Compatível com o código anterior.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'desktop';
--> statement-breakpoint
ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_kind_check;
--> statement-breakpoint
ALTER TABLE devices ADD CONSTRAINT devices_kind_check CHECK (kind IN ('desktop', 'web'));
--> statement-breakpoint
ALTER TABLE devices ADD COLUMN IF NOT EXISTS client_id text;
--> statement-breakpoint
ALTER TABLE devices ADD COLUMN IF NOT EXISTS user_agent text;
--> statement-breakpoint
ALTER TABLE devices ADD COLUMN IF NOT EXISTS tokens_valid_after timestamp NOT NULL DEFAULT to_timestamp(0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS devices_web_session_uidx
  ON devices (tenant_id, registered_by_user_id, client_id) WHERE kind = 'web';
