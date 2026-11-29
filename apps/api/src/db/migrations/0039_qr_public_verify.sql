-- 0039_qr_public_verify.sql
-- QR de autenticidade, semana 3: verificação pública (POST /public/verify).
--  * document_versions.sha256: para comparar um ficheiro recebido com o que foi registado
--    (o navegador calcula o SHA-256 localmente; o ficheiro nunca é enviado).
--  * Políticas só de leitura com o GUC app.qr_verify, ligado apenas pelo serviço de verificação
--    pública (services/qr-verify.service.ts) e só para as consultas dele.
--  * qr_verification_counts: quantas vezes cada documento foi verificado por dia, sem IP.

ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "sha256" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_versions_sha256_idx" ON "document_versions" ("sha256");
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['identifiers', 'documents', 'document_versions', 'organizations'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS qr_verify_read ON %I', t);
    EXECUTE format('CREATE POLICY qr_verify_read ON %I FOR SELECT USING (current_setting(''app.qr_verify'', true) = ''on'')', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qr_verification_counts" (
  "tenant_id" uuid NOT NULL REFERENCES "organizations"("id"),
  "identifier_id" uuid NOT NULL REFERENCES "identifiers"("id"),
  "day" date NOT NULL,
  "count" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("identifier_id", "day")
);
--> statement-breakpoint
ALTER TABLE "qr_verification_counts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "qr_verification_counts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "qr_verification_counts";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "qr_verification_counts"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "qr_verify_count" ON "qr_verification_counts";
--> statement-breakpoint
CREATE POLICY "qr_verify_count" ON "qr_verification_counts"
  USING (current_setting('app.qr_verify', true) = 'on')
  WITH CHECK (current_setting('app.qr_verify', true) = 'on');
--> statement-breakpoint
DROP POLICY IF EXISTS "backup_read" ON "qr_verification_counts";
--> statement-breakpoint
CREATE POLICY "backup_read" ON "qr_verification_counts" FOR SELECT
  USING (current_setting('app.backup', true) = 'on');
