-- 0066_email_branding.sql
-- Marca da organização nos e-mails: logótipo, cor principal e nota do rodapé.
-- Só campos novos em tenant_email_settings; os valores são validados na API e aqui.
ALTER TABLE tenant_email_settings ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE tenant_email_settings ADD COLUMN IF NOT EXISTS accent_color text;
ALTER TABLE tenant_email_settings ADD COLUMN IF NOT EXISTS footer_note text;

ALTER TABLE tenant_email_settings DROP CONSTRAINT IF EXISTS tenant_email_settings_branding_chk;
ALTER TABLE tenant_email_settings ADD CONSTRAINT tenant_email_settings_branding_chk CHECK (
  (accent_color IS NULL OR accent_color ~ '^#[0-9A-Fa-f]{6}$')
  AND (logo_url IS NULL OR logo_url ~* '^https?://')
  AND (footer_note IS NULL OR char_length(footer_note) <= 200)
);
