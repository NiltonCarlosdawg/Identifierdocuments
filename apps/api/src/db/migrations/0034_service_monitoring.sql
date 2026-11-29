-- 0034_service_monitoring.sql
-- Monitorização própria (BACKLOG, Fase 15). O watchdog (run.sh + scripts/monitor.sh) mede o
-- /health a cada minuto e regista as passagens em baixo/em cima; a API importa esses registos
-- e guarda as suas métricas por minuto. Retenção: 30 dias (apagado pela própria API).
-- Sem tenant: só a plataforma lê e escreve (GUC app.platform_admin, como em 0027).

CREATE TABLE IF NOT EXISTS "service_probes" (
  "ts" timestamptz PRIMARY KEY,
  "ok" boolean NOT NULL,
  "ms" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "service_events" (
  "id" bigserial PRIMARY KEY,
  "ts" timestamptz NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('down', 'up', 'restart', 'start', 'alert')),
  "reason" text,
  "duration_s" integer,
  "maintenance" boolean NOT NULL DEFAULT false,
  UNIQUE ("ts", "kind")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_events_ts_idx" ON "service_events" ("ts" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "service_metrics" (
  "ts" timestamptz PRIMARY KEY,
  "uptime_s" integer NOT NULL,
  "rss_mb" integer NOT NULL,
  "heap_mb" integer NOT NULL,
  "cpu_pct" real NOT NULL,
  "requests" integer NOT NULL,
  "errors_5xx" integer NOT NULL,
  "log_errors" integer NOT NULL,
  "queue_waiting" integer,
  "error_routes" jsonb NOT NULL DEFAULT '{}'::jsonb
);
--> statement-breakpoint
ALTER TABLE "service_probes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "service_probes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "service_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "service_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "service_metrics" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "service_metrics" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "platform_only" ON "service_probes";
--> statement-breakpoint
CREATE POLICY "platform_only" ON "service_probes"
  USING (current_setting('app.platform_admin', true) = 'on')
  WITH CHECK (current_setting('app.platform_admin', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS "platform_only" ON "service_events";
--> statement-breakpoint
CREATE POLICY "platform_only" ON "service_events"
  USING (current_setting('app.platform_admin', true) = 'on')
  WITH CHECK (current_setting('app.platform_admin', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS "platform_only" ON "service_metrics";
--> statement-breakpoint
CREATE POLICY "platform_only" ON "service_metrics"
  USING (current_setting('app.platform_admin', true) = 'on')
  WITH CHECK (current_setting('app.platform_admin', true) = 'on');
