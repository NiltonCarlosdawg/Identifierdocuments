-- 0044_service_daily.sql
-- Página pública do estado do serviço (docid.milvendas.ao/estado): 90 dias de disponibilidade.
-- As sondagens de minuto a minuto (service_probes) só ficam 30 dias; este resumo por dia (dia
-- de Luanda) fica 400 dias. Preenchido por monitoring.service.ts → rollupDays.
CREATE TABLE IF NOT EXISTS service_daily (
  day date PRIMARY KEY,
  probes integer NOT NULL,
  ok integer NOT NULL,
  -- Minutos em baixo fora de manutenção, e quantas quebras começaram nesse dia.
  down_minutes integer NOT NULL DEFAULT 0,
  incidents integer NOT NULL DEFAULT 0,
  maintenance_minutes integer NOT NULL DEFAULT 0,
  p50_ms integer,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE service_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE service_daily FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS platform_only ON service_daily;
--> statement-breakpoint
CREATE POLICY platform_only ON service_daily FOR ALL USING (current_setting('app.platform_admin', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON service_daily;
--> statement-breakpoint
CREATE POLICY backup_read ON service_daily FOR SELECT USING (current_setting('app.backup', true) = 'on');
