-- 0054_retention.sql
-- Retenção e legal hold (P0 nº 3 de docs/ANALISE_COMPETITIVA.md).
--
-- Uma política diz quanto tempo se guardam os documentos de uma categoria (ou todos, quando
-- category_id é NULL). Quando o prazo passa, o job diário cria uma revisão: alguém decide manter
-- (com novo prazo) ou eliminar. Um legal hold, num documento ou num identificador inteiro, impede
-- a eliminação enquanto não for levantado.
CREATE TABLE IF NOT EXISTS retention_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  /** NULL = todos os documentos da organização. */
  category_id text REFERENCES categories(id),
  retention_months integer NOT NULL CHECK (retention_months BETWEEN 1 AND 600),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS retention_policies_scope_uidx
  ON retention_policies (tenant_id, COALESCE(category_id, '*'));
CREATE INDEX IF NOT EXISTS retention_policies_tenant_idx ON retention_policies (tenant_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS legal_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  identifier_id uuid REFERENCES identifiers(id),
  reason text NOT NULL,
  case_reference text,
  placed_by uuid NOT NULL REFERENCES users(id),
  placed_at timestamptz NOT NULL DEFAULT now(),
  released_by uuid REFERENCES users(id),
  released_at timestamptz,
  -- Documento ou identificador. Um bloqueio já levantado pode ficar sem documento (o documento
  -- foi eliminado e a linha fica como histórico).
  CHECK (document_id IS NOT NULL OR identifier_id IS NOT NULL OR released_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS legal_holds_tenant_idx ON legal_holds (tenant_id, placed_at DESC);
CREATE INDEX IF NOT EXISTS legal_holds_document_idx ON legal_holds (document_id) WHERE document_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS legal_holds_identifier_idx ON legal_holds (identifier_id) WHERE identifier_id IS NOT NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS retention_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  -- Fica sem documento depois de eliminado (a revisão é histórico e mantém-se).
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  /** Identificador do documento no momento da revisão ("VL-CTR-2024-0101-001"). */
  document_ref text,
  policy_id uuid NOT NULL REFERENCES retention_policies(id),
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'kept', 'deleted', 'cancelled')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  notes text,
  /** Quando voltar a pedir decisão, depois de "manter". */
  next_review_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS retention_reviews_one_pending_uidx
  ON retention_reviews (tenant_id, document_id) WHERE status = 'pending' AND document_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS retention_reviews_tenant_idx ON retention_reviews (tenant_id, status, due_at);
--> statement-breakpoint

ALTER TABLE retention_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE retention_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_retention_policies ON retention_policies;
CREATE POLICY tenant_isolation_retention_policies ON retention_policies
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE legal_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_holds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_legal_holds ON legal_holds;
CREATE POLICY tenant_isolation_legal_holds ON legal_holds
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE retention_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE retention_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_retention_reviews ON retention_reviews;
CREATE POLICY tenant_isolation_retention_reviews ON retention_reviews
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

-- O job diário precisa de ver, fora de qualquer tenant, que organizações têm políticas activas.
-- O GUC é ligado só pela ligação workerClient (apps/api/src/db/index.ts).
DROP POLICY IF EXISTS retention_worker ON retention_policies;
CREATE POLICY retention_worker ON retention_policies
  FOR SELECT USING (current_setting('app.retention_worker', true) = 'on');
