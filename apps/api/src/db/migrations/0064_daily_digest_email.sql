-- 0064_daily_digest_email.sql
-- Resumo diário "o que tenho por fazer" (aprovações à espera e assinaturas prontas).
ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_event_type_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_event_type_check CHECK ("event_type" IN (
  'document_approved', 'document_shared', 'test',
  'approval_requested', 'access_requested', 'document_rejected',
  'password_changed', 'role_granted', 'device_registered', 'identifier_cancelled',
  'license_alert', 'document_expiring',
  'signature_requested', 'signature_completed', 'signature_declined',
  'daily_digest'
));
