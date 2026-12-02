-- 0048_expiry_settings.sql
-- Avisos de validade configuráveis: o primeiro aviso deixa de ser sempre a 30 dias. Cada
-- organização escolhe o seu (organizations.expiry_first_notice_days) e pode pôr outro por
-- categoria (expiry_rules: ex. 90 dias para contratos e licenças). Os avisos a 7 dias e no dia
-- em que expira mantêm-se. Compatível com o código anterior (30 por omissão, tabela nova).
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS expiry_first_notice_days smallint NOT NULL DEFAULT 30;
--> statement-breakpoint
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_expiry_first_notice_check;
--> statement-breakpoint
ALTER TABLE organizations ADD CONSTRAINT organizations_expiry_first_notice_check CHECK (expiry_first_notice_days BETWEEN 8 AND 365);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS expiry_rules (
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  category_id text NOT NULL REFERENCES categories(id),
  first_notice_days smallint NOT NULL CHECK (first_notice_days BETWEEN 8 AND 365),
  updated_at timestamp NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, category_id)
);
--> statement-breakpoint
ALTER TABLE expiry_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE expiry_rules FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation_expiry_rules ON expiry_rules;
--> statement-breakpoint
CREATE POLICY tenant_isolation_expiry_rules ON expiry_rules
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON expiry_rules;
--> statement-breakpoint
CREATE POLICY backup_read ON expiry_rules FOR SELECT USING (current_setting('app.backup', true) = 'on');
