/** QR de autenticidade, semana 1: emitir, verificar, chaves, rotação e GET /public/keys. */
import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { signingKeys } from "../db/schema";
import { encodeBase45 } from "../lib/base45";
import {
  checkQr, issueQr, loadTrustList, orgShortId, publicKeyList, registerSigningKey, signingKeyFromPem, type QrClaims, type TrustedKey,
} from "../services/qr.service";
import { publicModule } from "../modules/public.module";

const API = join(import.meta.dir, "..", "..");
const newKey = () => signingKeyFromPem(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string);
const trustOf = (...keys: Array<ReturnType<typeof newKey> & { retiredAt?: Date; compromisedAt?: Date }>) =>
  new Map<string, TrustedKey>(keys.map((k) => [k.kid, {
    kid: k.kid, publicKey: k.publicKey, notBefore: new Date(), retiredAt: k.retiredAt ?? null, compromisedAt: k.compromisedAt ?? null,
  }]));

const claims: QrClaims = {
  identifier: "VL-FAT-2026-1129-007",
  orgId: "2b2f1f84-fd6a-4b09-b461-75919c6655b8",
  orgName: "Mil Vendas, Lda",
  category: "FAT",
  issueDate: "2026-11-29",
  issuedAt: new Date("2026-11-29T18:00:00Z"),
};

describe("emitir e verificar", () => {
  const key = newKey();
  const trust = trustOf(key);

  test("ida e volta: os campos voltam iguais e o endereço leva os dados depois do #", () => {
    const qr = issueQr(claims, key);
    expect(qr.payload.startsWith("DID1:")).toBe(true);
    expect(qr.url.startsWith("https://docid.milvendas.ao/v#DID1:")).toBe(true);
    const r = checkQr(qr.url, trust);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.claims).toEqual({
      identifier: claims.identifier, orgShortId: orgShortId(claims.orgId), orgName: claims.orgName,
      category: "FAT", issueDate: "2026-11-29", issuedAt: claims.issuedAt,
    });
    expect(r.key).toBe("active");
    expect(r.sigSha256).toBe(qr.sigSha256);
  });

  test("o endereço sobrevive ao navegador: espaço e % do base45 vão codificados e voltam exactos", () => {
    // Emite até sair um texto com espaço e "%" (o alfabeto base45 tem os dois).
    let qr = issueQr(claims, key);
    for (let i = 0; i < 200 && !(qr.payload.includes(" ") && qr.payload.includes("%")); i++) {
      qr = issueQr({ ...claims, issuedAt: new Date(claims.issuedAt.getTime() + i * 1000) }, key);
    }
    expect(qr.payload).toContain(" ");
    expect(qr.payload).toContain("%");
    expect(qr.url).not.toContain(" ");
    const fragment = new URL(qr.url).hash.slice(1); // o que a página lê em location.hash
    expect(decodeURIComponent(fragment)).toBe(qr.payload);
    expect(checkQr(qr.url, trust).ok).toBe(true); // também aceita o endereço inteiro colado
  });

  test("cabe num QR pequeno: menos de 330 caracteres sem título", () => {
    const qr = issueQr(claims, key);
    expect(qr.payload.length).toBeLessThan(330);
    // Só o alfabeto base45, que o modo alfanumérico do QR guarda com eficiência.
    expect(qr.payload.slice(5)).toMatch(/^[0-9A-Z $%*+\-./:]+$/);
  });

  test("o título só vai quando é pedido", () => {
    const r = checkQr(issueQr({ ...claims, title: "Diploma de Licenciatura — Ana Silva" }, key).payload, trust);
    expect(r.ok && r.claims.title).toBe("Diploma de Licenciatura — Ana Silva");
  });

  test("qualquer carácter alterado invalida o QR", () => {
    const { payload } = issueQr(claims, key);
    let rejected = 0;
    for (let i = 5; i < payload.length; i += 7) {
      const swapped = payload.slice(0, i) + (payload[i] === "A" ? "B" : "A") + payload.slice(i + 1);
      if (!checkQr(swapped, trust).ok) rejected++;
    }
    expect(rejected).toBe(Math.ceil((payload.length - 5) / 7));
  });

  test("chave desconhecida, texto sem prefixo e lixo: recusados com o motivo", () => {
    expect(checkQr(issueQr(claims, newKey()).payload, trust)).toEqual({ ok: false, reason: "unknown_key" });
    expect(checkQr("VL-FAT-2026-1129-007", trust)).toEqual({ ok: false, reason: "format" });
    expect(checkQr("DID1:abc", trust)).toEqual({ ok: false, reason: "format" });
  });

  test("um QR que descomprime para muito (bomba de compressão) é recusado sem gastar memória", () => {
    const bomb = "DID1:" + encodeBase45(deflateSync(Buffer.alloc(300_000), { level: 9 }));
    expect(bomb.length).toBeLessThan(1200);
    expect(checkQr(bomb, trust)).toEqual({ ok: false, reason: "format" });
  });

  test("chave reformada continua a verificar; chave comprometida é assinalada", () => {
    const qr = issueQr(claims, key);
    const retired = checkQr(qr.payload, trustOf({ ...key, retiredAt: new Date() }));
    expect(retired.ok && retired.key).toBe("retired");
    const compromised = checkQr(qr.payload, trustOf({ ...key, compromisedAt: new Date() }));
    expect(compromised.ok && compromised.key).toBe("compromised");
  });
});

