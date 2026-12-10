-- 0062_email_delivery_events.sql
-- Estado real de entrega, a partir dos avisos do fornecedor (Resend/SendGrid):
-- delivered (entregue), bounced (devolvido) e complained (marcado como spam).
-- Só alarga os valores aceites em email_logs.status.

ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_status_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_status_check CHECK ("status" IN (
  'queued', 'sending', 'sent', 'failed', 'skipped', 'delivered', 'bounced', 'complained'
));
