-- 0043_whatsapp.sql
-- Avisos por WhatsApp (API oficial, WhatsApp Cloud API da Meta). Estrutura pronta e desligada
-- até haver credenciais (WHATSAPP_ENABLED, docs/WHATSAPP.md).
--
-- Número de cada pessoa, com consentimento explícito (exigido pela Meta): só recebe depois de
-- confirmar o número com um código enviado por WhatsApp. "PARAR" em resposta retira o
-- consentimento (whatsapp_opt_out_at).
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_opt_in_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_verified_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_opt_out_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_code_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_code_expires_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp_code_attempts smallint NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS users_whatsapp_phone_idx ON users (whatsapp_phone) WHERE whatsapp_phone IS NOT NULL;
--> statement-breakpoint

-- Fila de saída (outbox), como email_logs: o worker reclama lotes, envia fora da transacção e
-- o webhook da Meta actualiza o estado (sent → delivered → read, ou failed).
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid REFERENCES users(id),
  to_phone text NOT NULL,
  event_type text NOT NULL,
  template text NOT NULL,
  params jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  wa_message_id text,
  dedupe_key text,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_dedupe_uidx ON whatsapp_messages (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_wa_id_uidx ON whatsapp_messages (wa_message_id) WHERE wa_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS whatsapp_messages_tenant_idx ON whatsapp_messages (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_messages_queue_idx ON whatsapp_messages (next_attempt_at) WHERE status IN ('queued', 'sending');
--> statement-breakpoint

ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE whatsapp_messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_whatsapp_messages ON whatsapp_messages;
--> statement-breakpoint
CREATE POLICY tenant_isolation_whatsapp_messages ON whatsapp_messages
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
-- Worker e webhook: só dentro das funções abaixo (GUC ligado e desligado por elas).
DROP POLICY IF EXISTS whatsapp_worker ON whatsapp_messages;
--> statement-breakpoint
CREATE POLICY whatsapp_worker ON whatsapp_messages
  FOR ALL USING (current_setting('app.whatsapp_worker', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON whatsapp_messages;
--> statement-breakpoint
CREATE POLICY backup_read ON whatsapp_messages FOR SELECT USING (current_setting('app.backup', true) = 'on');
--> statement-breakpoint

CREATE OR REPLACE FUNCTION whatsapp_outbox_claim(p_limit integer, p_lease_seconds integer)
RETURNS TABLE(id uuid, tenant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.whatsapp_worker', 'on', true);
  RETURN QUERY
    UPDATE whatsapp_messages m
       SET status = 'sending', attempts = m.attempts + 1,
           locked_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
     WHERE m.id IN (
       SELECT c.id FROM whatsapp_messages c
        WHERE c.next_attempt_at <= now()
          AND (c.status = 'queued' OR (c.status = 'sending' AND c.locked_until < now()))
          AND c.attempts < c.max_attempts
        ORDER BY c.next_attempt_at
        LIMIT p_limit
        FOR UPDATE SKIP LOCKED)
    RETURNING m.id, m.tenant_id;
  PERFORM set_config('app.whatsapp_worker', 'off', true);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION whatsapp_outbox_claim(integer, integer) FROM PUBLIC;
--> statement-breakpoint

-- Webhook da Meta (sem organização): actualiza o estado pela identificação da mensagem.
-- Nunca recua (read não volta a delivered).
CREATE OR REPLACE FUNCTION whatsapp_status_update(p_wa_id text, p_status text, p_error text, p_at timestamptz)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE n integer;
BEGIN
  IF p_status NOT IN ('sent', 'delivered', 'read', 'failed') THEN RETURN 0; END IF;
  PERFORM set_config('app.whatsapp_worker', 'on', true);
  UPDATE whatsapp_messages SET
    status = CASE
      WHEN p_status = 'failed' THEN 'failed'
      WHEN status = 'read' THEN 'read'
      WHEN status = 'delivered' AND p_status = 'sent' THEN 'delivered'
      ELSE p_status END,
    delivered_at = CASE WHEN p_status IN ('delivered', 'read') THEN coalesce(delivered_at, p_at) ELSE delivered_at END,
    read_at = CASE WHEN p_status = 'read' THEN coalesce(read_at, p_at) ELSE read_at END,
    last_error = CASE WHEN p_status = 'failed' THEN left(p_error, 1000) ELSE last_error END,
    updated_at = now()
  WHERE wa_message_id = p_wa_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.whatsapp_worker', 'off', true);
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION whatsapp_status_update(text, text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint

-- users tem RLS forçado (também para o dono): a função só consegue mudar o consentimento com
-- esta política, ligada pelo mesmo GUC e só dentro da função.
DROP POLICY IF EXISTS whatsapp_opt_out ON users;
--> statement-breakpoint
CREATE POLICY whatsapp_opt_out ON users FOR ALL USING (current_setting('app.whatsapp_worker', true) = 'on');
--> statement-breakpoint

-- "PARAR" recebido de um número: retira o consentimento em todas as contas com esse número.
CREATE OR REPLACE FUNCTION whatsapp_opt_out(p_phone text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('app.whatsapp_worker', 'on', true);
  UPDATE users SET whatsapp_opt_out_at = now() WHERE whatsapp_phone = p_phone AND whatsapp_opt_out_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.whatsapp_worker', 'off', true);
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION whatsapp_opt_out(text) FROM PUBLIC;
