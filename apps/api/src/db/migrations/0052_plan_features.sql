-- 0052_plan_features.sql
-- Construtor de planos: cada plano escolhe as funcionalidades que inclui (lib/plan-features.ts)
-- e pode limitar os identificadores por utilizador e por mês (NULL = sem limite por utilizador,
-- conta só o limite da organização). Para não tirar nada a ninguém, os planos que já existem
-- ficam com todas as funcionalidades; a provedora ajusta-os no painel.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS features text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE plans ADD COLUMN IF NOT EXISTS monthly_identifiers_per_user integer;
--> statement-breakpoint
UPDATE plans SET features = ARRAY['assistant','integrations','whatsapp','audit']
WHERE features = '{}';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS identifiers_creator_month_idx ON identifiers (tenant_id, created_by, created_at);
