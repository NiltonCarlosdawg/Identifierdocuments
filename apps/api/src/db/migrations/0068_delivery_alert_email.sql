-- 0068_delivery_alert_email.sql
-- Alerta aos administradores quando a taxa de falhas de entrega sobe
-- (verificação diária, jobs/delivery-alerts.ts).

ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_event_type_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_event_type_check CHECK ("event_type" IN (
  'document_approved', 'document_shared', 'test',
  'approval_requested', 'access_requested', 'document_rejected',
  'password_changed', 'role_granted', 'device_registered', 'identifier_cancelled',
  'license_alert', 'document_expiring',
  'signature_requested', 'signature_completed', 'signature_declined',
  'daily_digest', 'delivery_alert'
));
--> statement-breakpoint

-- Contagem da janela do alerta (últimas 24 h por tenant).
CREATE INDEX IF NOT EXISTS "email_logs_tenant_created_idx" ON "email_logs" ("tenant_id", "created_at" DESC);
