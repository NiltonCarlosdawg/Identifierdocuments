-- 0037_signing_keys.sql
-- QR de autenticidade (Plano 2027, Fase 1): chaves públicas da plataforma que assinam os QR.
-- Dados públicos (GET /public/keys), sem tenant e sem RLS. A chave privada nunca está na base
-- de dados: fica num ficheiro encriptado no servidor (QR_SIGNING_KEY_FILE).
-- As chaves antigas nunca se apagam: os QR já impressos têm de continuar a verificar.
CREATE TABLE IF NOT EXISTS "signing_keys" (
  "kid" text PRIMARY KEY,                       -- base64url dos 8 primeiros bytes do SHA-256 da chave pública (SPKI)
  "alg" text NOT NULL DEFAULT 'ES256' CHECK ("alg" IN ('ES256')),
  "public_jwk" jsonb NOT NULL,
  "not_before" timestamptz NOT NULL DEFAULT now(),
  "retired_at" timestamptz,                     -- deixou de assinar (rotação); continua a verificar
  "compromised_at" timestamptz,                 -- chave comprometida: ver docs/QR_AUTENTICIDADE.md
  "compromised_note" text
);
