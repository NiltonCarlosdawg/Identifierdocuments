-- 0072_email_capture_v2.sql
-- Ampliação da captura por e-mail (task 15).
ALTER TABLE email_capture_accounts ADD COLUMN IF NOT EXISTS auto_reply boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE email_capture_messages ADD COLUMN IF NOT EXISTS resolved_identifier text;
--> statement-breakpoint
ALTER TABLE email_capture_messages ADD COLUMN IF NOT EXISTS action text CHECK (action IN ('new_document', 'new_version', 'ignored'));
--> statement-breakpoint
-- Permite procurar um documento pelo identificador dentro do tenant (para detetar nova versão).
CREATE INDEX IF NOT EXISTS documents_tenant_identifier_lookup_idx ON documents (tenant_id, identifier_id);