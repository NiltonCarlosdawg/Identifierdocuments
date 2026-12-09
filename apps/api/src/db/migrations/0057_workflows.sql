-- 0057_workflows.sql
-- Fluxos de aprovação configuráveis (P1 nº 11 de docs/ANALISE_COMPETITIVA.md).
--
-- Um modelo tem etapas por ordem. Cada etapa é decidida por um papel (ORG_ADMIN,
-- SECTOR_SUPERVISOR) ou por uma pessoa. Iniciar um fluxo num documento cria uma instância na
-- etapa 1; cada decisão avança (aprovado) ou fecha o fluxo (recusado, com motivo).
CREATE TABLE IF NOT EXISTS workflow_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  category_id text REFERENCES categories(id),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_templates_tenant_idx ON workflow_templates (tenant_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS workflow_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  template_id uuid NOT NULL REFERENCES workflow_templates(id) ON DELETE CASCADE,
  position smallint NOT NULL,
  name text NOT NULL,
  approver_role text CHECK (approver_role IN ('ORG_ADMIN', 'SECTOR_SUPERVISOR')),
  approver_user_id uuid REFERENCES users(id),
  due_days smallint,
  CHECK (approver_role IS NOT NULL OR approver_user_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_steps_position_uidx ON workflow_steps (template_id, position);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS workflow_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES workflow_templates(id),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'approved', 'rejected', 'cancelled')),
  current_position smallint NOT NULL DEFAULT 1,
  started_by uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  title text
);
CREATE INDEX IF NOT EXISTS workflow_instances_tenant_idx ON workflow_instances (tenant_id, status);
CREATE INDEX IF NOT EXISTS workflow_instances_document_idx ON workflow_instances (document_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS workflow_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  instance_id uuid NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
  step_id uuid NOT NULL REFERENCES workflow_steps(id),
  position smallint NOT NULL,
  decided_by uuid NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  notes text,
  decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_decisions_step_uidx ON workflow_decisions (instance_id, position);
--> statement-breakpoint

ALTER TABLE workflow_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workflow_templates ON workflow_templates;
CREATE POLICY tenant_isolation_workflow_templates ON workflow_templates
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE workflow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_steps FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workflow_steps ON workflow_steps;
CREATE POLICY tenant_isolation_workflow_steps ON workflow_steps
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE workflow_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_instances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workflow_instances ON workflow_instances;
CREATE POLICY tenant_isolation_workflow_instances ON workflow_instances
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE workflow_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_decisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workflow_decisions ON workflow_decisions;
CREATE POLICY tenant_isolation_workflow_decisions ON workflow_decisions
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
