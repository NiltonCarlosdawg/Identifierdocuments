/** Base45, CBOR e COSE_Sign1: vectores do RFC 9285 e um QR real do certificado digital da UE. */
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { inflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeBase45, encodeBase45 } from "../lib/base45";
import { decodeCbor, encodeCbor, Tagged } from "../lib/cbor";
import { parseSign1, signSign1, verifySign1 } from "../lib/cose";

const AT = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "dgc", "AT-1.json"), "utf8"));
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe("base45 (RFC 9285)", () => {
  test("vectores do RFC", () => {
    expect(encodeBase45(enc("AB"))).toBe("BB8");
    expect(encodeBase45(enc("Hello!!"))).toBe("%69 VD92EX0");
    expect(encodeBase45(enc("base-45"))).toBe("UJCLQE7W581");
    expect(dec(decodeBase45("QED8WEX0"))).toBe("ietf!");
  });
  test("ida e volta com todos os valores de byte", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(decodeBase45(encodeBase45(all))).toEqual(all);
    expect(decodeBase45(encodeBase45(all.slice(1)))).toEqual(all.slice(1)); // comprimento ímpar
  });
  test("recusa texto inválido", () => {
    expect(() => decodeBase45("abc")).toThrow(); // minúsculas não fazem parte do alfabeto
    expect(() => decodeBase45("GGW")).toThrow(); // 65536+ não cabe em dois bytes
    expect(() => decodeBase45("A")).toThrow();   // comprimento impossível
  });
});

describe("CBOR", () => {
  test("ida e volta: inteiros, negativos, texto, bytes, listas, mapas e tags", () => {
    const v = new Map<any, any>([[1, "VL-FAT-2026-1129-007"], [-7, 23], [2, Uint8Array.of(1, 2, 3)], [5, 20786],
      [6, 1795977600], [7, [true, false, null]], ["k", new Tagged(18, 4294967296)]]);
    expect(decodeCbor(encodeCbor(v))).toEqual(v);
  });
  test("codificação canónica dos inteiros (o tamanho mínimo)", () => {
    expect([...encodeCbor(23)]).toEqual([0x17]);
    expect([...encodeCbor(24)]).toEqual([0x18, 24]);
    expect([...encodeCbor(-1)]).toEqual([0x20]);
    expect([...encodeCbor(65536)]).toEqual([0x1a, 0, 1, 0, 0]);
  });
  test("recusa dados truncados e bytes a mais", () => {
    expect(() => decodeCbor(Uint8Array.of(0x62, 0x61))).toThrow();
    expect(() => decodeCbor(Uint8Array.of(0x01, 0x02))).toThrow();
  });
  test("lê o conteúdo do QR real da UE (Áustria) e devolve o mesmo que o vector", () => {
    const cose = decodeCbor(Uint8Array.from(Buffer.from(AT.COSE, "hex")));
    expect(cose).toBeInstanceOf(Tagged);
    const payload = parseSign1(Uint8Array.from(Buffer.from(AT.COSE, "hex"))).payload;
    const claims = decodeCbor(payload) as Map<any, any>;
    const hcert = (claims.get(-260) as Map<any, any>).get(1) as Map<any, any>;
    // O campo CBOR do vector é o certificado que vai dentro da mensagem (claim -260/1), com
    // comprimentos indefinidos: as duas leituras têm de dar o mesmo valor.
    expect(hcert).toEqual(decodeCbor(Uint8Array.from(Buffer.from(AT.CBOR, "hex"))) as Map<any, any>);
    expect(hcert.get("nam").get("fn")).toBe(AT.JSON.nam.fn); // apelido do titular de teste
    expect(hcert.get("dob")).toBe(AT.JSON.dob);
  });
});

describe("COSE_Sign1 ES256", () => {
  test("verifica a assinatura do QR real da UE com o certificado oficial de teste", () => {
    expect(AT.PREFIX.startsWith("HC1:")).toBe(true);
    const cose = inflateSync(decodeBase45(AT.PREFIX.slice(4)));
    expect(Buffer.from(cose).toString("hex").toUpperCase()).toBe(AT.COSE.toUpperCase());
    const parts = parseSign1(cose);
    const cert = new X509Certificate(Buffer.from(AT.TESTCTX.CERTIFICATE, "base64"));
    expect(AT.EXPECTEDRESULTS.EXPECTEDVERIFY).toBe(true);
    expect(verifySign1(parts, cert.publicKey)).toBe(true);
  });

  test("assina e verifica; qualquer byte alterado, ou outra chave, falha", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey;
    const kid = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);
    const signed = signSign1(enc("conteúdo"), kid, privateKey);
    const parts = parseSign1(signed);
    expect(parts.kid).toEqual(kid);
    expect(dec(parts.payload)).toBe("conteúdo");
    expect(verifySign1(parts, publicKey)).toBe(true);
    expect(verifySign1(parts, other)).toBe(false);

    const tampered = parseSign1(signed);
    tampered.payload = enc("contefdo");
    expect(verifySign1(tampered, publicKey)).toBe(false);
    const badSig = parseSign1(signed);
    badSig.signature = Uint8Array.from(badSig.signature, (b, i) => (i === 10 ? b ^ 1 : b));
    expect(verifySign1(badSig, publicKey)).toBe(false);
  });
});
