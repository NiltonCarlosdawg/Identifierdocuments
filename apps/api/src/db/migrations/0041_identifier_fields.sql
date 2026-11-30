-- Campos do documento (Fase 1 do plano 2027): a outra parte (cliente, fornecedor, colaborador),
-- o NIF, o valor e a validade, para pesquisar e avisar antes de um documento expirar.
--   expiry_stage: último aviso de validade enviado (0 nenhum, 1 a 30 dias, 2 a 7 dias,
--   3 expirado). Volta a 0 quando a validade muda (identifier-fields.service.ts).
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS counterparty text;
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS counterparty_nif text;
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS amount numeric(18, 2);
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS currency text;
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS valid_until date;
ALTER TABLE identifiers ADD COLUMN IF NOT EXISTS expiry_stage smallint NOT NULL DEFAULT 0;
ALTER TABLE identifiers DROP CONSTRAINT IF EXISTS identifiers_currency_chk;
ALTER TABLE identifiers ADD CONSTRAINT identifiers_currency_chk CHECK (currency IS NULL OR currency IN ('AOA', 'USD', 'EUR'));
ALTER TABLE identifiers DROP CONSTRAINT IF EXISTS identifiers_amount_chk;
ALTER TABLE identifiers ADD CONSTRAINT identifiers_amount_chk CHECK (amount IS NULL OR amount >= 0);
CREATE INDEX IF NOT EXISTS identifiers_valid_until_idx ON identifiers (tenant_id, valid_until) WHERE valid_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS identifiers_nif_idx ON identifiers (tenant_id, counterparty_nif) WHERE counterparty_nif IS NOT NULL;

-- Aviso por e-mail "documento a expirar" (jobs/document-expiry.ts).
ALTER TABLE email_logs DROP CONSTRAINT IF EXISTS email_logs_event_type_check;
ALTER TABLE email_logs ADD CONSTRAINT email_logs_event_type_check CHECK ("event_type" IN (
  'document_approved', 'document_shared', 'test',
  'approval_requested', 'access_requested', 'document_rejected',
  'password_changed', 'role_granted', 'device_registered', 'identifier_cancelled',
  'license_alert', 'document_expiring'
));
