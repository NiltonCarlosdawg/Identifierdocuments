import { describe, expect, test } from "bun:test";
import { base32Decode, base32Encode, generateRecoveryCodes, hotp, otpauthUrl, recoveryHash, verifyTotp } from "../lib/totp";

// Vetores do RFC 6238 (SHA1, segredo "12345678901234567890"), truncados a 6 dígitos.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  test("base32 ida e volta", () => {
    const b = Buffer.from("DocID 2FA!");
    expect(base32Decode(base32Encode(b)).toString()).toBe("DocID 2FA!");
  });
  test("vetores do RFC 6238", () => {
    expect(hotp(RFC_SECRET, Math.floor(59 / 30))).toBe("287082");
    expect(hotp(RFC_SECRET, Math.floor(1111111109 / 30))).toBe("081804");
    expect(hotp(RFC_SECRET, Math.floor(1234567890 / 30))).toBe("005924");
    expect(hotp(RFC_SECRET, Math.floor(2000000000 / 30))).toBe("279037");
  });
  test("aceita o passo anterior e o seguinte; recusa reutilizar e formatos errados", () => {
    const now = 1234567890 * 1000;
    const step = Math.floor(1234567890 / 30);
    expect(verifyTotp(RFC_SECRET, "005924", now)).toBe(step);
    expect(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, step + 2), now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, "005924", now, step)).toBeNull(); // já usado
    expect(verifyTotp(RFC_SECRET, "abc123", now)).toBeNull();
  });
  test("otpauth e códigos de recuperação", () => {
    expect(otpauthUrl("ABC", "ana@empresa.ao")).toBe("otpauth://totp/DocID%3Aana%40empresa.ao?secret=ABC&issuer=DocID&algorithm=SHA1&digits=6&period=30");
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(recoveryHash(" AB12-CD34 ")).toBe(recoveryHash("ab12-cd34"));
  });
});
