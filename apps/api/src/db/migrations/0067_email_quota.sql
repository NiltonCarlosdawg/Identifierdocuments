-- 0067_email_quota.sql
-- Quotas de e-mail por plano: e-mails por mês de cada organização (NULL = sem limite).
-- O plano gratuito fica com 30 e-mails por mês. Os outros planos são definidos no painel.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS monthly_emails integer;

ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_monthly_emails_chk;
ALTER TABLE plans ADD CONSTRAINT plans_monthly_emails_chk CHECK (monthly_emails IS NULL OR monthly_emails > 0);

UPDATE plans SET monthly_emails = 30 WHERE is_free = true AND monthly_emails IS NULL;