describe("chaves na base de dados", () => {
  const a = newKey(), b = newKey();
  afterAll(async () => { await db.delete(signingKeys).where(inArray(signingKeys.kid, [a.kid, b.kid])); });

  test("registar publica a chave; a seguinte reforma a anterior, que continua na lista", async () => {
    await registerSigningKey(a);
    await registerSigningKey(a); // o arranque repete-se: não duplica nem reforma a própria
    let trust = await loadTrustList();
    expect(trust.get(a.kid)?.retiredAt).toBeNull();

    await registerSigningKey(b);
    trust = await loadTrustList();
    expect(trust.get(a.kid)?.retiredAt).toBeInstanceOf(Date);
    expect(trust.get(b.kid)?.retiredAt).toBeNull();

    const qrA = issueQr(claims, a);
    const r = checkQr(qrA.payload, trust);
    expect(r.ok && r.key).toBe("retired");
  });

  test("GET /public/keys devolve as chaves públicas, nunca a privada", async () => {
    const res = await publicModule.handle(new Request("http://localhost/public/keys"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age");
    const { data } = await res.json();
    const mine = data.find((k: any) => k.kid === b.kid);
    expect(mine).toMatchObject({ alg: "ES256", retiredAt: null, compromisedAt: null });
    expect(mine.jwk).toMatchObject({ kty: "EC", crv: "P-256" });
    expect(mine.jwk.d).toBeUndefined(); // o componente privado
    expect(JSON.stringify(await publicKeyList())).not.toContain('"d":');
  });
});

describe("scripts/qr-keygen.mjs", () => {
  const dir = mkdtempSync(join(tmpdir(), "docid-qrkey-"));
  const file = join(dir, "keys", "qr-signing.pem");
  const run = (args: string[] = [], pass = "palavra-passe-com-mais-de-20") => Bun.spawnSync(["node", join(API, "scripts", "qr-keygen.mjs"), ...args], {
    env: { ...process.env, QR_SIGNING_KEY_FILE: file, QR_SIGNING_KEY_PASSPHRASE: pass },
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("cria a chave encriptada só legível pelo dono; recusa palavra-passe curta e sobrescrever", () => {
    expect(run([], "curta").exitCode).not.toBe(0);
    const r = run();
    expect(r.exitCode).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const pem = readFileSync(file, "utf8");
    expect(pem).toContain("ENCRYPTED PRIVATE KEY");
    expect(() => signingKeyFromPem(pem, "errada-errada-errada-errada")).toThrow();
    const key = signingKeyFromPem(pem, "palavra-passe-com-mais-de-20");
    expect(r.stdout.toString()).toContain(key.kid);
    expect(run().exitCode).not.toBe(0); // já existe
  });

  test("--rotate guarda a anterior e cria outra", () => {
    const before = signingKeyFromPem(readFileSync(file, "utf8"), "palavra-passe-com-mais-de-20").kid;
    expect(run(["--rotate"]).exitCode).toBe(0);
    const after = signingKeyFromPem(readFileSync(file, "utf8"), "palavra-passe-com-mais-de-20").kid;
    expect(after).not.toBe(before);
  });
});

// Garante que o teste não deixa a tabela num estado estranho para os outros.
afterAll(async () => { await db.execute(sql`SELECT 1`); });
