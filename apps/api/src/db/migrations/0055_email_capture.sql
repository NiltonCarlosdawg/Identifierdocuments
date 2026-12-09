-- 0055_email_capture.sql
-- Captura de documentos por e-mail (P1 nº 8 de docs/ANALISE_COMPETITIVA.md).
--
-- Cada organização cria uma "caixa" com um endereço (faturas@empresa.ao) e um segredo. O
-- fornecedor de e-mail (regra de encaminhamento, Mailgun, SendGrid, cPanel pipe) envia o e-mail
-- já separado em JSON para /webhooks/email/:accountId. O DocID aplica as regras, arquiva cada
-- anexo como documento (com identificador novo) e não arquiva o mesmo e-mail duas vezes.
CREATE TABLE IF NOT EXISTS email_capture_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  address text NOT NULL,
  /** Só o hash do segredo; o valor mostra-se uma vez, ao criar. */
  secret_hash text NOT NULL,
  secret_prefix text NOT NULL,
  default_category_id text REFERENCES categories(id),
  default_sector_id uuid REFERENCES sectors(id),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_received_at timestamptz
);
CREATE INDEX IF NOT EXISTS email_capture_accounts_tenant_idx ON email_capture_accounts (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS email_capture_accounts_address_uidx ON email_capture_accounts (lower(address));
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS email_capture_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL REFERENCES email_capture_accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  /** Menor primeiro. */
  priority smallint NOT NULL DEFAULT 100,
  sender_contains text,
  subject_contains text,
  category_id text NOT NULL REFERENCES categories(id),
  sector_id uuid REFERENCES sectors(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_capture_rules_account_idx ON email_capture_rules (account_id, priority);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS email_capture_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  account_id uuid NOT NULL REFERENCES email_capture_accounts(id) ON DELETE CASCADE,
  message_id text NOT NULL,
  from_address text NOT NULL,
  subject text,
  received_at timestamptz,
  attachments integer NOT NULL DEFAULT 0,
  archived integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'archived' CHECK (status IN ('archived', 'ignored', 'error')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_capture_messages_uidx ON email_capture_messages (tenant_id, message_id);
CREATE INDEX IF NOT EXISTS email_capture_messages_tenant_idx ON email_capture_messages (tenant_id, created_at DESC);
--> statement-breakpoint

ALTER TABLE email_capture_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_capture_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_email_capture_accounts ON email_capture_accounts;
CREATE POLICY tenant_isolation_email_capture_accounts ON email_capture_accounts
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
-- O webhook público resolve a caixa (sem sessão) antes de entrar no tenant. Só leitura, pela
-- ligação lookupClient (apps/api/src/db/index.ts, GUC app.auth_lookup).
DROP POLICY IF EXISTS email_capture_lookup ON email_capture_accounts;
CREATE POLICY email_capture_lookup ON email_capture_accounts
  FOR SELECT USING (current_setting('app.auth_lookup', true) = 'on');
--> statement-breakpoint

ALTER TABLE email_capture_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_capture_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_email_capture_rules ON email_capture_rules;
CREATE POLICY tenant_isolation_email_capture_rules ON email_capture_rules
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE email_capture_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_capture_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_email_capture_messages ON email_capture_messages;
CREATE POLICY tenant_isolation_email_capture_messages ON email_capture_messages
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
