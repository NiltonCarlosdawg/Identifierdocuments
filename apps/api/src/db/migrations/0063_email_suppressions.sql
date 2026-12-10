-- 0063_email_suppressions.sql
-- Lista de bloqueio de e-mails por organização: endereços que devolveram (bounced) ou que
-- marcaram a mensagem como spam (complained) deixam de receber novos e-mails. O admin também
-- pode bloquear um endereço à mão.
-- Tabela nova com RLS: precisa da política backup_read (regra da 0060, testada pelo backup.test.ts).

CREATE TABLE IF NOT EXISTS email_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('bounced', 'complained', 'manual')),
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_suppressions_email_uidx ON email_suppressions (tenant_id, lower(email));
CREATE INDEX IF NOT EXISTS email_suppressions_tenant_idx ON email_suppressions (tenant_id, created_at DESC);

ALTER TABLE email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_suppressions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_email_suppressions ON email_suppressions;
CREATE POLICY tenant_isolation_email_suppressions ON email_suppressions
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DROP POLICY IF EXISTS backup_read ON email_suppressions;
CREATE POLICY backup_read ON email_suppressions
  FOR SELECT USING (current_setting('app.backup', true) = 'on');
