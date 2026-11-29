-- 0038_identifier_qr.sql
-- QR de autenticidade, semana 2. Registo de cada QR emitido: é o SHA-256 da assinatura que
-- decide, com rede, se um QR é verdadeiro quando uma chave é comprometida
-- (docs/QR_AUTENTICIDADE.md). Os campos de revogação servem a semana 3.

CREATE TABLE IF NOT EXISTS "identifier_qr_issues" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "organizations"("id"),
  "identifier_id" uuid NOT NULL REFERENCES "identifiers"("id"),
  "payload" text NOT NULL,                 -- texto do QR ("DID1:…"): vai impresso, não é segredo
  "sig_sha256" text NOT NULL UNIQUE,
  "kid" text NOT NULL REFERENCES "signing_keys"("kid"),
  "issued_at" timestamptz NOT NULL DEFAULT now(),
  "issued_by" uuid REFERENCES "users"("id"),
  "replaced_at" timestamptz                -- reemitido: o anterior continua válido (já pode estar impresso)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "identifier_qr_issues_identifier_idx" ON "identifier_qr_issues" ("identifier_id", "issued_at" DESC);
--> statement-breakpoint
ALTER TABLE "identifier_qr_issues" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "identifier_qr_issues" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "identifier_qr_issues";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "identifier_qr_issues"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
-- Verificação pública (semana 3): só leitura, só com o GUC próprio, nunca ligado pela API autenticada.
DROP POLICY IF EXISTS "qr_verify_read" ON "identifier_qr_issues";
--> statement-breakpoint
CREATE POLICY "qr_verify_read" ON "identifier_qr_issues" FOR SELECT
  USING (current_setting('app.qr_verify', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS "backup_read" ON "identifier_qr_issues";
--> statement-breakpoint
CREATE POLICY "backup_read" ON "identifier_qr_issues" FOR SELECT
  USING (current_setting('app.backup', true) = 'on');
--> statement-breakpoint
ALTER TABLE "identifiers" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "identifiers" ADD COLUMN IF NOT EXISTS "revoked_reason" text;
--> statement-breakpoint
ALTER TABLE "identifiers" ADD COLUMN IF NOT EXISTS "revoked_reason_public" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "identifiers" ADD COLUMN IF NOT EXISTS "revoked_by" uuid REFERENCES "users"("id");
--> statement-breakpoint
ALTER TABLE "identifiers" ADD COLUMN IF NOT EXISTS "superseded_by" text;
