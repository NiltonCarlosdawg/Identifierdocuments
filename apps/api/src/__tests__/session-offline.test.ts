/** Sessão offline de 48 horas: o token só se renova até 48 h depois de emitido. */
import { beforeAll, describe, expect, it } from "bun:test";
import { SignJWT } from "jose";

process.env.JWT_SECRET ??= "test-secret-com-pelo-menos-32-caracteres!!";
let auth: typeof import("../middleware/auth");
beforeAll(async () => { auth = await import("../middleware/auth"); });

const now = Math.floor(Date.now() / 1000);
/** Token como o da API, emitido há `ageHours` horas e expirado 15 min depois. */
const tokenIssuedHoursAgo = (ageHours: number) => {
  const iat = now - Math.round(ageHours * 3600);
  return new SignJWT({ userId: "u1", tenantId: "t1", sectorId: null, roles: [], authTime: iat })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt(iat).setIssuer("docid-api").setAudience("docid-desktop")
    .setExpirationTime(iat + 15 * 60).sign(new TextEncoder().encode(process.env.JWT_SECRET!));
};

describe("sessão offline (48 horas)", () => {
  it("renova um token expirado emitido há menos de 48 horas", async () => {
    for (const h of [1, 24, 47.9]) {
      expect((await auth.verifyRefreshableToken(await tokenIssuedHoursAgo(h), now)).userId).toBe("u1");
    }
  });
  it("recusa renovar um token emitido há mais de 48 horas", async () => {
    for (const h of [48.1, 49, 72, 200]) {
      await expect(auth.verifyRefreshableToken(await tokenIssuedHoursAgo(h), now)).rejects.toThrow();
    }
  });
  it("um token expirado não serve para os pedidos normais (só para renovar)", async () => {
    await expect(auth.verifyTokenWithGrace(await tokenIssuedHoursAgo(1))).rejects.toThrow();
  });
  it("cada token dura no máximo 48 horas, mesmo com JWT_EXPIRES_IN maior", () => {
    expect(auth.durationSeconds("15m")).toBe(900);
    expect(auth.durationSeconds("8h")).toBe(28800);
    expect(auth.durationSeconds("7d")).toBe(604800);
    expect(auth.durationSeconds("900")).toBe(900);
    expect(auth.durationSeconds("abc")).toBeNull();
    expect(auth.ACCESS_TOKEN_SECONDS).toBeLessThanOrEqual(auth.OFFLINE_SESSION_SECONDS);
  });
  it("o token assinado expira com a duração configurada (≤ 48 h)", async () => {
    const { decodeJwt } = await import("jose");
    const p = decodeJwt(await auth.signToken({ userId: "u1", tenantId: "t1", sectorId: null, roles: [] }));
    expect(p.exp! - p.iat!).toBe(auth.ACCESS_TOKEN_SECONDS);
  });
});
