import { beforeEach, describe, expect, it } from "bun:test";

// localStorage mínimo (o bun test não tem DOM).
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
};
const g = await import("../shared/session/offlineGuard");

const H = 3600_000;
const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
const token = (iatMs: number) => `x.${btoa(JSON.stringify({ userId: "u", iat: Math.floor(iatMs / 1000) }))}.y`;

beforeEach(() => store.clear());

describe("sessão offline de 48 horas", () => {
  it("conta a partir do token acabado de emitir", () => {
    expect(g.offlineSessionStatus(token(T0), T0 + 47 * H)).toMatchObject({ expired: false, warn: true });
    store.clear();
    expect(g.offlineSessionStatus(token(T0), T0 + 49 * H).expired).toBe(true);
  });
  it("só avisa nas últimas 12 horas", () => {
    expect(g.offlineSessionStatus(token(T0), T0 + 30 * H)).toMatchObject({ expired: false, warn: false });
    expect(g.offlineSessionStatus(token(T0), T0 + 37 * H).warn).toBe(true);
  });
  it("uma resposta do servidor recomeça a contagem", () => {
    g.recordServerContact(T0 + 40 * H);
    expect(g.offlineSessionStatus(token(T0), T0 + 60 * H).expired).toBe(false);
    expect(g.offlineSessionStatus(token(T0), T0 + 89 * H).expired).toBe(true);
  });
  it("atrasar o relógio não estica o prazo", () => {
    expect(g.offlineSessionStatus(token(T0), T0 + 49 * H).expired).toBe(true);
    expect(g.offlineSessionStatus(token(T0), T0 + 1 * H).expired).toBe(true); // relógio atrasado depois
  });
  it("sair limpa o último contacto; sem informação não termina às cegas", () => {
    g.recordServerContact(T0);
    g.clearOfflineSession();
    expect(g.lastServerContact(null)).toBe(0);
    expect(g.remainingMs(0, T0)).toBe(g.OFFLINE_LIMIT_MS);
  });
  it("lê o iat de tokens base64url", () => {
    expect(g.tokenIssuedAtMs(token(T0))).toBe(T0);
    expect(g.tokenIssuedAtMs("lixo")).toBe(0);
  });
});
