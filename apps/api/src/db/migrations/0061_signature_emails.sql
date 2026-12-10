-- 0061_signature_emails.sql
-- E-mails da assinatura electrónica: pedido para assinar (com link assinado para assinar ou
-- recusar sem abrir a aplicação), pedido concluído e pedido recusado.
-- Só alarga a lista de tipos aceites em email_logs; não cria tabelas.

ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_event_type_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_event_type_check CHECK ("event_type" IN (
  'document_approved', 'document_shared', 'test',
  'approval_requested', 'access_requested', 'document_rejected',
  'password_changed', 'role_granted', 'device_registered', 'identifier_cancelled',
  'license_alert', 'document_expiring',
  'signature_requested', 'signature_completed', 'signature_declined'
));
