-- 0049_user_totp.sql
-- Verificação em dois passos (TOTP, opcional por pessoa). O segredo fica cifrado
-- (lib/secret-box.ts, AES-256-GCM com o id da pessoa como contexto); os códigos de recuperação
-- só como hash. totp_last_step impede reutilizar o mesmo código. Compatível com o código anterior.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamp;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step bigint;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_recovery_hashes text;
