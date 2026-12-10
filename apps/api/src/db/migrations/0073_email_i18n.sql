-- 0073_email_i18n.sql
-- Suporte a duas línguas nos templates de e-mail (task 17).
ALTER TABLE users ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'pt' CHECK (language IN ('pt','en'));
--> statement-breakpoint
ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'pt' CHECK (language IN ('pt','en'));