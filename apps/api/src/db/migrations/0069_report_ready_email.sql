-- 0069_report_ready_email.sql
-- Envio por e-mail do relatório mensal/semanal em PDF aos administradores.
ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_event_type_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_event_type_check CHECK ("event_type" IN (
  'document_approved', 'document_shared', 'test',
  'approval_requested', 'access_requested', 'document_rejected',
  'password_changed', 'role_granted', 'device_registered', 'identifier_cancelled',
  'license_alert', 'document_expiring',
  'signature_requested', 'signature_completed', 'signature_declined',
  'daily_digest', 'delivery_alert', 'report_ready'
));
--> statement-breakpoint
