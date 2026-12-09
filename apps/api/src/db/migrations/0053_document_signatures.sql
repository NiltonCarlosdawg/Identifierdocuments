-- 0053_document_signatures.sql
-- Assinatura electrónica simples/avançada dentro da organização (P0 nº 2 de
-- docs/ANALISE_COMPETITIVA.md). Um pedido de assinatura aponta para um documento e para a
-- versão que foi assinada (o SHA-256 dessa versão fica guardado, para provar depois o que foi
-- assinado). Cada assinante tem a sua linha, assinada em sequência.
--
-- O que fica registado por assinatura: nome, data/hora, IP, navegador, texto de consentimento
-- e um hash SHA-256 do registo canónico. O certificado de conclusão (PDF) junta todos os hashes.
-- Base legal: Decreto Legislativo Presidencial 14/26 e Lei 23/11, artigo 28.
CREATE TABLE IF NOT EXISTS signature_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  version_id uuid REFERENCES document_versions(id),
  created_by uuid NOT NULL REFERENCES users(id),
  title text NOT NULL,
  message text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed', 'declined', 'cancelled', 'expired')),
  expires_at timestamptz NOT NULL DEFAULT now(),
  /** SHA-256 da versão assinada no momento do pedido (null se o ficheiro ainda não tinha hash). */
  document_sha256 text,
  /** SHA-256 do registo de conclusão (todos os hashes dos assinantes, por ordem). */
  completion_hash text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signature_requests_tenant_idx ON signature_requests (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS signature_requests_document_idx ON signature_requests (document_id);
CREATE INDEX IF NOT EXISTS signature_requests_pending_idx ON signature_requests (expires_at) WHERE status = 'pending';
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS signature_signers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  request_id uuid NOT NULL REFERENCES signature_requests(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL,
  email text NOT NULL,
  order_index smallint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'signed', 'declined')),
  consent_text text NOT NULL,
  signed_at timestamptz,
  declined_at timestamptz,
  decline_reason text,
  signer_ip text,
  signer_agent text,
  /** "typed": nome escrito; "drawn": imagem PNG em data URL (limite 200 KB). */
  signature_kind text CHECK (signature_kind IN ('typed', 'drawn')),
  signature_data text,
  /** SHA-256 do registo canónico desta assinatura (o que o certificado lista). */
  record_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signature_signers_request_idx ON signature_signers (request_id, order_index);
CREATE INDEX IF NOT EXISTS signature_signers_user_idx ON signature_signers (user_id, status);
--> statement-breakpoint

ALTER TABLE signature_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE signature_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_signature_requests ON signature_requests;
--> statement-breakpoint
CREATE POLICY tenant_isolation_signature_requests ON signature_requests
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE signature_signers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE signature_signers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_signature_signers ON signature_signers;
--> statement-breakpoint
CREATE POLICY tenant_isolation_signature_signers ON signature_signers
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

-- O job diário vê, fora de qualquer tenant, os pedidos cujo prazo passou (só o tenant_id).
-- O GUC é ligado só pela ligação workerClient (apps/api/src/db/index.ts).
DROP POLICY IF EXISTS signature_worker ON signature_requests;
CREATE POLICY signature_worker ON signature_requests
  FOR SELECT USING (current_setting('app.signature_worker', true) = 'on');
