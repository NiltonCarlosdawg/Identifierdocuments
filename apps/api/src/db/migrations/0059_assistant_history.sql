-- 0059_assistant_history.sql
-- Histórico do assistente (P1 nº 14): cada pessoa vê as suas últimas perguntas e respostas, em
-- qualquer dispositivo. A pergunta fica guardada (até agora só a auditoria guardava as fontes).
CREATE TABLE IF NOT EXISTS assistant_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question text NOT NULL,
  answer text,
  mode text NOT NULL CHECK (mode IN ('ai', 'search')),
  sources jsonb NOT NULL DEFAULT '[]',
  cited integer[] NOT NULL DEFAULT '{}',
  period jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_history_user_idx ON assistant_history (tenant_id, user_id, created_at DESC);
--> statement-breakpoint

ALTER TABLE assistant_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_assistant_history ON assistant_history;
CREATE POLICY tenant_isolation_assistant_history ON assistant_history
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
