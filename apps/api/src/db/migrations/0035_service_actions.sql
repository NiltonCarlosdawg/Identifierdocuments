-- 0035_service_actions.sql
-- Acções no painel da plataforma (reiniciar a API, manutenção, ver o log) ficam registadas em
-- service_events com kind = 'action' (BACKLOG, Fase 15.3).
ALTER TABLE "service_events" DROP CONSTRAINT IF EXISTS "service_events_kind_check";
--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_kind_check"
  CHECK ("kind" IN ('down', 'up', 'restart', 'start', 'alert', 'action'));
