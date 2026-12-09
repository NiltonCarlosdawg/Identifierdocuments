-- 0056_whatsapp_inbound.sql
-- Documentos recebidos por WhatsApp (P1 nº 9 de docs/ANALISE_COMPETITIVA.md).
--
-- O webhook da Meta já existe (0038/0043). Agora também trata mensagens do tipo "document":
-- descarrega o ficheiro da Graph API e arquiva-o como documento novo. Só entra quem tem o número
-- verificado (users.whatsapp_phone + whatsapp_verified_at). O mesmo media_id entra uma só vez.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS whatsapp_inbound_category_id text REFERENCES categories(id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS whatsapp_inbound_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  wa_message_id text NOT NULL,
  from_phone text NOT NULL,
  media_id text NOT NULL,
  mime_type text,
  filename text,
  caption text,
  status text NOT NULL DEFAULT 'archived' CHECK (status IN ('archived', 'ignored', 'error')),
  identifier_id uuid REFERENCES identifiers(id),
  identifier text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_inbound_documents_msg_uidx ON whatsapp_inbound_documents (tenant_id, wa_message_id);
CREATE INDEX IF NOT EXISTS whatsapp_inbound_documents_tenant_idx ON whatsapp_inbound_documents (tenant_id, created_at DESC);
--> statement-breakpoint

ALTER TABLE whatsapp_inbound_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_inbound_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_whatsapp_inbound ON whatsapp_inbound_documents;
CREATE POLICY tenant_isolation_whatsapp_inbound ON whatsapp_inbound_documents
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

-- O webhook procura o utilizador pelo número (sem sessão) antes de entrar no tenant: usa a
-- política auth_lookup que users já tem (ligação lookupClient) e o número verificado.
