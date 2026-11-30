/**
 * O verificador sem rede (packages/qr-verify, WebCrypto) aceita os QR que a API emite
 * (node:crypto) e recusa os mesmos casos: os dois lados têm de concordar byte a byte.
 */
import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import { encodeBase45 } from "../lib/base45";
import { issueQr, signingKeyFromPem, type QrClaims } from "../services/qr.service";
import { extractQrText, MAX_INFLATED, verifyOffline as verifyIn, type PublicKeyEntry } from "../../../../packages/qr-verify/src";

// O bun não tem DecompressionStream (os navegadores têm): a mesma descompressão, pelo zlib.
const inflate = async (d: Uint8Array) => new Uint8Array(inflateSync(d, { maxOutputLength: MAX_INFLATED }));
const verifyOffline = (input: string, store: Parameters<typeof verifyIn>[1]) => verifyIn(input, store, { inflate });

const key = signingKeyFromPem(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string);
const entry: PublicKeyEntry = { kid: key.kid, jwk: key.publicKey.export({ format: "jwk" }) as JsonWebKey };
const claims: QrClaims = {
  identifier: "VL-FAT-2026-1129-007", orgId: "2b2f1f84-fd6a-4b09-b461-75919c6655b8", orgName: "Mil Vendas, Lda",
  category: "FAT", issueDate: "2026-11-29", issuedAt: new Date("2026-11-29T18:00:00Z"),
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("verificação sem rede (packages/qr-verify)", () => {
  test("aceita o QR da API, pelo endereço inteiro e pelo texto, com os mesmos campos", async () => {
    const qr = issueQr({ ...claims, title: "Diploma — Ana Silva" }, key);
    for (const input of [qr.url, qr.payload]) {
      const r = await verifyOffline(input, { keys: [entry], revoked: [], revocationsAsOf: "2026-11-29T20:00:00Z" });
      expect(r).toMatchObject({
        status: "valid", kid: key.kid, revocationsAsOf: "2026-11-29T20:00:00Z",
        claims: { identifier: claims.identifier, orgShortId: "2b2f1f84fd6a4b09", orgName: claims.orgName, category: "FAT", issueDate: "2026-11-29", title: "Diploma — Ana Silva" },
      });
    }
  });

  test("revogado pela lista guardada (SHA-256 do identificador)", async () => {
    const qr = issueQr(claims, key);
    expect((await verifyOffline(qr.url, { keys: [entry], revoked: [sha(claims.identifier)] })).status).toBe("revoked");
  });

  test("chave desconhecida, chave comprometida, carácter alterado e bomba de compressão", async () => {
    const qr = issueQr(claims, key);
    expect((await verifyOffline(qr.url, { keys: [] })).status).toBe("unknown_key");
    expect((await verifyOffline(qr.url, { keys: [{ ...entry, compromisedAt: "2026-11-30T00:00:00Z" }] })).status).toBe("compromised_key");
    const p = qr.payload, i = 70;
    expect((await verifyOffline(p.slice(0, i) + (p[i] === "A" ? "B" : "A") + p.slice(i + 1), { keys: [entry] })).status).toBe("invalid");
    const bomb = "DID1:" + encodeBase45(deflateSync(Buffer.alloc(300_000), { level: 9 }));
    expect((await verifyOffline(bomb, { keys: [entry] })).status).toBe("invalid");
    expect(extractQrText("https://docid.milvendas.ao/v#%E0%A4%A")).toBeNull(); // fragmento estragado
  });
});

describe("lista de revogados desactualizada (semana 5)", () => {
  test("mais de 7 dias, sem data ou data estragada", async () => {
    const { revocationsStale } = await import("../../../../packages/qr-verify/src");
    const now = new Date("2026-12-10T12:00:00Z");
    expect(revocationsStale("2026-12-05T12:00:00Z", now)).toBe(false);
    expect(revocationsStale("2026-12-02T12:00:00Z", now)).toBe(true);
    expect(revocationsStale(null, now)).toBe(true);
    expect(revocationsStale("ontem", now)).toBe(true);
  });
});
