#!/usr/bin/env node
// Gera a chave da plataforma que assina os QR de autenticidade (ECDSA P-256), encriptada.
//
//   node scripts/qr-keygen.mjs            cria a chave se ainda não existir
//   node scripts/qr-keygen.mjs --rotate   rotação anual: guarda a actual como .retired-<data> e cria outra
//
// Lê QR_SIGNING_KEY_FILE (./keys/qr-signing.pem) e QR_SIGNING_KEY_PASSPHRASE do ambiente
// (no servidor: set -a; . ./.env; set +a). A API publica a chave pública em signing_keys no
// arranque e reforma as anteriores, que continuam a verificar os QR já impressos.
// Depois de criar ou rodar: reiniciar a API (bash run.sh, ou o botão no painel).
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const file = process.env.QR_SIGNING_KEY_FILE || join(process.cwd(), "keys", "qr-signing.pem");
const passphrase = process.env.QR_SIGNING_KEY_PASSPHRASE || "";
if (passphrase.length < 20) {
  console.error("QR_SIGNING_KEY_PASSPHRASE tem de ter pelo menos 20 caracteres (no .env).");
  process.exit(1);
}
const rotate = process.argv.includes("--rotate");
if (existsSync(file)) {
  if (!rotate) { console.error(`${file} já existe. Para trocar de chave: --rotate`); process.exit(1); }
  const old = `${file}.retired-${new Date().toISOString().slice(0, 10)}`;
  renameSync(file, old);
  console.log(`chave anterior guardada em ${old}`);
}
mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase });
writeFileSync(file, pem, { mode: 0o600 });
const kid = createHash("sha256").update(createPublicKey(privateKey).export({ type: "spki", format: "der" })).digest().subarray(0, 8);
console.log(`chave criada em ${file} (kid ${Buffer.from(kid).toString("base64url")}). Reinicie a API para a publicar.`);
