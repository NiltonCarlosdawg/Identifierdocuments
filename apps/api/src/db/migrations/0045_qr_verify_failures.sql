-- 0045_qr_verify_failures.sql
-- QR, semana 5 (reforço): verificações públicas falhadas, por dia e motivo, para detectar
-- falsificações. "not_registered" (assinatura válida de uma chave nossa que não está no registo)
-- quer dizer que a chave de assinatura pode ter sido roubada: alerta imediato.
CREATE TABLE IF NOT EXISTS qr_verify_failures (
  day date NOT NULL,
  reason text NOT NULL CHECK (reason IN ('malformed', 'bad_signature', 'unknown_key', 'not_registered', 'identifier_mismatch')),
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, reason)
);
--> statement-breakpoint
ALTER TABLE qr_verify_failures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE qr_verify_failures FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS platform_only ON qr_verify_failures;
--> statement-breakpoint
CREATE POLICY platform_only ON qr_verify_failures FOR ALL USING (current_setting('app.platform_admin', true) = 'on');
--> statement-breakpoint
-- A verificação pública (GUC app.qr_verify, sem organização) conta as falhas.
DROP POLICY IF EXISTS qr_verify_count ON qr_verify_failures;
--> statement-breakpoint
CREATE POLICY qr_verify_count ON qr_verify_failures
  USING (current_setting('app.qr_verify', true) = 'on')
  WITH CHECK (current_setting('app.qr_verify', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS backup_read ON qr_verify_failures;
--> statement-breakpoint
CREATE POLICY backup_read ON qr_verify_failures FOR SELECT USING (current_setting('app.backup', true) = 'on');
