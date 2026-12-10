-- 0071_document_comments.sql
-- Comentários em documentos (task 14): criados na aplicação e por resposta a e-mails de partilha.
CREATE TABLE IF NOT EXISTS document_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  author_user_id uuid REFERENCES users(id),
  author_email text,
  body text NOT NULL,
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'email')),
  email_message_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_comments_document_idx ON document_comments (document_id, created_at);
CREATE INDEX IF NOT EXISTS document_comments_tenant_idx ON document_comments (tenant_id, created_at DESC);
--> statement-breakpoint

ALTER TABLE document_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_document_comments ON document_comments;
CREATE POLICY tenant_isolation_document_comments ON document_comments
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

-- Registo das respostas por e-mail processadas (deduplicação por message_id).
CREATE TABLE IF NOT EXISTS email_reply_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  message_id text NOT NULL,
  from_address text NOT NULL,
  subject text,
  document_id uuid REFERENCES documents(id),
  status text NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'ignored', 'error')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_reply_messages_uidx ON email_reply_messages (tenant_id, message_id);
CREATE INDEX IF NOT EXISTS email_reply_messages_tenant_idx ON email_reply_messages (tenant_id, created_at DESC);
--> statement-breakpoint

ALTER TABLE email_reply_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_reply_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_email_reply_messages ON email_reply_messages;
CREATE POLICY tenant_isolation_email_reply_messages ON email_reply_messages
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

-- Novo tipo de e-mail: aviso de comentário no documento.
ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_event_type_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_event_type_check CHECK ("event_type" IN (
  'document_approved', 'document_shared', 'test',
  'approval_requested', 'access_requested', 'document_rejected',
  'password_changed', 'role_granted', 'device_registered', 'identifier_cancelled',
  'license_alert', 'document_expiring',
  'signature_requested', 'signature_completed', 'signature_declined',
  'delivery_alert', 'daily_digest', 'report_ready',
  'document_commented'
));
--> statement-breakpoint
-- Resolução pública (webhook) do e-mail original a partir do Message-ID guardado em email_logs.
CREATE OR REPLACE FUNCTION email_find_log_by_message_id(p_message_id text)
RETURNS TABLE(id uuid, tenant_id uuid, recipient_email text, document_id uuid, event_type text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.email_worker', 'on', true);
  RETURN QUERY
    SELECT e.id, e.tenant_id, e.recipient_email, e.document_id, e.event_type
      FROM email_logs e
     WHERE e.message_id = p_message_id
     LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION email_find_log_by_message_id(text) FROM PUBLIC;